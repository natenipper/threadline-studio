import './styles.css';
import { App, POINT_TOOLS, Tool } from './app';
import { Vec } from './core/geometry';
import { buildJob, formatDuration } from './core/planner';
import { newProject, Project } from './core/project';
import { gcodeFile } from './machine/gcode';
import { SimulatorDriver } from './machine/simulator';
import { clear, download, fmt, h, icon, pickFile, showModal } from './ui/dom';
import { QUILT_PRESETS, getJogSize, numField, renderInspector, renderLayers, renderLibrary, renderMachine, renderSew, textField, updateSewLive } from './ui/panels';
import { Renderer } from './ui/renderer';
import { Studio } from './ui/studio';

const app = new App();
document.documentElement.dataset.theme = app.settings.theme;

type LeftTab = 'layers' | 'library' | 'machine';
let leftTab: LeftTab = 'layers';

// ------------------------------------------------------------------ shell

const canvas = h('canvas', { tabindex: '0' }) as HTMLCanvasElement;
const leftBody = h('div', { class: 'panel-body' });
const rightBody = h('div', { class: 'panel-body' });
const toolbar = h('div', { class: 'toolbar' });
const hint = h('div', { class: 'hint' });
const status = h('footer', { class: 'statusbar' });
const toasts = h('div', { class: 'toasts' });
const topbar = h('header', { class: 'topbar' });
const tabs = h('nav', { class: 'tabs' });

const root = h(
  'div',
  { class: 'shell' },
  topbar,
  h('aside', { class: 'left panel' }, tabs, leftBody),
  h('main', { class: 'stage' }, h('div', { class: 'canvas-wrap' }, canvas), toolbar, hint),
  h('aside', { class: 'right panel' }, rightBody),
  status,
);
document.getElementById('app')!.replaceWith(root);

// Pattern Studio: a third mode for drawing your own patterns
let studioOpen = false;
const studio = new Studio(app, () => setStudio(false));
if (import.meta.env.DEV) (window as unknown as { __studio: Studio }).__studio = studio; // for tests
studio.el.classList.add('studio-view');
root.insertBefore(studio.el, status);
function setStudio(on: boolean, p?: import('./core/patterns').Pattern) {
  studioOpen = on;
  root.classList.toggle('studio-open', on);
  if (on) studio.open(p);
  renderAll();
  if (!on)
    requestAnimationFrame(() => {
      renderer.resize();
      fit();
    });
}
app.on('studio', ({ pattern }) => setStudio(true, pattern));
app.on('blocked', (problems) =>
  showModal({
    title: 'Not safe to start sewing yet',
    tone: 'stop',
    body: [
      h('ul', null, problems.map((p) => h('li', null, p.text))),
      h('p', { class: 'muted small' }, 'Sewing only starts once the pattern is tied to the real quilt, so the needle never runs where you do not expect it.'),
    ],
    actions: [
      ...problems.filter((p) => p.fix).slice(0, 1).map((p) => ({ label: p.fix!.label, kind: 'primary', run: p.fix!.run })),
      { label: 'OK' },
    ],
  }),
);
document.body.appendChild(toasts);

const renderer = new Renderer(canvas, app);
requestAnimationFrame(() => app.fitView(renderer.size.w, renderer.size.h));

// ------------------------------------------------------------------ top bar

function renderTopbar() {
  const st = app.machine;
  clear(
    topbar,
    h('div', { class: 'brand' }, h('span', { class: 'logo' }, icon('needle', 18)), h('span', null, 'Threadline', h('em', null, ' Studio'))),
    app.project.name && app.project.name !== 'Untitled quilt' ? h('div', { class: 'proj-name' }, app.project.name) : null,
    h(
      'div',
      { class: 'mode-switch' },
      h('button', { class: app.mode === 'design' && !studioOpen ? 'on' : '', onclick: () => setMode('design') }, icon('pen', 16), 'Design'),
      h('button', { class: app.mode === 'sew' && !studioOpen ? 'on' : '', onclick: () => setMode('sew') }, icon('play', 16), 'Sew'),
      h('button', { class: studioOpen ? 'on' : '', onclick: () => !studioOpen && setStudio(true), title: 'Draw your own patterns' }, icon('bezier', 16), 'Pattern Studio'),
    ),
    h('div', { class: 'spacer' }),
    h(
      'div',
      { class: 'tb-group' },
      tbBtn('undo', 'Undo (Ctrl+Z)', () => app.undo(), !app.canUndo),
      tbBtn('redo', 'Redo (Ctrl+Shift+Z)', () => app.redo(), !app.canRedo),
    ),
    h(
      'div',
      { class: 'tb-group' },
      tbBtn('plus', 'New quilt', newQuilt),
      tbBtn('open', 'Open project', openProject),
      tbBtn('save', 'Save project (Ctrl+S)', saveProject),
      tbBtn('download', 'Export…', exportMenu),
    ),
    tbBtn(app.settings.theme === 'dark' ? 'sun' : 'moon', 'Light / dark', () => {
      app.saveSettings({ theme: app.settings.theme === 'dark' ? 'light' : 'dark' });
      document.documentElement.dataset.theme = app.settings.theme;
      renderTopbar();
    }),
    h(
      'button',
      {
        class: 'pill ' + st.state,
        title: app.connected ? 'Click to disconnect' : 'Click to connect',
        onclick: () => void (app.connected ? app.disconnect() : app.connect()),
      },
      h('span', { class: 'led' }),
      app.connected ? stateName(st.state) : 'Offline',
    ),
  );
}

const stateName = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function tbBtn(ic: string, title: string, fn: () => void, disabled = false) {
  return h('button', { class: 'tb-btn', title, onclick: fn, disabled }, icon(ic, 18));
}

function setMode(m: 'design' | 'sew') {
  if (studioOpen) {
    studioOpen = false;
    root.classList.remove('studio-open');
  }
  app.setMode(m);
  root.classList.toggle('sewing', m === 'sew');
  renderAll();
  requestAnimationFrame(() => {
    renderer.resize();
    fit();
  });
}

// ------------------------------------------------------------------ panels

function renderTabs() {
  const t = (id: LeftTab, ic: string, label: string) =>
    h('button', { class: leftTab === id ? 'on' : '', onclick: () => ((leftTab = id), renderTabs(), renderLeft()) }, icon(ic, 16), label);
  clear(tabs, t('layers', 'layers', 'Layout'), t('library', 'grid', 'Library'), t('machine', 'cog', 'Machine'));
}

function renderLeft() {
  if (leftTab === 'layers') renderLayers(app, leftBody);
  else if (leftTab === 'library') renderLibrary(app, leftBody);
  else renderMachine(app, leftBody);
}

function renderRight() {
  if (app.mode === 'sew') renderSew(app, rightBody);
  else renderInspector(app, rightBody);
}

const TOOLS: [Tool, string, string, string][] = [
  ['select', 'select', 'Select & move (V)', 'Click a line to select it, drag to move. Drag empty space to pan.'],
  ['pan', 'hand', 'Pan (H or hold Space)', 'Drag to pan. Scroll to zoom.'],
  ['draw', 'pen', 'Draw freehand (P)', 'Draw a stitch line with the mouse, pen or finger.'],
  ['ditch', 'ditch', 'Stitch in the ditch (D)', 'Click points along a seam (or Needle point). Double-click or Enter to finish.'],
  ['boundary', 'boundary', 'Sewing boundary (B)', 'Click the corners of the area to quilt. Double-click or Enter to finish.'],
  ['area', 'target', 'Custom area (A)', 'Click around the area (or put the needle on each point and press the handle button). Other designs will stop at its edge. Double-click or Enter to finish.'],
];

function renderToolbar() {
  clear(
    toolbar,
    TOOLS.filter(([t]) => app.mode === 'design' || t !== 'draw').map(([t, ic, title]) =>
      h('button', { class: 'tool' + (app.tool === t ? ' on' : ''), title, onclick: () => app.setTool(t) }, icon(ic, 18)),
    ),
    h('span', { class: 'sep' }),
    h('button', { class: 'tool', title: 'Zoom out', onclick: () => zoomBy(1 / 1.25) }, '−'),
    h('span', { class: 'zoom mono' }, `${Math.round((app.view.scale / 8) * 100)}%`),
    h('button', { class: 'tool', title: 'Zoom in', onclick: () => zoomBy(1.25) }, '+'),
    h('button', { class: 'tool', title: 'Fit quilt (F)', onclick: fit }, icon('fit', 18)),
  );
  const extra: Partial<Record<Tool, string>> = {
    sewFrom: 'Click on the current pass where sewing should start.',
    alignPick: 'Click a reference spot you can find on the fabric (snaps to stitch lines).',
    rowCorners: app.connected
      ? 'Put the needle on a corner of the row and press the handle button (or M). Four corners, any order. Esc cancels.'
      : 'Click the four corners of the row. Esc cancels.',
  };
  const t = TOOLS.find(([id]) => id === app.tool);
  const text = extra[app.tool] ?? (app.tool !== 'select' ? t?.[3] : '');
  hint.textContent = text ?? '';
  hint.classList.toggle('show', !!text);
  if (POINT_TOOLS.includes(app.tool))
    hint.append(
      ' ',
      app.connected ? h('button', { class: 'btn small', onclick: () => app.captureNeedlePoint() }, 'Needle point') : '',
      app.draft.length ? h('button', { class: 'btn primary small', onclick: () => app.commitDraft() }, 'Finish') : '',
      h('button', { class: 'btn small', onclick: () => app.setTool('select') }, 'Cancel'),
    );
}

function renderStatus() {
  const p = app.plan;
  const q = app.project.quilt;
  clear(
    status,
    h('span', { class: 'mono', id: 'cursor' }, '—'),
    h('span', null, `${fmt(q.width)}″ × ${fmt(q.height)}″`),
    h('span', null, `${fmt(p.stitchLength / 36, 0)} yd stitching`),
    h('span', null, formatDuration(p.seconds)),
    h('span', null, `${p.passes.length} pass${p.passes.length === 1 ? '' : 'es'}`),
    h('span', null, `${fmt(p.bobbins, 1)} bobbins`),
    p.warnings.length ? h('span', { class: 'warn' }, `⚠ ${p.warnings.length} warning${p.warnings.length > 1 ? 's' : ''}`) : null,
    h('span', { class: 'spacer' }),
    h('span', { class: 'muted' }, 'Autosaved'),
  );
}

function renderAll() {
  renderTopbar();
  renderTabs();
  renderLeft();
  renderRight();
  renderToolbar();
  renderStatus();
}

// ------------------------------------------------------------------ events from app

app.on('project', ({ source }) => {
  if (source !== 'quilt') renderLeft();
  if (source !== 'inspector' || app.mode === 'sew') renderRight();
  renderTopbar();
  renderStatus();
});
app.on('selection', () => {
  renderLeft();
  renderRight();
});
app.on('settings', () => {
  if (leftTab !== 'machine') renderLeft();
  if (!app.selected || app.mode === 'sew') renderRight();
  renderStatus();
});
app.on('tool', () => {
  renderToolbar();
  if (app.mode === 'sew') renderRight();
  canvas.dataset.tool = app.tool;
});
app.on('sew', () => {
  if (app.mode === 'sew') renderRight();
});
app.on('view', () => renderToolbar());

let lastState = '';
let liveTimer = 0;
app.on('machine', (st) => {
  if (st.state !== lastState) {
    lastState = st.state;
    renderTopbar();
    if (leftTab === 'machine') renderLeft();
    if (app.mode === 'sew') renderRight();
  } else if (app.mode === 'sew' && !liveTimer) {
    liveTimer = window.setTimeout(() => {
      liveTimer = 0;
      updateSewLive(app, rightBody);
      // progress bars are cheap to rebuild a few times per second
      if (app.activeJob) renderRight();
    }, 200);
  }
});

app.on('toast', ({ text, kind }) => {
  const t = h('div', { class: 'toast ' + (kind ?? 'info') }, text);
  toasts.appendChild(t);
  setTimeout(() => t.classList.add('out'), kind === 'error' || kind === 'warn' ? 6500 : 3800);
  setTimeout(() => t.remove(), kind === 'error' || kind === 'warn' ? 7000 : 4300);
});

// ------------------------------------------------------------------ canvas interaction

function fit() {
  app.fitView(renderer.size.w, renderer.size.h);
}
function zoomBy(k: number, at?: Vec) {
  const v = app.view;
  const c = at ?? { x: renderer.size.w / 2, y: renderer.size.h / 2 };
  const ns = Math.max(0.5, Math.min(200, v.scale * k));
  const q = app.toQuilt(c);
  app.view = { scale: ns, ox: c.x - q.x * ns, oy: c.y - q.y * ns };
  renderer.request();
  renderToolbar();
}

const pointers = new Map<number, Vec>();
let drag:
  | { kind: 'pan'; last: Vec }
  | { kind: 'move'; elId: string; last: Vec; moved: boolean }
  | { kind: 'head' }
  | { kind: 'draw' }
  | { kind: 'pinch'; dist: number; mid: Vec }
  | null = null;
let spaceDown = false;

const local = (e: PointerEvent | WheelEvent | MouseEvent): Vec => {
  const r = canvas.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
};

canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  if (e.ctrlKey || !e.shiftKey) zoomBy(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)), local(e));
  else {
    app.view.ox -= e.deltaY;
    renderer.request();
  }
}, { passive: false });

canvas.addEventListener('pointerdown', (e) => {
  canvas.focus();
  canvas.setPointerCapture(e.pointerId);
  const p = local(e);
  pointers.set(e.pointerId, p);
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    drag = { kind: 'pinch', dist: Math.hypot(a.x - b.x, a.y - b.y), mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
    app.draft = app.tool === 'draw' ? [] : app.draft;
    return;
  }
  const q = app.toQuilt(p);
  if (e.button === 1 || e.button === 2 || app.tool === 'pan' || spaceDown) {
    drag = { kind: 'pan', last: p };
    return;
  }
  // grab the virtual machine head like the real handles
  if (app.connected && app.driver instanceof SimulatorDriver && !app.activeJob) {
    const hs = app.toScreen(app.headQuilt);
    if (Math.hypot(hs.x - p.x, hs.y - p.y) < 18) {
      drag = { kind: 'head' };
      return;
    }
  }
  switch (app.tool) {
    case 'select': {
      if (app.mode === 'sew') {
        drag = { kind: 'pan', last: p };
        return;
      }
      const hit = app.hitElement(q, 10 / app.view.scale);
      if (hit) {
        app.select(hit.id);
        drag = { kind: 'move', elId: hit.id, last: q, moved: false };
      } else {
        if (app.selectedId) app.select(null);
        drag = { kind: 'pan', last: p };
      }
      return;
    }
    case 'draw':
      app.draft = [q];
      drag = { kind: 'draw' };
      return;
    case 'ditch':
    case 'boundary':
    case 'area':
      if (e.detail >= 2) return; // double-click handled below
      app.draft.push(snapToHead(q));
      renderToolbar();
      renderer.request();
      return;
    case 'sewFrom':
      app.pickStart(q);
      app.setTool('select');
      return;
    case 'alignPick':
      app.setAlignQuiltPoint(q);
      return;
    case 'rowCorners': {
      const hq = app.connected ? app.headQuilt : null;
      if (hq && Math.hypot(hq.x - q.x, hq.y - q.y) * app.view.scale < 10) app.captureNeedlePoint();
      else app.addRowCornerAtScreen(q);
      return;
    }
  }
});

/** Snap to the needle position when clicking right on it. */
function snapToHead(q: Vec): Vec {
  if (!app.connected) return q;
  const hq = app.headQuilt;
  return Math.hypot(hq.x - q.x, hq.y - q.y) * app.view.scale < 10 ? hq : q;
}

canvas.addEventListener('dblclick', () => {
  if (POINT_TOOLS.includes(app.tool)) app.commitDraft();
});
canvas.addEventListener('contextmenu', (e) => e.preventDefault());

canvas.addEventListener('pointermove', (e) => {
  const p = local(e);
  const q = app.toQuilt(p);
  renderer.hover = q;
  const cur = document.getElementById('cursor');
  if (cur) cur.textContent = `${fmt(q.x)}″, ${fmt(q.y)}″`;
  if (pointers.has(e.pointerId)) pointers.set(e.pointerId, p);
  if (!drag) {
    renderer.request();
    return;
  }
  switch (drag.kind) {
    case 'pinch': {
      if (pointers.size < 2) return;
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      app.view.ox += mid.x - drag.mid.x;
      app.view.oy += mid.y - drag.mid.y;
      zoomBy(d / drag.dist, mid);
      drag.dist = d;
      drag.mid = mid;
      return;
    }
    case 'pan':
      app.view.ox += p.x - drag.last.x;
      app.view.oy += p.y - drag.last.y;
      drag.last = p;
      renderer.request();
      return;
    case 'head':
      (app.driver as SimulatorDriver).handMove(app.toMachine(q));
      return;
    case 'draw':
      if (Math.hypot(q.x - app.draft[app.draft.length - 1].x, q.y - app.draft[app.draft.length - 1].y) * app.view.scale > 2) {
        app.draft.push(q);
        renderer.request();
      }
      return;
    case 'move': {
      const d = drag;
      const el = app.project.elements.find((x) => x.id === d.elId);
      if (!el) return;
      if (!d.moved) {
        app.checkpoint();
        d.moved = true;
      }
      // snap to 1/8" for tidy placement
      const step = e.altKey ? 0.001 : 0.125;
      const dx = Math.round((q.x - d.last.x) / step) * step;
      const dy = Math.round((q.y - d.last.y) / step) * step;
      if (dx || dy) {
        app.nudgeElement(el, dx, dy);
        d.last = { x: d.last.x + dx, y: d.last.y + dy };
        app.changed('drag');
      }
      return;
    }
  }
});

const endPointer = (e: PointerEvent) => {
  pointers.delete(e.pointerId);
  if (drag?.kind === 'draw') app.commitDraft();
  if (drag?.kind === 'pinch' && pointers.size) {
    drag = null;
    return;
  }
  drag = null;
};
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);
canvas.addEventListener('pointerleave', () => {
  renderer.hover = null;
  renderer.request();
});

// ------------------------------------------------------------------ keyboard

const typing = () => {
  const a = document.activeElement as HTMLElement | null;
  return !!a && (a.tagName === 'INPUT' || a.tagName === 'SELECT' || a.tagName === 'TEXTAREA') && (a as HTMLInputElement).type !== 'range' && (a as HTMLInputElement).type !== 'checkbox';
};

window.addEventListener('keydown', (e) => {
  if (studioOpen) return; // the studio handles its own keys
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === 'z') {
    if (typing()) return;
    e.preventDefault();
    if (e.shiftKey) app.redo();
    else app.undo();
    return;
  }
  if (mod && e.key.toLowerCase() === 'y') {
    e.preventDefault();
    app.redo();
    return;
  }
  if (mod && e.key.toLowerCase() === 's') {
    e.preventDefault();
    saveProject();
    return;
  }
  if (typing()) return;
  if (mod && e.key.toLowerCase() === 'd' && app.selectedId) {
    e.preventDefault();
    app.duplicateElement(app.selectedId);
    return;
  }
  if (mod) return;
  switch (e.key) {
    case 'Escape':
      if (app.tool !== 'select') app.setTool('select');
      else app.select(null);
      document.querySelector('.popover')?.remove();
      return;
    case 'Enter':
      app.commitDraft();
      return;
    case 'Delete':
    case 'Backspace':
      if (app.tool === 'rowCorners') app.undoRowCorner();
      else if (POINT_TOOLS.includes(app.tool)) {
        app.draft.pop();
        renderer.request();
      } else if (app.selectedId && app.mode === 'design') app.removeElement(app.selectedId);
      e.preventDefault();
      return;
    case ' ':
      e.preventDefault();
      if (app.mode === 'sew') {
        if (app.machine.state === 'running') app.pause();
        else void app.startPass();
      } else spaceDown = true;
      return;
    case 'f':
    case 'F':
      fit();
      return;
    case 'v':
      app.setTool('select');
      return;
    case 'h':
      app.setTool('pan');
      return;
    case 'p':
      if (app.mode === 'design') app.setTool('draw');
      return;
    case 'd':
      app.setTool('ditch');
      return;
    case 'b':
      app.setTool('boundary');
      return;
    case 'a':
      app.setTool('area');
      return;
    case 'm':
    case 'M':
      // same as the button on the handles: mark the needle position
      if (app.driver instanceof SimulatorDriver) app.driver.pressHandle();
      else app.handleButton();
      return;
  }
  const arrows: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  const a = arrows[e.key];
  if (a) {
    e.preventDefault();
    if (app.mode === 'sew') {
      const k = e.shiftKey ? 4 * getJogSize() : getJogSize();
      if (app.machine.state !== 'running' && app.driver?.caps.jog) app.driver.jog(a[0] * k, a[1] * k);
    } else if (app.selected) {
      const k = e.shiftKey ? 1 : 0.125;
      app.checkpoint();
      app.nudgeElement(app.selected, a[0] * k, a[1] * k);
      app.changed('nudge');
    }
  }
});
window.addEventListener('keyup', (e) => {
  if (e.key === ' ') spaceDown = false;
});

// ------------------------------------------------------------------ files

/** New quilt: ask for its size (the length lays out the rows; the width comes from row 1's corners too). */
function newQuilt() {
  let w = app.project.quilt.width;
  let l = app.project.quilt.height;
  const wf = () => numField('Width', w, (v) => (w = Math.max(1, v)), { min: 10, max: 140, step: 0.25, unit: 'in', slider: false });
  const lf = () => numField('Length', l, (v) => (l = Math.max(1, v)), { min: 10, max: 140, step: 0.25, unit: 'in', slider: false });
  const fields = h('div', null, wf(), lf());
  const presets = h(
    'div',
    { class: 'chips' },
    QUILT_PRESETS.map(([n, pw, pl]) =>
      h('button', { class: 'chip', title: `${pw}″ × ${pl}″`, onclick: () => ((w = pw), (l = pl), clear(fields, wf(), lf())) }, n),
    ),
  );
  showModal({
    title: 'New quilt',
    body: [fields, presets],
    actions: [
      { label: 'Cancel' },
      {
        label: 'Create',
        kind: 'primary',
        run: () => {
          // starting over is undoable like any other change
          app.checkpoint();
          const p = newProject();
          p.quilt.width = w;
          p.quilt.height = l;
          app.replaceProject(p, false);
          fit();
        },
      },
    ],
  });
}

/** Save: the project name is only asked for here. */
function saveProject() {
  let name = app.project.name === 'Untitled quilt' ? '' : app.project.name;
  showModal({
    title: 'Save quilt',
    body: [textField('Name', name, (v) => (name = v))],
    actions: [
      { label: 'Cancel' },
      {
        label: 'Save',
        kind: 'primary',
        run: () => {
          app.project.name = name.trim() || 'Untitled quilt';
          const file = (name.replace(/[^\w\- ]+/g, '').trim() || 'quilt') + '.threadline.json';
          download(file, JSON.stringify(app.project, null, 1), 'application/json');
          app.changed();
          app.toast('Saved to your downloads', 'ok');
        },
      },
    ],
  });
}

async function openProject() {
  const f = await pickFile('.json,.threadline.json');
  if (!f) return;
  try {
    const p = JSON.parse(await f.text()) as Project;
    if (p.version !== 1 || !Array.isArray(p.elements)) throw new Error('Not a Threadline Studio project');
    p.progress ??= { completedPasses: [] };
    p.customPatterns ??= [];
    app.replaceProject(p);
    fit();
    app.toast(`Opened “${p.name}”`, 'ok');
  } catch (e) {
    app.toast(`Could not open: ${(e as Error).message}`, 'error');
  }
}

function exportMenu() {
  document.querySelector('.popover')?.remove();
  const item = (label: string, sub: string, fn: () => void) =>
    h('button', { class: 'menu-item', onclick: () => (fn(), pop.remove()) }, h('b', null, label), h('small', null, sub));
  const pop = h(
    'div',
    { class: 'popover menu' },
    item('Stitch plan (SVG)', 'Full-size drawing of every stitch line, for printing or other software', exportSVG),
    item('G-code', 'Motion program for G-code controllers, one block per pass', exportGcode),
    item('Job sheet', 'Printable summary: size, passes, advances, thread', printSheet),
  );
  document.body.appendChild(pop);
  const r = (document.querySelector('[title="Export…"]') as HTMLElement).getBoundingClientRect();
  pop.style.top = r.bottom + 6 + 'px';
  pop.style.left = Math.min(r.left, window.innerWidth - 320) + 'px';
  setTimeout(() =>
    document.addEventListener('pointerdown', function close(e) {
      if (!pop.contains(e.target as Node)) {
        pop.remove();
        document.removeEventListener('pointerdown', close, true);
      }
    }, true),
  );
}

function exportSVG() {
  const q = app.project.quilt;
  const lines = app.project.elements
    .filter((e) => e.visible)
    .map(
      (el) =>
        `<g stroke="${el.color}" id="${el.name.replace(/"/g, '')}">` +
        (app.paths.get(el.id) ?? []).map((l) => `<polyline points="${l.map((p) => `${fmt(p.x, 4)},${fmt(p.y, 4)}`).join(' ')}"/>`).join('') +
        '</g>',
    )
    .join('\n');
  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${q.width}in" height="${q.height}in" viewBox="0 0 ${q.width} ${q.height}">
<rect width="${q.width}" height="${q.height}" fill="${q.fabric}"/>
<g fill="none" stroke-width="0.03" stroke-linejoin="round" stroke-linecap="round">
${lines}
</g>
</svg>`;
  download(`${app.project.name || 'quilt'}.svg`, svg, 'image/svg+xml');
}

function exportGcode() {
  const jobs = app.plan.passes.map((p) => buildJob(p, app.settings, (pt) => app.toMachine(pt, p.index)));
  const text = gcodeFile(jobs, { stitchSpeed: app.settings.stitchSpeed, travelSpeed: app.settings.travelSpeed, invertY: app.settings.invertY }, app.project.name);
  download(`${app.project.name || 'quilt'}.gcode`, text);
}

function printSheet() {
  const p = app.plan;
  const q = app.project.quilt;
  const w = window.open('', '_blank');
  if (!w) return app.toast('Allow pop-ups to print the job sheet', 'warn');
  const rows = p.passes
    .map((ps) => `<tr><td>${ps.index + 1}</td><td>${ps.index ? fmt(ps.advanceBefore) + '″' : 'start'}</td><td>${fmt(ps.bandTop)}″ – ${fmt(Math.min(ps.bandBottom, q.height))}″</td><td>${fmt(ps.stitchLength / 36, 1)} yd</td><td>☐</td></tr>`)
    .join('');
  const layers = app.project.elements.map((e) => `<li>${e.name}${'patternId' in e.params ? ' — ' + (app.lookup(e.params.patternId)?.name ?? '') : ''}</li>`).join('');
  w.document.write(`<!doctype html><title>${app.project.name} – job sheet</title>
<style>body{font:14px system-ui;margin:32px;color:#222}h1{margin:0 0 4px}table{border-collapse:collapse;width:100%;margin-top:12px}td,th{border:1px solid #ccc;padding:6px 8px;text-align:left}.g{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:16px 0}.g div{border:1px solid #ddd;border-radius:8px;padding:8px}.g b{display:block;font-size:18px}</style>
<h1>${app.project.name}</h1><div>${fmt(q.width)}″ × ${fmt(q.height)}″ · printed ${new Date().toLocaleDateString()}</div>
<div class="g"><div>Sewing time<b>${formatDuration(p.seconds)}</b></div><div>Thread<b>${fmt(p.topYards, 0)} yd</b></div><div>Bobbins<b>${fmt(p.bobbins, 1)}</b></div><div>Passes<b>${p.passes.length}</b></div><div>Stitches<b>${p.stitches.toLocaleString()}</b></div><div>Tie-offs<b>${p.tieOffs}</b></div></div>
<h3>Layers (in sewing order)</h3><ol>${layers}</ol>
<h3>Passes</h3><table><tr><th>Pass</th><th>Advance</th><th>Quilt rows</th><th>Thread</th><th>Done</th></tr>${rows}</table>
<script>print()</script>`);
  w.document.close();
}

// ------------------------------------------------------------------ go

renderAll();
canvas.dataset.tool = app.tool;
if (import.meta.env.DEV) (window as unknown as { app: App }).app = app; // handy for debugging
window.addEventListener('beforeunload', (e) => {
  if (app.activeJob) e.preventDefault();
});
