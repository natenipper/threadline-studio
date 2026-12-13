// Row-by-row quilting, the way Creative Studio does edge-to-edge on a frame:
// the quilter marks the four corners of the row with the needle, types the
// quilt length, and the pattern is fitted into that row and repeated down the
// quilt. After each row is sewn and the quilt advanced, the next row's corners
// are marked and its pattern is fitted to them, so rows meet even if the quilt
// shifted or rolled a little crooked.
//
// Corners are stored in machine coordinates (where the needle was). Each row
// becomes one sewing pass. Quilt coordinates put row 1's top-left corner at
// the origin and stack the rows below it.

import { Polyline, Vec, clipAll, compose, dist, lerp, rectPolygon, scale, translate, applyAll } from './geometry';
import { Pattern } from './patterns';

export interface RowQuad {
  tl: Vec;
  tr: Vec;
  br: Vec;
  bl: Vec;
}

export interface RowsParams {
  patternId: string;
  /** Pattern repeats across the row; 0 = choose from the pattern's proportions. */
  repeats: number;
  /** Shift alternate rows by this fraction of a repeat. */
  stagger: number;
  flipAltH: boolean;
  flipAltV: boolean;
  /** Sew alternate rows right-to-left so each row starts where the last ended. */
  serpentine: boolean;
  /** A short last row: cut the pattern off ('clip') or squash it to fit ('fit'). */
  lastRow: 'clip' | 'fit';
  /** Marked corners per row (machine coordinates); null = not marked yet. */
  marks: (RowQuad | null)[];
}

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
  /** Row 1's top-left corner in machine coordinates (quilt origin). */
  origin: Vec;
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
  // crossed / bow-tie shapes
  const cross = (a: Vec, b: Vec, c: Vec) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  const s = [cross(q.tl, q.tr, q.br), cross(q.tr, q.br, q.bl), cross(q.br, q.bl, q.tl), cross(q.bl, q.tl, q.tr)];
  if (!(s.every((v) => v > 0) || s.every((v) => v < 0))) return 'The four corners cross over each other. Mark them again.';
  return null;
}

function shorten(q: RowQuad, f: number): RowQuad {
  return { tl: q.tl, tr: q.tr, bl: lerp(q.tl, q.bl, f), br: lerp(q.tr, q.br, f) };
}

/**
 * Work out every row from the marked corners and the quilt length.
 * Rows that are not marked yet copy the shape of the last marked row; the
 * last row is shortened to end at the quilt length.
 */
export function rowLayout(p: RowsParams, quiltLength: number, pat?: Pattern): RowLayout | null {
  const first = p.marks[0];
  if (!first) return null;
  const h1 = Math.max(0.25, quadHeight(first));
  const width = quadWidth(first);
  const repeats = p.repeats > 0 ? p.repeats : Math.max(1, Math.round(width / (h1 / Math.max(0.05, pat?.aspect ?? 0.5))));
  const rows: RowInfo[] = [];
  let top = 0;
  let base = first;
  for (let k = 0; k < 500; k++) {
    const m = p.marks[k] ?? null;
    const left = quiltLength - top;
    if (!m && left < h1 * 0.15) break;
    let quad: RowQuad;
    let height: number;
    if (m) {
      base = m;
      quad = m;
      height = quadHeight(m);
    } else {
      // a little left over after this row is folded into it instead of a sliver row
      height = left < h1 * 1.15 ? left : quadHeight(base);
      quad = shorten(base, height / quadHeight(base));
    }
    const short = height / h1;
    const patternScale = p.lastRow === 'clip' && short < 0.97 ? h1 / height : 1;
    rows.push({ index: k, quad, marked: !!m, top, height, patternScale });
    top += height;
    if (!m && top >= quiltLength - 1e-6 && k >= p.marks.length - 1) break;
  }
  return { origin: first.tl, rowHeight: h1, width, repeats, rows };
}

/** Where the pattern should meet the quad: bilinear, so it follows crooked rows. */
function bilinear(q: RowQuad, s: number, v: number): Vec {
  return lerp(lerp(q.tl, q.tr, s), lerp(q.bl, q.br, s), v);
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

/** The stitch lines for one row, in machine coordinates. */
export function rowPaths(p: RowsParams, row: RowInfo, repeats: number, pat: Pattern): Polyline[] {
  const n = Math.max(0.5, repeats);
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
  let lines = applyAll(scale(1, row.patternScale), chain(parts, 0.35));
  lines = clipAll(lines, rectPolygon({ minX: -e, minY: -e, maxX: n + e, maxY: 1 + e }));
  lines = chain(lines, 1e-4);
  if (p.serpentine && alt) lines = lines.map((l) => l.slice().reverse()).reverse();
  // smooth mapping: add points on long straight runs so they bend with the quad
  return lines.map((l) => densify(l, 0.1).map((pt) => bilinear(row.quad, Math.min(1, Math.max(0, pt.x / n)), Math.min(1, Math.max(0, pt.y)))));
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

/** Machine position → quilt position offset for a row: quilt = machine − origin + (0, top). */
export function rowOffset(layout: RowLayout, row: RowInfo): Vec {
  return { x: layout.origin.x, y: layout.origin.y - row.top };
}
