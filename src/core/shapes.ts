// Editable vector shapes for the Pattern Studio: lines made of anchor points
// with optional curve handles (cubic Béziers, like a pen tool), plus a parts
// library of common quilting elements, and conversion to/from stitch lines.

import { Polyline, Vec, dist, lerp, sample, simplify, vec } from './geometry';
import { Pattern } from './patterns';

export interface Anchor {
  p: Vec;
  /** Incoming and outgoing curve handles (absolute positions); absent = straight. */
  hin?: Vec;
  hout?: Vec;
  /** Smooth anchors keep their two handles in a straight line. */
  smooth: boolean;
}

export interface Shape {
  anchors: Anchor[];
  closed: boolean;
}

export interface Design {
  /** Size of the design box in inches (a repeat for edge-to-edge, a block otherwise). */
  width: number;
  height: number;
  kind: 'e2e' | 'block';
  shapes: Shape[];
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
export const cloneDesign = (d: Design) => clone(d);

// ---------------------------------------------------------------- Bézier maths

export function cubic(a: Vec, b: Vec, c: Vec, d: Vec, t: number): Vec {
  const u = 1 - t;
  return {
    x: u * u * u * a.x + 3 * u * u * t * b.x + 3 * u * t * t * c.x + t * t * t * d.x,
    y: u * u * u * a.y + 3 * u * u * t * b.y + 3 * u * t * t * c.y + t * t * t * d.y,
  };
}

/** The segments of a shape as [start, control1, control2, end]. */
export function segments(s: Shape): [Vec, Vec, Vec, Vec][] {
  const out: [Vec, Vec, Vec, Vec][] = [];
  const n = s.anchors.length;
  const count = s.closed ? n : n - 1;
  for (let i = 0; i < count; i++) {
    const a = s.anchors[i];
    const b = s.anchors[(i + 1) % n];
    out.push([a.p, a.hout ?? a.p, b.hin ?? b.p, b.p]);
  }
  return out;
}

const straight = (seg: [Vec, Vec, Vec, Vec]) => seg[1] === seg[0] && seg[2] === seg[3];

/** Stitch line for a shape. */
export function flattenShape(s: Shape, perInch = 12): Polyline {
  if (!s.anchors.length) return [];
  const out: Polyline = [s.anchors[0].p];
  for (const seg of segments(s)) {
    if (straight(seg) || (dist(seg[0], seg[1]) < 1e-9 && dist(seg[2], seg[3]) < 1e-9)) {
      out.push(seg[3]);
      continue;
    }
    const approx = dist(seg[0], seg[1]) + dist(seg[1], seg[2]) + dist(seg[2], seg[3]);
    const n = Math.max(6, Math.min(80, Math.ceil(approx * perInch)));
    for (let k = 1; k <= n; k++) out.push(cubic(seg[0], seg[1], seg[2], seg[3], k / n));
  }
  return out;
}

/** Split segment `i` of a shape at `t`, adding an anchor without changing the curve. */
export function splitSegment(s: Shape, i: number, t: number) {
  const n = s.anchors.length;
  const a = s.anchors[i];
  const b = s.anchors[(i + 1) % n];
  const p0 = a.p;
  const p1 = a.hout ?? a.p;
  const p2 = b.hin ?? b.p;
  const p3 = b.p;
  const q0 = lerp(p0, p1, t);
  const q1 = lerp(p1, p2, t);
  const q2 = lerp(p2, p3, t);
  const r0 = lerp(q0, q1, t);
  const r1 = lerp(q1, q2, t);
  const m = lerp(r0, r1, t);
  const curved = !!(a.hout || b.hin);
  if (curved) {
    a.hout = q0;
    b.hin = q2;
  }
  const mid: Anchor = curved ? { p: m, hin: r0, hout: r1, smooth: true } : { p: m, smooth: false };
  s.anchors.splice(i + 1, 0, mid);
}

/** Nearest point on a shape: segment index, t and distance. */
export function nearestOnShape(s: Shape, q: Vec): { seg: number; t: number; d: number; p: Vec } | null {
  let best: { seg: number; t: number; d: number; p: Vec } | null = null;
  segments(s).forEach((seg, i) => {
    const N = 40;
    for (let k = 0; k <= N; k++) {
      const t = k / N;
      const p = cubic(seg[0], seg[1], seg[2], seg[3], t);
      const d = dist(p, q);
      if (!best || d < best.d) best = { seg: i, t, d, p };
    }
  });
  return best;
}

/** Give an anchor smooth handles pointing along its neighbours (Catmull-Rom style). */
export function autoSmooth(s: Shape, i: number, tension = 1 / 6) {
  const n = s.anchors.length;
  const a = s.anchors[i];
  const prev = s.anchors[i - 1] ?? (s.closed ? s.anchors[n - 1] : null);
  const next = s.anchors[i + 1] ?? (s.closed ? s.anchors[0] : null);
  if (!prev && !next) return;
  const from = prev?.p ?? a.p;
  const to = next?.p ?? a.p;
  const t = { x: (to.x - from.x) * tension, y: (to.y - from.y) * tension };
  const k = prev && next ? 1 : 2;
  a.hin = prev ? { x: a.p.x - t.x * k, y: a.p.y - t.y * k } : undefined;
  a.hout = next ? { x: a.p.x + t.x * k, y: a.p.y + t.y * k } : undefined;
  a.smooth = true;
}

export function makeCorner(a: Anchor) {
  a.hin = undefined;
  a.hout = undefined;
  a.smooth = false;
}

/** Turn a dense line (freehand, or an existing pattern) into a few editable anchors. */
export function fitLine(line: Polyline, tolerance: number, closed = false): Shape {
  let pts = simplify(line, tolerance);
  if (closed && pts.length > 2 && dist(pts[0], pts[pts.length - 1]) < tolerance * 2) pts = pts.slice(0, -1);
  const s: Shape = { anchors: pts.map((p) => ({ p: { ...p }, smooth: false })), closed };
  for (let i = 0; i < s.anchors.length; i++) {
    const prev = s.anchors[i - 1] ?? (closed ? s.anchors[s.anchors.length - 1] : null);
    const next = s.anchors[i + 1] ?? (closed ? s.anchors[0] : null);
    if (prev && next) {
      const a = s.anchors[i].p;
      const v1 = { x: a.x - prev.p.x, y: a.y - prev.p.y };
      const v2 = { x: next.p.x - a.x, y: next.p.y - a.y };
      const cos = (v1.x * v2.x + v1.y * v2.y) / ((Math.hypot(v1.x, v1.y) * Math.hypot(v2.x, v2.y)) || 1);
      if (cos < 0.2) continue; // sharp turn: keep a corner
    }
    autoSmooth(s, i);
  }
  return s;
}

/** Apply a point transform to a shape (handles included). */
export function mapShape(s: Shape, f: (p: Vec) => Vec): Shape {
  return {
    closed: s.closed,
    anchors: s.anchors.map((a) => ({ p: f(a.p), hin: a.hin && f(a.hin), hout: a.hout && f(a.hout), smooth: a.smooth })),
  };
}

export function reverseShape(s: Shape): Shape {
  return { closed: s.closed, anchors: s.anchors.slice().reverse().map((a) => ({ p: a.p, hin: a.hout, hout: a.hin, smooth: a.smooth })) };
}

export function shapeBounds(shapes: Shape[]) {
  const pts = shapes.flatMap((s) => s.anchors.flatMap((a) => [a.p, a.hin, a.hout].filter(Boolean) as Vec[]));
  if (!pts.length) return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  return {
    minX: Math.min(...pts.map((p) => p.x)),
    minY: Math.min(...pts.map((p) => p.y)),
    maxX: Math.max(...pts.map((p) => p.x)),
    maxY: Math.max(...pts.map((p) => p.y)),
  };
}

/**
 * Join shape b onto the end of shape a (reversing either as needed so the
 * nearest ends meet), with a smooth connection.
 */
export function joinShapes(a: Shape, b: Shape): Shape {
  const ends = (s: Shape) => [s.anchors[0].p, s.anchors[s.anchors.length - 1].p];
  const [a0, a1] = ends(a);
  const [b0, b1] = ends(b);
  const opts: [number, boolean, boolean][] = [
    [dist(a1, b0), false, false],
    [dist(a1, b1), false, true],
    [dist(a0, b0), true, false],
    [dist(a0, b1), true, true],
  ];
  opts.sort((x, y) => x[0] - y[0]);
  const [, ra, rb] = opts[0];
  const A = ra ? reverseShape(a) : clone(a);
  const B = rb ? reverseShape(b) : clone(b);
  const last = A.anchors[A.anchors.length - 1];
  const first = B.anchors[0];
  if (dist(last.p, first.p) < 1e-6) {
    last.hout = first.hout;
    A.anchors.push(...B.anchors.slice(1));
  } else A.anchors.push(...B.anchors);
  A.closed = false;
  return A;
}

/** Order and join every open shape into one continuous line, nearest ends first. */
export function joinAll(shapes: Shape[], start: Vec): Shape[] {
  const open = shapes.filter((s) => !s.closed && s.anchors.length >= 2).map(clone);
  const closed = shapes.filter((s) => s.closed || s.anchors.length < 2);
  // closed shapes are opened at the point nearest the path so they can be sewn in one go
  for (const c of closed) if (c.anchors.length >= 2) open.push(openAtNearest(c, start));
  if (!open.length) return shapes;
  let at = start;
  let result: Shape | null = null;
  while (open.length) {
    let best = 0;
    let bestD = Infinity;
    open.forEach((s, i) => {
      const d = Math.min(dist(at, s.anchors[0].p), dist(at, s.anchors[s.anchors.length - 1].p));
      if (d < bestD) [best, bestD] = [i, d];
    });
    const s = open.splice(best, 1)[0];
    result = result ? joinShapes(result, s) : dist(at, s.anchors[0].p) <= dist(at, s.anchors[s.anchors.length - 1].p) ? s : reverseShape(s);
    at = result.anchors[result.anchors.length - 1].p;
  }
  return [result!];
}

function openAtNearest(s: Shape, q: Vec): Shape {
  let k = 0;
  s.anchors.forEach((a, i) => {
    if (dist(a.p, q) < dist(s.anchors[k].p, q)) k = i;
  });
  const anchors = [...s.anchors.slice(k), ...s.anchors.slice(0, k + 1)].map(clone);
  return { anchors, closed: false };
}

// ---------------------------------------------------------------- slicing

export interface Cut {
  seg: number;
  t: number;
}

/**
 * Cut a shape at the given places. An open line falls into pieces; a closed
 * shape is opened at its first cut and then cut at the others. The curve
 * itself does not move: the pieces' ends meet where the cut was.
 */
export function cutShape(src: Shape, cuts: Cut[]): Shape[] {
  if (!cuts.length || src.anchors.length < 2) return [clone(src)];
  const s = clone(src);
  // insert an anchor at each cut, last first so earlier indices stay valid
  const sorted = [...cuts].sort((a, b) => b.seg - a.seg || b.t - a.t);
  const at: number[] = [];
  let lastSeg = -1;
  let lastT = 1; // original t of the previous split on this segment (it now ends there)
  for (const c of sorted) {
    if (c.seg !== lastSeg) lastT = 1;
    lastSeg = c.seg;
    const t = c.t / lastT;
    let idx: number;
    if (t <= 1e-4) idx = c.seg;
    else if (t >= 1 - 1e-4) idx = (c.seg + 1) % s.anchors.length;
    else {
      splitSegment(s, c.seg, t);
      idx = c.seg + 1;
      for (let i = 0; i < at.length; i++) if (at[i] >= idx) at[i]++;
      lastT = c.t;
    }
    if (!at.includes(idx)) at.push(idx);
  }
  let anchors = s.anchors;
  let marks = [...new Set(at)].sort((a, b) => a - b);
  if (s.closed) {
    // open at the first cut: that point becomes both the start and the end
    const k = marks[0];
    anchors = [...anchors.slice(k), ...anchors.slice(0, k + 1)].map(clone);
    const n = s.anchors.length;
    marks = marks.slice(1).map((m) => m - k);
    marks = [0, ...marks, n];
  } else {
    marks = [...new Set([0, ...marks, anchors.length - 1])].sort((a, b) => a - b);
  }
  const pieces: Shape[] = [];
  for (let i = 0; i + 1 < marks.length; i++) {
    const part = anchors.slice(marks[i], marks[i + 1] + 1).map(clone);
    if (part.length < 2) continue;
    part[0].hin = undefined;
    part[part.length - 1].hout = undefined;
    pieces.push({ anchors: part, closed: false });
  }
  return pieces.length ? pieces : [clone(src)];
}

/** Where a straight cut from a to b crosses a shape. */
export function crossings(s: Shape, a: Vec, b: Vec): Cut[] {
  const out: Cut[] = [];
  segments(s).forEach((seg, i) => {
    const N = 48;
    let prev = seg[0];
    for (let k = 1; k <= N; k++) {
      const p = cubic(seg[0], seg[1], seg[2], seg[3], k / N);
      const hit = segX(prev, p, a, b);
      if (hit !== null) out.push({ seg: i, t: (k - 1 + hit) / N });
      prev = p;
    }
  });
  return out;
}

/** Parameter along p→q where it crosses a→b, or null. */
function segX(p: Vec, q: Vec, a: Vec, b: Vec): number | null {
  const r = { x: q.x - p.x, y: q.y - p.y };
  const s = { x: b.x - a.x, y: b.y - a.y };
  const den = r.x * s.y - r.y * s.x;
  if (Math.abs(den) < 1e-12) return null;
  const t = ((a.x - p.x) * s.y - (a.y - p.y) * s.x) / den;
  const u = ((a.x - p.x) * r.y - (a.y - p.y) * r.x) / den;
  return t >= 0 && t < 1 && u >= 0 && u <= 1 ? t : null;
}

/** Open ends of the shapes (index, which end, point). */
export function openEnds(shapes: Shape[]): { shape: number; end: 'start' | 'end'; p: Vec }[] {
  const out: { shape: number; end: 'start' | 'end'; p: Vec }[] = [];
  shapes.forEach((s, i) => {
    if (s.closed || s.anchors.length < 2) return;
    out.push({ shape: i, end: 'start', p: s.anchors[0].p });
    out.push({ shape: i, end: 'end', p: s.anchors[s.anchors.length - 1].p });
  });
  return out;
}

// ---------------------------------------------------------------- to / from patterns

/** Stitch lines of a design in the unit box the rest of the app uses. */
export function designToPattern(d: Design, id: string, name: string): Pattern {
  const paths = d.shapes
    .map((s) => flattenShape(s).map((p) => vec(p.x / d.width, p.y / d.height)))
    .filter((l) => l.length >= 2);
  return { id, name, category: 'My designs', use: d.kind === 'e2e' ? 'e2e' : 'any', aspect: d.height / d.width, paths, design: clone(d) };
}

/** An editable design from any pattern (keeps its own design when it has one). */
export function patternToDesign(p: Pattern, width = 10): Design {
  if (p.design) return clone(p.design);
  const height = Math.max(0.5, width * p.aspect);
  const tol = Math.max(width, height) * 0.004;
  const shapes = p.paths
    .filter((l) => l.length >= 2)
    .map((l) => {
      const pts = l.map((v) => vec(v.x * width, v.y * height));
      const closed = dist(pts[0], pts[pts.length - 1]) < tol * 2 && pts.length > 3;
      return fitLine(pts, tol, closed);
    });
  return { width, height, kind: p.use === 'e2e' ? 'e2e' : 'block', shapes };
}

/** What a design is missing to work as a continuous edge-to-edge repeat. */
export function checkE2E(d: Design): string[] {
  const issues: string[] = [];
  const open = d.shapes.filter((s) => s.anchors.length >= 2);
  if (!open.length) return ['Draw something first.'];
  if (open.length > 1) issues.push(`${open.length} separate lines: join them into one so each repeat sews without stopping.`);
  const s = open[0];
  if (open.length === 1) {
    const a = s.anchors[0].p;
    const b = s.anchors[s.anchors.length - 1].p;
    const tol = d.width * 0.01;
    const [l, r] = a.x <= b.x ? [a, b] : [b, a];
    if (Math.abs(l.x) > tol) issues.push('The line should start on the left edge.');
    if (Math.abs(r.x - d.width) > tol) issues.push('The line should end on the right edge.');
    if (Math.abs(l.y - r.y) > d.height * 0.01) issues.push('Start and end should be at the same height so repeats connect.');
  }
  return issues;
}

/** Move the ends of the (first) line onto the left and right edges at the same height. */
export function snapEnds(d: Design) {
  const s = d.shapes.find((x) => x.anchors.length >= 2);
  if (!s) return;
  let first = s.anchors[0];
  let last = s.anchors[s.anchors.length - 1];
  if (first.p.x > last.p.x) {
    Object.assign(s, reverseShape(s));
    first = s.anchors[0];
    last = s.anchors[s.anchors.length - 1];
  }
  const y = (first.p.y + last.p.y) / 2;
  const move = (a: Anchor, p: Vec) => {
    const dx = p.x - a.p.x;
    const dy = p.y - a.p.y;
    a.p = p;
    if (a.hin) a.hin = { x: a.hin.x + dx, y: a.hin.y + dy };
    if (a.hout) a.hout = { x: a.hout.x + dx, y: a.hout.y + dy };
  };
  move(first, { x: 0, y });
  move(last, { x: d.width, y });
}

// ---------------------------------------------------------------- parts library

export interface Part {
  id: string;
  name: string;
  group: string;
  /** Shape(s) in a unit box (0..1), y down. */
  make: () => Shape[];
}

const TAU = Math.PI * 2;
const fit = (line: Polyline, closed = false) => fitLine(line, 0.012, closed);
const poly = (pts: [number, number][], closed = false): Shape => ({ anchors: pts.map(([x, y]) => ({ p: vec(x, y), smooth: false })), closed });

function heart(): Polyline {
  return sample((t) => {
    const a = t * TAU;
    const x = 16 * Math.sin(a) ** 3;
    const y = 13 * Math.cos(a) - 5 * Math.cos(2 * a) - 2 * Math.cos(3 * a) - Math.cos(4 * a);
    return vec(0.5 + x / 34, 0.45 - y / 34);
  }, 160);
}

export const PARTS: Part[] = [
  { id: 'line', name: 'Line', group: 'Basics', make: () => [poly([[0, 0.5], [1, 0.5]])] },
  { id: 'arc', name: 'Arc', group: 'Basics', make: () => [fit(sample((t) => vec(t, 0.85 - 0.7 * Math.sin(Math.PI * t)), 60))] },
  { id: 's-curve', name: 'S-curve', group: 'Basics', make: () => [fit(sample((t) => vec(t, 0.5 - 0.4 * Math.sin(TAU * t)), 80))] },
  { id: 'wave', name: 'Wave', group: 'Basics', make: () => [fit(sample((t) => vec(t, 0.5 + 0.35 * Math.sin(2 * TAU * t)), 120))] },
  { id: 'zigzag', name: 'Zigzag', group: 'Basics', make: () => [poly([[0, 0.8], [0.25, 0.2], [0.5, 0.8], [0.75, 0.2], [1, 0.8]])] },
  { id: 'circle', name: 'Circle', group: 'Basics', make: () => [fit(sample((t) => vec(0.5 + 0.5 * Math.cos(TAU * t), 0.5 + 0.5 * Math.sin(TAU * t)), 120), true)] },
  { id: 'square', name: 'Square', group: 'Basics', make: () => [poly([[0, 0], [1, 0], [1, 1], [0, 1]], true)] },
  { id: 'diamond', name: 'Diamond', group: 'Basics', make: () => [poly([[0.5, 0], [1, 0.5], [0.5, 1], [0, 0.5]], true)] },
  { id: 'loop', name: 'Loop', group: 'Loops & curls', make: () => [fit(sample((t) => vec(t + 0.28 * Math.sin(TAU * t), 0.75 - 0.5 * Math.sin(Math.PI * t) - 0.25 * (1 - Math.cos(TAU * t)) * 0.5), 120))] },
  { id: 'double-loop', name: 'Double loop', group: 'Loops & curls', make: () => [fit(sample((t) => vec(t + 0.16 * Math.sin(2 * TAU * t), 0.6 - 0.35 * (1 - Math.cos(2 * TAU * t)) * 0.5 - 0.1 * Math.sin(Math.PI * t)), 160))] },
  { id: 'figure8', name: 'Figure 8', group: 'Loops & curls', make: () => [fit(sample((t) => vec(0.5 + 0.45 * Math.sin(TAU * t), 0.5 + 0.48 * Math.sin(TAU * t) * Math.cos(TAU * t) * 2 * 0.5), 140), true)] },
  { id: 'spiral', name: 'Spiral', group: 'Loops & curls', make: () => [fit(sample((t) => { const a = t * 2.5 * TAU; const r = 0.5 * (1 - t); return vec(0.5 + r * Math.cos(a), 0.5 + r * Math.sin(a)); }, 200))] },
  { id: 'curl', name: 'Curl', group: 'Loops & curls', make: () => [fit([...sample((t) => vec(0.3 * t, 1 - 0.5 * t + 0.1 * Math.sin(Math.PI * t)), 30), ...sample((t) => { const a = Math.PI + t * 1.6 * TAU; const r = 0.3 - 0.22 * t; return vec(0.6 + r * Math.cos(a), 0.5 - r * Math.sin(a)); }, 160).slice(1)])] },
  { id: 'swirl', name: 'Swirl', group: 'Loops & curls', make: () => [fit(sample((t) => { const a = t * 1.75 * TAU; const r = 0.08 + 0.42 * t; return vec(0.5 + r * Math.cos(a), 0.5 + r * Math.sin(a)); }, 180))] },
  { id: 'heart', name: 'Heart', group: 'Shapes', make: () => [fit(heart(), true)] },
  { id: 'leaf', name: 'Leaf', group: 'Shapes', make: () => [fit([...sample((t) => vec(t, 0.5 - 0.32 * Math.sin(Math.PI * t)), 60), ...sample((t) => vec(1 - t, 0.5 + 0.32 * Math.sin(Math.PI * t)), 60).slice(1, -1)], true)] },
  { id: 'teardrop', name: 'Teardrop', group: 'Shapes', make: () => [fit(sample((t) => { const a = t * TAU; return vec(0.5 + 0.4 * Math.sin(a) * Math.sin(a / 2), 0.05 + 0.45 * (1 - Math.cos(a))); }, 140), true)] },
  { id: 'petal', name: 'Petal', group: 'Shapes', make: () => [fit(sample((t) => vec(0.5 - 0.42 * Math.sin(TAU * t), 1 - Math.sin(Math.PI * t)), 120))] },
  { id: 'star5', name: 'Star', group: 'Shapes', make: () => [poly(Array.from({ length: 10 }, (_, i) => { const r = i % 2 ? 0.2 : 0.5; const a = -Math.PI / 2 + (i * Math.PI) / 5; return [0.5 + r * Math.cos(a), 0.52 + r * Math.sin(a)] as [number, number]; }), true)] },
  { id: 'flower', name: 'Flower', group: 'Shapes', make: () => [fit(sample((t) => { const a = t * TAU; const r = 0.3 + 0.2 * Math.cos(5 * a); return vec(0.5 + r * Math.cos(a), 0.5 + r * Math.sin(a)); }, 240), true)] },
  { id: 'pebbles', name: 'Pebbles', group: 'Fillers', make: () => [0.25, 0.18, 0.15].map((r, i) => { const c = [vec(0.3, 0.35), vec(0.72, 0.3), vec(0.55, 0.75)][i]; return fit(sample((t) => vec(c.x + r * Math.cos(TAU * t), c.y + r * 0.9 * Math.sin(TAU * t)), 60), true); }) },
  { id: 'scallops', name: 'Scallops', group: 'Fillers', make: () => [fit(sample((t) => { const k = Math.min(3, Math.floor(t * 4)) ; const u = t * 4 - k; return vec(t, 0.8 - 0.6 * Math.sin(Math.PI * u)); }, 200))] },
  { id: 'meander', name: 'Meander', group: 'Fillers', make: () => [fit(sample((t) => vec(t + 0.12 * Math.sin(3 * TAU * t), 0.5 + 0.3 * Math.sin(2 * TAU * t + 0.6) * Math.cos(TAU * t)), 200))] },
  { id: 'echo-arcs', name: 'Echo arcs', group: 'Fillers', make: () => [0.45, 0.32, 0.19].map((r) => fit(sample((t) => vec(0.5 - r * Math.cos(Math.PI * t), 1 - r * 2 * Math.sin(Math.PI * t)), 60))) },
  { id: 'feather', name: 'Feather plume', group: 'Feathers', make: () => feather() },
  { id: 'vine', name: 'Vine with leaves', group: 'Feathers', make: () => vine() },
];

function feather(): Shape[] {
  // a spine with bumps (feather lobes) along one side, sewn as one line
  const pts: Vec[] = [];
  const lobes = 6;
  for (let k = 0; k < lobes; k++) {
    const t0 = k / lobes;
    const t1 = (k + 1) / lobes;
    for (let j = 0; j <= 30; j++) {
      const u = j / 30;
      const t = t0 + (t1 - t0) * u;
      const spine = vec(0.05 + 0.9 * t, 0.85 - 0.5 * Math.sin(Math.PI * t * 0.9));
      const bump = 0.16 * Math.sin(Math.PI * u) * (1 - t * 0.4);
      pts.push(vec(spine.x - bump * 0.4, spine.y - bump));
    }
  }
  return [fit(pts)];
}

function vine(): Shape[] {
  const pts: Vec[] = [];
  for (let k = 0; k <= 240; k++) {
    const t = k / 240;
    const base = vec(t, 0.55 + 0.15 * Math.sin(TAU * t));
    const leaf = Math.max(0, Math.sin(4 * TAU * t)) ** 2;
    pts.push(vec(base.x, base.y - 0.35 * leaf * (k % 2 ? 1 : 1)));
  }
  return [fit(pts)];
}
