// Turns project elements into stitch paths in quilt coordinates.

import {
  Mat,
  Polyline,
  applyAll,
  applyLine,
  clipAll,
  cutOut,
  clipPolyline,
  onBoundary,
  pointInPolygon,
  polylineLength,
  walkBoundary,
  compose,
  dist,
  rectPolygon,
  rotate,
  scale,
  translate,
  vec,
  Vec,
  Rect,
} from './geometry';
import { BUILT_IN_PATTERNS, Pattern } from './patterns';
import { RowsParams, rowBaste, rowLayout, rowPaths } from './rows';
import { AreaParams, BlockParams, BorderParams, E2EParams, Element, MotifParams, Project, QuiltSpec } from './project';

export type PatternLookup = (id: string) => Pattern | undefined;

export function makeLookup(custom: Pattern[]): PatternLookup {
  const map = new Map<string, Pattern>();
  for (const p of BUILT_IN_PATTERNS) map.set(p.id, p);
  for (const p of custom) map.set(p.id, p);
  return (id) => map.get(id);
}

const FALLBACK: Pattern = BUILT_IN_PATTERNS[0];

/** Transform that maps the unit box into a w×h box at (x, y), with optional flips. */
function boxMat(x: number, y: number, w: number, h: number, flipH = false, flipV = false): Mat {
  return compose(
    translate(flipH ? -1 : 0, flipV ? -1 : 0),
    scale(flipH ? -1 : 1, flipV ? -1 : 1),
    scale(w, h),
    translate(x, y),
  );
}

/** Concatenate path lists so a path that ends near the next one's start becomes one line. */
function chain(lines: Polyline[], connectTol: number): Polyline[] {
  const out: Polyline[] = [];
  for (const l of lines) {
    if (l.length < 2) continue;
    const last = out[out.length - 1];
    if (last && dist(last[last.length - 1], l[0]) <= connectTol) {
      const skip = dist(last[last.length - 1], l[0]) < 1e-6 ? 1 : 0;
      for (let i = skip; i < l.length; i++) last.push(l[i]);
    } else out.push(l.slice());
  }
  return out;
}

/**
 * Where clipping chopped a row into pieces, sew straight from one piece to
 * the next if that connecting stitch stays entirely off the quilt top (in the
 * overhang). Saves a tie-off and jump each time, like sewing off the edge.
 */
function joinOutside(lines: Polyline[], top: Polyline): Polyline[] {
  const out: Polyline[] = [];
  for (const l of lines) {
    const last = out[out.length - 1];
    if (last) {
      const a = last[last.length - 1];
      const b = l[0];
      const outside = !pointInPolygon(a, top) && !pointInPolygon(b, top) && clipPolyline([a, b], top).length === 0;
      if (outside) {
        last.push(...l);
        continue;
      }
    }
    out.push(l.slice());
  }
  return out;
}

export function quiltBoundary(q: QuiltSpec, grow = 0): Polyline {
  if (q.boundary && q.boundary.length >= 3) return q.boundary;
  return rectPolygon({ minX: -grow, minY: -grow, maxX: q.width + grow, maxY: q.height + grow });
}

export function layoutE2E(p: E2EParams, q: QuiltSpec, pat: Pattern): Polyline[] {
  const rw = Math.max(0.25, p.repeatWidth);
  const rh = p.lockAspect ? rw * pat.aspect : Math.max(0.1, p.rowHeight);
  const pitch = Math.max(0.1, p.rowPitch);
  const ov = Math.max(0, p.overhang);
  const rows: Polyline[][] = [];
  const maxRows = 2000;
  for (let r = 0; r < maxRows; r++) {
    const y0 = p.startY - ov + r * pitch - (rh - pitch) / 2;
    if (y0 > q.height + ov) break;
    const alt = r % 2 === 1;
    const shift = alt ? p.stagger * rw : 0;
    // first repeat starts at or left of the overhang edge
    let x0 = p.startX - shift;
    while (x0 > -ov) x0 -= rw;
    const row: Polyline[] = [];
    for (; x0 < q.width + ov; x0 += rw) {
      const m = boxMat(x0, y0, rw, rh, alt && p.flipAltH, alt && p.flipAltV);
      row.push(...applyAll(m, pat.paths));
    }
    rows.push(row);
  }
  const boundary = q.boundary && q.boundary.length >= 3 ? q.boundary : quiltBoundary(q, ov);
  const tol = p.connect ? rw * 0.35 : 1e-4;
  const top = rectPolygon({ minX: 0, minY: 0, maxX: q.width, maxY: q.height });
  return rows.flatMap((row, r) => {
    let lines = clipAll(chain(row, tol), boundary);
    if (p.connect) lines = joinOutside(lines, top);
    if (p.serpentine && r % 2 === 1) lines = lines.map((l) => l.slice().reverse()).reverse();
    return lines;
  });
}

export function layoutBlocks(p: BlockParams, pat: Pattern): Polyline[] {
  const out: Polyline[] = [];
  for (let r = 0; r < p.rows; r++) {
    const colsOrder = [...Array(Math.max(0, p.cols)).keys()];
    if (p.serpentine && r % 2 === 1) colsOrder.reverse();
    for (const c of colsOrder) {
      const bx = p.originX + c * (p.blockW + p.sashing) + p.inset;
      const by = p.originY + r * (p.blockH + p.sashing) + p.inset;
      let w = Math.max(0.1, p.blockW - 2 * p.inset);
      let h = Math.max(0.1, p.blockH - 2 * p.inset);
      let ox = bx;
      let oy = by;
      if (p.keepAspect) {
        const want = pat.aspect;
        if (h / w > want) {
          const nh = w * want;
          oy += (h - nh) / 2;
          h = nh;
        } else {
          const nw = h / want;
          ox += (w - nw) / 2;
          w = nw;
        }
      }
      // optionally turn alternate blocks a quarter turn (in unit space, then stretch to the block)
      const turn = p.rotateAlt && (r + c) % 2 === 1;
      const unit = turn ? compose(translate(-0.5, -0.5), rotate(Math.PI / 2), translate(0.5, 0.5)) : translate(0, 0);
      out.push(...applyAll(compose(unit, boxMat(ox, oy, w, h)), pat.paths));
    }
  }
  return out;
}

export function borderSides(p: BorderParams, q: QuiltSpec) {
  const i = p.inset;
  const bw = p.width;
  const lenTop = q.width - 2 * i - bw;
  const lenSide = q.height - 2 * i - bw;
  // Each side maps local (u along, v outward→inward) to quilt coordinates, pinwheel style.
  type Side = { key: 'top' | 'right' | 'bottom' | 'left'; len: number; map: (u: number, v: number) => Vec };
  const sides: Side[] = [
    { key: 'top', len: lenTop, map: (u, v) => vec(i + u, i + v) },
    { key: 'right', len: lenSide, map: (u, v) => vec(q.width - i - v, i + u) },
    { key: 'bottom', len: lenTop, map: (u, v) => vec(q.width - i - u, q.height - i - v) },
    { key: 'left', len: lenSide, map: (u, v) => vec(i + v, q.height - i - u) },
  ];
  return sides.filter((s) => p[s.key] && s.len > 0);
}

export function layoutBorder(p: BorderParams, q: QuiltSpec, pat: Pattern): Polyline[] {
  const lines: Polyline[] = [];
  for (const side of borderSides(p, q)) {
    const n = Math.max(1, Math.round(side.len / Math.max(0.5, p.repeatLength)));
    const rl = side.len / n;
    for (let k = 0; k < n; k++)
      for (const path of pat.paths) lines.push(path.map((pt) => side.map(k * rl + pt.x * rl, pt.y * p.width)));
  }
  return chain(lines, p.width * 0.75);
}

export function motifMatrix(p: MotifParams): Mat {
  const cx = p.x + p.w / 2;
  const cy = p.y + p.h / 2;
  return compose(
    translate(-0.5, -0.5),
    scale(p.mirror ? -1 : 1, 1),
    scale(p.w, p.h),
    rotate((p.rotation * Math.PI) / 180),
    translate(cx, cy),
  );
}

/** The area a motif keeps clear of other designs, in quilt coordinates. */
export function knockoutShape(p: MotifParams): Polyline | null {
  if (!p.knockout || p.knockout === 'none') return null;
  const m = p.knockoutMargin;
  const cx = p.x + p.w / 2;
  const cy = p.y + p.h / 2;
  const rx = p.w / 2 + m;
  const ry = p.h / 2 + m;
  const rot = rotate((p.rotation * Math.PI) / 180);
  const local: Polyline =
    p.knockout === 'box'
      ? [vec(-rx, -ry), vec(rx, -ry), vec(rx, ry), vec(-rx, ry)]
      : Array.from({ length: 72 }, (_, i) => vec(rx * Math.cos((i / 72) * Math.PI * 2), ry * Math.sin((i / 72) * Math.PI * 2)));
  return applyLine(compose(rot, translate(cx, cy)), local);
}

export function knockoutsFor(el: Element, project: Project): { shape: Polyline; echo: boolean }[] {
  if (el.type === 'motif' || el.type === 'freehand' || el.type === 'area') return [];
  const out: { shape: Polyline; echo: boolean }[] = [];
  for (const e of project.elements) {
    if (!e.visible || e.id === el.id) continue;
    if (e.type === 'motif') {
      const shape = knockoutShape(e.params);
      if (shape) out.push({ shape, echo: e.params.knockoutEcho !== false });
    } else if (e.type === 'area' && e.params.points.length >= 3) out.push({ shape: e.params.points, echo: e.params.echo });
  }
  return out;
}

/**
 * Where a knockout cut a line, travel around the knockout outline (an echo
 * line) to where the line continues, instead of tying off and jumping.
 */
function echoJoin(lines: Polyline[], shape: Polyline): Polyline[] {
  const out: Polyline[] = [];
  for (const l of lines) {
    const last = out[out.length - 1];
    if (last) {
      const a = last[last.length - 1];
      const b = l[0];
      if (onBoundary(shape, a) && onBoundary(shape, b)) {
        const around = walkBoundary(shape, a, b);
        // only if the echo is not absurdly long compared with the gap
        if (polylineLength(around) < Math.max(4 * dist(a, b), 1)) {
          last.push(...around.slice(1), ...l.slice(1));
          continue;
        }
      }
    }
    out.push(l.slice());
  }
  return out;
}

export function layoutMotif(p: MotifParams, pat: Pattern): Polyline[] {
  return applyAll(motifMatrix(p), pat.paths);
}

export function layoutElement(el: Element, project: Project, lookup: PatternLookup): Polyline[] {
  return applyKnockouts(layoutRaw(el, project, lookup), el, project);
}

function layoutRaw(el: Element, project: Project, lookup: PatternLookup): Polyline[] {
  const pat = 'patternId' in el.params ? lookup(el.params.patternId) ?? FALLBACK : FALLBACK;
  switch (el.type) {
    case 'e2e':
      return layoutE2E(el.params, project.quilt, pat);
    case 'block':
      return layoutBlocks(el.params, pat);
    case 'border':
      return layoutBorder(el.params, project.quilt, pat);
    case 'motif':
      return layoutMotif(el.params, pat);
    case 'freehand':
      return el.params.paths.filter((l) => l.length >= 2);
    case 'rows':
      return layoutRows(el.params, project.quilt, pat, insideRect(el, project)).flatMap((r) => r.lines);
    case 'area':
      return layoutArea(el.params, project.quilt, pat);
  }
}

/** Row-by-row stitch lines in quilt coordinates, per row: the pattern and any basting. */
export function layoutRows(p: RowsParams, q: QuiltSpec, pat: Pattern, inside?: Rect | null): { lines: Polyline[]; baste: Polyline[] }[] {
  const lay = rowLayout(p, q, pat);
  return lay.rows.map((r) => ({ lines: rowPaths(p, lay, r, pat, inside ?? undefined), baste: rowBaste(p, lay, r) }));
}

/** A custom area: optionally filled with its own pattern and stitched around. */
export function layoutArea(p: AreaParams, q: QuiltSpec, pat: Pattern): Polyline[] {
  if (p.points.length < 3) return [];
  const out: Polyline[] = [];
  if (p.mode === 'fill') {
    const xs = p.points.map((v) => v.x);
    const ys = p.points.map((v) => v.y);
    const params: E2EParams = {
      patternId: p.patternId,
      repeatWidth: Math.max(0.5, p.repeatWidth),
      rowHeight: Math.max(0.25, p.rowHeight),
      rowPitch: Math.max(0.25, p.rowHeight),
      startY: Math.min(...ys),
      startX: Math.min(...xs),
      stagger: 0.5,
      flipAltH: false,
      flipAltV: false,
      serpentine: true,
      overhang: 0,
      connect: true,
      lockAspect: false,
    };
    out.push(...layoutE2E(params, { ...q, height: Math.max(...ys) + 1, boundary: p.points }, pat));
  }
  if (p.outline) out.push([...p.points, p.points[0]]);
  return out;
}

/** Fill patterns (rows, edge-to-edge) stop at the inside edge of any border. */
export function insideBorders(el: Element, project: Project): Polyline | null {
  const r = insideRect(el, project);
  return r ? rectPolygon(r) : null;
}

/** The rectangle inside all borders, for fill patterns; null when there is no border. */
export function insideRect(el: Element, project: Project): Rect | null {
  if (el.type !== 'rows' && el.type !== 'e2e') return null;
  const q = project.quilt;
  const gap = 0.25;
  let r: { minX: number; minY: number; maxX: number; maxY: number } | null = null;
  for (const b of project.elements) {
    if (!b.visible || b.type !== 'border') continue;
    const d = b.params.inset + b.params.width + gap;
    r ??= { minX: -1e6, minY: -1e6, maxX: 1e6, maxY: 1e6 };
    if (b.params.left) r.minX = Math.max(r.minX, d);
    if (b.params.top) r.minY = Math.max(r.minY, d);
    if (b.params.right) r.maxX = Math.min(r.maxX, q.width - d);
    if (b.params.bottom) r.maxY = Math.min(r.maxY, q.height - d);
  }
  return r;
}

/** Cut an element's lines around the motifs and custom areas that keep designs out. */
export function applyKnockouts(lines: Polyline[], el: Element, project: Project): Polyline[] {
  const inner = insideBorders(el, project);
  if (inner) lines = clipAll(lines, inner);
  for (const k of knockoutsFor(el, project)) {
    lines = cutOut(lines, k.shape);
    if (k.echo) lines = echoJoin(lines, k.shape);
  }
  return lines;
}

/** Layout cache keyed by element content so editing one element doesn't recompute all. */
export class LayoutCache {
  private cache = new Map<string, { key: string; paths: Polyline[] }>();
  get(el: Element, project: Project, lookup: PatternLookup): Polyline[] {
    const key = JSON.stringify([el.type, el.params, project.quilt.width, project.quilt.height, project.quilt.boundary, knockoutsFor(el, project), insideBorders(el, project)]);
    const hit = this.cache.get(el.id);
    if (hit && hit.key === key) return hit.paths;
    const paths = layoutElement(el, project, lookup);
    this.cache.set(el.id, { key, paths });
    return paths;
  }
}
