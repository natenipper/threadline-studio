// Application state and behaviour, independent of how it is drawn.

import {
  Mat,
  Polyline,
  Vec,
  apply,
  compose,
  dist,
  invert,
  nearestOnPaths,
  pointInPolygon,
  rigidFromTwoPoints,
  simplify,
  translate,
} from './core/geometry';
import { LayoutCache, PatternLookup, applyKnockouts, insideRect, layoutRows, makeLookup } from './core/layout';
import { BUILT_IN_PATTERNS, Pattern } from './core/patterns';
import { DEFAULT_SETTINGS, MachineJob, MachineSettings, Plan, buildJob, makePlan, planFromBands, splitIntoRows } from './core/planner';
import { RowLayout, RowsParams, checkQuad, quadWidth, rowLayout, rowToMachine, rowToQuilt, sortCorners } from './core/rows';
import { Element, ElementType, Project, defaultElement, newProject, uid } from './core/project';
import { Emitter, MachineDriver, MachineStatus, Move, jobMoves } from './machine/driver';
import { BridgeDriver } from './machine/bridge';
import { SerialGcodeDriver } from './machine/serial-gcode';
import { SimulatorDriver } from './machine/simulator';

export type Mode = 'design' | 'sew';
export type Tool = 'select' | 'pan' | 'draw' | 'ditch' | 'boundary' | 'area' | 'baste' | 'sewFrom' | 'alignPick' | 'rowCorners';
/** Tools that collect points one at a time (clicks, needle, handle button). */
export const POINT_TOOLS: Tool[] = ['ditch', 'boundary', 'area'];
export type DriverKind = 'simulator' | 'serial' | 'bridge';

export interface Settings extends MachineSettings {
  driver: DriverKind;
  bridgeUrl: string;
  baudRate: number;
  invertY: boolean;
  reportsInches: boolean;
  simTimeScale: number;
  /** Where the quilt's left edge sits in machine X. */
  quiltOffsetX: number;
  /** Where the top of each sewing field sits in machine Y. */
  fieldOffsetY: number;
  threadColor: string;
  pauseOnBobbinEmpty: boolean;
  theme: 'dark' | 'light';
  /** Stitches per inch for basting (long stitches). */
  basteSpi: number;
  /** Controller input wired to the handle button (learned), and its level when not pressed. */
  handleInput: number | null;
  handleIdleOn: boolean;
}

export const DEFAULT_APP_SETTINGS: Settings = {
  ...DEFAULT_SETTINGS,
  driver: 'simulator',
  bridgeUrl: 'ws://localhost:8787',
  baudRate: 115200,
  invertY: false,
  reportsInches: false,
  simTimeScale: 4,
  quiltOffsetX: 0,
  fieldOffsetY: 0,
  threadColor: '#d1495b',
  pauseOnBobbinEmpty: true,
  theme: 'dark',
  basteSpi: 4,
  handleInput: null,
  handleIdleOn: true,
};

export interface View {
  scale: number; // pixels per inch
  ox: number;
  oy: number;
}

export interface AlignStep {
  quilt: Vec | null;
  machine: Vec | null;
}

type AppEvents = {
  /** Sew was pressed but it is not safe to start: show why. */
  blocked: SewProblem[];
  project: { source?: string };
  selection: null;
  view: null;
  plan: null;
  machine: MachineStatus;
  sew: null;
  tool: null;
  settings: null;
  toast: { text: string; kind?: 'info' | 'ok' | 'warn' | 'error' };
  studio: { pattern?: Pattern };
  redraw: null;
};

const PROJECT_KEY = 'threadline.project';
const SETTINGS_KEY = 'threadline.settings';
const PATTERNS_KEY = 'threadline.patterns';

export class App extends Emitter<AppEvents> {
  project: Project;
  settings: Settings;
  mode: Mode = 'design';
  tool: Tool = 'select';
  selectedId: string | null = null;
  view: View = { scale: 8, ox: 40, oy: 40 };

  lookup!: PatternLookup;
  private layout = new LayoutCache();
  paths = new Map<string, Polyline[]>();
  plan!: Plan;

  // undo
  private undoStack: string[] = [];
  private redoStack: string[] = [];

  // tool scratch
  draft: Polyline = []; // points being placed by ditch / boundary / draw tools

  // machine
  driver: MachineDriver | null = null;
  machine: MachineStatus = { state: 'disconnected', pos: { x: 0, y: 0 }, needleDown: false, stitching: false };
  log: string[] = [];

  // sewing session
  currentPass = 0;
  alignments = new Map<number, Mat>();
  activeJob: MachineJob | null = null;
  jobStitched = 0;
  trails = new Map<number, Polyline[]>();
  startAt: { path: number; segment: number; t: number; point: Vec } | null = null;
  bobbinUsed = 0; // inches of thread since last bobbin change
  private lastStitched = 0;
  teaching: Polyline | null = null;
  align: { a: AlignStep; b: AlignStep; picking: 'a' | 'b' | null } = { a: { quilt: null, machine: null }, b: { quilt: null, machine: null }, picking: null };

  // row by row
  /** Layout of the row-by-row element, when there is one. */
  rows: RowLayout | null = null;
  /** Corners being marked for a row (machine coordinates). */
  rowMark: { row: number; pts: Vec[]; screen?: boolean } | null = null;
  /** Waiting for the handle button to be pressed so its input can be learned. */
  learningHandle = false;
  /** Basting: points marked with the needle (machine coordinates), sewn as straight lines. */
  bastePts: Vec[] = [];
  /** Last level seen for each controller input. */
  inputs = new Map<number, boolean>();

  constructor() {
    super();
    this.project = this.loadProject();
    this.settings = { ...DEFAULT_APP_SETTINGS, ...this.loadJSON(SETTINGS_KEY) };
    this.refreshLookup();
    this.recompute();
    this.currentPass = this.firstOpenPass();
  }

  // ---------------------------------------------------------------- storage
  private loadJSON(key: string) {
    try {
      return JSON.parse(localStorage.getItem(key) ?? 'null') ?? {};
    } catch {
      return {};
    }
  }
  private loadProject(): Project {
    const p = this.loadJSON(PROJECT_KEY) as Project;
    if (p && p.version === 1 && Array.isArray(p.elements)) {
      p.progress ??= { completedPasses: [] };
      p.customPatterns ??= [];
      for (const e of p.elements)
        if (e.type === 'rows') {
          e.params.depth ??= 12;
          e.params.evenRows ??= true;
        }
      return p;
    }
    return newProject();
  }
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private persist() {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      try {
        localStorage.setItem(PROJECT_KEY, JSON.stringify(this.project));
      } catch {
        this.toast('Could not autosave (storage full?)', 'warn');
      }
    }, 400);
  }
  saveSettings(patch: Partial<Settings>) {
    this.settings = { ...this.settings, ...patch };
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings));
    if (this.driver instanceof SimulatorDriver)
      this.driver.opts = { stitchSpeed: this.settings.stitchSpeed, travelSpeed: this.settings.travelSpeed, timeScale: this.settings.simTimeScale };
    this.recompute();
    this.emit('settings', null);
    this.emit('redraw', null);
  }

  toast(text: string, kind: 'info' | 'ok' | 'warn' | 'error' = 'info') {
    this.emit('toast', { text, kind });
  }

  // ---------------------------------------------------------------- project edits
  /** Record an undo point; call before a discrete change. */
  checkpoint() {
    this.undoStack.push(JSON.stringify(this.project));
    if (this.undoStack.length > 150) this.undoStack.shift();
    this.redoStack = [];
  }
  undo() {
    const s = this.undoStack.pop();
    if (!s) return;
    this.redoStack.push(JSON.stringify(this.project));
    this.replaceProject(JSON.parse(s), false);
  }
  redo() {
    const s = this.redoStack.pop();
    if (!s) return;
    this.undoStack.push(JSON.stringify(this.project));
    this.replaceProject(JSON.parse(s), false);
  }
  get canUndo() {
    return this.undoStack.length > 0;
  }
  get canRedo() {
    return this.redoStack.length > 0;
  }

  replaceProject(p: Project, resetHistory = true) {
    this.project = p;
    if (resetHistory) {
      this.undoStack = [];
      this.redoStack = [];
      this.trails.clear();
      this.alignments.clear();
      this.startAt = null;
    }
    this.refreshLookup();
    if (this.selectedId && !p.elements.some((e) => e.id === this.selectedId)) this.selectedId = null;
    this.changed();
    this.currentPass = Math.min(this.currentPass, Math.max(0, this.plan.passes.length - 1));
    this.emit('selection', null);
  }

  /** Call after mutating this.project. */
  changed(source?: string) {
    this.recompute();
    this.persist();
    this.emit('project', { source });
    this.emit('redraw', null);
  }

  recompute() {
    this.paths.clear();
    for (const el of this.project.elements) this.paths.set(el.id, el.visible ? this.layout.get(el, this.project, this.lookup) : []);
    const rowsEl = this.rowsElement;
    const visible = this.project.elements.filter((e) => e.visible);
    const others = visible.filter((e) => e !== rowsEl).flatMap((e) => this.paths.get(e.id) ?? []);
    this.rows = null;
    if (rowsEl) {
      // every row is one pass: its own pattern, plus its share of everything else
      // (borders, custom areas, motifs, ditch lines), so nothing needs a separate roll
      const pat = this.lookup(rowsEl.params.patternId) ?? BUILT_IN_PATTERNS[0];
      this.rows = rowLayout(rowsEl.params, this.project.quilt, pat, { x: this.settings.quiltOffsetX, y: this.settings.fieldOffsetY });
      const perRow = layoutRows(rowsEl.params, this.project.quilt, pat, insideRect(rowsEl, this.project));
      const deepest = Math.max(...this.rows.rows.map((r) => r.height));
      const reach = Math.max(0, Math.min(1.5, (this.settings.throatDepth - deepest) / 2));
      const shares = splitIntoRows(others, this.rows.rows, reach);
      this.plan = planFromBands(
        this.rows.rows.map((r, i) => ({
          top: r.top,
          bottom: r.top + r.height,
          lines: [...applyKnockouts(perRow[i]?.lines ?? [], rowsEl, this.project), ...shares[i]],
        })),
        this.settings,
      );
      if (visible.some((e) => e.type === 'e2e'))
        this.plan.warnings.push('An edge-to-edge layer is also turned on, so it will be sewn on top of the rows. Hide it if you only want the rows.');
      for (const r of this.rows.rows)
        if (r.height > this.settings.throatDepth + 0.5) this.plan.warnings.push(`Row ${r.index + 1} is ${r.height.toFixed(1)}″ deep, more than the ${this.settings.throatDepth}″ the head reaches.`);
    } else {
      this.plan = makePlan(others, this.settings);
    }
    if (this.currentPass >= this.plan.passes.length) this.currentPass = Math.max(0, this.plan.passes.length - 1);
    this.emit('plan', null);
  }

  get selected(): Element | undefined {
    return this.project.elements.find((e) => e.id === this.selectedId);
  }

  select(id: string | null) {
    this.selectedId = id;
    this.emit('selection', null);
    this.emit('redraw', null);
  }

  addElement(type: ElementType, patch?: (e: Element) => void) {
    this.checkpoint();
    const el = defaultElement(type, this.project.quilt);
    patch?.(el);
    this.project.elements.push(el);
    this.selectedId = el.id;
    this.changed();
    this.emit('selection', null);
    return el;
  }

  removeElement(id: string) {
    this.checkpoint();
    this.project.elements = this.project.elements.filter((e) => e.id !== id);
    if (this.selectedId === id) this.selectedId = null;
    this.changed();
    this.emit('selection', null);
  }

  duplicateElement(id: string) {
    const el = this.project.elements.find((e) => e.id === id);
    if (!el) return;
    this.checkpoint();
    const copy = JSON.parse(JSON.stringify(el)) as Element;
    copy.id = uid();
    copy.name = el.name + ' copy';
    if (copy.type === 'motif') {
      copy.params.x += 2;
      copy.params.y += 2;
    }
    this.project.elements.splice(this.project.elements.indexOf(el) + 1, 0, copy);
    this.selectedId = copy.id;
    this.changed();
    this.emit('selection', null);
  }

  moveElement(id: string, dir: -1 | 1) {
    const els = this.project.elements;
    const i = els.findIndex((e) => e.id === id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= els.length) return;
    this.checkpoint();
    [els[i], els[j]] = [els[j], els[i]];
    this.changed();
  }

  /** Translate an element by (dx, dy) inches — used by canvas dragging. */
  nudgeElement(el: Element, dx: number, dy: number) {
    switch (el.type) {
      case 'e2e':
        el.params.startX += dx;
        el.params.startY += dy;
        break;
      case 'block':
        el.params.originX += dx;
        el.params.originY += dy;
        break;
      case 'motif':
        el.params.x += dx;
        el.params.y += dy;
        break;
      case 'freehand':
        el.params.paths = el.params.paths.map((l) => l.map((p) => ({ x: p.x + dx, y: p.y + dy })));
        break;
      case 'border':
        el.params.inset = Math.max(0, el.params.inset + (Math.abs(dx) > Math.abs(dy) ? dx : dy));
        break;
    }
  }

  addCustomPattern(p: Pattern) {
    this.checkpoint();
    this.project.customPatterns.push(p);
    this.refreshLookup();
    this.changed();
  }

  removeCustomPattern(id: string) {
    this.checkpoint();
    this.project.customPatterns = this.project.customPatterns.filter((p) => p.id !== id);
    this.refreshLookup();
    this.changed();
  }

  get allPatterns(): Pattern[] {
    const seen = new Set<string>();
    return [...BUILT_IN_PATTERNS, ...this.userPatterns, ...this.project.customPatterns].filter((p) => !seen.has(p.id) && !!seen.add(p.id));
  }

  /** Patterns in "My designs", kept across quilts in this browser. */
  userPatterns: Pattern[] = this.loadUserPatterns();
  private loadUserPatterns(): Pattern[] {
    try {
      const v = JSON.parse(localStorage.getItem(PATTERNS_KEY) ?? '[]');
      return Array.isArray(v) ? v : [];
    } catch {
      return [];
    }
  }
  refreshLookup() {
    this.lookup = makeLookup([...(this.userPatterns ?? []), ...this.project.customPatterns]);
    this.layout = new LayoutCache(); // a pattern may have changed under the same id
  }

  /** Save a pattern from the Pattern Studio to My designs (and to this quilt, so its file carries it). */
  saveUserPattern(p: Pattern) {
    const up = (list: Pattern[]) => {
      const i = list.findIndex((x) => x.id === p.id);
      if (i >= 0) list[i] = p;
      else list.push(p);
    };
    up(this.userPatterns);
    try {
      localStorage.setItem(PATTERNS_KEY, JSON.stringify(this.userPatterns));
    } catch {
      this.toast('Could not save to My designs (storage full?)', 'warn');
    }
    this.checkpoint();
    up(this.project.customPatterns);
    this.refreshLookup();
    this.changed();
  }
  deleteUserPattern(id: string) {
    this.userPatterns = this.userPatterns.filter((p) => p.id !== id);
    localStorage.setItem(PATTERNS_KEY, JSON.stringify(this.userPatterns));
    this.refreshLookup();
    this.changed();
  }

  /** Open the Pattern Studio, optionally editing (a copy of) a pattern. */
  openStudio(pattern?: Pattern) {
    this.emit('studio', { pattern });
  }

  /** Use a pattern for the row-by-row rows (or the selected layer that takes a pattern). */
  /** Add many patterns to My designs (the library kept on this computer, for every quilt). */
  addUserPatterns(list: Pattern[]): boolean {
    this.userPatterns.push(...list);
    let ok = true;
    try {
      localStorage.setItem(PATTERNS_KEY, JSON.stringify(this.userPatterns));
    } catch {
      ok = false;
      this.userPatterns.splice(this.userPatterns.length - list.length, list.length);
    }
    this.refreshLookup();
    this.changed();
    return ok;
  }
  /** A pattern from My designs that a quilt uses is copied into the quilt, so its file carries it. */
  carryPattern(id: string) {
    const p = this.userPatterns.find((u) => u.id === id);
    if (p && !this.project.customPatterns.some((c) => c.id === id)) this.project.customPatterns.push(p);
  }

  usePattern(id: string) {
    this.carryPattern(id);
    const el = this.selected && 'patternId' in this.selected.params ? this.selected : this.rowsElement;
    if (!el || !('patternId' in el.params)) return this.toast('Select a layer to put the pattern on', 'warn');
    this.checkpoint();
    el.params.patternId = id;
    this.changed();
    this.toast(`Using it in “${el.name}”`, 'ok');
  }

  hitElement(p: Vec, tolerance: number): Element | null {
    let best: Element | null = null;
    let bestD = tolerance;
    for (const el of this.project.elements) {
      if (!el.visible) continue;
      const hit = nearestOnPaths(this.paths.get(el.id) ?? [], p);
      if (hit && hit.distance < bestD) {
        bestD = hit.distance;
        best = el;
      }
    }
    return best;
  }

  setTool(t: Tool) {
    if (this.tool === t) return;
    if (this.tool === 'baste') this.bastePts = [];
    this.tool = t;
    this.draft = [];
    if (t !== 'rowCorners') this.rowMark = null;
    this.emit('tool', null);
    this.emit('redraw', null);
  }

  /** Finish the point-placing tools. */
  commitDraft() {
    const pts = this.draft;
    if (this.tool === 'ditch' && pts.length >= 2) {
      this.addElement('freehand', (e) => {
        if (e.type !== 'freehand') return;
        e.name = 'Stitch in the ditch';
        e.params = { paths: [pts.slice()], origin: 'ditch' };
      });
      this.toast('Ditch line added', 'ok');
    } else if (this.tool === 'boundary' && pts.length >= 3) {
      this.checkpoint();
      this.project.quilt.boundary = pts.slice();
      this.changed();
      this.toast('Custom sewing boundary set — patterns are now clipped to it', 'ok');
    } else if (this.tool === 'area' && pts.length >= 3) {
      this.addElement('area', (e) => {
        if (e.type === 'area') e.params.points = pts.slice();
      });
      this.toast('Custom area added. Other designs now stop at its edge; choose “Fill with a pattern” to quilt it too.', 'ok');
    } else if (this.tool === 'draw' && pts.length >= 2) {
      this.addElement('freehand', (e) => {
        if (e.type !== 'freehand') return;
        e.params = { paths: [simplify(pts, 0.02)], origin: 'drawn' };
      });
    }
    this.draft = [];
    if (this.tool !== 'draw') this.setTool('select');
    this.emit('redraw', null);
  }

  // ---------------------------------------------------------------- view
  fitView(w: number, h: number) {
    const q = this.project.quilt;
    const pad = 48;
    const s = Math.min((w - pad * 2) / q.width, (h - pad * 2) / q.height);
    this.view = { scale: s, ox: (w - q.width * s) / 2, oy: (h - q.height * s) / 2 };
    this.emit('view', null);
    this.emit('redraw', null);
  }
  toScreen(p: Vec): Vec {
    return { x: p.x * this.view.scale + this.view.ox, y: p.y * this.view.scale + this.view.oy };
  }
  toQuilt(p: Vec): Vec {
    return { x: (p.x - this.view.ox) / this.view.scale, y: (p.y - this.view.oy) / this.view.scale };
  }

  // ---------------------------------------------------------------- machine
  /** Quilt → machine transform for a pass, including any alignment correction. */
  machineMat(passIndex = this.currentPass): Mat {
    const aligned = this.alignments.get(passIndex);
    if (aligned) return aligned;
    const pass = this.plan.passes[passIndex];
    const top = pass ? pass.bandTop : 0;
    return compose(translate(0, -top), translate(this.settings.quiltOffsetX, this.settings.fieldOffsetY));
  }
  /** The row used for a pass in row-by-row mode (the last row for anything past the end). */
  private rowFor(passIndex: number) {
    if (!this.rows || this.alignments.has(passIndex)) return null;
    return this.rows.rows[Math.min(passIndex, this.rows.rows.length - 1)] ?? null;
  }
  /** Quilt point → machine point for a pass. In row-by-row it goes through the row's marked corners. */
  toMachine(p: Vec, passIndex = this.currentPass): Vec {
    const r = this.rowFor(passIndex);
    return r ? rowToMachine(this.rows!, r, p) : apply(this.machineMat(passIndex), p);
  }
  machineToQuilt(p: Vec, passIndex = this.currentPass): Vec {
    const r = this.rowFor(passIndex);
    return r ? rowToQuilt(this.rows!, r, p) : apply(invert(this.machineMat(passIndex)), p);
  }
  get headQuilt(): Vec {
    return this.machineToQuilt(this.machine.pos);
  }
  get connected() {
    return this.machine.state !== 'disconnected' && this.machine.state !== 'connecting';
  }

  async connect() {
    await this.disconnect();
    const s = this.settings;
    let d: MachineDriver;
    if (s.driver === 'serial')
      d = new SerialGcodeDriver({ baudRate: s.baudRate, stitchSpeed: s.stitchSpeed, travelSpeed: s.travelSpeed, invertY: s.invertY, reportsInches: s.reportsInches });
    else if (s.driver === 'bridge') d = new BridgeDriver(s.bridgeUrl);
    else d = new SimulatorDriver({ stitchSpeed: s.stitchSpeed, travelSpeed: s.travelSpeed, timeScale: s.simTimeScale });
    this.driver = d;
    d.on('status', (st) => this.onStatus(st));
    d.on('progress', (p) => this.onProgress(p.jobId, p.stitched));
    d.on('done', (e) => this.onDone(e.jobId, e.completed));
    d.on('input', (e) => this.onInput(e.number, e.on));
    d.on('log', (m) => {
      this.log.push(m);
      if (this.log.length > 200) this.log.shift();
    });
    try {
      await d.connect();
      this.toast(`Connected: ${d.label}`, 'ok');
    } catch (e) {
      this.toast((e as Error).message || 'Could not connect', 'error');
      this.driver = null;
      this.onStatus({ ...this.machine, state: 'disconnected' });
    }
  }

  async disconnect() {
    if (!this.driver) return;
    const d = this.driver;
    this.driver = null;
    await d.disconnect();
    this.onStatus({ ...this.machine, state: 'disconnected' });
  }

  private onStatus(st: MachineStatus) {
    this.machine = st;
    // teach mode: record every hand/jog movement
    if (this.teaching && st.state !== 'running') {
      const q = this.headQuilt;
      const last = this.teaching[this.teaching.length - 1];
      if (!last || dist(last, q) > 0.03) this.teaching.push(q);
    }
    this.emit('machine', st);
    this.emit('redraw', null);
  }

  private onProgress(jobId: string, stitched: number) {
    if (!this.activeJob || this.activeJob.id !== jobId) return;
    const delta = Math.max(0, stitched - this.lastStitched);
    this.lastStitched = stitched;
    this.jobStitched = stitched;
    this.advanceTrail(stitched);
    this.bobbinUsed += delta * this.settings.threadFactor;
    if (this.settings.pauseOnBobbinEmpty && this.bobbinRemaining <= 0 && this.machine.state === 'running') {
      this.driver?.pause();
      this.toast('Bobbin estimate reached — check the bobbin, then press “Bobbin changed” and resume.', 'warn');
    }
    this.emit('sew', null);
  }

  /**
   * Extend the drawn "already sewn" line up to `stitched` inches along the
   * job. Uses the job geometry rather than sampled positions, so curves stay
   * smooth however fast the machine runs or however rarely it reports.
   */
  private advanceTrail(stitched: number) {
    const t = this.trailState;
    if (!t || !this.activeJob) return;
    const key = this.activeJob.baste ? -1 : this.activeJob.passIndex;
    const lines = this.trails.get(key)!;
    const pi = this.activeJob.passIndex;
    const toQ = (p: Vec) => this.machineToQuilt(p, pi);
    const last = () => lines[lines.length - 1];
    if (t.partial) {
      last()?.pop();
      t.partial = false;
    }
    while (t.i < t.moves.length) {
      const m = t.moves[t.i];
      if (!m.stitch) {
        t.i++;
        t.penDown = false;
        continue;
      }
      const len = Math.hypot(m.to.x - m.from.x, m.to.y - m.from.y);
      if (!t.penDown) {
        lines.push([toQ(m.from)]);
        t.penDown = true;
      }
      if (t.done + len <= stitched + 1e-9) {
        last().push(toQ(m.to));
        t.done += len;
        t.i++;
      } else {
        const k = len ? (stitched - t.done) / len : 0;
        last().push(toQ({ x: m.from.x + (m.to.x - m.from.x) * k, y: m.from.y + (m.to.y - m.from.y) * k }));
        t.partial = true;
        break;
      }
    }
  }
  private trailState: { moves: Move[]; i: number; done: number; partial: boolean; penDown: boolean } | null = null;

  private onDone(jobId: string, completed: boolean) {
    if (!this.activeJob || this.activeJob.id !== jobId) return;
    const passIndex = this.activeJob.passIndex;
    if (this.activeJob.baste) {
      this.activeJob = null;
      if (completed) {
        // carry on from where this line ended
        this.bastePts = this.bastePts.slice(-1);
        this.toast('Basting line sewn. Mark the next point, or roll the quilt and press “New line”.', 'ok');
      }
      this.emit('sew', null);
      this.emit('redraw', null);
      return;
    }
    this.activeJob = null;
    this.startAt = null;
    if (completed) {
      const done = new Set(this.project.progress.completedPasses);
      done.add(passIndex);
      this.project.progress.completedPasses = [...done].sort((a, b) => a - b);
      this.persist();
      const next = this.plan.passes[passIndex + 1];
      if (next) {
        this.currentPass = passIndex + 1;
        if (this.rows)
          this.toast(`Row ${passIndex + 1} finished. Advance the quilt, then mark row ${passIndex + 2}’s corners.`, 'ok');
        else this.toast(`Pass ${passIndex + 1} finished. Advance the quilt ${next.advanceBefore.toFixed(2)}″, align, then start pass ${passIndex + 2}.`, 'ok');
      } else this.toast('Quilt finished! 🎉', 'ok');
    }
    this.emit('sew', null);
    this.emit('redraw', null);
  }

  get bobbinCapacityInches() {
    return this.settings.bobbinYards * 36;
  }
  get bobbinRemaining() {
    return this.bobbinCapacityInches - this.bobbinUsed;
  }
  bobbinChanged() {
    this.bobbinUsed = 0;
    this.toast('Bobbin reset to full', 'ok');
    this.emit('sew', null);
  }

  firstOpenPass() {
    const done = new Set(this.project.progress.completedPasses);
    const i = this.plan.passes.findIndex((p) => !done.has(p.index));
    return i < 0 ? 0 : i;
  }

  /** Does this quilt need the row corners (or an alignment) before sewing? Only freehand / ditch work traced with the needle does not. */
  get needsMarking() {
    if (this.rowsElement) return true;
    return this.project.elements.some((e) => e.visible && e.type !== 'freehand');
  }

  /**
   * Why a pass may not start. Checked every time Sew is pressed:
   * - row by row: this row's four corners must be marked with the needle;
   * - otherwise: this pass must be aligned to the quilt (unless it is only needle-traced freehand / ditch work);
   * - every stitch must stay inside the marked row and within the machine's reach.
   */
  sewProblems(pi: number, job?: MachineJob): SewProblem[] {
    const out: SewProblem[] = [];
    const el = this.rowsElement;
    const pass = this.plan.passes[pi];
    if (!pass) return [{ text: 'There is nothing to sew in this pass.' }];
    if (el) {
      const lay = this.rows;
      const quad = el.params.marks[pi];
      if (!lay || !lay.rows[pi]) out.push({ text: `This quilt has only ${lay?.rows.length ?? 0} rows; there is no row ${pi + 1}.` });
      else if (!quad)
        out.push({
          text: `Row ${pi + 1}’s four corners are not marked. Put the needle on each corner of the row on the quilt and press the handle button.`,
          fix: { label: `Mark row ${pi + 1} corners`, run: () => this.startRowMarking(pi) },
        });
      else if ((el.params.markedBy?.[pi] ?? 'needle') !== 'needle' && !(this.driver instanceof SimulatorDriver))
        out.push({
          text: `Row ${pi + 1}’s corners were clicked on the screen, not marked on the quilt with the needle. Mark them again with the needle.`,
          fix: { label: `Mark row ${pi + 1} corners`, run: () => this.startRowMarking(pi) },
        });
      else {
        const problem = checkQuad(quad, this.settings.throatDepth);
        if (problem) out.push({ text: problem, fix: { label: `Mark row ${pi + 1} again`, run: () => this.startRowMarking(pi) } });
        else if (job) {
          // every point must be inside the marked corners (a little slack for the stitch line itself)
          const poly = [quad.tl, quad.tr, quad.br, quad.bl];
          const outside = jobPoints(job).find((pt) => !pointInPolygon(pt, poly) && distToPolygon(pt, poly) > 0.5);
          if (outside)
            out.push({ text: `Part of row ${pi + 1} would sew outside the marked corners (by ${distToPolygon(outside, poly).toFixed(1)}″). Check the pattern size and the marks.` });
        }
      }
    } else if (this.needsMarking && !this.alignments.has(pi)) {
      out.push({
        text: `Pass ${pi + 1} is not lined up with the quilt yet. Use “Align after advancing”: pick a spot on screen, put the needle on that spot on the fabric and capture it (two spots also fix a crooked quilt). Or quilt row by row and mark the corners.`,
        fix: { label: 'Quilt row by row', run: () => this.startRowMarking(0) },
      });
    }
    if (job && !el) {
      const pts = jobPoints(job);
      const xs = pts.map((p) => p.x);
      const ys = pts.map((p) => p.y);
      const w = Math.max(...xs) - Math.min(...xs);
      const d = Math.max(...ys) - Math.min(...ys);
      if (w > this.settings.fieldWidth + 0.5) out.push({ text: `This pass is ${w.toFixed(1)}″ wide, more than the ${this.settings.fieldWidth}″ the carriage can travel.` });
      if (d > this.settings.throatDepth + 0.5) out.push({ text: `This pass is ${d.toFixed(1)}″ deep, more than the ${this.settings.throatDepth}″ throat.` });
    }
    return out;
  }

  async startPass() {
    const pass = this.plan.passes[this.currentPass];
    if (!this.driver || !this.connected) return this.toast('Connect to the machine first', 'warn');
    if (!pass) return this.toast('Nothing to sew — add a pattern first', 'warn');
    if (!this.driver.caps.sew) return this.toast('This connection is listen-only: it shows the needle but cannot sew', 'warn');
    if (this.machine.state === 'paused') return this.driver.resume();
    if (this.machine.state !== 'idle') return this.toast('Machine is busy', 'warn');
    const pi = this.currentPass;
    const job = buildJob(pass, this.settings, (p) => this.toMachine(p, pi), this.startAt ?? undefined);
    if (!job.ops.length) return this.toast('This pass has nothing left to sew', 'warn');
    // Safety: nothing is sewn until the row (or pass) is tied to the real quilt. No override.
    const problems = this.sewProblems(pi, job);
    if (problems.length) {
      beep('error');
      this.emit('blocked', problems);
      return;
    }
    this.activeJob = job;
    this.jobStitched = 0;
    this.lastStitched = 0;
    if (!this.startAt || !this.trails.has(pass.index)) this.trails.set(pass.index, []);
    this.trailState = { moves: jobMoves(job, this.machine.pos), i: 0, done: 0, partial: false, penDown: false };
    await this.driver.run(job);
    this.emit('sew', null);
  }
  pause() {
    this.driver?.pause();
  }
  resume() {
    this.driver?.resume();
  }
  stop() {
    this.driver?.stop();
  }

  setPass(i: number) {
    if (this.activeJob) return this.toast('Stop sewing before changing passes', 'warn');
    this.currentPass = Math.max(0, Math.min(this.plan.passes.length - 1, i));
    this.startAt = null;
    this.emit('sew', null);
    this.emit('redraw', null);
  }

  markPassDone(i: number, done: boolean) {
    const set = new Set(this.project.progress.completedPasses);
    if (done) set.add(i);
    else set.delete(i);
    this.project.progress.completedPasses = [...set].sort((a, b) => a - b);
    this.persist();
    this.emit('sew', null);
    this.emit('redraw', null);
  }

  resetProgress() {
    this.project.progress.completedPasses = [];
    this.trails.clear();
    this.currentPass = 0;
    this.persist();
    this.emit('sew', null);
    this.emit('redraw', null);
  }

  /** Choose where to (re)start sewing within the current pass. */
  pickStart(q: Vec) {
    const pass = this.plan.passes[this.currentPass];
    if (!pass) return;
    const hit = nearestOnPaths(pass.paths, q);
    if (!hit) return;
    this.startAt = { path: hit.path, segment: hit.segment, t: hit.t, point: hit.point };
    this.toast('Sewing will start from the marked point', 'info');
    this.emit('sew', null);
    this.emit('redraw', null);
  }

  goToPassStart() {
    const pass = this.plan.passes[this.currentPass];
    if (!pass || !this.driver) return;
    const p = this.startAt?.point ?? pass.paths[0]?.[0];
    if (p) this.driver.moveTo(this.toMachine(p));
  }

  /** Point captured from the needle position, for ditch / boundary tools. */
  captureNeedlePoint() {
    if (!this.connected) return this.toast('Connect to the machine to capture the needle position', 'warn');
    if (this.tool === 'rowCorners') return this.addRowCorner({ ...this.machine.pos });
    if (this.tool === 'baste') return this.addBastePoint();
    this.draft.push(this.headQuilt);
    beep('point');
    this.emit('sew', null);
    this.emit('redraw', null);
  }

  // ---------------------------------------------------------------- handle button
  private onInput(n: number, on: boolean) {
    const simButton = this.driver instanceof SimulatorDriver && n === 1;
    const before = this.inputs.get(n) ?? (simButton ? true : undefined);
    this.inputs.set(n, on);
    // the bridge reports every input once when connecting; that first report is not a press
    if (before === undefined || before === on) return;
    if (this.learningHandle) {
      // the first input that changes while learning is the button; "before" is its resting level
      this.learningHandle = false;
      this.saveSettings({ handleInput: n, handleIdleOn: before ?? !on });
      this.toast(`Handle button learned (controller input ${n}). Press it to mark points.`, 'ok');
      this.emit('sew', null);
      return;
    }
    const s = this.settings;
    const learned = s.handleInput === n;
    if (!simButton && !learned) return;
    const pressed = on !== (simButton ? true : s.handleIdleOn);
    if (pressed) this.handleButton();
  }

  /** The handle button was pressed: mark a point with whichever tool is waiting for one. */
  handleButton() {
    if (this.tool === 'rowCorners' || this.tool === 'baste' || POINT_TOOLS.includes(this.tool)) return this.captureNeedlePoint();
    if (this.align.a.quilt && !this.align.a.machine) return this.captureAlignMachine('a');
    if (this.align.b.quilt && !this.align.b.machine) return this.captureAlignMachine('b');
    this.toast('Handle button pressed. Choose “Mark row corners”, Custom area, Baste line, Boundary or Ditch line first, then press it at each point.', 'info');
  }

  learnHandle(on = true) {
    this.learningHandle = on;
    if (on) this.toast('Press the button on the handles once now…', 'info');
    this.emit('sew', null);
  }
  forgetHandle() {
    this.saveSettings({ handleInput: null });
    this.emit('sew', null);
  }

  // ---------------------------------------------------------------- basting
  /**
   * Basting at the start of a quilt: put the needle at a point and mark it,
   * move along the edge and mark the next, then sew the straight line between
   * them with long stitches. Keep going around the quilt, rolling it as needed;
   * after rolling, start a new line from where the last one ended.
   */
  startBaste() {
    this.bastePts = [];
    this.tool = 'select';
    this.setTool('baste');
    this.toast('Basting: put the needle where the line starts and press the handle button (or M), then at the end of the straight line.', 'info');
  }
  addBastePoint() {
    const p = { ...this.machine.pos };
    const last = this.bastePts[this.bastePts.length - 1];
    if (last && dist(last, p) < 0.1) return;
    this.bastePts.push(p);
    beep('point');
    this.emit('sew', null);
    this.emit('redraw', null);
  }
  /** Start a new basting line (for example after rolling the quilt). */
  newBasteLine() {
    this.bastePts = [];
    this.emit('sew', null);
    this.emit('redraw', null);
  }
  async sewBaste() {
    const pts = this.bastePts;
    if (pts.length < 2) return this.toast('Mark at least two points first', 'warn');
    if (!this.driver || !this.connected) return this.toast('Connect to the machine first', 'warn');
    if (!this.driver.caps.sew) return this.toast('This connection is listen-only. Baste with Creative Studio or the machine’s own stitch regulator for now.', 'warn');
    if (this.machine.state !== 'idle') return this.toast('Machine is busy', 'warn');
    const s = this.settings;
    const dir = { x: pts[1].x - pts[0].x, y: pts[1].y - pts[0].y };
    const len = Math.hypot(dir.x, dir.y) || 1;
    const job: MachineJob = {
      id: uid(),
      passIndex: this.currentPass,
      baste: true,
      ops: [
        { kind: 'travel', to: pts[0] },
        { kind: 'tie', at: pts[0], dir: { x: dir.x / len, y: dir.y / len }, stitches: s.tieOffStitches, length: s.tieOffLength },
        { kind: 'stitch', points: pts.slice(), source: { path: -1, fromSegment: 0 }, spi: s.basteSpi },
        { kind: 'tie', at: pts[pts.length - 1], dir: { x: 0, y: 0 }, stitches: s.tieOffStitches, length: s.tieOffLength },
      ],
      stitchLength: pts.slice(1).reduce((a, p, i) => a + dist(pts[i], p), 0),
    };
    this.activeJob = job;
    this.jobStitched = 0;
    this.lastStitched = 0;
    if (!this.trails.has(-1)) this.trails.set(-1, []);
    this.trailState = { moves: jobMoves(job, this.machine.pos), i: 0, done: 0, partial: false, penDown: false };
    await this.driver.run(job);
    this.emit('sew', null);
  }

  // ---------------------------------------------------------------- row by row
  get rowsElement() {
    return this.project.elements.find((e): e is Extract<Element, { type: 'rows' }> => e.type === 'rows' && e.visible);
  }

  /** Start marking the four corners of a row (by needle, handle button or clicking the screen). */
  startRowMarking(row: number) {
    if (!this.rowsElement) {
      // row by row replaces the whole-quilt layouts; hide them so the picture shows what will be sewn
      const hidden = this.project.elements.filter((e) => e.visible && e.type === 'e2e');
      this.addElement('rows', () => hidden.forEach((e) => (e.visible = false)));
      if (hidden.length) this.toast('Hid the edge-to-edge layer: the rows take its place.', 'info');
    }
    const el = this.rowsElement!;
    if (row > 0 && !el.params.marks[0]) row = 0;
    this.rowMark = { row, pts: [] };
    this.tool = 'select';
    this.setTool('rowCorners');
    this.toast(
      this.connected
        ? `Row ${row + 1}: put the needle on each corner of the row and press the handle button (or “Mark corner” / M key). Any order.`
        : `Row ${row + 1}: click the four corners on the screen (connect to the machine to mark them with the needle).`,
      'info',
    );
  }

  /** Corner clicked on the screen (quilt coordinates). */
  addRowCornerAtScreen(q: Vec) {
    if (!this.rowMark) return;
    this.rowMark.screen = true;
    this.addRowCorner(this.toMachine(q, this.rowMark.row));
  }

  addRowCorner(machinePt: Vec) {
    const m = this.rowMark;
    if (!m) return;
    if (m.pts.some((p) => dist(p, machinePt) < 0.25)) {
      beep('error');
      return this.toast('That is the same spot as a corner already marked. Move the needle to the next corner.', 'warn');
    }
    m.pts.push(machinePt);
    this.emit('sew', null);
    this.emit('redraw', null);
    if (m.pts.length < 4) return beep('point');
    const quad = sortCorners(m.pts);
    const problem = checkQuad(quad, this.settings.throatDepth);
    if (problem) {
      m.pts = [];
      beep('error');
      this.toast(problem, 'error');
      this.emit('sew', null);
      this.emit('redraw', null);
      return;
    }
    const el = this.rowsElement!;
    this.checkpoint();
    const marks = el.params.marks.slice();
    while (marks.length < m.row) marks.push(null);
    marks[m.row] = quad;
    el.params.marks = marks;
    const by = (el.params.markedBy ?? []).slice();
    while (by.length < m.row) by.push(null);
    by[m.row] = m.screen ? 'screen' : 'needle';
    el.params.markedBy = by;
    if (m.row === 0) this.project.quilt.width = Math.round(quadWidth(quad) * 100) / 100;
    this.rowMark = null;
    beep('done');
    this.alignments.delete(m.row);
    this.setTool('select');
    this.changed();
    this.currentPass = m.row;
    this.startAt = null;
    const lay = this.rows!;
    this.toast(
      m.row === 0
        ? `Row 1 marked: ${lay.width.toFixed(1)}″ × ${lay.rowHeight.toFixed(2)}″. ${lay.rows.length} rows fill the ${this.project.quilt.height}″ quilt length.`
        : `Row ${m.row + 1} marked — the pattern now fits these corners.`,
      'ok',
    );
    this.emit('sew', null);
  }

  undoRowCorner() {
    this.rowMark?.pts.pop();
    this.emit('sew', null);
    this.emit('redraw', null);
  }

  /** Forget a row's marks so it goes back to the predicted shape. */
  clearRowMarks(row: number) {
    const el = this.rowsElement;
    if (!el || !el.params.marks[row]) return;
    this.checkpoint();
    if (row === 0) el.params.marks = [];
    else el.params.marks = el.params.marks.map((q, i) => (i === row ? null : q));
    this.changed();
    this.emit('sew', null);
  }

  editRows(fn: (p: RowsParams) => void) {
    const el = this.rowsElement;
    if (!el) return;
    this.checkpoint();
    fn(el.params);
    this.changed();
    this.emit('sew', null);
  }

  // teach (record head movement into a design)
  startTeach() {
    if (!this.connected) return this.toast('Connect to the machine first', 'warn');
    this.teaching = [this.headQuilt];
    this.toast('Recording — move the head by hand (or drag it / jog). Press Stop recording when done.', 'info');
    this.emit('sew', null);
  }
  stopTeach() {
    const pts = this.teaching;
    this.teaching = null;
    if (pts && pts.length >= 2) {
      this.addElement('freehand', (e) => {
        if (e.type !== 'freehand') return;
        e.name = 'Taught design';
        e.params = { paths: [simplify(pts, 0.015)], origin: 'taught' };
      });
      this.toast('Recorded path added as a design element', 'ok');
    }
    this.emit('sew', null);
  }

  // two-point alignment
  beginAlignPick(which: 'a' | 'b') {
    this.align.picking = which;
    this.setTool('alignPick');
    this.toast(`Click reference point ${which.toUpperCase()} on the screen (e.g. a block corner or the end of the last row)`, 'info');
  }
  setAlignQuiltPoint(q: Vec) {
    const which = this.align.picking;
    if (!which) return;
    // snap to nearest stitch line point if close
    const all = this.plan.passes.flatMap((p) => p.paths);
    const hit = nearestOnPaths(all, q);
    this.align[which].quilt = hit && hit.distance * this.view.scale < 12 ? hit.point : q;
    this.align.picking = null;
    this.setTool('select');
    this.emit('sew', null);
  }
  captureAlignMachine(which: 'a' | 'b') {
    if (!this.connected) return this.toast('Connect first', 'warn');
    this.align[which].machine = { ...this.machine.pos };
    this.emit('sew', null);
  }
  applyAlignment() {
    const { a, b } = this.align;
    if (this.rows) return this.toast('In row by row, mark this row’s four corners again instead; the row is fitted to them.', 'info');
    if (!a.quilt || !a.machine) return this.toast('Set point A on screen and capture it with the needle', 'warn');
    let m: Mat;
    if (b.quilt && b.machine) m = rigidFromTwoPoints(a.quilt, b.quilt, a.machine, b.machine);
    else m = compose(this.machineMat(), translate(a.machine.x - apply(this.machineMat(), a.quilt).x, a.machine.y - apply(this.machineMat(), a.quilt).y));
    this.alignments.set(this.currentPass, m);
    const rot = (Math.atan2(m[1], m[0]) * 180) / Math.PI;
    this.toast(`Pass ${this.currentPass + 1} aligned${Math.abs(rot) > 0.01 ? ` (rotation ${rot.toFixed(2)}°)` : ''}`, 'ok');
    this.align = { a: { quilt: null, machine: null }, b: { quilt: null, machine: null }, picking: null };
    this.emit('sew', null);
    this.emit('redraw', null);
  }
  clearAlignment() {
    this.alignments.delete(this.currentPass);
    this.emit('sew', null);
    this.emit('redraw', null);
  }

  setMode(m: Mode) {
    this.mode = m;
    this.setTool('select');
    if (m === 'sew') this.currentPass = this.firstOpenPass();
    this.emit('sew', null);
    this.emit('redraw', null);
  }
}

// Short sounds so the quilter can hear a point was marked while looking at the machine.
let audio: AudioContext | null = null;
export function beep(kind: 'point' | 'done' | 'error') {
  try {
    audio ??= new AudioContext();
    const tones = kind === 'point' ? [[880, 0]] : kind === 'done' ? [[880, 0], [1320, 0.14]] : [[220, 0], [220, 0.2]];
    for (const [f, at] of tones) {
      const o = audio.createOscillator();
      const g = audio.createGain();
      o.frequency.value = f;
      o.type = kind === 'error' ? 'square' : 'sine';
      const t = audio.currentTime + at;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.25, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
      o.connect(g).connect(audio.destination);
      o.start(t);
      o.stop(t + 0.13);
    }
  } catch {
    // no sound available
  }
}

export interface SewProblem {
  text: string;
  fix?: { label: string; run: () => void };
}

function jobPoints(job: MachineJob): Vec[] {
  const out: Vec[] = [];
  for (const op of job.ops) {
    if (op.kind === 'stitch') out.push(...op.points);
    else if (op.kind === 'tie') out.push(op.at);
    // travel moves are needle-up: the first one goes from wherever the needle is to the start
  }
  return out;
}

function distToPolygon(p: Vec, poly: Vec[]): number {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
    best = Math.min(best, Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy)));
  }
  return best;
}
