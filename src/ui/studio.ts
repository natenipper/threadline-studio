// Pattern Studio: draw and edit your own quilting patterns.
// Tools: select & edit points, pen (click for corners, drag for curves),
// freehand, and a parts library to drop in and reshape.

import { App } from '../app';
import { Vec, dist } from '../core/geometry';
import { Pattern } from '../core/patterns';
import { uid } from '../core/project';
import {
  Anchor,
  Design,
  PARTS,
  Shape,
  autoSmooth,
  checkE2E,
  crossings,
  cubic as cubicFn,
  cutShape,
  segments as segmentsFn,
  openEnds,
  cloneDesign,
  designToPattern,
  fitLine,
  flattenShape,
  joinAll,
  joinShapes,
  makeCorner,
  mapShape,
  nearestOnShape,
  patternToDesign,
  reverseShape,
  shapeBounds,
  snapEnds,
  splitSegment,
} from '../core/shapes';
import { clear, fmt, h, icon, patternThumb } from './dom';
import { checkField, numField, selectField, textField } from './panels';

type StudioTool = 'select' | 'pen' | 'free' | 'cut';

const newDesign = (): Design => ({ width: 12, height: 6, kind: 'e2e', shapes: [] });

/** Two open ends about to be connected: shape `from`'s end lands on shape `to`'s end. */
interface Link {
  from: number;
  to: number;
  at: Vec;
}

type Drag =
  | { kind: 'anchors'; last: Vec; moved: boolean; link?: Link | null }
  | { kind: 'move'; start: Vec; orig: Shape[]; idx: number[]; moved: boolean; armed: boolean; link?: Link | null }
  | { kind: 'cut'; from: Vec; to: Vec }
  | { kind: 'handle'; shape: number; anchor: number; which: 'hin' | 'hout' }
  | { kind: 'pen'; shape: number; anchor: number }
  | { kind: 'free'; pts: Vec[] }
  | { kind: 'box'; from: Vec; to: Vec }
  | { kind: 'pan'; last: Vec };

export class Studio {
  readonly el: HTMLElement;
  private canvas = h('canvas', { tabindex: '0', class: 'studio-canvas' }) as HTMLCanvasElement;
  private ctx = this.canvas.getContext('2d')!;
  private left = h('div', { class: 'panel-body' });
  private right = h('div', { class: 'panel-body' });
  private bar = h('div', { class: 'toolbar studio-tools' });

  design: Design = newDesign();
  name = 'My pattern';
  id: string | null = null;
  tool: StudioTool = 'pen';
  /** Selected anchors as "shape:anchor" (only on unlocked shapes). */
  sel = new Set<string>();
  /**
   * Unlocked shapes. A shape's points can only be edited once you tap it,
   * so on a touch screen you can grab and move a part without bending it.
   */
  active = new Set<number>();
  /** The one part whose points can be dragged (Edit points, or double-tap its line). */
  editing: number | null = null;
  /** Touch needs bigger targets than a mouse. */
  private touch = false;
  /** Shape the pen is adding to. */
  penShape: number | null = null;
  snap = true;
  showRepeats = true;
  dirty = false;
  private view = { scale: 40, ox: 60, oy: 60 };
  private drag: Drag | null = null;
  private hover: Vec | null = null;
  private undoStack: string[] = [];
  private redoStack: string[] = [];
  private partGroup = 'Basics';

  constructor(
    private app: App,
    private onClose: () => void,
  ) {
    this.el = h(
      'div',
      { class: 'studio' },
      h('aside', { class: 'left panel' }, this.left),
      h('main', { class: 'stage' }, h('div', { class: 'canvas-wrap' }, this.canvas), this.bar),
      h('aside', { class: 'right panel' }, this.right),
    );
    this.bindCanvas();
    new ResizeObserver(() => this.resize()).observe(this.canvas.parentElement!);
  }

  // ---------------------------------------------------------------- open / save

  /** Start a new pattern, or edit a copy of an existing one (a "My designs" pattern is edited in place). */
  open(p?: Pattern, fresh = false) {
    if (!p && !fresh && this.opened) {
      // coming back to the studio: carry on with the pattern you were drawing
      this.render();
      requestAnimationFrame(() => {
        this.resize();
        this.showCanvas();
      });
      return;
    }
    this.opened = true;
    if (p) {
      this.design = patternToDesign(p);
      const mine = this.app.userPatterns.some((u) => u.id === p.id);
      this.id = mine ? p.id : null;
      this.name = mine ? p.name : `${p.name} (my version)`;
    } else {
      this.design = newDesign();
      this.id = null;
      this.name = 'My pattern';
    }
    this.sel.clear();
    this.active.clear();
    this.penShape = null;
    this.undoStack = [];
    this.redoStack = [];
    this.dirty = false;
    this.tool = p ? 'select' : 'pen';
    this.render();
    requestAnimationFrame(() => {
      this.resize();
      this.fit();
      this.showCanvas();
    });
  }
  private opened = false;

  /** On a phone the drawing sits above the lists: bring it back into view after picking something below. */
  private showCanvas() {
    const r = this.canvas.getBoundingClientRect();
    if (r.top < 0 || r.top > window.innerHeight * 0.5) this.canvas.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }

  private toPattern(): Pattern {
    return designToPattern(this.design, this.id ?? 'my-' + uid(), this.name.trim() || 'My pattern');
  }

  save(use = false) {
    if (!this.design.shapes.some((s) => s.anchors.length >= 2)) return this.app.toast('Draw something first', 'warn');
    const p = this.toPattern();
    this.id = p.id;
    this.app.saveUserPattern(p);
    this.dirty = false;
    if (use) {
      this.app.usePattern(p.id);
      this.onClose();
    } else this.app.toast(`Saved “${p.name}” to My designs`, 'ok');
    this.renderRight();
  }

  // ---------------------------------------------------------------- history

  private checkpoint() {
    this.undoStack.push(JSON.stringify(this.design));
    if (this.undoStack.length > 200) this.undoStack.shift();
    this.redoStack = [];
    this.dirty = true;
  }
  undo() {
    const s = this.undoStack.pop();
    if (!s) return;
    this.redoStack.push(JSON.stringify(this.design));
    this.design = JSON.parse(s);
    this.afterChange();
  }
  redo() {
    const s = this.redoStack.pop();
    if (!s) return;
    this.undoStack.push(JSON.stringify(this.design));
    this.design = JSON.parse(s);
    this.afterChange();
  }
  private afterChange() {
    // drop selections that no longer exist
    for (const k of [...this.sel]) {
      const [si, ai] = k.split(':').map(Number);
      if (!this.design.shapes[si]?.anchors[ai]) this.sel.delete(k);
    }
    if (this.penShape !== null && !this.design.shapes[this.penShape]) this.penShape = null;
    for (const i of [...this.active]) if (!this.design.shapes[i]) this.active.delete(i);
    if (this.editing !== null && !this.design.shapes[this.editing]) this.editing = null;
    this.render();
  }

  // ---------------------------------------------------------------- view

  private resize() {
    const r = this.canvas.parentElement!.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.max(1, r.width * dpr);
    this.canvas.height = Math.max(1, r.height * dpr);
    this.canvas.style.width = r.width + 'px';
    this.canvas.style.height = r.height + 'px';
    this.draw();
  }
  fit() {
    const r = this.canvas.parentElement!.getBoundingClientRect();
    const d = this.design;
    const span = this.showRepeats && d.kind === 'e2e' ? d.width * 1.6 : d.width;
    const s = Math.min((r.width - 120) / span, (r.height - 160) / d.height);
    this.view = { scale: Math.max(4, s), ox: (r.width - d.width * s) / 2, oy: (r.height - d.height * s) / 2 - 20 };
    this.draw();
  }
  private toScreen(p: Vec): Vec {
    return { x: p.x * this.view.scale + this.view.ox, y: p.y * this.view.scale + this.view.oy };
  }
  private toDesign(p: Vec): Vec {
    return { x: (p.x - this.view.ox) / this.view.scale, y: (p.y - this.view.oy) / this.view.scale };
  }
  private snapPt(p: Vec): Vec {
    if (!this.snap) return p;
    const g = 0.125;
    const d = this.design;
    const tol = 8 / this.view.scale;
    let { x, y } = p;
    // edges of the design box first, then the grid
    for (const ex of [0, d.width]) if (Math.abs(x - ex) < tol) x = ex;
    for (const ey of [0, d.height / 2, d.height]) if (Math.abs(y - ey) < tol) y = ey;
    if (x === p.x) x = Math.round(x / g) * g;
    if (y === p.y) y = Math.round(y / g) * g;
    return { x, y };
  }

  // ---------------------------------------------------------------- hit testing

  private get tolK() {
    return this.touch ? 2.2 : 1;
  }
  /** Is a shape unlocked for point editing? */
  private editable(si: number) {
    return this.editing === si || this.penShape === si;
  }
  /** Unlock one part's points for editing. */
  editPoints(si: number | null) {
    if (si !== null && !this.design.shapes[si]) return;
    this.sel.clear();
    this.editing = si;
    if (si !== null) this.active = new Set([si]);
    this.render();
  }
  private hitAnchor(q: Vec, any = false): [number, number] | null {
    const tol = (9 * this.tolK) / this.view.scale;
    let best: [number, number] | null = null;
    let bd = tol;
    this.design.shapes.forEach((s, si) =>
      (any || this.editable(si)) && s.anchors.forEach((a, ai) => {
        const d = dist(a.p, q);
        if (d < bd) [best, bd] = [[si, ai], d];
      }),
    );
    return best;
  }
  private hitHandle(q: Vec): { shape: number; anchor: number; which: 'hin' | 'hout' } | null {
    const tol = (8 * this.tolK) / this.view.scale;
    for (const k of this.handleOwners()) {
      const [si, ai] = k;
      const a = this.design.shapes[si].anchors[ai];
      for (const which of ['hin', 'hout'] as const) {
        const hp = a[which];
        if (hp && dist(hp, q) < tol) return { shape: si, anchor: ai, which };
      }
    }
    return null;
  }
  private hitShape(q: Vec): { shape: number; seg: number; t: number } | null {
    const tol = (7 * this.tolK) / this.view.scale;
    let best: { shape: number; seg: number; t: number; d: number } | null = null;
    this.design.shapes.forEach((s, si) => {
      const n = nearestOnShape(s, q);
      if (n && n.d < tol && (!best || n.d < best.d)) best = { shape: si, seg: n.seg, t: n.t, d: n.d };
    });
    return best;
  }
  /** Anchors whose handles are shown: selected ones and their neighbours. */
  private handleOwners(): [number, number][] {
    const out = new Map<string, [number, number]>();
    for (const k of this.sel) {
      const [si, ai] = k.split(':').map(Number);
      const s = this.design.shapes[si];
      if (!s) continue;
      for (const j of [ai - 1, ai, ai + 1]) {
        const jj = s.closed ? (j + s.anchors.length) % s.anchors.length : j;
        if (s.anchors[jj]) out.set(`${si}:${jj}`, [si, jj]);
      }
    }
    if (this.penShape !== null) {
      const s = this.design.shapes[this.penShape];
      if (s?.anchors.length) out.set(`${this.penShape}:${s.anchors.length - 1}`, [this.penShape, s.anchors.length - 1]);
    }
    return [...out.values()];
  }
  private selectedAnchors(): Anchor[] {
    return [...this.sel].map((k) => {
      const [si, ai] = k.split(':').map(Number);
      return this.design.shapes[si]?.anchors[ai];
    }).filter(Boolean) as Anchor[];
  }
  /** Selected (unlocked) shapes. */
  private selectedShapes(): number[] {
    return [...this.active].filter((i) => this.design.shapes[i]).sort((a, b) => a - b);
  }
  /** Unlock a shape (its points show; none are picked yet). */
  private selectShape(si: number, add = false) {
    if (!add) {
      this.sel.clear();
      this.active.clear();
      this.editing = null;
    }
    if (this.design.shapes[si]) this.active.add(si);
  }
  private deselect() {
    this.sel.clear();
    this.active.clear();
    this.editing = null;
  }

  /** The nearest open end of another shape within reach of point p (not of the shapes in `skip`). */
  private nearEnd(p: Vec, skip: number[]): { shape: number; p: Vec } | null {
    const tol = (14 * this.tolK) / this.view.scale;
    let best: { shape: number; p: Vec } | null = null;
    let bd = tol;
    for (const e of openEnds(this.design.shapes)) {
      if (skip.includes(e.shape)) continue;
      const d = dist(e.p, p);
      if (d < bd) [best, bd] = [{ shape: e.shape, p: e.p }, d];
    }
    return best;
  }

  /** Connect two shapes whose ends now touch, into one line. */
  private connect(link: Link) {
    const shapes = this.design.shapes;
    const joined = joinShapes(shapes[link.to], shapes[link.from]);
    const keep = shapes.filter((_, i) => i !== link.to && i !== link.from);
    keep.push(joined);
    this.design.shapes = keep;
    this.sel.clear();
    this.editing = null;
    this.active = new Set([keep.length - 1]);
    this.app.toast('Connected into one line', 'ok');
  }

  /** Cut lines where a straight cut crosses them, or at one point when tapped. */
  private slice(from: Vec, to: Vec) {
    const shapes = this.design.shapes;
    const tap = dist(from, to) * this.view.scale < 6;
    const cuts = new Map<number, { seg: number; t: number }[]>();
    if (tap) {
      const hit = this.hitShape(from);
      if (hit) cuts.set(hit.shape, [{ seg: hit.seg, t: hit.t }]);
    } else
      shapes.forEach((sh, i) => {
        const c = crossings(sh, from, to);
        if (c.length) cuts.set(i, c);
      });
    if (!cuts.size) return this.app.toast(tap ? 'Tap right on a line to cut it there, or drag across lines' : 'The cut did not cross any line', 'info');
    this.checkpoint();
    const next: Shape[] = [];
    let pieces = 0;
    shapes.forEach((sh, i) => {
      const c = cuts.get(i);
      if (!c) return next.push(sh);
      const parts = cutShape(sh, c);
      pieces += parts.length;
      next.push(...parts);
    });
    this.design.shapes = next;
    this.deselect();
    this.penShape = null;
    this.app.toast(`Cut into ${pieces} piece${pieces === 1 ? '' : 's'}. Tap a piece to move it, drop a part in the gap and drag its ends onto the cut ends to connect.`, 'ok');
  }

  // ---------------------------------------------------------------- canvas input

  private bindCanvas() {
    const c = this.canvas;
    const local = (e: MouseEvent) => {
      const r = c.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      const p = local(e);
      const k = Math.exp(-e.deltaY * 0.0015);
      const q = this.toDesign(p);
      this.view.scale = Math.max(3, Math.min(800, this.view.scale * k));
      this.view.ox = p.x - q.x * this.view.scale;
      this.view.oy = p.y - q.y * this.view.scale;
      this.draw();
    }, { passive: false });
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    c.addEventListener('pointerdown', (e) => {
      this.touch = e.pointerType === 'touch' || e.pointerType === 'pen';
      c.focus();
      c.setPointerCapture(e.pointerId);
      const p = local(e);
      const q = this.toDesign(p);
      if (e.button === 1 || e.button === 2 || this.spaceDown) {
        this.drag = { kind: 'pan', last: p };
        return;
      }
      if (this.tool === 'select') this.downSelect(q, e);
      else if (this.tool === 'pen') this.downPen(q, e);
      else if (this.tool === 'cut') this.drag = { kind: 'cut', from: q, to: q };
      else {
        this.checkpoint();
        this.drag = { kind: 'free', pts: [q] };
      }
    });
    c.addEventListener('pointermove', (e) => {
      const p = local(e);
      const q = this.toDesign(p);
      this.hover = q;
      const d = this.drag;
      if (!d) return this.draw();
      if (d.kind === 'pan') {
        this.view.ox += p.x - d.last.x;
        this.view.oy += p.y - d.last.y;
        d.last = p;
      } else if (d.kind === 'anchors') {
        let sq = this.snapPt(q);
        // one end point dragged onto another line's end: snap there and connect on release
        d.link = null;
        const end = this.singleEnd();
        if (end) {
          const near = this.nearEnd(q, [end[0]]);
          if (near) {
            sq = near.p;
            d.link = { from: end[0], to: near.shape, at: near.p };
          }
        }
        const dx = sq.x - d.last.x;
        const dy = sq.y - d.last.y;
        if (dx || dy) {
          for (const a of this.selectedAnchors()) moveAnchor(a, dx, dy);
          d.last = sq;
          d.moved = true;
        }
      } else if (d.kind === 'move') {
        // move whole parts; an open end that comes near another line's end snaps onto it
        const a0 = this.snapPt(d.start);
        const a1 = this.snapPt(q);
        let off = { x: a1.x - a0.x, y: a1.y - a0.y };
        const tol = (14 * this.tolK) / this.view.scale;
        if (!d.armed && Math.hypot(q.x - d.start.x, q.y - d.start.y) > tol * 1.5) d.armed = true; // freshly cut ends don't stick
        d.link = null;
        if (d.armed) {
          let best: { link: Link; adj: Vec; dd: number } | null = null;
          d.orig.forEach((sh, k) => {
            if (sh.closed || sh.anchors.length < 2) return;
            for (const a of [sh.anchors[0].p, sh.anchors[sh.anchors.length - 1].p]) {
              const moved = { x: a.x + off.x, y: a.y + off.y };
              const near = this.nearEnd(moved, d.idx);
              if (near) {
                const dd = dist(near.p, moved);
                if (!best || dd < best.dd) best = { link: { from: d.idx[k], to: near.shape, at: near.p }, adj: { x: near.p.x - a.x, y: near.p.y - a.y }, dd };
              }
            }
          });
          if (best) {
            off = (best as { adj: Vec }).adj;
            d.link = (best as { link: Link }).link;
          }
        }
        if (off.x || off.y) d.moved = true;
        d.idx.forEach((si, k) => (this.design.shapes[si] = mapShape(d.orig[k], (p) => ({ x: p.x + off.x, y: p.y + off.y }))));
      } else if (d.kind === 'cut') {
        d.to = q;
      } else if (d.kind === 'handle') {
        const a = this.design.shapes[d.shape].anchors[d.anchor];
        setHandle(a, d.which, q, !e.altKey);
      } else if (d.kind === 'pen') {
        // dragging while placing a point pulls out curve handles
        const a = this.design.shapes[d.shape].anchors[d.anchor];
        if (dist(a.p, q) * this.view.scale > 3) {
          a.hout = q;
          a.hin = { x: 2 * a.p.x - q.x, y: 2 * a.p.y - q.y };
          a.smooth = true;
        }
      } else if (d.kind === 'free') {
        const last = d.pts[d.pts.length - 1];
        if (dist(last, q) * this.view.scale > 2) d.pts.push(q);
      } else if (d.kind === 'box') d.to = q;
      this.draw();
    });
    c.addEventListener('pointerup', (e) => {
      const d = this.drag;
      this.drag = null;
      if (!d) return;
      if ((d.kind === 'anchors' || d.kind === 'move') && !d.moved) this.undoStack.pop();
      if ((d.kind === 'anchors' || d.kind === 'move') && d.moved && d.link) this.connect(d.link);
      if (d.kind === 'free') this.finishFreehand(d.pts);
      if (d.kind === 'cut') this.slice(d.from, d.to);
      if (d.kind === 'box') {
        const [x0, x1] = [Math.min(d.from.x, d.to.x), Math.max(d.from.x, d.to.x)];
        const [y0, y1] = [Math.min(d.from.y, d.to.y), Math.max(d.from.y, d.to.y)];
        const inBox = (p: Vec) => p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1;
        if ((x1 - x0 + y1 - y0) * this.view.scale < 4 && !e.shiftKey) {
          this.deselect();
          return this.render();
        }
        if (!e.shiftKey) this.sel.clear();
        const ed = this.editing;
        if (ed !== null) {
          // while editing a part's points, a box picks its points
          this.design.shapes[ed]?.anchors.forEach((a, ai) => inBox(a.p) && this.sel.add(`${ed}:${ai}`));
          if (!this.sel.size) this.deselect();
        }
        if (this.editing === null)
          // otherwise it picks every part it touches
          this.design.shapes.forEach((s, si) => s.anchors.some((a) => inBox(a.p)) && this.active.add(si));
      }
      this.render();
    });
    c.addEventListener('dblclick', (e) => {
      const q = this.toDesign(local(e));
      if (this.tool === 'pen') return this.finishPen();
      if (this.tool === 'cut') return;
      const a = this.hitAnchor(q);
      if (a) {
        // double-click a point: switch between smooth curve and sharp corner
        this.checkpoint();
        const s = this.design.shapes[a[0]];
        const an = s.anchors[a[1]];
        if (an.smooth || an.hin || an.hout) makeCorner(an);
        else autoSmooth(s, a[1], 1 / 4);
        return this.render();
      }
      const hit = this.hitShape(q);
      if (hit && !this.editable(hit.shape)) {
        // double-tap a part: unlock its points
        return this.editPoints(hit.shape);
      }
      if (hit) {
        // double-click a line: add a point there
        this.checkpoint();
        splitSegment(this.design.shapes[hit.shape], hit.seg, hit.t);
        this.sel.clear();
        this.sel.add(`${hit.shape}:${hit.seg + 1}`);
        this.render();
      }
    });
    c.addEventListener('keydown', (e) => this.key(e));
    c.addEventListener('keyup', (e) => {
      if (e.key === ' ') this.spaceDown = false;
    });
  }
  private spaceDown = false;

  /** The selected point, when it is the only one and is an open end ([shape, anchor]). */
  private singleEnd(): [number, number] | null {
    if (this.sel.size !== 1) return null;
    const [si, ai] = [...this.sel][0].split(':').map(Number);
    const sh = this.design.shapes[si];
    if (!sh || sh.closed || (ai !== 0 && ai !== sh.anchors.length - 1)) return null;
    return [si, ai];
  }

  private downSelect(q: Vec, e: PointerEvent) {
    // 1. handles and points of unlocked parts
    const hh = this.hitHandle(q);
    if (hh) {
      this.checkpoint();
      this.drag = { kind: 'handle', ...hh };
      return;
    }
    const a = this.hitAnchor(q);
    if (a) {
      const k = `${a[0]}:${a[1]}`;
      if (e.shiftKey) {
        if (this.sel.has(k)) this.sel.delete(k);
        else this.sel.add(k);
      } else if (!this.sel.has(k)) {
        this.sel.clear();
        this.sel.add(k);
      }
      this.checkpoint();
      this.drag = { kind: 'anchors', last: this.snapPt(q), moved: false };
      this.render();
      return;
    }
    // 2. a line: unlock that part and drag the whole part (never bends it)
    const sh = this.hitShape(q);
    if (sh) {
      if (!this.active.has(sh.shape)) this.selectShape(sh.shape, e.shiftKey);
      this.sel.clear();
      const idx = this.selectedShapes();
      this.checkpoint();
      this.drag = { kind: 'move', start: q, orig: idx.map((i) => cloneDesign({ ...this.design, shapes: [this.design.shapes[i]] }).shapes[0]), idx, moved: false, armed: false };
      this.render();
      return;
    }
    // 3. empty space: box-select (points of the part being edited, otherwise parts); a plain tap locks everything again
    if (!e.shiftKey) {
      this.sel.clear();
      if (this.editing === null) this.active.clear();
    }
    this.drag = { kind: 'box', from: q, to: q };
    this.render();
  }

  private downPen(q0: Vec, e: PointerEvent) {
    const q = this.snapPt(q0);
    const shapes = this.design.shapes;
    this.checkpoint();
    if (this.penShape !== null) {
      const s = shapes[this.penShape];
      // click the first point again to close the shape
      if (s.anchors.length >= 3 && dist(s.anchors[0].p, q0) * this.view.scale < 10) {
        s.closed = true;
        this.finishPen();
        return;
      }
      s.anchors.push({ p: q, smooth: false });
      this.drag = { kind: 'pen', shape: this.penShape, anchor: s.anchors.length - 1 };
    } else {
      // starting on the end of an open line continues that line
      const a = this.hitAnchor(q0, true);
      if (a && !shapes[a[0]].closed && (a[1] === 0 || a[1] === shapes[a[0]].anchors.length - 1)) {
        if (a[1] === 0) shapes[a[0]] = reverseShape(shapes[a[0]]);
        this.penShape = a[0];
        this.sel.clear();
        this.render();
        this.undoStack.pop();
        return;
      }
      shapes.push({ anchors: [{ p: q, smooth: false }], closed: false });
      this.penShape = shapes.length - 1;
      this.drag = { kind: 'pen', shape: this.penShape, anchor: 0 };
    }
    this.sel.clear();
    void e;
    this.render();
  }

  finishPen() {
    if (this.penShape !== null) {
      const s = this.design.shapes[this.penShape];
      if (s && s.anchors.length < 2) this.design.shapes.splice(this.penShape, 1);
      else if (s) this.selectShape(this.penShape);
    }
    this.penShape = null;
    this.render();
  }

  private finishFreehand(pts: Vec[]) {
    if (pts.length < 3) {
      this.undoStack.pop();
      return;
    }
    const size = Math.max(this.design.width, this.design.height);
    const closed = dist(pts[0], pts[pts.length - 1]) < size * 0.02;
    let shape = fitLine(pts, size * 0.006, closed);
    // drawing from the end of an open line continues it
    const ends = this.design.shapes.map((s, i) => ({ s, i })).filter(({ s }) => !s.closed && s.anchors.length >= 2);
    const tol = 12 / this.view.scale;
    const touch = ends.find(({ s }) => dist(s.anchors[s.anchors.length - 1].p, pts[0]) < tol || dist(s.anchors[0].p, pts[0]) < tol);
    if (touch && !closed) {
      shape = joinShapes(touch.s, shape);
      this.design.shapes[touch.i] = shape;
      this.selectShape(touch.i);
    } else {
      this.design.shapes.push(shape);
      this.selectShape(this.design.shapes.length - 1);
    }
  }

  // ---------------------------------------------------------------- commands

  insertPart(id: string) {
    const part = PARTS.find((p) => p.id === id);
    if (!part) return;
    this.checkpoint();
    const d = this.design;
    const size = Math.min(d.width, d.height) * 0.6;
    const c = { x: d.width / 2, y: d.height / 2 };
    const shapes = part.make().map((s) => mapShape(s, (p) => ({ x: c.x + (p.x - 0.5) * size, y: c.y + (p.y - 0.5) * size })));
    const start = d.shapes.length;
    d.shapes.push(...shapes);
    this.deselect();
    for (let i = start; i < d.shapes.length; i++) this.selectShape(i, true);
    this.tool = 'select';
    this.render();
    this.showCanvas();
  }

  /** Transform the selected shapes (or everything when nothing is selected) about their centre. */
  private transformSel(f: (p: Vec, c: Vec) => Vec) {
    const idx = this.selectedShapes();
    const targets = idx.length ? idx : this.design.shapes.map((_, i) => i);
    if (!targets.length) return;
    this.checkpoint();
    const b = shapeBounds(targets.map((i) => this.design.shapes[i]));
    const c = { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
    for (const i of targets) this.design.shapes[i] = mapShape(this.design.shapes[i], (p) => f(p, c));
    this.render();
  }
  flipH = () => this.transformSel((p, c) => ({ x: 2 * c.x - p.x, y: p.y }));
  flipV = () => this.transformSel((p, c) => ({ x: p.x, y: 2 * c.y - p.y }));
  rotate90 = () => this.transformSel((p, c) => ({ x: c.x - (p.y - c.y), y: c.y + (p.x - c.x) }));
  scaleBy = (k: number) => this.transformSel((p, c) => ({ x: c.x + (p.x - c.x) * k, y: c.y + (p.y - c.y) * k }));

  deleteSelection() {
    if (!this.sel.size && this.active.size) {
      this.checkpoint();
      this.design.shapes = this.design.shapes.filter((_, i) => !this.active.has(i));
      this.deselect();
      this.penShape = null;
      return this.render();
    }
    if (!this.sel.size) return;
    this.checkpoint();
    const byShape = new Map<number, Set<number>>();
    for (const k of this.sel) {
      const [si, ai] = k.split(':').map(Number);
      if (!byShape.has(si)) byShape.set(si, new Set());
      byShape.get(si)!.add(ai);
    }
    const next: Shape[] = [];
    this.design.shapes.forEach((s, si) => {
      const del = byShape.get(si);
      if (!del) return next.push(s);
      const keep = s.anchors.filter((_, ai) => !del.has(ai));
      if (keep.length >= 2) next.push({ anchors: keep, closed: s.closed && keep.length >= 3 });
    });
    this.design.shapes = next;
    this.deselect();
    this.penShape = null;
    this.render();
  }

  duplicate() {
    const idx = this.selectedShapes();
    if (!idx.length) return;
    this.checkpoint();
    const start = this.design.shapes.length;
    for (const i of idx) this.design.shapes.push(mapShape(this.design.shapes[i], (p) => ({ x: p.x + 0.5, y: p.y + 0.5 })));
    this.deselect();
    for (let i = start; i < this.design.shapes.length; i++) this.selectShape(i, true);
    this.render();
  }

  joinSelected() {
    const idx = this.selectedShapes();
    this.checkpoint();
    if (idx.length < 2) {
      // join everything into one continuous line, starting from the left edge
      this.design.shapes = joinAll(this.design.shapes, { x: 0, y: this.design.height / 2 });
      this.selectShape(0);
    } else {
      const [a, ...rest] = idx;
      let s = this.design.shapes[a];
      for (const i of rest) s = joinShapes(s, this.design.shapes[i]);
      this.design.shapes = this.design.shapes.filter((_, i) => !idx.includes(i));
      this.design.shapes.push(s);
      this.selectShape(this.design.shapes.length - 1);
    }
    this.render();
  }

  setSmooth(smooth: boolean) {
    const keys = this.sel.size ? [...this.sel] : this.selectedShapes().flatMap((si) => this.design.shapes[si].anchors.map((_, ai) => `${si}:${ai}`));
    if (!keys.length) return;
    this.checkpoint();
    for (const k of keys) {
      const [si, ai] = k.split(':').map(Number);
      const s = this.design.shapes[si];
      if (smooth) autoSmooth(s, ai, 1 / 4);
      else makeCorner(s.anchors[ai]);
    }
    this.render();
  }

  reverse() {
    const idx = this.selectedShapes();
    if (!idx.length) return;
    this.checkpoint();
    for (const i of idx) this.design.shapes[i] = reverseShape(this.design.shapes[i]);
    this.render();
  }

  /** Resize the design box, scaling the drawing with it. */
  resizeBox(w: number, hgt: number) {
    const d = this.design;
    if (w <= 0 || hgt <= 0) return;
    this.checkpoint();
    const kx = w / d.width;
    const ky = hgt / d.height;
    d.shapes = d.shapes.map((s) => mapShape(s, (p) => ({ x: p.x * kx, y: p.y * ky })));
    d.width = w;
    d.height = hgt;
    this.render();
    this.fit();
  }

  private key(e: KeyboardEvent) {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      return e.shiftKey ? this.redo() : this.undo();
    }
    if (mod && e.key.toLowerCase() === 'y') return (e.preventDefault(), this.redo());
    if (mod && e.key.toLowerCase() === 'd') return (e.preventDefault(), this.duplicate());
    if (mod && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      this.design.shapes.forEach((_, i) => this.selectShape(i, true));
      return this.render();
    }
    if (mod) return;
    switch (e.key) {
      case 'Delete':
      case 'Backspace':
        e.preventDefault();
        return this.deleteSelection();
      case 'Enter':
      case 'Escape':
        if (this.penShape !== null) return this.finishPen();
        if (this.editing !== null) return this.editPoints(null);
        this.deselect();
        return this.render();
      case 'v':
      case 'V':
        return this.setTool('select');
      case 'p':
      case 'P':
        return this.setTool('pen');
      case 'f':
      case 'F':
        return this.setTool('free');
      case 'k':
      case 'K':
      case 'c':
      case 'C':
        return this.setTool('cut');
      case ' ':
        e.preventDefault();
        this.spaceDown = true;
        return;
    }
    const arrows: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    const a = arrows[e.key];
    if (a && (this.sel.size || this.active.size)) {
      e.preventDefault();
      const k = e.shiftKey ? 0.5 : 0.0625;
      this.checkpoint();
      const anchors = this.sel.size ? this.selectedAnchors() : this.selectedShapes().flatMap((si) => this.design.shapes[si].anchors);
      for (const an of anchors) moveAnchor(an, a[0] * k, a[1] * k);
      this.render();
    }
  }

  setTool(t: StudioTool) {
    if (this.penShape !== null && t !== 'pen') this.finishPen();
    this.tool = t;
    this.render();
  }

  // ---------------------------------------------------------------- drawing

  draw() {
    const c = this.ctx;
    const dpr = window.devicePixelRatio || 1;
    const W = this.canvas.width / dpr;
    const H = this.canvas.height / dpr;
    const v = this.view;
    const d = this.design;
    const css = (n: string) => getComputedStyle(document.documentElement).getPropertyValue(n).trim() || '#888';
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.fillStyle = css('--canvas-bg');
    c.fillRect(0, 0, W, H);
    c.setTransform(dpr * v.scale, 0, 0, dpr * v.scale, dpr * v.ox, dpr * v.oy);
    const px = 1 / v.scale;

    // fabric box (and neighbouring repeats for edge-to-edge)
    const reps = this.showRepeats && d.kind === 'e2e' ? [-1, 1] : [];
    c.fillStyle = '#f4efe6';
    c.fillRect(reps.length ? -d.width : 0, 0, d.width * (reps.length ? 3 : 1), d.height);
    // grid
    c.beginPath();
    const step = v.scale > 60 ? 0.25 : v.scale > 25 ? 0.5 : 1;
    for (let x = 0; x <= d.width + 1e-9; x += step) (c.moveTo(x, 0), c.lineTo(x, d.height));
    for (let y = 0; y <= d.height + 1e-9; y += step) (c.moveTo(0, y), c.lineTo(d.width, y));
    c.strokeStyle = 'rgba(60,40,20,0.08)';
    c.lineWidth = px;
    c.stroke();
    c.strokeStyle = 'rgba(124,92,255,0.7)';
    c.lineWidth = 1.5 * px;
    c.setLineDash([6 * px, 4 * px]);
    c.strokeRect(0, 0, d.width, d.height);
    c.setLineDash([]);
    if (d.kind === 'e2e') {
      // centre line: where repeats usually join
      c.beginPath();
      c.moveTo(-0.3, d.height / 2);
      c.lineTo(0.3, d.height / 2);
      c.moveTo(d.width - 0.3, d.height / 2);
      c.lineTo(d.width + 0.3, d.height / 2);
      c.strokeStyle = 'rgba(124,92,255,0.5)';
      c.stroke();
    }

    const lines = d.shapes.map((s) => flattenShape(s));
    const strokeLines = (ls: Vec[][], col: string, w: number, dx = 0) => {
      c.beginPath();
      for (const l of ls) {
        if (l.length < 2) continue;
        c.moveTo(l[0].x + dx, l[0].y);
        for (const p of l.slice(1)) c.lineTo(p.x + dx, p.y);
      }
      c.strokeStyle = col;
      c.lineWidth = w * px;
      c.lineJoin = 'round';
      c.lineCap = 'round';
      c.stroke();
    };
    for (const r of reps) strokeLines(lines, 'rgba(60,50,40,0.25)', 1.4, r * d.width);
    const selShapes = new Set(this.selectedShapes());
    strokeLines(lines.filter((_, i) => selShapes.has(i)), 'rgba(124,92,255,0.25)', 7);
    strokeLines(lines, '#2b2b33', 1.8);

    // start / end markers
    for (const s of d.shapes) {
      if (s.anchors.length < 2 || s.closed) continue;
      this.dot(s.anchors[0].p, 5, '#21c37b');
      this.dot(s.anchors[s.anchors.length - 1].p, 5, '#e5484d');
    }

    // anchors and handles
    for (const [si, ai] of this.handleOwners()) {
      const a = d.shapes[si].anchors[ai];
      for (const hp of [a.hin, a.hout]) {
        if (!hp) continue;
        c.beginPath();
        c.moveTo(a.p.x, a.p.y);
        c.lineTo(hp.x, hp.y);
        c.strokeStyle = 'rgba(124,92,255,0.8)';
        c.lineWidth = px;
        c.stroke();
        this.dot(hp, 3.5, '#fff', '#7c5cff');
      }
    }
    d.shapes.forEach((s, si) =>
      s.anchors.forEach((a, ai) => {
        const on = this.sel.has(`${si}:${ai}`);
        if (!this.editable(si) || (this.tool === 'free' && !on)) return;
        const r = (on ? 5 : 3.5) * px;
        c.beginPath();
        if (a.smooth) c.arc(a.p.x, a.p.y, r, 0, Math.PI * 2);
        else c.rect(a.p.x - r, a.p.y - r, 2 * r, 2 * r);
        c.fillStyle = on ? '#7c5cff' : '#fff';
        c.fill();
        c.strokeStyle = '#7c5cff';
        c.lineWidth = 1.5 * px;
        c.stroke();
      }),
    );

    // live previews
    const dr = this.drag;
    if (dr?.kind === 'free' && dr.pts.length > 1) strokeLines([dr.pts], '#ff6b8b', 2);
    if (dr?.kind === 'cut' && dist(dr.from, dr.to) > 0) {
      c.setLineDash([6 * px, 4 * px]);
      strokeLines([[dr.from, dr.to]], '#e5484d', 2);
      c.setLineDash([]);
      for (const sh of d.shapes) for (const x of crossings(sh, dr.from, dr.to)) {
        const seg = segmentsOf(sh)[x.seg];
        this.dot(cubicAt(seg, x.t), 5, '#e5484d', '#fff');
      }
    }
    // about to connect: ring the meeting point
    if ((dr?.kind === 'move' || dr?.kind === 'anchors') && dr.link) {
      c.beginPath();
      c.arc(dr.link.at.x, dr.link.at.y, 11 * px * this.tolK, 0, Math.PI * 2);
      c.strokeStyle = '#21c37b';
      c.lineWidth = 2.5 * px;
      c.stroke();
    }
    if (dr?.kind === 'box') {
      c.strokeStyle = 'rgba(124,92,255,0.8)';
      c.lineWidth = px;
      c.setLineDash([4 * px, 3 * px]);
      c.strokeRect(dr.from.x, dr.from.y, dr.to.x - dr.from.x, dr.to.y - dr.from.y);
      c.setLineDash([]);
    }
    if (this.tool === 'pen' && this.penShape !== null && this.hover && !dr) {
      const s = d.shapes[this.penShape];
      const last = s?.anchors[s.anchors.length - 1];
      if (last) {
        const q = this.snapPt(this.hover);
        c.beginPath();
        c.moveTo(last.p.x, last.p.y);
        const h1 = last.hout ?? last.p;
        c.bezierCurveTo(h1.x, h1.y, q.x, q.y, q.x, q.y);
        c.strokeStyle = 'rgba(124,92,255,0.6)';
        c.lineWidth = 1.2 * px;
        c.setLineDash([4 * px, 3 * px]);
        c.stroke();
        c.setLineDash([]);
      }
    }

    // size labels
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.fillStyle = css('--muted');
    c.font = '12px system-ui, sans-serif';
    const tl = this.toScreen({ x: 0, y: 0 });
    c.fillText(`${fmt(d.width)}″ × ${fmt(d.height)}″ ${d.kind === 'e2e' ? 'repeat' : 'block'}`, tl.x, tl.y - 8);
  }

  private dot(p: Vec, r: number, fill: string, stroke?: string) {
    const c = this.ctx;
    const px = 1 / this.view.scale;
    c.beginPath();
    c.arc(p.x, p.y, r * px, 0, Math.PI * 2);
    c.fillStyle = fill;
    c.fill();
    if (stroke) {
      c.strokeStyle = stroke;
      c.lineWidth = 1.5 * px;
      c.stroke();
    }
  }

  // ---------------------------------------------------------------- panels

  render() {
    this.renderLeft();
    this.renderRight();
    this.renderBar();
    this.draw();
  }

  private renderBar() {
    const t = (id: StudioTool, ic: string, title: string) =>
      h('button', { class: 'tool' + (this.tool === id ? ' on' : ''), title, onclick: () => this.setTool(id) }, icon(ic, 18));
    clear(
      this.bar,
      t('select', 'select', 'Select (V) — tap a part to unlock it, drag its line to move it, drag its points or handles to reshape it'),
      t('pen', 'bezier', 'Pen (P) — click for a corner, click and drag for a curve, click the first point to close, Enter to finish'),
      t('free', 'scribble', 'Freehand (F) — draw; it is smoothed into editable points'),
      t('cut', 'scissors', 'Slice (K) — tap a line to cut it there, or drag across lines to cut them all where they cross'),
      h('span', { class: 'sep' }),
      h('button', { class: 'tool', title: 'Undo (Ctrl+Z)', onclick: () => this.undo() }, icon('undo', 18)),
      h('button', { class: 'tool', title: 'Redo (Ctrl+Shift+Z)', onclick: () => this.redo() }, icon('redo', 18)),
      h('button', { class: 'tool', title: 'Fit', onclick: () => this.fit() }, icon('fit', 18)),
    );
  }

  private renderLeft() {
    const groups = [...new Set(PARTS.map((p) => p.group))];
    const partPattern = (id: string): Pattern => {
      const part = PARTS.find((p) => p.id === id)!;
      return { id, name: part.name, category: '', use: 'any', aspect: 1, paths: part.make().map((s) => flattenShape(s, 60)) };
    };
    clear(
      this.left,
      h(
        'section',
        { class: 'sect' },
        h('h3', null, 'Parts'),
        h('div', { class: 'seg wrap' }, groups.map((g) => h('button', { class: g === this.partGroup ? 'on' : '', onclick: () => ((this.partGroup = g), this.renderLeft()) }, g))),
        h(
          'div',
          { class: 'part-grid' },
          PARTS.filter((p) => p.group === this.partGroup).map((p) =>
            h('button', { class: 'part', title: `Insert ${p.name}`, onclick: () => this.insertPart(p.id) }, h('span', { class: 'thumb', html: patternThumb(partPattern(p.id), 1) }), h('span', null, p.name)),
          ),
        ),
      ),
      h(
        'section',
        { class: 'sect' },
        h('h3', null, 'Start from a pattern'),
        h(
          'div',
          { class: 'part-grid' },
          this.app.allPatterns.map((p) =>
            h('button', { class: 'part', title: `Edit a copy of ${p.name}`, onclick: () => this.open(p) }, h('span', { class: 'thumb', html: patternThumb(p, 1) }), h('span', null, p.name)),
          ),
        ),
      ),
    );
  }

  private renderRight() {
    const d = this.design;
    const issues = d.kind === 'e2e' ? checkE2E(d) : [];
    const selN = this.selectedShapes().length;
    const btn = (label: string, fn: () => void, ic?: string, extra: { disabled?: boolean; kind?: string; title?: string } = {}) =>
      h('button', { class: 'btn ' + (extra.kind ?? ''), onclick: fn, disabled: extra.disabled, title: extra.title }, ic ? icon(ic, 16) : null, label ? h('span', null, label) : null);
    clear(
      this.right,
      h(
        'div',
        { class: 'insp-head' },
        h('h2', null, 'Pattern Studio'),
        btn('New', () => this.open(undefined, true), 'plus', { title: 'Start a new, empty pattern' }),
        btn('', () => this.onClose(), 'close', { kind: 'ghost', title: 'Back to the quilt' }),
      ),
      h(
        'section',
        { class: 'sect' },
        textField('Name', this.name, (v) => (this.name = v)),
        selectField<'e2e' | 'block'>('Kind', d.kind, [
          ['e2e', 'Edge-to-edge repeat'],
          ['block', 'Block / motif'],
        ], (v) => {
          this.checkpoint();
          d.kind = v;
          this.render();
          this.fit();
        }),
        numField('Width', d.width, (v) => this.resizeBox(v, d.height), { step: 0.25, unit: 'in', commit: true }),
        numField('Height', d.height, (v) => this.resizeBox(d.width, v), { step: 0.25, unit: 'in', commit: true }),
        checkField('Snap to grid and edges', this.snap, (v) => (this.snap = v)),
        d.kind === 'e2e' ? checkField('Show the repeats on each side', this.showRepeats, (v) => ((this.showRepeats = v), this.fit())) : null,
      ),
      d.kind === 'e2e'
        ? h(
            'section',
            { class: 'sect' },
            h('h3', null, 'Repeat check'),
            issues.length ? issues.map((t) => h('p', { class: 'warn small' }, t)) : h('p', { class: 'ok small' }, '✓ One continuous line from the left edge to the right edge: repeats chain together.'),
            h(
              'div',
              { class: 'btn-row wrap' },
              btn('Join all lines', () => this.joinSelected(), 'join', { disabled: d.shapes.length < 2, title: 'Connect every line into one, nearest ends first' }),
              btn('Ends to edges', () => {
                this.checkpoint();
                snapEnds(d);
                this.render();
              }, 'flag', { disabled: !d.shapes.length, title: 'Move the start to the left edge and the end to the right edge, at the same height' }),
            ),
          )
        : null,
      h(
        'section',
        { class: 'sect' },
        h(
          'h3',
          null,
          this.sel.size
            ? `${this.sel.size} point${this.sel.size === 1 ? '' : 's'} picked`
            : this.editing !== null
              ? 'Editing points'
            : selN
              ? `${selN} part${selN === 1 ? '' : 's'} selected`
              : 'Whole design',
        ),
        h(
          'div',
          { class: 'btn-row wrap' },
          btn('Curve', () => this.setSmooth(true), undefined, { disabled: !this.sel.size && !selN, title: 'Make the selected points (or the whole part) smooth curves' }),
          btn('Corner', () => this.setSmooth(false), undefined, { disabled: !this.sel.size && !selN, title: 'Make the selected points (or the whole part) sharp corners' }),
          btn('Delete', () => this.deleteSelection(), 'trash', { disabled: !this.sel.size && !selN, title: this.sel.size ? 'Delete the picked points' : 'Delete the selected parts' }),
        ),
        h(
          'div',
          { class: 'btn-row wrap' },
          btn('', this.flipH, 'flipH', { title: 'Mirror left-right' }),
          btn('', this.flipV, 'flipV', { title: 'Mirror top-bottom' }),
          btn('', this.rotate90, 'rotate', { title: 'Turn 90°' }),
          btn('−', () => this.scaleBy(1 / 1.1), undefined, { title: 'Smaller' }),
          btn('+', () => this.scaleBy(1.1), undefined, { title: 'Bigger' }),
          btn('', () => this.duplicate(), 'copy', { disabled: !selN, title: 'Duplicate (Ctrl+D)' }),
          btn('', () => this.reverse(), 'left', { disabled: !selN, title: 'Reverse sewing direction' }),
          selN >= 2 ? btn('Join', () => this.joinSelected(), 'join', { title: 'Join the selected lines into one' }) : null,
        ),
        selN === 1 || this.editing !== null
          ? h(
              'div',
              { class: 'btn-row' },
              this.editing === null
                ? btn('Edit points', () => this.editPoints(this.selectedShapes()[0]), 'bezier', { kind: 'primary', title: 'Unlock this part’s points to reshape it (or double-tap its line)' })
                : btn('Done editing points', () => this.editPoints(null), 'check', { kind: 'on', title: 'Lock the points again (Esc)' }),
            )
          : null,
        h(
          'p',
          { class: 'muted small' },
          'Drag a part to move it. Drop an end on another end to connect. Edit points to reshape.',
        ),
      ),
      h(
        'div',
        { class: 'btn-row wrap studio-save' },
        btn('Save to My designs', () => this.save(false), 'save', { kind: 'primary' }),
        btn('Save & use in quilt', () => this.save(true), 'check'),
      ),
    );
  }
}

function moveAnchor(a: Anchor, dx: number, dy: number) {
  a.p = { x: a.p.x + dx, y: a.p.y + dy };
  if (a.hin) a.hin = { x: a.hin.x + dx, y: a.hin.y + dy };
  if (a.hout) a.hout = { x: a.hout.x + dx, y: a.hout.y + dy };
}

/** Move a handle; on a smooth point the other handle turns to stay in line (Alt breaks the link). */
function setHandle(a: Anchor, which: 'hin' | 'hout', q: Vec, keepSmooth: boolean) {
  a[which] = q;
  const other = which === 'hin' ? 'hout' : 'hin';
  if (!keepSmooth) {
    a.smooth = false;
    return;
  }
  const o = a[other];
  if (a.smooth && o) {
    const len = dist(a.p, o);
    const v = { x: a.p.x - q.x, y: a.p.y - q.y };
    const l = Math.hypot(v.x, v.y) || 1;
    a[other] = { x: a.p.x + (v.x / l) * len, y: a.p.y + (v.y / l) * len };
  }
}

const segmentsOf = (s: Shape) => segmentsFn(s);
const cubicAt = (seg: [Vec, Vec, Vec, Vec], t: number) => cubicFn(seg[0], seg[1], seg[2], seg[3], t);

export { cloneDesign };
