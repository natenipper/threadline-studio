// Row-by-row quilting, the way Creative Studio does it on a frame: the
// quilter marks the four corners of the row with the needle, types the quilt
// length, and the pattern is fitted into that row and repeated down the
// quilt. After each row is sewn and the quilt advanced, the next row's
// corners are marked so the row is fitted to them, even if the quilt shifted
// or rolled a little crooked.
//
// In quilt coordinates every row is a plain rectangle stacked below the last
// one (x 0..width, y top..top+height). Only the mapping to the machine uses
// the marked corners (bilinear, so all four corners are hit exactly). That
// keeps everything else, such as borders and custom areas, in ordinary quilt
// coordinates: each row simply sews the part of them that falls in its band.

import { Polyline, Vec, applyAll, clipAll, compose, dist, lerp, rectPolygon, scale, translate } from './geometry';
import { Pattern } from './patterns';

export interface RowQuad {
  tl: Vec;
  tr: Vec;
  br: Vec;
  bl: Vec;
}

export interface BasteParams {
  /** Baste the quilt edges: top in the first row, both sides in every row, bottom in the last. */
  on: boolean;
  /** Stitches per inch for basting (long stitches). */
  spi: number;
  /** Distance in from the marked edge. */
  inset: number;
}

export interface RowsParams {
  patternId: string;
  /** Pattern repeats across the row; 0 = choose from the pattern's proportions. */
  repeats: number;
  /** Planned row depth, used to preview the quilt before row 1 is marked. */
  depth: number;
  /** Shift alternate rows by this fraction of a repeat. */
  stagger: number;
  flipAltH: boolean;
  flipAltV: boolean;
  /** Sew alternate rows right-to-left so each row starts where the last ended. */
  serpentine: boolean;
  /** A short last row: cut the pattern off ('clip') or squash it to fit ('fit'). */
  lastRow: 'clip' | 'fit';
  baste: BasteParams;
  /** Marked corners per row (machine coordinates); null = not marked yet. */
  marks: (RowQuad | null)[];
}

export const DEFAULT_BASTE: BasteParams = { on: false, spi: 4, inset: 0.25 };

export interface RowInfo {
  index: number;
  /** Corners in machine coordinates: marked, or predicted from the last marked row. */
  quad: RowQuad;
  marked: boolean;
  /** Quilt y of the top of this row, and its height. */
  top: number;
  height: number;
  /** Pattern height as a fraction of this row's height (> 1 = cut off at the bottom). */
  patternScale: number;
}

export interface RowLayout {
  /** True when row 1 has been marked; otherwise this is a preview from the planned depth. */
  marked: boolean;
  rowHeight: number;
  width: number;
  repeats: number;
  rows: RowInfo[];
}

export const quadHeight = (q: RowQuad) => (dist(q.tl, q.bl) + dist(q.tr, q.br)) / 2;
export const quadWidth = (q: RowQuad) => (dist(q.tl, q.tr) + dist(q.bl, q.br)) / 2;

/** Put four clicked points in TL, TR, BR, BL order, whatever order they were marked in. */
export function sortCorners(pts: Vec[]): RowQuad {
  const byY = pts.slice(0, 4).sort((a, b) => a.y - b.y);
  const [tl, tr] = byY.slice(0, 2).sort((a, b) => a.x - b.x);
  const [bl, br] = byY.slice(2, 4).sort((a, b) => a.x - b.x);
  return { tl, tr, br, bl };
}

/** Problems with a set of marked corners, or null when they look sensible. */
export function checkQuad(q: RowQuad, throat: number): string | null {
  const w = quadWidth(q);
  const h = quadHeight(q);
  if (w < 2) return 'The corners are less than 2″ apart side to side. Mark the left and right ends of the row.';
  if (h < 0.5) return 'The corners are less than ½″ apart front to back. Mark the top and bottom of the row.';
  if (h > throat + 1) return `This row is ${h.toFixed(1)}″ deep, more than the ${throat}″ the head can reach.`;
  const cross = (a: Vec, b: Vec, c: Vec) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  const s = [cross(q.tl, q.tr, q.br), cross(q.tr, q.br, q.bl), cross(q.br, q.bl, q.tl), cross(q.bl, q.tl, q.tr)];
  if (!(s.every((v) => v > 0) || s.every((v) => v < 0))) return 'The four corners cross over each other. Mark them again.';
  return null;
}

function shorten(q: RowQuad, f: number): RowQuad {
  return { tl: q.tl, tr: q.tr, bl: lerp(q.tl, q.bl, f), br: lerp(q.tr, q.br, f) };
}

/** Repeats across a row that keep the pattern close to its natural shape. */
export function naturalRepeats(width: number, depth: number, pat?: Pattern) {
  return Math.max(1, Math.round(width / (depth / Math.max(0.05, pat?.aspect ?? 0.5))));
}

/**
 * Work out every row from the marked corners and the quilt size. Before row 1
 * is marked, rows are previewed at the planned depth, with the needle start at
 * `previewOrigin`. Rows not marked yet copy the last marked row; the last row
 * ends at the quilt length.
 */
export function rowLayout(p: RowsParams, quilt: { width: number; height: number }, pat?: Pattern, previewOrigin: Vec = { x: 0, y: 0 }): RowLayout {
  const o = previewOrigin;
  const virtual: RowQuad = {
    tl: o,
    tr: { x: o.x + quilt.width, y: o.y },
    br: { x: o.x + quilt.width, y: o.y + Math.max(0.5, p.depth) },
    bl: { x: o.x, y: o.y + Math.max(0.5, p.depth) },
  };
  const first = p.marks[0] ?? virtual;
  const h1 = Math.max(0.25, quadHeight(first));
  const width = quadWidth(first);
  const repeats = p.repeats > 0 ? p.repeats : naturalRepeats(width, h1, pat);
  const rows: RowInfo[] = [];
  const L = quilt.height;
  let top = 0;
  let base = first;
  for (let k = 0; k < 500; k++) {
    const m = p.marks[k] ?? null;
    const left = L - top;
    if (!m && left < h1 * 0.15) break;
    let quad: RowQuad;
    let height: number;
    if (m) {
      base = m;
      quad = m;
      height = quadHeight(m);
    } else if (k === 0) {
      quad = virtual;
      height = Math.min(h1, L);
      if (left < h1 * 1.15) height = left;
      quad = shorten(virtual, height / h1);
    } else {
      // a little left over after this row is folded into it instead of a sliver row
      height = left < h1 * 1.15 ? left : quadHeight(base);
      quad = shorten(base, height / quadHeight(base));
    }
    const patternScale = p.lastRow === 'clip' && height / h1 < 0.97 ? h1 / height : 1;
    rows.push({ index: k, quad, marked: !!m, top, height, patternScale });
    top += height;
    if (!m && top >= L - 1e-6 && k >= p.marks.length - 1) break;
  }
  return { marked: !!p.marks[0], rowHeight: h1, width, repeats, rows };
}

/** Quilt point → machine point for a row: bilinear through its four corners. */
export function rowToMachine(lay: RowLayout, row: RowInfo, p: Vec): Vec {
  const s = p.x / lay.width;
  const v = (p.y - row.top) / row.height;
  const q = row.quad;
  return lerp(lerp(q.tl, q.tr, s), lerp(q.bl, q.br, s), v);
}

/** Machine point → quilt point for a row (inverse of rowToMachine, by Newton's method). */
export function rowToQuilt(lay: RowLayout, row: RowInfo, m: Vec): Vec {
  const q = row.quad;
  let s = 0.5;
  let v = 0.5;
  for (let i = 0; i < 12; i++) {
    const top = lerp(q.tl, q.tr, s);
    const bot = lerp(q.bl, q.br, s);
    const f = lerp(top, bot, v);
    const ex = f.x - m.x;
    const ey = f.y - m.y;
    if (Math.abs(ex) + Math.abs(ey) < 1e-9) break;
    // Jacobian
    const dsx = (q.tr.x - q.tl.x) * (1 - v) + (q.br.x - q.bl.x) * v;
    const dsy = (q.tr.y - q.tl.y) * (1 - v) + (q.br.y - q.bl.y) * v;
    const dvx = bot.x - top.x;
    const dvy = bot.y - top.y;
    const det = dsx * dvy - dsy * dvx;
    if (Math.abs(det) < 1e-12) break;
    s -= (ex * dvy - ey * dvx) / det;
    v -= (dsx * ey - dsy * ex) / det;
  }
  return { x: s * lay.width, y: row.top + v * row.height };
}

/** Join pieces whose ends touch, so a row sews as one line. */
function chain(lines: Polyline[], tol: number): Polyline[] {
  const out: Polyline[] = [];
  for (const l of lines) {
    if (l.length < 2) continue;
    const last = out[out.length - 1];
    if (last && dist(last[last.length - 1], l[0]) <= tol) {
      const skip = dist(last[last.length - 1], l[0]) < 1e-6 ? 1 : 0;
      for (let i = skip; i < l.length; i++) last.push(l[i]);
    } else out.push(l.slice());
  }
  return out;
}

/**
 * The pattern's stitch lines for one row, in quilt coordinates. `inside` is
 * the area the pattern may use (e.g. inside a border): the row's pattern is
 * fitted to the part of the row within it, so it keeps whole repeats.
 */
export function rowPaths(p: RowsParams, lay: RowLayout, row: RowInfo, pat: Pattern, inside?: { minX: number; minY: number; maxX: number; maxY: number }): Polyline[] {
  const x0q = Math.max(0, inside?.minX ?? 0);
  const x1q = Math.min(lay.width, inside?.maxX ?? lay.width);
  const y0q = Math.max(row.top, inside?.minY ?? row.top);
  const y1q = Math.min(row.top + row.height, inside?.maxY ?? Infinity);
  if (x1q - x0q < 0.5 || y1q - y0q < 0.5) return [];
  // a row shortened only by the quilt length may cut the pattern off; one shortened by a border is fitted
  const cut = y0q === row.top && y1q === row.top + row.height ? row.patternScale : 1;
  const n = Math.max(0.5, lay.repeats);
  const alt = row.index % 2 === 1;
  const shift = alt ? p.stagger : 0;
  const parts: Polyline[] = [];
  let x0 = -shift;
  while (x0 > 0) x0 -= 1;
  for (; x0 < n; x0 += 1) {
    const fh = alt && p.flipAltH;
    const fv = alt && p.flipAltV;
    const m = compose(translate(fh ? -1 : 0, fv ? -1 : 0), scale(fh ? -1 : 1, fv ? -1 : 1), translate(x0, 0));
    parts.push(...applyAll(m, pat.paths));
  }
  // pattern space: x in repeats, y 0..1 = the full row height
  const e = 1e-7;
  let lines = applyAll(scale(1, cut), chain(parts, 0.35));
  lines = clipAll(lines, rectPolygon({ minX: -e, minY: -e, maxX: n + e, maxY: 1 + e }));
  lines = chain(lines, 1e-4);
  if (p.serpentine && alt) lines = lines.map((l) => l.slice().reverse()).reverse();
  const toQuilt = compose(scale((x1q - x0q) / n, y1q - y0q), translate(x0q, y0q));
  // extra points on long straight runs so they bend with crooked rows on the machine
  return applyAll(toQuilt, lines).map((l) => densify(l, 0.5)).map((l) =>
    l.map((pt) => ({ x: Math.min(x1q, Math.max(x0q, pt.x)), y: Math.min(y1q, Math.max(y0q, pt.y)) })),
  );
}

/** Basting lines for one row along the quilt edges, in quilt coordinates. */
export function rowBaste(p: RowsParams, lay: RowLayout, row: RowInfo): Polyline[] {
  const b = p.baste ?? DEFAULT_BASTE;
  if (!b.on) return [];
  const i = Math.max(0, b.inset);
  const W = lay.width;
  const first = row.index === 0;
  const last = row.index === lay.rows.length - 1;
  const y0 = row.top + (first ? i : 0);
  const y1 = row.top + row.height - (last ? i : 0);
  const L = (x: number, y: number) => ({ x, y });
  let lines: Polyline[];
  if (first && last) lines = [[L(i, y0), L(W - i, y0), L(W - i, y1), L(i, y1), L(i, y0)]];
  else if (first) lines = [[L(i, y1), L(i, y0), L(W - i, y0), L(W - i, y1)]];
  else if (last) lines = [[L(i, y0), L(i, y1), L(W - i, y1), L(W - i, y0)]];
  else lines = [[L(i, y0), L(i, y1)], [L(W - i, y1), L(W - i, y0)]];
  return lines.map((l) => densify(l, 0.5));
}

function densify(l: Polyline, step: number): Polyline {
  const out: Polyline = [l[0]];
  for (let i = 1; i < l.length; i++) {
    const a = l[i - 1];
    const b = l[i];
    const k = Math.ceil(dist(a, b) / step);
    for (let j = 1; j <= k; j++) out.push(lerp(a, b, j / k));
  }
  return out;
}
