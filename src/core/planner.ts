// Splits a design into machine passes (the area reachable before the quilt
// must be advanced), orders the stitching, and estimates time and thread.

import { Mat, Polyline, Vec, apply, boundsOf, clipPolyline, dist, polylineLength, rectPolygon } from './geometry';

export interface MachineSettings {
  /** Usable sewing depth front-to-back between quilt advances (inches). */
  throatDepth: number;
  /** Usable carriage travel left-to-right (inches). */
  fieldWidth: number;
  stitchSpeed: number; // inches per minute while stitching
  travelSpeed: number; // inches per minute for needle-up moves
  spi: number; // stitches per inch
  tieOffStitches: number;
  tieOffLength: number; // inches
  joinDistance: number; // gaps shorter than this are sewn through rather than tied off
  bobbinYards: number;
  threadFactor: number; // thread used per inch of stitch line (accounts for take-up)
  advanceSeconds: number; // time allowed for a manual advance + realign
  optimizeOrder: boolean;
}

export const DEFAULT_SETTINGS: MachineSettings = {
  throatDepth: 18,
  fieldWidth: 120,
  stitchSpeed: 540,
  travelSpeed: 1200,
  spi: 11,
  tieOffStitches: 4,
  tieOffLength: 0.08,
  joinDistance: 0.3,
  bobbinYards: 110,
  threadFactor: 1.12,
  advanceSeconds: 90,
  optimizeOrder: true,
};

export interface Pass {
  index: number;
  /** Quilt y that sits at the top of the reachable field for this pass. */
  bandTop: number;
  bandBottom: number;
  paths: Polyline[];
  stitchLength: number;
  advanceBefore: number; // inches to advance the quilt before this pass
}

export interface Plan {
  passes: Pass[];
  stitchLength: number;
  travelLength: number;
  tieOffs: number;
  stitches: number;
  seconds: number;
  topYards: number;
  bobbinYards: number;
  bobbins: number;
  warnings: string[];
}

interface Item {
  line: Polyline;
  order: number;
  minY: number;
  maxY: number;
}

function toItem(line: Polyline, order: number): Item {
  const b = boundsOf(line);
  return { line, order, minY: b.minY, maxY: b.maxY };
}

const BIG = 1e6;

function bandClip(line: Polyline, top: number, bottom: number) {
  return clipPolyline(line, rectPolygon({ minX: -BIG, minY: top, maxX: BIG, maxY: bottom }));
}

export function assignPasses(lines: Polyline[], throat: number): { top: number; items: Item[] }[] {
  const queue = lines.filter((l) => l.length >= 2).map(toItem);
  const resort = () => queue.sort((a, b) => a.minY - b.minY || a.order - b.order);
  resort();
  const passes: { top: number; items: Item[] }[] = [];
  let cur: { top: number; items: Item[] } | null = null;
  const eps = 1e-6;
  while (queue.length) {
    const it = queue.shift()!;
    // fits in the field we are already sewing
    if (cur && it.maxY <= cur.top + throat + eps) {
      cur.items.push(it);
      continue;
    }
    const tall = it.maxY - it.minY > throat + eps;
    // Starts inside the current field but runs past it. Rather than advance a
    // tiny amount, sew the part that fits now and carry the rest to later passes.
    if (cur && it.minY < cur.top + throat - eps && (tall || it.minY - cur.top < throat * 0.25)) {
      const end = cur.top + throat;
      for (const l of bandClip(it.line, -BIG, end)) cur.items.push(toItem(l, it.order));
      bandClip(it.line, end, BIG).forEach((l, k) => queue.push(toItem(l, it.order + (k + 1) * 1e-4)));
      resort();
      continue;
    }
    // otherwise advance: the new field starts at the top of this path
    cur = { top: it.minY, items: [] };
    passes.push(cur);
    if (!tall) {
      cur.items.push(it);
      continue;
    }
    const end = cur.top + throat;
    for (const l of bandClip(it.line, -BIG, end)) cur.items.push(toItem(l, it.order));
    bandClip(it.line, end, BIG).forEach((l, k) => queue.push(toItem(l, it.order + (k + 1) * 1e-4)));
    resort();
  }
  for (const p of passes) p.items.sort((a, b) => a.order - b.order);
  return passes;
}

/** Greedy nearest-neighbour ordering that may also reverse a path. */
export function optimizeOrder(lines: Polyline[], start: Vec): Polyline[] {
  const left = lines.slice();
  const out: Polyline[] = [];
  let at = start;
  while (left.length) {
    let best = 0;
    let bestD = Infinity;
    let rev = false;
    for (let i = 0; i < left.length; i++) {
      const l = left[i];
      const d0 = dist(at, l[0]);
      const d1 = dist(at, l[l.length - 1]);
      if (d0 < bestD) [best, bestD, rev] = [i, d0, false];
      if (d1 < bestD) [best, bestD, rev] = [i, d1, true];
    }
    let l = left.splice(best, 1)[0];
    if (rev) l = l.slice().reverse();
    out.push(l);
    at = l[l.length - 1];
  }
  return out;
}

export function makePlan(lines: Polyline[], s: MachineSettings): Plan {
  const raw = assignPasses(lines, s.throatDepth).map((rp) => ({ top: rp.top, bottom: rp.top + s.throatDepth, lines: rp.items.map((i) => i.line) }));
  return planFromBands(raw, s);
}

/** A plan whose passes are given directly, e.g. one pass per marked row. */
export function planFromBands(raw: { top: number; bottom: number; lines: Polyline[] }[], s: MachineSettings): Plan {
  const warnings: string[] = [];
  let stitchLength = 0;
  let travelLength = 0;
  let tieOffs = 0;
  let prevTop = raw.length ? raw[0].top : 0;
  let at: Vec | null = null;
  const passes: Pass[] = raw.map((rp, index) => {
    let paths = rp.lines.filter((l) => l.length >= 2);
    if (s.optimizeOrder) paths = optimizeOrder(paths, at ?? paths[0]?.[0] ?? { x: 0, y: rp.top });
    const len = paths.reduce((a, l) => a + polylineLength(l), 0);
    const b = boundsOf(paths);
    if (b.maxX - b.minX > s.fieldWidth + 1e-6)
      warnings.push(`Pass ${index + 1} is ${(b.maxX - b.minX).toFixed(1)}" wide, more than the ${s.fieldWidth}" carriage travel.`);
    // travel & tie-offs
    let pos: Vec | null = null;
    for (const l of paths) {
      const gap = pos ? dist(pos, l[0]) : Infinity;
      if (!pos || gap > s.joinDistance) {
        tieOffs += 2;
        if (pos) travelLength += gap;
      } else stitchLength += gap;
      pos = l[l.length - 1];
    }
    if (paths.length) at = { x: paths[paths.length - 1].slice(-1)[0].x, y: paths[paths.length - 1].slice(-1)[0].y };
    stitchLength += len;
    const pass: Pass = {
      index,
      bandTop: rp.top,
      bandBottom: rp.bottom,
      paths,
      stitchLength: len,
      advanceBefore: index === 0 ? 0 : rp.top - prevTop,
    };
    prevTop = rp.top;
    return pass;
  });
  const tieSeconds = 3;
  const seconds =
    (stitchLength / s.stitchSpeed) * 60 +
    (travelLength / s.travelSpeed) * 60 +
    tieOffs * tieSeconds +
    Math.max(0, passes.length - 1) * s.advanceSeconds;
  const yards = (stitchLength * s.threadFactor) / 36;
  return {
    passes,
    stitchLength,
    travelLength,
    tieOffs,
    stitches: Math.round(stitchLength * s.spi),
    seconds,
    topYards: yards,
    bobbinYards: yards,
    bobbins: s.bobbinYards > 0 ? yards / s.bobbinYards : 0,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// Machine jobs: the concrete move list sent to a machine driver for one pass.

export type JobOp =
  | { kind: 'travel'; to: Vec }
  | { kind: 'tie'; at: Vec; dir: Vec; stitches: number; length: number }
  | { kind: 'stitch'; points: Vec[]; source: { path: number; fromSegment: number } };

export interface MachineJob {
  id: string;
  passIndex: number;
  ops: JobOp[];
  /** Total stitched inches, for progress. */
  stitchLength: number;
}

function unitDir(a: Vec, b: Vec): Vec {
  const d = dist(a, b) || 1;
  return { x: (b.x - a.x) / d, y: (b.y - a.y) / d };
}

/**
 * Build the move list for one pass in machine coordinates.
 * `toMachine` maps quilt coordinates into machine coordinates (includes the
 * pass offset and any alignment correction). `startAt` lets the quilter
 * resume from a chosen point: path index + segment + fraction.
 */
export function buildJob(
  pass: Pass,
  s: MachineSettings,
  toMachine: Mat,
  startAt?: { path: number; segment: number; t: number },
): MachineJob {
  const ops: JobOp[] = [];
  let pos: Vec | null = null;
  let stitchLength = 0;
  pass.paths.forEach((path, pi) => {
    if (startAt && pi < startAt.path) return;
    let pts = path;
    let fromSegment = 0;
    if (startAt && pi === startAt.path) {
      const a = path[startAt.segment];
      const b = path[startAt.segment + 1] ?? a;
      pts = [{ x: a.x + (b.x - a.x) * startAt.t, y: a.y + (b.y - a.y) * startAt.t }, ...path.slice(startAt.segment + 1)];
      fromSegment = startAt.segment;
    }
    const m = pts.map((p) => apply(toMachine, p));
    if (m.length < 2) return;
    const gap = pos ? dist(pos, m[0]) : Infinity;
    if (pos && gap <= s.joinDistance) {
      ops.push({ kind: 'stitch', points: [pos, m[0]], source: { path: pi, fromSegment } });
    } else {
      if (pos) ops.push({ kind: 'tie', at: pos, dir: { x: 0, y: 0 }, stitches: s.tieOffStitches, length: s.tieOffLength });
      ops.push({ kind: 'travel', to: m[0] });
      ops.push({ kind: 'tie', at: m[0], dir: unitDir(m[0], m[1]), stitches: s.tieOffStitches, length: s.tieOffLength });
    }
    ops.push({ kind: 'stitch', points: m, source: { path: pi, fromSegment } });
    stitchLength += polylineLength(m);
    pos = m[m.length - 1];
  });
  if (pos) ops.push({ kind: 'tie', at: pos, dir: { x: 0, y: 0 }, stitches: s.tieOffStitches, length: s.tieOffLength });
  return { id: Math.random().toString(36).slice(2), passIndex: pass.index, ops, stitchLength };
}

export function formatDuration(sec: number): string {
  const m = Math.round(sec / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}
