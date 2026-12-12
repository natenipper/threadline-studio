// Geometry primitives. All units are inches unless stated otherwise.
// Quilt coordinates: x grows to the right along the frame, y grows from the
// top edge of the quilt toward the bottom edge (the direction the quilt rolls).

export interface Vec {
  x: number;
  y: number;
}
export type Polyline = Vec[];

export interface Rect {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** Affine matrix [a, b, c, d, e, f]: x' = a*x + c*y + e, y' = b*x + d*y + f */
export type Mat = [number, number, number, number, number, number];

export const vec = (x: number, y: number): Vec => ({ x, y });
export const dist = (a: Vec, b: Vec) => Math.hypot(a.x - b.x, a.y - b.y);
export const lerp = (a: Vec, b: Vec, t: number): Vec => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

export const IDENTITY: Mat = [1, 0, 0, 1, 0, 0];
export const translate = (x: number, y: number): Mat => [1, 0, 0, 1, x, y];
export const scale = (sx: number, sy: number = sx): Mat => [sx, 0, 0, sy, 0, 0];
export const rotate = (rad: number): Mat => {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [c, s, -s, c, 0, 0];
};

/** Returns m1 ∘ m2 (apply m2 first, then m1). */
export function mul(m1: Mat, m2: Mat): Mat {
  const [a1, b1, c1, d1, e1, f1] = m1;
  const [a2, b2, c2, d2, e2, f2] = m2;
  return [
    a1 * a2 + c1 * b2,
    b1 * a2 + d1 * b2,
    a1 * c2 + c1 * d2,
    b1 * c2 + d1 * d2,
    a1 * e2 + c1 * f2 + e1,
    b1 * e2 + d1 * f2 + f1,
  ];
}

/** Compose left-to-right: compose(A, B, C) applies A first, then B, then C. */
export function compose(...ms: Mat[]): Mat {
  return ms.reduce((acc, m) => mul(m, acc), IDENTITY);
}

export function invert(m: Mat): Mat {
  const [a, b, c, d, e, f] = m;
  const det = a * d - b * c;
  if (Math.abs(det) < 1e-12) throw new Error('Matrix is not invertible');
  const ia = d / det;
  const ib = -b / det;
  const ic = -c / det;
  const id = a / det;
  return [ia, ib, ic, id, -(ia * e + ic * f), -(ib * e + id * f)];
}

export const apply = (m: Mat, p: Vec): Vec => ({ x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] });
export const applyLine = (m: Mat, line: Polyline): Polyline => line.map((p) => apply(m, p));
export const applyAll = (m: Mat, lines: Polyline[]): Polyline[] => lines.map((l) => applyLine(m, l));

export function polylineLength(line: Polyline): number {
  let len = 0;
  for (let i = 1; i < line.length; i++) len += dist(line[i - 1], line[i]);
  return len;
}

export const totalLength = (lines: Polyline[]) => lines.reduce((s, l) => s + polylineLength(l), 0);

export function emptyRect(): Rect {
  return { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
}

export function boundsOf(lines: Polyline[] | Polyline): Rect {
  const r = emptyRect();
  const list = (lines.length && Array.isArray(lines[0]) ? lines : [lines]) as Polyline[];
  for (const l of list)
    for (const p of l) {
      if (p.x < r.minX) r.minX = p.x;
      if (p.y < r.minY) r.minY = p.y;
      if (p.x > r.maxX) r.maxX = p.x;
      if (p.y > r.maxY) r.maxY = p.y;
    }
  return r;
}

export const rectValid = (r: Rect) => Number.isFinite(r.minX) && r.maxX >= r.minX;

export function rectPolygon(r: Rect): Polyline {
  return [vec(r.minX, r.minY), vec(r.maxX, r.minY), vec(r.maxX, r.maxY), vec(r.minX, r.maxY)];
}

export function pointInPolygon(p: Vec, poly: Polyline): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** Parameter t on segment p→q where it crosses segment a→b, or null. */
function segmentHit(p: Vec, q: Vec, a: Vec, b: Vec): number | null {
  const rx = q.x - p.x;
  const ry = q.y - p.y;
  const sx = b.x - a.x;
  const sy = b.y - a.y;
  const den = rx * sy - ry * sx;
  if (Math.abs(den) < 1e-12) return null;
  const t = ((a.x - p.x) * sy - (a.y - p.y) * sx) / den;
  const u = ((a.x - p.x) * ry - (a.y - p.y) * rx) / den;
  if (t > 1e-9 && t < 1 - 1e-9 && u >= -1e-9 && u <= 1 + 1e-9) return t;
  return null;
}

/**
 * Clip a polyline against an arbitrary simple polygon. Returns the pieces
 * that lie inside, in path order.
 */
export function clipPolyline(line: Polyline, poly: Polyline, keepInside = true): Polyline[] {
  const out: Polyline[] = [];
  let cur: Polyline | null = null;
  const emit = (a: Vec, b: Vec) => {
    if (cur && dist(cur[cur.length - 1], a) < 1e-7) cur.push(b);
    else {
      cur = [a, b];
      out.push(cur);
    }
  };
  for (let i = 1; i < line.length; i++) {
    const p = line[i - 1];
    const q = line[i];
    const ts = [0, 1];
    for (let j = 0; j < poly.length; j++) {
      const t = segmentHit(p, q, poly[j], poly[(j + 1) % poly.length]);
      if (t !== null) ts.push(t);
    }
    ts.sort((x, y) => x - y);
    for (let k = 1; k < ts.length; k++) {
      const t0 = ts[k - 1];
      const t1 = ts[k];
      if (t1 - t0 < 1e-9) continue;
      if (pointInPolygon(lerp(p, q, (t0 + t1) / 2), poly) === keepInside) emit(lerp(p, q, t0), lerp(p, q, t1));
      else cur = null;
    }
  }
  return out.filter((l) => polylineLength(l) > 1e-6);
}

export const clipAll = (lines: Polyline[], poly: Polyline) => lines.flatMap((l) => clipPolyline(l, poly));
/** Remove the parts of the lines that fall inside the polygon. */
export const cutOut = (lines: Polyline[], poly: Polyline) => lines.flatMap((l) => clipPolyline(l, poly, false));

/** Ramer–Douglas–Peucker simplification. */
export function simplify(line: Polyline, tolerance: number): Polyline {
  if (line.length < 3) return line.slice();
  const keep = new Uint8Array(line.length);
  keep[0] = keep[line.length - 1] = 1;
  const stack: [number, number][] = [[0, line.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop()!;
    let maxD = 0;
    let idx = -1;
    for (let i = s + 1; i < e; i++) {
      const d = distToSegment(line[i], line[s], line[e]);
      if (d > maxD) {
        maxD = d;
        idx = i;
      }
    }
    if (idx >= 0 && maxD > tolerance) {
      keep[idx] = 1;
      stack.push([s, idx], [idx, e]);
    }
  }
  return line.filter((_, i) => keep[i]);
}

export function closestOnSegment(p: Vec, a: Vec, b: Vec): { point: Vec; t: number } {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
  return { point: lerp(a, b, t), t };
}

export const distToSegment = (p: Vec, a: Vec, b: Vec) => dist(p, closestOnSegment(p, a, b).point);

export interface PathHit {
  path: number;
  segment: number; // index of the segment start point
  t: number;
  point: Vec;
  distance: number;
}

export function nearestOnPaths(lines: Polyline[], p: Vec): PathHit | null {
  let best: PathHit | null = null;
  lines.forEach((l, pi) => {
    for (let i = 1; i < l.length; i++) {
      const c = closestOnSegment(p, l[i - 1], l[i]);
      const d = dist(p, c.point);
      if (!best || d < best.distance) best = { path: pi, segment: i - 1, t: c.t, point: c.point, distance: d };
    }
    if (l.length === 1) {
      const d = dist(p, l[0]);
      if (!best || d < best.distance) best = { path: pi, segment: 0, t: 0, point: l[0], distance: d };
    }
  });
  return best;
}

/** Sample a parametric curve f(t), t ∈ [0,1], into n+1 points. */
export function sample(f: (t: number) => Vec, n: number): Polyline {
  const pts: Polyline = [];
  for (let i = 0; i <= n; i++) pts.push(f(i / n));
  return pts;
}

/** Join polylines whose endpoints touch (within tol) into longer polylines. */
export function joinTouching(lines: Polyline[], tol = 1e-4): Polyline[] {
  const out: Polyline[] = [];
  for (const l of lines) {
    const last = out[out.length - 1];
    if (last && dist(last[last.length - 1], l[0]) <= tol) last.push(...l.slice(1));
    else out.push(l.slice());
  }
  return out;
}

/**
 * Solve the rigid transform (rotation + translation, no scaling) that maps
 * the two source points onto the two destination points as well as possible.
 * Used for two-point alignment after the quilt is advanced or skewed.
 */
export function rigidFromTwoPoints(s1: Vec, s2: Vec, d1: Vec, d2: Vec): Mat {
  const angS = Math.atan2(s2.y - s1.y, s2.x - s1.x);
  const angD = Math.atan2(d2.y - d1.y, d2.x - d1.x);
  const r = rotate(angD - angS);
  const sm = lerp(s1, s2, 0.5);
  const dm = lerp(d1, d2, 0.5);
  const rs = apply(r, sm);
  return mul(translate(dm.x - rs.x, dm.y - rs.y), r);
}

/** Point at arc-length position `at` along a polyline (clamped). */
export function pointAtLength(line: Polyline, at: number): { point: Vec; segment: number } {
  let acc = 0;
  for (let i = 1; i < line.length; i++) {
    const d = dist(line[i - 1], line[i]);
    if (acc + d >= at) return { point: lerp(line[i - 1], line[i], d === 0 ? 0 : (at - acc) / d), segment: i - 1 };
    acc += d;
  }
  return { point: line[line.length - 1], segment: Math.max(0, line.length - 2) };
}

/** Distance along a closed polygon's perimeter to the point nearest p. */
function perimeterPos(poly: Polyline, p: Vec): { s: number; d: number } {
  let acc = 0;
  let best = { s: 0, d: Infinity };
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const c = closestOnSegment(p, a, b);
    const d = dist(p, c.point);
    if (d < best.d) best = { s: acc + c.t * dist(a, b), d };
    acc += dist(a, b);
  }
  return best;
}

/** Shorter way round a closed polygon from a to b (both on or near its edge). */
export function walkBoundary(poly: Polyline, a: Vec, b: Vec): Polyline {
  const closed = [...poly, poly[0]];
  const P = polylineLength(closed);
  const sa = perimeterPos(poly, a).s;
  const sb = perimeterPos(poly, b).s;
  const fwd = (((sb - sa) % P) + P) % P;
  const forward = fwd <= P - fwd;
  const total = forward ? fwd : P - fwd;
  const out: Polyline = [a];
  // vertices in travel order, with their perimeter positions
  const cum: number[] = [0];
  for (let i = 1; i < closed.length; i++) cum.push(cum[i - 1] + dist(closed[i - 1], closed[i]));
  const verts = poly.map((v, i) => ({ v, s: cum[i] }));
  const along = (s: number) => (forward ? (((s - sa) % P) + P) % P : (((sa - s) % P) + P) % P);
  verts
    .map((x) => ({ v: x.v, k: along(x.s) }))
    .filter((x) => x.k > 1e-9 && x.k < total - 1e-9)
    .sort((x, y) => x.k - y.k)
    .forEach((x) => out.push(x.v));
  out.push(b);
  return out;
}

export function onBoundary(poly: Polyline, p: Vec, tol = 1e-3): boolean {
  return perimeterPos(poly, p).d <= tol;
}
