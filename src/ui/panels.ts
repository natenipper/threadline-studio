import { App, DriverKind, Settings } from '../app';
import { Pattern } from '../core/patterns';
import { formatDuration } from '../core/planner';
import { naturalRepeats } from '../core/rows';
import { ELEMENT_LABELS, Element, ElementType } from '../core/project';
import { SerialGcodeDriver } from '../machine/serial-gcode';
import { $, clear, fmt, h, icon, patternThumb, pickFiles } from './dom';
import { importMany } from '../core/bulkimport';

// ------------------------------------------------------------------ fields

let lastEditKey = '';
let lastEditAt = 0;
/** Mutate the project from a form control, coalescing undo points per control. */
function edit(app: App, key: string, fn: () => void, source = 'inspector') {
  const now = performance.now();
  if (key !== lastEditKey || now - lastEditAt > 1200) app.checkpoint();
  lastEditKey = key;
  lastEditAt = now;
  fn();
  app.changed(source);
}

interface NumOpts {
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  slider?: boolean;
  hint?: string;
  /** Apply when the box is left or Enter is pressed, rather than on every keystroke. */
  commit?: boolean;
}

export function numField(label: string, value: number, onInput: (v: number) => void, o: NumOpts = {}) {
  const step = o.step ?? 0.25;
  const num = h('input', { type: 'number', value: fmt(value, 3), step: String(step), min: o.min, max: o.max, class: 'num' }) as HTMLInputElement;
  const range = o.slider !== false && o.min !== undefined && o.max !== undefined
    ? (h('input', { type: 'range', min: o.min, max: o.max, step: String(step), value: String(value) }) as HTMLInputElement)
    : null;
  const set = (v: number, from: HTMLInputElement) => {
    if (!Number.isFinite(v)) return;
    if (from !== num) num.value = fmt(v, 3);
    if (range && from !== range) range.value = String(v);
    onInput(v);
  };
  num.addEventListener(o.commit ? 'change' : 'input', () => set(parseFloat(num.value), num));
  range?.addEventListener('input', () => set(parseFloat(range.value), range));
  return h(
    'label',
    { class: 'field' + (range ? ' has-range' : ''), title: o.hint },
    h('span', { class: 'field-label' }, label),
    h('div', { class: 'field-ctl' }, range, h('div', { class: 'num-wrap' }, num, o.unit ? h('span', { class: 'unit' }, o.unit) : null)),
  );
}

export function checkField(label: string, value: boolean, onChange: (v: boolean) => void, hint?: string) {
  const inp = h('input', { type: 'checkbox', checked: value }) as HTMLInputElement;
  inp.addEventListener('change', () => onChange(inp.checked));
  return h('label', { class: 'check', title: hint }, inp, h('span', { class: 'switch' }), h('span', null, label));
}

export function selectField<T extends string>(label: string, value: T, options: [T, string][], onChange: (v: T) => void) {
  const sel = h('select', null, ...options.map(([v, l]) => h('option', { value: v, selected: v === value }, l))) as HTMLSelectElement;
  sel.addEventListener('change', () => onChange(sel.value as T));
  return h('label', { class: 'field' }, h('span', { class: 'field-label' }, label), h('div', { class: 'field-ctl' }, sel));
}

export function textField(label: string, value: string, onInput: (v: string) => void) {
  const inp = h('input', { type: 'text', value }) as HTMLInputElement;
  inp.addEventListener('input', () => onInput(inp.value));
  return h('label', { class: 'field' }, h('span', { class: 'field-label' }, label), h('div', { class: 'field-ctl' }, inp));
}


const section = (title: string, ...kids: unknown[]) =>
  h('section', { class: 'sect' }, h('h3', null, title), ...(kids as HTMLElement[]));

function btn(label: string, onClick: () => void, opts: { icon?: string; kind?: string; title?: string; disabled?: boolean } = {}) {
  return h(
    'button',
    { class: 'btn ' + (opts.kind ?? ''), onclick: onClick, title: opts.title, disabled: opts.disabled },
    opts.icon ? icon(opts.icon, 16) : null,
    label ? h('span', null, label) : null,
  );
}

// ------------------------------------------------------------------ pattern picker

function patternPicker(app: App, current: string, onPick: (id: string) => void) {
  const pat = app.lookup(current);
  const trigger = h(
    'button',
    { class: 'pattern-trigger' },
    h('span', { class: 'thumb', html: pat ? patternThumb(pat) : '' }),
    h('span', { class: 'pt-name' }, pat?.name ?? 'Choose pattern'),
    icon('down', 14),
  );
  trigger.addEventListener('click', (e) => {
    e.preventDefault();
    openPatternPopover(app, trigger, current, onPick);
  });
  return h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'Pattern'), h('div', { class: 'field-ctl' }, trigger));
}

function openPatternPopover(app: App, anchor: HTMLElement, current: string, onPick: (id: string) => void) {
  document.querySelector('.popover')?.remove();
  const search = h('input', { type: 'search', placeholder: 'Search patterns…', class: 'search' }) as HTMLInputElement;
  const grid = h('div', { class: 'pattern-grid compact' });
  const fill = () =>
    clear(
      grid,
      app.allPatterns
        .filter((p) => (p.name + p.category).toLowerCase().includes(search.value.toLowerCase()))
        .map((p) =>
          h(
            'button',
            {
              class: 'pcard' + (p.id === current ? ' on' : ''),
              onclick: () => {
                onPick(p.id);
                pop.remove();
              },
            },
            h('span', { class: 'thumb', html: patternThumb(p) }),
            h('span', { class: 'pname' }, p.name),
          ),
        ),
    );
  search.addEventListener('input', fill);
  fill();
  const pop = h('div', { class: 'popover' }, search, grid);
  document.body.appendChild(pop);
  const r = anchor.getBoundingClientRect();
  pop.style.top = Math.min(r.bottom + 6, window.innerHeight - 420) + 'px';
  pop.style.left = Math.max(8, Math.min(r.left, window.innerWidth - 380)) + 'px';
  search.focus();
  const close = (e: Event) => {
    if (!pop.contains(e.target as Node) && e.target !== anchor) {
      pop.remove();
      document.removeEventListener('pointerdown', close, true);
    }
  };
  setTimeout(() => document.addEventListener('pointerdown', close, true));
}

// ------------------------------------------------------------------ layers

export function renderLayers(app: App, root: HTMLElement) {
  const add = (t: ElementType, ic: string, desc: string) =>
    h(
      'button',
      { class: 'add-card', onclick: () => app.addElement(t), title: desc },
      icon(ic, 20),
      h('span', null, ELEMENT_LABELS[t]),
    );
  const list = h(
    'ul',
    { class: 'layers' },
    app.project.elements.map((el, i) =>
      h(
        'li',
        {
          class: 'layer' + (el.id === app.selectedId ? ' sel' : '') + (el.visible ? '' : ' hidden'),
          onclick: () => app.select(el.id),
        },
        h('span', { class: 'swatch', style: `background:${el.color}` }),
        h(
          'span',
          { class: 'layer-name' },
          h('b', null, el.name),
          h('small', null, describe(app, el)),
        ),
        h(
          'span',
          { class: 'layer-actions' },
          iconBtn(el.visible ? 'eye' : 'eyeoff', 'Show / hide', () =>
            edit(app, 'vis' + el.id, () => (el.visible = !el.visible), 'layers'),
          ),
          iconBtn('up', 'Sew earlier', () => app.moveElement(el.id, -1), i === 0),
          iconBtn('down', 'Sew later', () => app.moveElement(el.id, 1), i === app.project.elements.length - 1),
        ),
      ),
    ),
  );
  const q = app.project.quilt;
  clear(
    root,
    section(
      'Add to quilt',
      h(
        'button',
        { class: 'btn primary wide', onclick: () => app.startRowMarking(0), title: 'Mark the four corners of row 1 with the needle' },
        icon('layers', 16),
        h('span', null, 'Row by row'),
      ),
      h(
        'div',
        { class: 'add-grid' },
        add('e2e', 'layers', 'Pantograph rows across the whole quilt'),
        add('block', 'grid', 'A design in every block'),
        add('border', 'quilt', 'A design around the border'),
        add('motif', 'target', 'One design placed where you want it'),
      ),
    ),
    section(
      'Sewing order',
      app.project.elements.length ? list : h('p', { class: 'muted' }, 'Nothing yet.'),
      q.boundary
        ? h(
            'div',
            { class: 'btn-row' },
            h('span', { class: 'muted small' }, `Custom boundary (${q.boundary.length} corners)`),
            btn('Remove', () => edit(app, 'nob', () => (app.project.quilt.boundary = null), 'quilt'), { kind: 'ghost' }),
          )
        : null,
    ),
  );
}

function iconBtn(ic: string, title: string, onClick: () => void, disabled = false) {
  return h(
    'button',
    {
      class: 'icon-btn',
      title,
      disabled,
      onclick: (e: Event) => {
        e.stopPropagation();
        onClick();
      },
    },
    icon(ic, 15),
  );
}

function describe(app: App, el: Element): string {
  const pat = 'patternId' in el.params ? app.lookup(el.params.patternId)?.name ?? '?' : '';
  const paths = app.paths.get(el.id) ?? [];
  const len = paths.reduce((s, l) => s + l.reduce((a, p, i) => (i ? a + Math.hypot(p.x - l[i - 1].x, p.y - l[i - 1].y) : 0), 0), 0);
  const tail = `${fmt(len / 36, 1)} yd`;
  switch (el.type) {
    case 'e2e':
      return `${pat} · ${fmt(el.params.repeatWidth, 1)}″ repeats · ${tail}`;
    case 'block':
      return `${pat} · ${el.params.cols}×${el.params.rows} blocks · ${tail}`;
    case 'border':
      return `${pat} · ${fmt(el.params.width, 1)}″ wide · ${tail}`;
    case 'motif':
      return `${pat} · ${fmt(el.params.w, 1)}×${fmt(el.params.h, 1)}″`;
    case 'freehand':
      return `${el.params.origin} · ${el.params.paths.reduce((s, l) => s + l.length, 0)} points · ${tail}`;
    case 'rows': {
      const marked = el.params.marks.filter(Boolean).length;
      if (!app.rows || !el.visible) return `${pat} · hidden`;
      return marked ? `${pat} · ${app.rows.rows.length} rows · ${marked} marked · ${tail}` : `${pat} · preview of ${app.rows.rows.length} rows · mark row 1 to start`;
    }
    case 'area':
      return el.params.mode === 'fill' ? `filled with ${pat} · ${el.params.points.length} corners` : `kept empty for custom quilting · ${el.params.points.length} corners`;
  }
}

// ------------------------------------------------------------------ library

let libFilter = 'All';
export function renderLibrary(app: App, root: HTMLElement) {
  const cats = ['All', ...new Set(app.allPatterns.map((p) => p.category))];
  const search = h('input', { type: 'search', placeholder: 'Search…', class: 'search' }) as HTMLInputElement;
  const grid = h('div', { class: 'pattern-grid' });
  const sel = app.selected;
  const fill = () =>
    clear(
      grid,
      app.allPatterns
        .filter((p) => libFilter === 'All' || p.category === libFilter)
        .filter((p) => p.name.toLowerCase().includes(search.value.toLowerCase()))
        .map((p) => patternCard(app, p, sel && 'patternId' in sel.params ? sel.params.patternId === p.id : false)),
    );
  search.addEventListener('input', fill);
  fill();
  if (!root.dataset.drop) {
    root.dataset.drop = '1';
    const onLibrary = () => !!root.querySelector('.pattern-grid'); // the same panel shows other tabs too
    root.addEventListener('dragover', (e) => {
      if (!onLibrary()) return;
      e.preventDefault();
      root.classList.add('dropping');
    });
    root.addEventListener('dragleave', () => root.classList.remove('dropping'));
    root.addEventListener('drop', (e) => {
      if (!onLibrary()) return;
      e.preventDefault();
      root.classList.remove('dropping');
      void droppedFiles(e.dataTransfer).then((files) => importPatterns(app, files));
    });
  }
  const imported = app.userPatterns.filter((p) => p.category === 'Imported');
  clear(
    root,
    h(
      'div',
      { class: 'lib-head' },
      search,
      btn('Import', () => void importPatterns(app), {
        icon: 'upload',
        kind: 'primary',
        title: 'Import pattern files (QLI, DXF, SVG, PLT), whole zip bundles, or many at once. You can also drop them here.',
      }),
    ),
    h(
      'div',
      { class: 'chips' },
      cats.map((c) =>
        h('button', { class: 'chip' + (c === libFilter ? ' on' : ''), onclick: () => ((libFilter = c), renderLibrary(app, root)) }, c),
      ),
    ),
    lastSkipped.length
      ? h(
          'details',
          { class: 'skipped small' },
          h('summary', {}, `${lastSkipped.length} not imported`),
          h('ul', {}, lastSkipped.map((k) => h('li', {}, `${k.name}: ${k.reason}`))),
        )
      : null,
    libFilter === 'Imported' && imported.length
      ? (() => {
          // Press twice to confirm (no pop-up dialogs: they are blocked in some viewers).
          let armed = false;
          const b: HTMLButtonElement = btn(`Remove all ${imported.length} imported`, () => {
            if (!armed) {
              armed = true;
              b.lastChild!.textContent = 'Press again to remove them all (quilts keep their copy)';
              setTimeout(() => {
                armed = false;
                b.lastChild!.textContent = `Remove all ${imported.length} imported`;
              }, 4000);
              return;
            }
            libFilter = 'All';
            for (const p of imported) app.deleteUserPattern(p.id);
          }, { icon: 'trash' }) as HTMLButtonElement;
          return b;
        })()
      : null,
    grid,
  );
}

function patternCard(app: App, p: Pattern, on: boolean) {
  return h(
    'div',
    { class: 'pcard' + (on ? ' on' : '') },
    h(
      'button',
      {
        class: 'pcard-main',
        onclick: () => {
          const sel = app.selected;
          app.carryPattern(p.id);
          if (sel && 'patternId' in sel.params) {
            const params = sel.params;
            edit(app, 'pat' + sel.id + p.id, () => (params.patternId = p.id), 'library');
          } else if (app.rowsElement) app.usePattern(p.id);
          else
            app.addElement(p.use === 'block' ? 'block' : 'e2e', (e) => {
              if ('patternId' in e.params) e.params.patternId = p.id;
              e.name = p.name;
            });
        },
      },
      h('span', { class: 'thumb', html: patternThumb(p) }),
      h('span', { class: 'pname' }, p.name),
      h('span', { class: 'pcat' }, p.category),
    ),
    iconBtn('pen', p.design && app.userPatterns.some((u) => u.id === p.id) ? 'Edit in Pattern Studio' : 'Edit a copy in Pattern Studio', () => app.openStudio(p)),
    p.builtIn
      ? null
      : iconBtn('trash', 'Remove pattern', () => (app.userPatterns.some((u) => u.id === p.id) ? app.deleteUserPattern(p.id) : app.removeCustomPattern(p.id))),
  );
}

async function importPatterns(app: App, given?: File[]) {
  const files = given ?? (await pickFiles('.qli,.dxf,.svg,.plt,.hpgl,.hgl,.zip'));
  if (!files.length) return;
  app.toast(`Reading ${files.length} file${files.length === 1 ? '' : 's'}…`);
  try {
    const input = await Promise.all(files.map(async (f) => ({ name: f.webkitRelativePath || f.name, data: new Uint8Array(await f.arrayBuffer()) })));
    const res = await importMany(input, app.userPatterns.map((p) => p.name));
    if (res.patterns.length && !app.addUserPatterns(res.patterns)) {
      return app.toast('My designs is full: these patterns could not be saved. Remove some first.', 'error');
    }
    libFilter = res.patterns.length ? 'Imported' : libFilter;
    const n = res.patterns.length;
    const msg = `Imported ${n} pattern${n === 1 ? '' : 's'} into My designs` + (res.skipped.length ? `, skipped ${res.skipped.length}` : '');
    app.toast(msg, n ? 'ok' : 'warn');
    if (res.skipped.length) console.info('Skipped patterns', res.skipped);
    lastSkipped = res.skipped;
    app.changed();
  } catch (e) {
    app.toast(`Import failed: ${(e as Error).message}`, 'error');
  }
}
/** Files from a drop, including whole folders. */
async function droppedFiles(dt: DataTransfer | null): Promise<File[]> {
  if (!dt) return [];
  const entries = [...dt.items].map((i) => i.webkitGetAsEntry?.()).filter(Boolean) as FileSystemEntry[];
  if (!entries.length) return [...dt.files];
  const out: File[] = [];
  const walk = async (e: FileSystemEntry): Promise<void> => {
    if (e.isFile) out.push(await new Promise<File>((res, rej) => (e as FileSystemFileEntry).file(res, rej)));
    else if (e.isDirectory) {
      const reader = (e as FileSystemDirectoryEntry).createReader();
      for (;;) {
        const batch = await new Promise<FileSystemEntry[]>((res, rej) => reader.readEntries(res, rej));
        if (!batch.length) break;
        for (const c of batch) await walk(c);
      }
    }
  };
  for (const e of entries) await walk(e);
  return out;
}
let lastSkipped: { name: string; reason: string }[] = [];

// ------------------------------------------------------------------ quilt

export const QUILT_PRESETS: [string, number, number][] = [
  ['Baby / crib', 36, 52],
  ['Throw', 50, 65],
  ['Twin', 70, 90],
  ['Full', 85, 108],
  ['Queen', 90, 108],
  ['King', 108, 108],
];

// ------------------------------------------------------------------ machine settings

export function renderMachine(app: App, root: HTMLElement) {
  const s = app.settings;
  const set = (patch: Partial<Settings>) => app.saveSettings(patch);
  const serialOk = SerialGcodeDriver.supported();
  clear(
    root,
    section(
      'Connection',
      selectField<DriverKind>(
        'Machine',
        s.driver,
        [
          ['simulator', 'Virtual longarm (practice / preview)'],
          ['bridge', 'Network bridge (WebSocket)'],
          ['serial', 'USB serial — G-code controller'],
        ],
        (v) => {
          set({ driver: v });
          renderMachine(app, root);
        },
      ),
      s.driver === 'bridge' ? textField('Bridge address', s.bridgeUrl, (v) => set({ bridgeUrl: v })) : null,
      s.driver === 'serial'
        ? [
            serialOk ? null : h('p', { class: 'warn small' }, 'This browser cannot open USB serial ports. Use Chrome or Edge.'),
            numField('Baud rate', s.baudRate, (v) => set({ baudRate: v }), { step: 1 }),
            checkField('Invert Y axis', s.invertY, (v) => set({ invertY: v })),
            checkField('Controller reports inches ($13=1)', s.reportsInches, (v) => set({ reportsInches: v })),
          ]
        : null,
      s.driver === 'simulator'
        ? numField('Preview speed-up', s.simTimeScale, (v) => set({ simTimeScale: v }), { min: 1, max: 40, step: 1, unit: '×' })
        : null,
    ),
    handleSection(app),
    section(
      'Machine geometry',
      numField('Sewing depth (throat)', s.throatDepth, (v) => set({ throatDepth: Math.max(1, v) }), { min: 6, max: 30, step: 0.25, unit: 'in', hint: 'Front-to-back distance the head can sew before the quilt must be advanced' }),
      numField('Carriage travel', s.fieldWidth, (v) => set({ fieldWidth: Math.max(1, v) }), { min: 60, max: 156, step: 1, unit: 'in' }),
      numField('Quilt left edge at X', s.quiltOffsetX, (v) => set({ quiltOffsetX: v }), { step: 0.25, unit: 'in' }),
      numField('Field top at Y', s.fieldOffsetY, (v) => set({ fieldOffsetY: v }), { step: 0.25, unit: 'in' }),
    ),
    section(
      'Stitching',
      numField('Stitch speed', s.stitchSpeed, (v) => set({ stitchSpeed: Math.max(10, v) }), { min: 60, max: 1500, step: 10, unit: 'in/min' }),
      numField('Travel speed', s.travelSpeed, (v) => set({ travelSpeed: Math.max(10, v) }), { min: 200, max: 3000, step: 50, unit: 'in/min' }),
      numField('Stitches per inch', s.spi, (v) => set({ spi: v }), { min: 4, max: 20, step: 1, unit: 'spi' }),
      numField('Tie-off stitches', s.tieOffStitches, (v) => set({ tieOffStitches: Math.round(v) }), { min: 0, max: 10, step: 1 }),
      numField('Tie-off length', s.tieOffLength, (v) => set({ tieOffLength: v }), { min: 0, max: 0.5, step: 0.01, unit: 'in' }),
      numField('Sew across gaps under', s.joinDistance, (v) => set({ joinDistance: v }), { min: 0, max: 2, step: 0.05, unit: 'in', hint: 'Shorter gaps are stitched through instead of tying off and jumping' }),
      checkField('Optimize stitching order (fewer jumps)', s.optimizeOrder, (v) => set({ optimizeOrder: v })),
      checkField('Stop to trim the thread after each tie-off', s.trimPause !== false, (v) => set({ trimPause: v }), 'The machine ties off, stops with the needle up, and moves to the next line by itself when you continue'),
    ),
    section(
      'Thread & bobbin',
      numField('Full bobbin holds', s.bobbinYards, (v) => set({ bobbinYards: v }), { min: 20, max: 300, step: 5, unit: 'yd', hint: 'Learned automatically when a full bobbin runs out and you press “Ran out”' }),
      numField('Thread per inch sewn', s.threadFactor, (v) => set({ threadFactor: v }), { min: 1, max: 1.6, step: 0.01, unit: '×' }),
      checkField('Pause when the bobbin estimate runs out', s.pauseOnBobbinEmpty, (v) => set({ pauseOnBobbinEmpty: v })),
      numField('Time per quilt advance', s.advanceSeconds, (v) => set({ advanceSeconds: v }), { min: 0, max: 600, step: 10, unit: 's' }),
    ),
  );
}

// ------------------------------------------------------------------ inspector

export function renderInspector(app: App, root: HTMLElement) {
  const el = app.selected;
  if (!el) {
    const p = app.plan;
    clear(
      root,
      h('div', { class: 'insp-head' }, h('h2', null, 'Quilt plan')),
      planSummary(app),
      p.warnings.length ? section('Check', ...p.warnings.map((w) => h('p', { class: 'warn small' }, w))) : null,
    );
    return;
  }
  const ed = (k: string, fn: () => void) => edit(app, k + el.id, fn);
  const common = [
    h(
      'div',
      { class: 'insp-head' },
      h('input', {
        class: 'title-input',
        value: el.name,
        oninput: (e: Event) => ed('name', () => (el.name = (e.target as HTMLInputElement).value)),
      }),
      h('input', {
        type: 'color',
        class: 'color-dot',
        value: el.color,
        oninput: (e: Event) => ed('color', () => (el.color = (e.target as HTMLInputElement).value)),
      }),
    ),
    h('div', { class: 'insp-kind' }, ELEMENT_LABELS[el.type]),
  ];
  const actions = h(
    'div',
    { class: 'btn-row' },
    btn('Duplicate', () => app.duplicateElement(el.id), { icon: 'copy' }),
    btn('Delete', () => app.removeElement(el.id), { icon: 'trash', kind: 'danger' }),
  );
  const q = app.project.quilt;
  let body: (HTMLElement | null)[] = [];
  const rerender = () => renderInspector(app, root);
  const pick = (cur: string, set: (id: string) => void) =>
    patternPicker(app, cur, (id) => {
      ed('pat', () => set(id));
      rerender();
    });

  switch (el.type) {
    case 'e2e': {
      const p = el.params;
      const pat = app.lookup(p.patternId);
      body = [
        section(
          'Pattern',
          pick(p.patternId, (id) => (p.patternId = id)),
          numField('Repeat width', p.repeatWidth, (v) => ed('rw', () => (p.repeatWidth = Math.max(0.5, v))), { min: 2, max: 40, step: 0.25, unit: 'in' }),
          checkField('Keep pattern proportions', p.lockAspect, (v) => {
            ed('la', () => (p.lockAspect = v));
            rerender();
          }),
          p.lockAspect
            ? h('p', { class: 'muted small' }, `Row height ${fmt(p.repeatWidth * (pat?.aspect ?? 1))}″ (from pattern)`)
            : numField('Row height', p.rowHeight, (v) => ed('rh', () => (p.rowHeight = Math.max(0.25, v))), { min: 1, max: 24, step: 0.25, unit: 'in' }),
          h(
            'div',
            { class: 'btn-row' },
            btn('Whole repeats across', () => {
              ed('fitw', () => {
                const n = Math.max(1, Math.round(q.width / p.repeatWidth));
                p.repeatWidth = q.width / n;
                p.startX = 0;
              });
              rerender();
            }, { title: 'Snap the repeat width so a whole number of repeats spans the quilt' }),
          ),
        ),
        section(
          'Rows',
          numField('Row spacing', p.rowPitch, (v) => ed('rp', () => (p.rowPitch = Math.max(0.25, v))), { min: 1, max: 24, step: 0.125, unit: 'in', hint: 'Less than the row height makes rows nest into each other' }),
          h(
            'div',
            { class: 'btn-row' },
            btn('Nest rows', () => {
              ed('nest', () => (p.rowPitch = (p.lockAspect ? p.repeatWidth * (pat?.aspect ?? 1) : p.rowHeight) * 0.8));
              rerender();
            }),
            btn('Fill length exactly', () => {
              ed('fitrows', () => {
                const n = Math.max(1, Math.round(q.height / p.rowPitch));
                p.rowPitch = q.height / n;
                p.startY = 0;
              });
              rerender();
            }),
          ),
          numField('Stagger alternate rows', p.stagger, (v) => ed('st', () => (p.stagger = v)), { min: 0, max: 1, step: 0.05, unit: '×' }),
          checkField('Mirror alternate rows', p.flipAltH, (v) => ed('fh', () => (p.flipAltH = v))),
          checkField('Flip alternate rows upside down', p.flipAltV, (v) => ed('fv', () => (p.flipAltV = v))),
          checkField('Sew alternate rows right-to-left', p.serpentine, (v) => ed('sp', () => (p.serpentine = v)), 'Saves the long travel back to the left edge'),
        ),
        section(
          'Position',
          numField('Horizontal shift', p.startX, (v) => ed('sx', () => (p.startX = v)), { min: -20, max: 20, step: 0.125, unit: 'in' }),
          numField('Vertical shift', p.startY, (v) => ed('sy', () => (p.startY = v)), { min: -20, max: 20, step: 0.125, unit: 'in' }),
          numField('Sew past edges', p.overhang, (v) => ed('ov', () => (p.overhang = Math.max(0, v))), { min: 0, max: 4, step: 0.25, unit: 'in' }),
          checkField('Connect repeats into one line', p.connect, (v) => ed('cn', () => (p.connect = v))),
        ),
      ];
      break;
    }
    case 'block': {
      const p = el.params;
      body = [
        section(
          'Pattern',
          pick(p.patternId, (id) => (p.patternId = id)),
          numField('Inset from seams', p.inset, (v) => ed('in', () => (p.inset = Math.max(0, v))), { min: 0, max: 3, step: 0.125, unit: 'in' }),
          checkField('Keep pattern proportions', p.keepAspect, (v) => ed('ka', () => (p.keepAspect = v))),
          checkField('Turn every other block', p.rotateAlt, (v) => ed('ra', () => (p.rotateAlt = v))),
          checkField('Serpentine order', p.serpentine, (v) => ed('sp', () => (p.serpentine = v))),
        ),
        section(
          'Block grid',
          numField('Columns', p.cols, (v) => ed('c', () => (p.cols = Math.max(1, Math.round(v)))), { min: 1, max: 20, step: 1 }),
          numField('Rows', p.rows, (v) => ed('r', () => (p.rows = Math.max(1, Math.round(v)))), { min: 1, max: 20, step: 1 }),
          numField('Block width', p.blockW, (v) => ed('bw', () => (p.blockW = Math.max(0.5, v))), { min: 2, max: 36, step: 0.25, unit: 'in' }),
          numField('Block height', p.blockH, (v) => ed('bh', () => (p.blockH = Math.max(0.5, v))), { min: 2, max: 36, step: 0.25, unit: 'in' }),
          numField('Sashing', p.sashing, (v) => ed('sa', () => (p.sashing = Math.max(0, v))), { min: 0, max: 6, step: 0.25, unit: 'in' }),
          numField('Grid left', p.originX, (v) => ed('ox', () => (p.originX = v)), { min: -10, max: 60, step: 0.125, unit: 'in' }),
          numField('Grid top', p.originY, (v) => ed('oy', () => (p.originY = v)), { min: -10, max: 60, step: 0.125, unit: 'in' }),
          h(
            'div',
            { class: 'btn-row' },
            btn('Centre on quilt', () => {
              ed('ctr', () => {
                p.originX = (q.width - (p.cols * p.blockW + (p.cols - 1) * p.sashing)) / 2;
                p.originY = (q.height - (p.rows * p.blockH + (p.rows - 1) * p.sashing)) / 2;
              });
              rerender();
            }),
            btn('Fill quilt', () => {
              ed('fill', () => {
                p.blockW = (q.width - (p.cols - 1) * p.sashing) / p.cols;
                p.blockH = (q.height - (p.rows - 1) * p.sashing) / p.rows;
                p.originX = 0;
                p.originY = 0;
              });
              rerender();
            }),
          ),
        ),
      ];
      break;
    }
    case 'border': {
      const p = el.params;
      body = [
        section(
          'Pattern',
          pick(p.patternId, (id) => (p.patternId = id)),
          numField('Border width', p.width, (v) => ed('w', () => (p.width = Math.max(0.5, v))), { min: 1, max: 16, step: 0.25, unit: 'in' }),
          numField('Distance from edge', p.inset, (v) => ed('i', () => (p.inset = Math.max(0, v))), { min: 0, max: 12, step: 0.125, unit: 'in' }),
          numField('Target repeat length', p.repeatLength, (v) => ed('rl', () => (p.repeatLength = Math.max(0.5, v))), { min: 2, max: 30, step: 0.25, unit: 'in', hint: 'Adjusted so each side holds whole repeats' }),
        ),
        section(
          'Sides',
          checkField('Top', p.top, (v) => ed('t', () => (p.top = v))),
          checkField('Right', p.right, (v) => ed('r', () => (p.right = v))),
          checkField('Bottom', p.bottom, (v) => ed('b', () => (p.bottom = v))),
          checkField('Left', p.left, (v) => ed('l', () => (p.left = v))),
        ),
      ];
      break;
    }
    case 'motif': {
      const p = el.params;
      const pat = app.lookup(p.patternId);
      body = [
        section(
          'Pattern',
          pick(p.patternId, (id) => (p.patternId = id)),
          numField('Width', p.w, (v) => ed('w', () => (p.w = Math.max(0.25, v))), { min: 1, max: 80, step: 0.25, unit: 'in' }),
          numField('Height', p.h, (v) => ed('h', () => (p.h = Math.max(0.25, v))), { min: 1, max: 80, step: 0.25, unit: 'in' }),
          numField('Rotation', p.rotation, (v) => ed('rot', () => (p.rotation = v)), { min: -180, max: 180, step: 1, unit: '°' }),
          checkField('Mirror', p.mirror, (v) => ed('m', () => (p.mirror = v))),
        ),
        section(
          'Position',
          numField('Left', p.x, (v) => ed('x', () => (p.x = v)), { step: 0.125, unit: 'in', min: -20, max: 140 }),
          numField('Top', p.y, (v) => ed('y', () => (p.y = v)), { step: 0.125, unit: 'in', min: -20, max: 140 }),
          h(
            'div',
            { class: 'btn-row' },
            btn('Centre on quilt', () => {
              ed('c', () => {
                p.x = (q.width - p.w) / 2;
                p.y = (q.height - p.h) / 2;
              });
              rerender();
            }),
            btn('True proportions', () => {
              ed('ar', () => (p.h = p.w * (pat?.aspect ?? 1)));
              rerender();
            }),
          ),
        ),
        section(
          'Knock out background',
          selectField('Shape', p.knockout ?? 'none', [
            ['none', 'Off — stitch over it'],
            ['oval', 'Oval'],
            ['box', 'Box'],
          ], (v) => {
            ed('ko', () => (p.knockout = v));
            rerender();
          }),
          p.knockout && p.knockout !== 'none'
            ? [
                numField('Gap around motif', p.knockoutMargin ?? 0.5, (v) => ed('kom', () => (p.knockoutMargin = Math.max(0, v))), { min: 0, max: 4, step: 0.125, unit: 'in' }),
                checkField('Echo around it (fewer tie-offs)', p.knockoutEcho !== false, (v) => ed('koe', () => (p.knockoutEcho = v))),
              ]
            : null,
        ),
      ];
      break;
    }
    case 'rows': {
      body = rowsPanel(app, rerender);
      break;
    }
    case 'area': {
      const p = el.params;
      body = [
        section(
          'Custom area',
          selectField<'keepout' | 'fill'>('Inside the area', p.mode, [
            ['keepout', 'Leave empty (custom quilting)'],
            ['fill', 'Fill with a pattern'],
          ], (v) => {
            ed('mode', () => (p.mode = v));
            rerender();
          }),
          p.mode === 'fill'
            ? [
                pick(p.patternId, (id) => (p.patternId = id)),
                numField('Repeat width', p.repeatWidth, (v) => ed('arw', () => (p.repeatWidth = Math.max(0.5, v))), { min: 1, max: 24, step: 0.25, unit: 'in' }),
                numField('Row height', p.rowHeight, (v) => ed('arh', () => (p.rowHeight = Math.max(0.25, v))), { min: 0.5, max: 18, step: 0.25, unit: 'in' }),
              ]
            : null,
          checkField('Stitch around the edge', p.outline, (v) => ed('aout', () => (p.outline = v))),
          checkField('Rows travel along the edge instead of tying off', p.echo, (v) => ed('aecho', () => (p.echo = v))),
        ),
      ];
      break;
    }
    case 'freehand': {
      const p = el.params;
      const pts = p.paths.reduce((s, l) => s + l.length, 0);
      body = [
        section(
          'Freehand line',
          h('p', { class: 'muted small' }, `${p.paths.length} line(s), ${pts} points`),
          h(
            'div',
            { class: 'btn-row' },
            btn('Reverse direction', () => ed('rev', () => (p.paths = p.paths.map((l) => l.slice().reverse()).reverse()))),
            btn('Close shape', () =>
              ed('close', () => (p.paths = p.paths.map((l) => (l.length > 2 ? [...l, l[0]] : l)))),
            ),
          ),
        ),
      ];
      break;
    }
  }
  clear(root, ...common, ...body, actions);
}

function planSummary(app: App) {
  const p = app.plan;
  const stat = (label: string, value: string, sub?: string) =>
    h('div', { class: 'stat' }, h('span', { class: 'stat-label' }, label), h('span', { class: 'stat-value' }, value), sub ? h('span', { class: 'stat-sub' }, sub) : null);
  return h(
    'div',
    { class: 'stats' },
    stat('Sewing time', formatDuration(p.seconds), `${app.settings.stitchSpeed} in/min`),
    stat('Thread', `${fmt(p.topYards, 0)} yd`, 'top, about the same in bobbin'),
    stat('Bobbins', fmt(p.bobbins, 1), `${app.settings.bobbinYards} yd each`),
    stat('Passes', String(p.passes.length), `${fmt(app.settings.throatDepth)}″ deep fields`),
    stat('Stitches', p.stitches.toLocaleString(), `${app.settings.spi} spi`),
    stat('Tie-offs', String(p.tieOffs), `${fmt(p.travelLength, 0)}″ of jumps`),
  );
}

// ------------------------------------------------------------------ sew console

export function renderSew(app: App, root: HTMLElement) {
  const st = app.machine;
  const pass = app.plan.passes[app.currentPass];
  const done = new Set(app.project.progress.completedPasses);
  const running = st.state === 'running';
  const paused = st.state === 'paused';
  const jobPct = app.activeJob && app.activeJob.stitchLength ? Math.min(1, app.jobStitched / app.activeJob.stitchLength) : 0;
  const totalDone = app.plan.passes.filter((p) => done.has(p.index)).reduce((s, p) => s + p.stitchLength, 0);
  const totalPct = app.plan.stitchLength ? Math.min(1, (totalDone + app.jobStitched) / app.plan.stitchLength) : 0;
  const remainingSec = app.plan.seconds * (1 - totalPct);
  const bobPct = Math.max(0, app.bobbinRemaining / app.bobbinCapacityInches);

  const connBox = h(
    'div',
    { class: 'conn ' + st.state },
    h('span', { class: 'led' }),
    h('div', null, h('b', null, app.connected ? app.driver?.label ?? 'Machine' : 'Not connected'), h('small', null, st.message ?? stateLabel(st.state))),
    app.connected
      ? btn('', () => void app.disconnect(), { icon: 'plug', kind: 'ghost', title: 'Disconnect' })
      : btn('Connect', () => void app.connect(), { icon: 'plug', kind: 'primary' }),
  );

  const passNav = h(
    'div',
    { class: 'pass-nav' },
    iconBtn('left', 'Previous pass', () => app.setPass(app.currentPass - 1), app.currentPass === 0 || !!app.activeJob),
    h(
      'div',
      { class: 'pass-title' },
      h('b', null, pass ? `${app.rowsElement ? 'Row' : 'Pass'} ${app.currentPass + 1} of ${app.plan.passes.length}` : 'No passes'),
      pass
        ? h(
            'small',
            null,
            done.has(pass.index) ? '✓ sewn' : pass.index === 0 ? 'Start at the top of the quilt' : `Advance quilt ${fmt(pass.advanceBefore)}″ before sewing`,
          )
        : null,
    ),
    iconBtn('right', 'Next pass', () => app.setPass(app.currentPass + 1), app.currentPass >= app.plan.passes.length - 1 || !!app.activeJob),
  );

  const caps = app.driver?.caps;
  const canSew = !app.connected || caps?.sew !== false;
  // safety gate: what must happen before this pass can start (checked again when Sew is pressed)
  const gate = pass && !running && !paused ? app.sewProblems(app.currentPass) : [];
  // in row by row the Row by row section above already says to mark the corners
  const sayGate = gate.length && !(app.rowsElement && !app.rowsElement.params.marks[app.currentPass]);
  const gateBox = sayGate
    ? h(
        'div',
        { class: 'sew-gate' },
        h('b', null, app.rowsElement ? `Before row ${app.currentPass + 1} can sew` : `Before pass ${app.currentPass + 1} can sew`),
        h('p', { class: 'small' }, gate[0].text),
        gate[0].fix && !app.rowMark && !app.rowsElement ? btn(gate[0].fix.label, gate[0].fix.run, { icon: 'needle', kind: 'primary' }) : null,
      )
    : null;
  const rowWord = app.rowsElement ? 'row' : 'pass';
  const big = h(
    'div',
    { class: 'big-controls' },
    running
      ? h('button', { class: 'big pause', onclick: () => app.pause() }, icon('pause', 28), h('span', null, 'Pause'))
      : h(
          'button',
          {
            class: 'big go' + (gate.length && !paused ? ' locked' : ''),
            onclick: () => void app.startPass(),
            disabled: !app.connected || !pass || !canSew,
            title: gate.length ? 'Locked until the steps above are done' : '',
          },
          icon(gate.length && !paused ? 'lock' : 'play', 28),
          h(
            'span',
            null,
            !canSew ? 'Listen-only' : paused ? (app.trimWaiting ? 'Trimmed – continue' : 'Resume') : gate.length ? 'Mark corners first' : app.startAt ? 'Sew from mark' : `Sew ${rowWord} ${app.currentPass + 1}`,
          ),
        ),
    h('button', { class: 'big stop', onclick: () => app.stop(), disabled: !running && !paused }, icon('stop', 24), h('span', null, 'Stop')),
  );

  const speed = h('input', { type: 'range', min: '0.2', max: '1.5', step: '0.05', value: String(speedFactor) }) as HTMLInputElement;
  const speedLbl = h('span', { class: 'mono' }, `${Math.round(speedFactor * 100)}%`);
  speed.addEventListener('input', () => {
    speedFactor = parseFloat(speed.value);
    speedLbl.textContent = `${Math.round(speedFactor * 100)}%`;
    app.driver?.setSpeedFactor(speedFactor);
  });

  const progress = h(
    'div',
    { class: 'progress-block' },
    bar(app.rowsElement ? 'This row' : 'This pass', jobPct, app.activeJob ? `${fmt(app.jobStitched / 36, 1)} / ${fmt(app.activeJob.stitchLength / 36, 1)} yd` : '—'),
    bar('Whole quilt', totalPct, `${formatDuration(remainingSec)} left`),
    bar('Bobbin (estimate)', bobPct, `${fmt(Math.max(0, app.bobbinRemaining) / 36, 0)} yd left`, bobPct < 0.1 ? 'low' : ''),
    h(
      'div',
      { class: 'bobbin-row' },
      h('span', { class: 'muted small' }, 'New bobbin'),
      h(
        'div',
        { class: 'seg' },
        ([[1, 'Full'], [0.75, '¾'], [0.5, '½'], [0.25, '¼']] as [number, string][]).map(([f, l]) =>
          h('button', { onclick: () => app.newBobbin(f), title: f === 1 ? 'A full bobbin went in' : `A bobbin about ${l} full went in` }, l),
        ),
      ),
      btn('Ran out', () => app.bobbinRanOut(), { kind: 'ghost', title: 'The bobbin just ran out: if it went in full, Threadline learns how much a full bobbin holds' }),
    ),
  );

  const jogStep = h(
    'div',
    { class: 'seg' },
    [0.05, 0.25, 1, 4].map((s) =>
      h('button', { class: s === jogSize ? 'on' : '', onclick: () => ((jogSize = s), renderSew(app, root)) }, `${s}″`),
    ),
  );
  const can = app.connected && !running;
  const canJog = can && caps?.jog !== false;
  const jog = (dx: number, dy: number) => app.driver?.jog(dx * jogSize, dy * jogSize);
  const jogPad = h(
    'div',
    { class: 'jog' },
    h('span'),
    iconBtn('up', 'Jog back (away from you)', () => jog(0, -1), !canJog),
    h('span'),
    iconBtn('left', 'Jog left', () => jog(-1, 0), !canJog),
    iconBtn('needle', st.needleDown ? 'Needle up' : 'Needle down', () => app.driver?.setNeedle(!st.needleDown), !can || caps?.needle === false),
    iconBtn('right', 'Jog right', () => jog(1, 0), !canJog),
    h('span'),
    iconBtn('down', 'Jog forward (toward you)', () => jog(0, 1), !canJog),
    h('span'),
  );
  const hq = app.headQuilt;

  clear(
    root,
    connBox,
    basteSection(app, canSew),
    passNav,
    // marking the row comes first: it is the first thing to do for every row
    app.rowsElement || app.rowMark ? h('div', { class: 'rows-sew' }, ...rowsPanel(app, () => renderSew(app, root), true)) : null,
    gateBox,
    big,
    h('div', { class: 'speed' }, h('span', null, 'Speed'), speed, speedLbl),
    progress,
    section(
      'Position',
      h(
        'div',
        { class: 'readout mono' },
        h('span', null, `X ${fmt(hq.x)}″`),
        h('span', null, `Y ${fmt(hq.y)}″`),
        h('span', { class: 'muted' }, st.needleDown ? 'needle ↓' : 'needle ↑'),
      ),
      jogStep,
      jogPad,
      h(
        'div',
        { class: 'btn-row wrap' },
        btn('Go to start', () => app.goToPassStart(), { icon: 'flag', disabled: !can || caps?.moveTo === false }),
        btn(app.tool === 'sewFrom' ? 'Click a line…' : 'Sew from here', () => app.setTool(app.tool === 'sewFrom' ? 'select' : 'sewFrom'), {
          icon: 'target',
          kind: app.tool === 'sewFrom' ? 'on' : '',
          title: 'Restart from a point on this row, e.g. after a thread break',
        }),
        app.teaching
          ? btn('Stop recording', () => app.stopTeach(), { icon: 'stop', kind: 'danger' })
          : btn('Record head path', () => app.startTeach(), { icon: 'record', disabled: !app.connected, title: 'Move the head by hand to draw a freehand line' }),
      ),
    ),
  );
}

let speedFactor = 1;
let jogSize = 0.25;
export const getJogSize = () => jogSize;

function bar(label: string, pct: number, text: string, cls = '') {
  return h(
    'div',
    { class: 'bar ' + cls },
    h('div', { class: 'bar-top' }, h('span', null, label), h('span', { class: 'muted' }, text)),
    h('div', { class: 'bar-track' }, h('div', { class: 'bar-fill', style: `width:${(pct * 100).toFixed(1)}%` })),
  );
}

function stateLabel(s: string) {
  return { disconnected: 'Choose a machine in Machine settings, then connect', connecting: 'Connecting…', idle: 'Ready', running: 'Sewing', paused: 'Paused', moving: 'Moving', error: 'Error' }[s] ?? s;
}

export function updateSewLive(app: App, root: HTMLElement) {
  // cheap live refresh of the readout and bars without rebuilding controls
  const hq = app.headQuilt;
  const r = $('.readout', root);
  if (r) {
    r.children[0].textContent = `X ${fmt(hq.x)}″`;
    r.children[1].textContent = `Y ${fmt(hq.y)}″`;
    r.children[2].textContent = app.machine.needleDown ? 'needle ↓' : 'needle ↑';
  }
}

// ------------------------------------------------------------------ row by row

const CORNER_NAMES = ['first', 'second', 'third', 'fourth'];

/** Row-by-row controls, shared by the Design inspector and the Sew console. */
function rowsPanel(app: App, rerender: () => void, sewing = false): HTMLElement[] {
  const el = app.rowsElement;
  const m = app.rowMark;
  const out: HTMLElement[] = [];

  if (m) {
    out.push(
      section(
        `Mark row ${m.row + 1}: corner ${Math.min(4, m.pts.length + 1)} of 4`,
        h(
          'div',
          { class: 'corner-chips' },
          CORNER_NAMES.map((_n, i) => h('span', { class: 'chip' + (i < m.pts.length ? ' ok' : i === m.pts.length ? ' cur' : '') }, i < m.pts.length ? '✓' : String(i + 1))),
        ),
        h(
          'p',
          { class: 'muted small' },
          app.connected
            ? `Move the needle to the ${CORNER_NAMES[m.pts.length] ?? ''} corner of the row and press the handle button, the button below, or M. Corners can be marked in any order.`
            : 'Click the four corners of the row on the quilt picture. Connect to the machine to mark them with the needle instead.',
        ),
        h(
          'div',
          { class: 'btn-row' },
          btn('Mark corner', () => app.captureNeedlePoint(), { icon: 'needle', kind: 'primary', disabled: !app.connected }),
          btn('Undo', () => app.undoRowCorner(), { disabled: !m.pts.length }),
          btn('Cancel', () => app.setTool('select'), { kind: 'ghost' }),
        ),
      ),
    );
  }

  if (!el) {
    if (!m)
      out.push(
        section(
          'Row by row',
          h('div', { class: 'btn-row' }, btn('Mark row 1 corners', () => app.startRowMarking(0), { icon: 'needle', kind: 'primary' })),
        ),
      );
    return out;
  }

  const p = el.params;
  const preview = app.rows;
  const lay = preview?.marked ? preview : null;
  const q = app.project.quilt;
  const done = new Set(app.project.progress.completedPasses);
  const ed = (k: string, fn: () => void) => edit(app, 'rows' + k, fn, 'rows');
  const after = (fn: () => void) => () => {
    fn();
    rerender();
  };

  // what to do next
  if (!m) {
    const cur = app.currentPass;
    const curRow = lay?.rows[cur];
    let next: HTMLElement;
    if (!lay) next = h('p', null, 'Start by marking the four corners of the first row.');
    else if (curRow && !curRow.marked && cur > 0)
      next = h('p', null, `Advance the quilt, then mark row ${cur + 1}’s corners so the pattern lines up with row ${cur}.`);
    else if (curRow && done.has(cur) && lay.rows[cur + 1])
      next = h('p', null, `Row ${cur + 1} is sewn. Advance the quilt and mark row ${cur + 2}.`);
    else if (curRow) next = h('p', null, `Row ${cur + 1} is ready to sew.`);
    else next = h('p', null, 'All rows are laid out.');
    const nextRow = curRow && done.has(cur) ? cur + 1 : curRow && !curRow.marked ? cur : null;
    out.push(
      section(
        'Row by row',
        h('div', { class: 'row-next' }, next),
        h(
          'div',
          { class: 'btn-row wrap' },
          !lay
            ? btn('Mark row 1 corners', () => app.startRowMarking(0), { icon: 'needle', kind: 'primary' })
            : nextRow !== null && lay.rows[nextRow]
              ? btn(`Mark row ${nextRow + 1} corners`, () => app.startRowMarking(nextRow), { icon: 'needle', kind: 'primary' })
              : null,
          lay && curRow && !done.has(cur) && sewing
            ? btn(`Row ${cur + 1} finished`, () => {
                app.markPassDone(cur, true);
                if (lay.rows[cur + 1]) app.setPass(cur + 1);
              }, { icon: 'check', title: 'Use this when the row was sewn some other way (for example from Creative Studio)' })
            : null,
        ),
      ),
    );
  }

  const more: HTMLElement[] = [];
  more.push(
    section(
      'Pattern',
      patternPicker(app, p.patternId, (id) => {
        ed('pat', () => (p.patternId = id));
        rerender();
      }),
      numField('Quilt length', q.height, (v) => ed('len', () => (q.height = Math.max(1, v))), { step: 0.5, unit: 'in', commit: true, hint: 'Top to bottom, the direction the quilt rolls' }),
      lay
        ? null
        : numField('Row depth', p.depth, (v) => ed('depth', () => (p.depth = Math.max(1, Math.min(app.settings.throatDepth, v)))), {
            step: 0.25,
            unit: 'in',
            commit: true,
            hint: 'Planned front-to-back size of each row, for the preview. Marking row 1’s corners sets the real size.',
          }),
      numField('Repeats across', p.repeats || (preview?.repeats ?? 0), (v) => ed('rep', () => (p.repeats = Math.max(0.5, v))), {
        step: 0.5,
        min: 0.5,
        commit: true,
        hint: 'How many times the pattern repeats across the row',
      }),
      preview
        ? h(
            'p',
            { class: 'muted small' },
            `Each repeat is ${fmt(preview.width / Math.max(0.5, preview.repeats), 2)}″ wide × ${fmt(preview.rowHeight, 2)}″ deep. ` +
              `More repeats = a smaller, denser pattern; fewer = bigger. Natural shape: ${naturalRepeats(preview.width, preview.rowHeight, app.lookup(p.patternId))} across.`,
          )
        : null,
      h(
        'div',
        { class: 'btn-row' },
        btn('−', after(() => ed('rep', () => (p.repeats = Math.max(1, Math.round((p.repeats || preview?.repeats || 1) - 1))))), { title: 'Bigger pattern (fewer repeats)' }),
        btn('+', after(() => ed('rep', () => (p.repeats = Math.round((p.repeats || preview?.repeats || 1) + 1)))), { title: 'Smaller pattern (more repeats)' }),
        p.repeats ? btn('Natural shape', after(() => ed('rep', () => (p.repeats = 0))), { kind: 'ghost' }) : null,
      ),
      numField('Stagger alternate rows', p.stagger, (v) => ed('stag', () => (p.stagger = Math.max(0, Math.min(1, v)))), { min: 0, max: 1, step: 0.05, unit: '×', commit: true }),
      checkField('Flip alternate rows left-right', p.flipAltH, (v) => ed('fh', () => (p.flipAltH = v))),
      checkField('Flip alternate rows upside down', p.flipAltV, (v) => ed('fv', () => (p.flipAltV = v))),
      checkField('Sew alternate rows right to left', p.serpentine, (v) => ed('serp', () => (p.serpentine = v))),
      checkField('Equal rows (fill the quilt length exactly)', p.evenRows !== false, (v) => {
        ed('even', () => (p.evenRows = v));
        rerender();
      }, 'All rows the same depth, chosen so they add up to the quilt length: no short last row'),
      p.evenRows !== false ? null : selectField<'clip' | 'fit'>('Short last row', p.lastRow, [
        ['clip', 'Cut the pattern off'],
        ['fit', 'Squash the pattern to fit'],
      ], (v) => {
        ed('last', () => (p.lastRow = v));
        rerender();
      }),
    ),
  );

  if (lay) {
    more.push(
      section(
        `Rows (${lay.rows.length})`,
        h('p', { class: 'muted small' }, `Row 1 is ${fmt(lay.width, 1)}″ wide and ${fmt(lay.rowHeight)}″ deep. Rows not marked yet copy the last marked row.`),
        h(
          'ol',
          { class: 'pass-list clickable rows-list' },
          lay.rows.map((r) =>
            h(
              'li',
              { class: (r.index === app.currentPass ? 'cur ' : '') + (done.has(r.index) ? 'done' : ''), onclick: () => app.setPass(r.index) },
              h('b', null, `${done.has(r.index) ? '✓ ' : ''}Row ${r.index + 1}`),
              h('span', { class: r.marked ? 'ok' : 'muted' }, r.marked ? 'marked' : 'predicted'),
              h('span', { class: 'muted' }, `${fmt(r.height)}″`),
              iconBtn('needle', r.marked ? `Mark row ${r.index + 1} again` : `Mark row ${r.index + 1}`, () => app.startRowMarking(r.index), r.index > 0 && !p.marks[0]),
              r.marked && r.index > 0 ? iconBtn('trash', 'Forget these corners', () => app.clearRowMarks(r.index)) : h('span'),
            ),
          ),
        ),
        h('div', { class: 'btn-row' }, btn('Start over', () => app.clearRowMarks(0), { kind: 'ghost', title: 'Forget all marked corners' })),
      ),
    );
  }
  if (sewing)
    // while sewing, marking the row comes first; pattern size and the rows list fold away
    out.push(
      h(
        'details',
        { class: 'fold' },
        h('summary', null, 'Pattern size and rows list'),
        ...more,
        h('div', { class: 'btn-row' }, btn('Reset progress', () => app.resetProgress(), { kind: 'ghost', title: 'Mark every row as not sewn' })),
      ),
    );
  else out.push(...more);
  return out;
}

// ------------------------------------------------------------------ handle button

function handleSection(app: App) {
  const s = app.settings;
  const sim = app.settings.driver === 'simulator';
  return section(
    'Handle button',
    sim
      ? h('p', { class: 'muted small' }, 'The virtual machine’s handle button is the M key or “Mark corner”.')
      : h(
          'p',
          { class: 'muted small' },
          s.handleInput !== null
            ? `Learned: controller input ${s.handleInput}. Pressing it marks the next point.`
            : 'Teach Threadline which button on the handles marks points: press Learn, then press the button once.',
        ),
    sim
      ? null
      : h(
          'div',
          { class: 'btn-row' },
          app.learningHandle
            ? btn('Waiting for the button… (cancel)', () => app.learnHandle(false), { kind: 'on' })
            : btn(s.handleInput !== null ? 'Learn again' : 'Learn handle button', () => app.learnHandle(true), { icon: 'target', disabled: !app.connected }),
          s.handleInput !== null ? btn('Forget', () => app.forgetHandle(), { kind: 'ghost' }) : null,
        ),
  );
}

// ------------------------------------------------------------------ basting

function basteSection(app: App, canSew: boolean) {
  const on = app.basting;
  return h(
    'div',
    { class: 'baste-bar' + (on ? ' on' : '') },
    on
      ? btn('Stop baste', () => app.stopBaste(), { icon: 'stop', kind: 'danger' })
      : btn('Start baste', () => app.startBaste(), {
          icon: 'needle',
          disabled: !app.connected || !canSew || !app.canBaste || !!app.activeJob,
          title: app.connected && !app.canBaste ? 'This connection can’t baste yet' : 'Guide the head by hand; the machine stitches at the basting length',
        }),
    numField('SPI', app.settings.basteSpi, (v) => app.setBasteSpi(v), { step: 1, unit: 'spi', commit: true }),
  );
}
