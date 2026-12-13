// Tiny DOM helpers (no framework needed).
import { Pattern } from '../core/patterns';

type Attrs = Record<string, unknown> & { class?: string; style?: string };
type Child = Node | string | number | null | undefined | false | Child[];

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs | null = null, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (attrs)
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
      else if (k === 'class') el.className = String(v);
      else if (k === 'html') el.innerHTML = String(v);
      else if (k in el && typeof v !== 'string') (el as unknown as Record<string, unknown>)[k] = v;
      else el.setAttribute(k, v === true ? '' : String(v));
    }
  append(el, children);
  return el;
}

function append(el: Node, children: Child[]) {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else el.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export const $ = <T extends Element = HTMLElement>(sel: string, root: ParentNode = document) => root.querySelector(sel) as T;

export function clear(el: Element, ...children: Child[]) {
  el.replaceChildren();
  append(el, children);
}

/** Inline SVG icon set (stroke icons, 20px). */
const ICONS: Record<string, string> = {
  undo: 'M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11',
  redo: 'm15 14 5-5-5-5M20 9H9.5a5.5 5.5 0 0 0 0 11H13',
  play: 'M7 4v16l13-8z',
  pause: 'M8 4v16M16 4v16',
  stop: 'M6 6h12v12H6z',
  plus: 'M12 5v14M5 12h14',
  trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3',
  copy: 'M8 8h12v12H8zM4 16V4h12',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  eyeoff: 'M3 3l18 18M10.6 10.6a3 3 0 0 0 4.2 4.2M9.9 5.2A10 10 0 0 1 12 5c6 0 10 7 10 7a17 17 0 0 1-3.1 3.9M6.6 6.6C3.9 8.4 2 12 2 12s4 7 10 7a9.7 9.7 0 0 0 5.4-1.6',
  up: 'm6 15 6-6 6 6',
  down: 'm6 9 6 6 6-6',
  left: 'm15 6-6 6 6 6',
  right: 'm9 6 6 6-6 6',
  fit: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5',
  select: 'M5 3l14 8-6 2-2 6z',
  hand: 'M8 13V5.5a1.5 1.5 0 0 1 3 0V12m0-7.5a1.5 1.5 0 0 1 3 0V12m0-5.5a1.5 1.5 0 0 1 3 0V14a6 6 0 0 1-6 6h-1a6 6 0 0 1-5-2.7L3.5 14a1.5 1.5 0 0 1 2.5-1.7L8 15',
  pen: 'M4 20l4-1 11-11-3-3L5 16zM14 6l3 3',
  ditch: 'M4 20 10 8l4 6 6-10M4 20h16',
  boundary: 'M5 5h14v14H5zM5 5l14 14',
  target: 'M12 2v4M12 18v4M2 12h4M18 12h4M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
  needle: 'M12 2v14M9 19a3 3 0 1 0 6 0c0-2-3-3-3-3s-3 1-3 3z',
  save: 'M5 3h11l3 3v15H5zM8 3v5h7M8 21v-7h8v7',
  open: 'M3 7h6l2 2h10v10H3zM3 7V5h6',
  download: 'M12 4v11m-5-5 5 5 5-5M4 20h16',
  sun: 'M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10zM12 1v2M12 21v2M4.2 4.2l1.4 1.4M18.4 18.4l1.4 1.4M1 12h2M21 12h2M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4',
  moon: 'M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z',
  plug: 'M9 2v6M15 2v6M6 8h12v4a6 6 0 0 1-12 0zM12 18v4',
  record: 'M12 18a6 6 0 1 0 0-12 6 6 0 0 0 0 12z',
  check: 'm5 12 5 5 9-10',
  bobbin: 'M6 4h12M6 20h12M8 4v16M16 4v16M8 9h8M8 15h8',
  layers: 'm12 3 9 5-9 5-9-5zM3 13l9 5 9-5',
  grid: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  quilt: 'M3 3h18v18H3zM3 9h18M3 15h18M9 3v18M15 3v18',
  cog: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 0 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 0 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 0 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 0 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z',
  upload: 'M12 20V9m-5 5 5-5 5 5M4 4h16',
  home: 'M3 11 12 3l9 8M5 10v10h14V10',
  flag: 'M5 21V4h11l-2 4 2 4H5',
  scribble: 'M3 17c3-7 5-7 6-3s3 3 5-2 4-5 7 0',
  bezier: 'M4 20C4 10 20 14 20 4M2 20h4M18 4h4',
  shapes: 'M7 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM14 14h7v7h-7zM3 21l4-7 4 7z',
  flipH: 'M12 3v18M8 7l-5 5 5 5zM16 7l5 5-5 5z',
  flipV: 'M3 12h18M7 8l5-5 5 5zM7 16l5 5 5-5z',
  rotate: 'M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7',
  join: 'M4 7h6a4 4 0 0 1 4 4v2a4 4 0 0 0 4 4h2M4 17h4M16 7h4',
  lock: 'M6 11h12v10H6zM8 11V8a4 4 0 0 1 8 0v3',
  scissors: 'M6 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM8.1 8.1 20 20M8.1 15.9 20 4M14.5 12l-1-1',
  move: 'M12 2v20M2 12h20M12 2l-3 3M12 2l3 3M12 22l-3-3M12 22l3-3M2 12l3-3M2 12l3 3M22 12l-3-3M22 12l-3 3',
  close: 'M6 6l12 12M18 6 6 18',
};

export function icon(name: string, size = 18): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('class', 'icon');
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', ICONS[name] ?? '');
  p.setAttribute('fill', name === 'play' || name === 'record' ? 'currentColor' : 'none');
  p.setAttribute('stroke', 'currentColor');
  p.setAttribute('stroke-width', '2');
  p.setAttribute('stroke-linecap', 'round');
  p.setAttribute('stroke-linejoin', 'round');
  svg.appendChild(p);
  return svg;
}

/** SVG preview of a pattern; edge-to-edge patterns show two chained repeats. */
export function patternThumb(p: Pattern, repeats = p.use === 'e2e' ? 2 : 1): string {
  const ar = Math.min(Math.max(p.aspect, 0.25), 2);
  const W = repeats;
  const H = ar * (p.use === 'e2e' ? 1 : 1);
  const d = [];
  for (let r = 0; r < repeats; r++)
    for (const l of p.paths) {
      if (l.length < 2) continue;
      d.push('M' + l.map((pt) => `${((pt.x + r) * 100).toFixed(1)} ${(pt.y * H * 100).toFixed(1)}`).join('L'));
    }
  const pad = 8;
  return `<svg viewBox="${-pad} ${-pad} ${W * 100 + pad * 2} ${H * 100 + pad * 2}" preserveAspectRatio="xMidYMid meet"><path d="${d.join(' ')}" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/></svg>`;
}

export function download(name: string, text: string, type = 'text/plain') {
  const a = h('a', { href: URL.createObjectURL(new Blob([text], { type })), download: name });
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
    a.remove();
  }, 1000);
}

export function pickFile(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const inp = h('input', { type: 'file', accept }) as HTMLInputElement;
    inp.onchange = () => resolve(inp.files?.[0] ?? null);
    inp.click();
  });
}

export function pickFiles(accept: string): Promise<File[]> {
  return new Promise((resolve) => {
    const inp = h('input', { type: 'file', accept, multiple: true }) as HTMLInputElement;
    inp.onchange = () => resolve([...(inp.files ?? [])]);
    inp.click();
  });
}

export const fmt = (n: number, d = 2) => (Math.round(n * 10 ** d) / 10 ** d).toString();

/** An in-page message box (browser pop-ups are blocked in some viewers). */
export function showModal(opts: {
  title: string;
  body: Child[];
  actions: { label: string; kind?: string; run?: () => void }[];
  tone?: 'stop' | 'info';
}) {
  document.querySelector('.modal-back')?.remove();
  const close = () => {
    back.remove();
    window.removeEventListener('keydown', onKey, true);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === 'Enter') {
      // Enter = the main button (after any field has taken its value)
      e.preventDefault();
      e.stopPropagation();
      const main = opts.actions.find((a) => a.kind === 'primary') ?? opts.actions[opts.actions.length - 1];
      setTimeout(() => (close(), main?.run?.()), 0);
    }
  };
  const back = h(
    'div',
    { class: 'modal-back', onclick: (e: Event) => e.target === back && close() },
    h(
      'div',
      { class: 'modal ' + (opts.tone ?? 'info'), role: 'alertdialog', 'aria-modal': 'true' },
      h('h2', null, opts.title),
      h('div', { class: 'modal-body' }, ...opts.body),
      h(
        'div',
        { class: 'btn-row wrap modal-actions' },
        opts.actions.map((a) =>
          h('button', { class: 'btn ' + (a.kind ?? ''), onclick: () => (close(), a.run?.()) }, a.label),
        ),
      ),
    ),
  );
  window.addEventListener('keydown', onKey, true);
  document.body.append(back);
  (back.querySelector('.modal-actions .btn') as HTMLElement | null)?.focus();
}
