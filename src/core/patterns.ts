// Built-in pattern library. Every pattern is defined in a normalized unit box
// (x and y in 0..1, y down). Edge-to-edge patterns start on the left edge and
// finish on the right edge at the same height so repeats chain into one
// continuous line. Layout code scales the unit box to the real size.

import { Polyline, Vec, sample, vec, boundsOf, rectValid } from './geometry';

export type PatternUse = 'e2e' | 'block' | 'any';

export interface Pattern {
  id: string;
  name: string;
  category: string;
  use: PatternUse;
  /** Suggested height / width for a repeat. */
  aspect: number;
  paths: Polyline[];
  builtIn?: boolean;
  /** Free-text origin, e.g. the imported file name. */
  source?: string;
  /** Editable curves, for patterns made or edited in the Pattern Studio. */
  design?: import('./shapes').Design;
}

const TAU = Math.PI * 2;

/** Periodic x offset that keeps x(0)=0 and x(1)=1. */
const xWobble = (t: number, terms: [number, number, number][]) =>
  t + terms.reduce((s, [a, k, ph]) => s + a * (Math.sin(TAU * k * t + ph) - Math.sin(ph)), 0);

function wave(): Polyline {
  return sample((t) => vec(t, 0.5 + 0.4 * Math.sin(TAU * t)), 120);
}

function loops(): Polyline {
  const k = 3;
  return sample((t) => {
    const th = TAU * k * t;
    return vec(t - 0.11 * Math.sin(th), 0.55 - 0.38 * Math.cos(th));
  }, 360);
}

function meander(): Polyline {
  return sample(
    (t) =>
      vec(
        xWobble(t, [
          [0.06, 2, 0.7],
          [0.022, 5, 2.1],
        ]),
        0.5 + 0.28 * Math.sin(TAU * 3 * t + 0.3) + 0.12 * Math.sin(TAU * 7 * t + 1.2),
      ),
    600,
  );
}

function ribbonCandy(): Polyline {
  const k = 3;
  return sample((t) => {
    const th = TAU * k * t;
    return vec(t - 0.045 * Math.sin(2 * th), 0.5 - 0.44 * Math.cos(th));
  }, 600);
}

function zigzag(): Polyline {
  return [vec(0, 0.9), vec(0.25, 0.1), vec(0.5, 0.9), vec(0.75, 0.1), vec(1, 0.9)];
}

function pianoKeys(): Polyline {
  const pts: Polyline = [];
  const n = 8;
  for (let i = 0; i <= n; i++) {
    const x = i / n;
    const top = i % 2 === 0;
    pts.push(vec(x, top ? 0.05 : 0.95), vec(x, top ? 0.95 : 0.05));
  }
  pts.pop();
  pts.push(vec(1, 0.05));
  // keep first & last height equal so repeats chain
  pts[0] = vec(0, 0.05);
  return pts;
}

function scallops(): Polyline {
  const pts: Polyline = [];
  const n = 2;
  for (let i = 0; i < n; i++) {
    const cx = (i + 0.5) / n;
    const r = 0.5 / n;
    for (let j = i === 0 ? 0 : 1; j <= 40; j++) {
      const a = Math.PI + (Math.PI * j) / 40;
      pts.push(vec(cx + r * Math.cos(a), 0.85 + 1.4 * r * Math.sin(a)));
    }
  }
  return pts;
}

function hearts(): Polyline {
  const base = 0.88;
  const pts: Polyline = [vec(0, base)];
  const cx = 0.5;
  // classic heart curve, scaled into the box; tip is at s = π
  const heart = (s: number): Vec => {
    const hx = 16 * Math.sin(s) ** 3;
    const hy = 13 * Math.cos(s) - 5 * Math.cos(2 * s) - 2 * Math.cos(3 * s) - Math.cos(4 * s);
    return vec(cx + (hx / 17) * 0.42, 0.44 - (hy / 17) * 0.44 + 0.02);
  };
  const tip = heart(Math.PI);
  pts.push(vec(tip.x - 0.08, base), tip);
  for (let i = 1; i <= 160; i++) pts.push(heart(Math.PI + (TAU * i) / 160));
  pts.push(vec(tip.x + 0.08, base), vec(1, base));
  return pts;
}

function stars(): Polyline {
  const c = vec(0.5, 0.52);
  const R = 0.45;
  const vtx = (i: number) => {
    const a = -Math.PI / 2 + (TAU * i * 2) / 5 + (TAU * 2) / 5; // start at lower-left point
    return vec(c.x + R * Math.cos(a), c.y + R * Math.sin(a));
  };
  const start = vtx(0);
  const pts: Polyline = [vec(0, start.y), start];
  for (let i = 1; i <= 5; i++) pts.push(vtx(i));
  pts.push(vec(1, start.y));
  return pts;
}

function swirl(): Polyline {
  const c = vec(0.5, 0.5);
  const R = 0.42;
  const turns = 2.25;
  const n = 240;
  const inward: Polyline = [];
  for (let i = 0; i <= n; i++) {
    const f = i / n;
    const th = f * turns * TAU;
    const r = R * (1 - 0.92 * f);
    inward.push(vec(c.x - r * Math.cos(th), c.y + r * Math.sin(th)));
  }
  // point-reflect the inward spiral and walk it backwards: a double spiral
  const outward = inward.map((p) => vec(2 * c.x - p.x, 2 * c.y - p.y)).reverse();
  return [vec(0, 0.5), ...inward, ...outward.slice(1), vec(1, 0.5)];
}

function pebbles(): Polyline {
  const radii = [0.09, 0.06, 0.12, 0.07, 0.1, 0.06];
  const sum = radii.reduce((s, r) => s + 2 * r, 0);
  const k = 1 / sum;
  const pts: Polyline = [];
  let x = 0;
  radii.forEach((r0, i) => {
    const r = r0 * k;
    const cx = x + r;
    const cy = 0.5 + (i % 2 ? -1 : 1) * 0.12;
    const yScale = 1.6;
    // 1.5 turns: from leftmost point, round once, then over the top to the rightmost point
    for (let j = 0; j <= 90; j++) {
      const a = Math.PI + (TAU * 1.5 * j) / 90;
      pts.push(vec(cx + r * Math.cos(a), cy + r * yScale * Math.sin(a)));
    }
    x += 2 * r;
  });
  // level ends for chaining
  pts.unshift(vec(0, 0.5));
  pts.push(vec(1, 0.5));
  return pts;
}

function leafAt(base: Vec, angle: number, len: number, width: number): Polyline {
  const pts: Polyline = [];
  const ca = Math.cos(angle);
  const sa = Math.sin(angle);
  const toWorld = (u: number, v: number) => vec(base.x + u * ca - v * sa, base.y + u * sa + v * ca);
  for (let i = 0; i <= 24; i++) {
    const u = i / 24;
    pts.push(toWorld(u * len, Math.sin(Math.PI * u) * width));
  }
  for (let i = 24; i >= 0; i--) {
    const u = i / 24;
    pts.push(toWorld(u * len, -Math.sin(Math.PI * u) * width * 0.8));
  }
  return pts;
}

function vine(): Polyline {
  const f = (t: number) => vec(t, 0.5 + 0.18 * Math.sin(TAU * t));
  const pts: Polyline = [];
  const leaves = [0.12, 0.37, 0.62, 0.87];
  let li = 0;
  for (let i = 0; i <= 200; i++) {
    const t = i / 200;
    const p = f(t);
    pts.push(p);
    if (li < leaves.length && t >= leaves[li]) {
      const up = li % 2 === 0 ? -1 : 1;
      const slope = Math.atan2(0.18 * TAU * Math.cos(TAU * t), 1);
      pts.push(...leafAt(p, slope + up * 1.0, 0.3, 0.08).slice(1));
      li++;
    }
  }
  return pts;
}

function plumes(): Polyline {
  // teardrop plumes alternating above and below a gentle spine
  const pts: Polyline = [vec(0, 0.5)];
  const n = 6;
  for (let i = 0; i < n; i++) {
    const x0 = i / n;
    const x1 = (i + 1) / n;
    const up = i % 2 === 0 ? -1 : 1;
    for (let j = 1; j <= 40; j++) {
      const s = j / 40;
      const a = Math.PI * s;
      const bulge = Math.sin(a) ** 0.7;
      const x = x0 + (x1 - x0) * (s + 0.9 * Math.sin(TAU * s) * 0.35);
      pts.push(vec(x, 0.5 + up * 0.44 * bulge * (0.6 + 0.4 * Math.sin(a))));
    }
  }
  return pts;
}

function greekKey(): Polyline {
  const s = [
    [0, 0.9],
    [0.1, 0.9],
    [0.1, 0.1],
    [0.9, 0.1],
    [0.9, 0.7],
    [0.3, 0.7],
    [0.3, 0.3],
    [0.7, 0.3],
    [0.7, 0.5],
    [0.5, 0.5],
    [0.5, 0.9],
    [1, 0.9],
  ];
  return s.map(([x, y]) => vec(x, y));
}

function daisy(): Polyline {
  const c = vec(0.5, 0.5);
  const R = 0.46;
  const pts: Polyline = [vec(0, 0.5), vec(0.04, 0.5)];
  // rose curve r = R sin(5θ), θ ∈ [0, π] passes through the centre at both ends
  const rose = sample((t) => {
    const th = Math.PI * t + Math.PI; // start heading left
    const r = R * Math.sin(5 * (th - Math.PI));
    return vec(c.x + r * Math.cos(th), c.y + r * Math.sin(th));
  }, 400);
  pts.push(...rose, vec(0.96, 0.5), vec(1, 0.5));
  return pts;
}

function baptistFan(): Polyline {
  // nested quarter arcs around the lower-left corner, sewn alternately out and
  // back; an odd count ends at the lower-right corner, where the next fan starts
  const pts: Polyline = [vec(0, 1)];
  const arcs = 5;
  for (let k = 1; k <= arcs; k++) {
    const r = k / arcs;
    const forward = k % 2 === 1;
    for (let j = 0; j <= 30; j++) {
      const a = (Math.PI / 2) * (forward ? j / 30 : 1 - j / 30);
      pts.push(vec(r * Math.sin(a), 1 - r * Math.cos(a)));
    }
  }
  return pts;
}

// ---------- block designs (unit square) ----------

function orangePeel(): Polyline {
  const pts: Polyline = [];
  const arc = (from: Vec, to: Vec, bulge: number, n = 40) => {
    const nx = -(to.y - from.y);
    const ny = to.x - from.x;
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      const b = Math.sin(Math.PI * t) * bulge;
      pts.push(vec(from.x + (to.x - from.x) * t + nx * b, from.y + (to.y - from.y) * t + ny * b));
    }
  };
  const A = vec(0, 0);
  const B = vec(1, 1);
  const C = vec(1, 0);
  const D = vec(0, 1);
  arc(A, B, 0.22);
  arc(B, A, 0.22);
  pts.push(D);
  arc(D, C, 0.22);
  arc(C, D, 0.22);
  return pts;
}

function echoSquares(): Polyline {
  const pts: Polyline = [];
  const rings = 4;
  for (let k = 0; k < rings; k++) {
    const m = 0.04 + k * 0.12;
    const ring = [vec(m, m), vec(1 - m, m), vec(1 - m, 1 - m), vec(m, 1 - m), vec(m, m + 0.12)];
    pts.push(...ring);
  }
  return pts;
}

function ditchOutline(): Polyline {
  return [vec(0, 0), vec(1, 0), vec(1, 1), vec(0, 1), vec(0, 0)];
}

function xCross(): Polyline {
  return [vec(0, 0), vec(1, 1), vec(1, 0), vec(0, 1)];
}

function featherWreath(): Polyline {
  const c = vec(0.5, 0.5);
  const pts: Polyline = [];
  const n = 12;
  const r0 = 0.24;
  for (let i = 0; i < n; i++) {
    const a0 = (TAU * i) / n;
    const a1 = (TAU * (i + 1)) / n;
    for (let j = 0; j <= 30; j++) {
      const s = j / 30;
      const a = a0 + (a1 - a0) * (s - 0.25 * Math.sin(TAU * s));
      const r = r0 + 0.24 * Math.sin(Math.PI * s) ** 0.8;
      pts.push(vec(c.x + r * Math.cos(a), c.y + r * Math.sin(a)));
    }
  }
  return pts;
}

function star8(): Polyline {
  const c = vec(0.5, 0.5);
  const pts: Polyline = [];
  for (let i = 0; i <= 16; i++) {
    const a = -Math.PI / 2 + (TAU * i) / 16;
    const r = i % 2 === 0 ? 0.48 : 0.2;
    pts.push(vec(c.x + r * Math.cos(a), c.y + r * Math.sin(a)));
  }
  return pts;
}

function lineGrid(): Polyline[] {
  // cross-hatch at 45°, serpentine so it sews as one continuous line
  const pts: Polyline = [];
  const n = 6;
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const seg = [vec(t, 0), vec(0, t)];
    if (i % 2) seg.reverse();
    pts.push(...seg);
  }
  for (let i = 1; i <= n; i++) {
    const t = i / n;
    const seg = [vec(1, t), vec(t, 1)];
    if ((n + i) % 2) seg.reverse();
    pts.push(...seg);
  }
  return [pts];
}

export const BUILT_IN_PATTERNS: Pattern[] = [
  { id: 'wave', name: 'Gentle Wave', category: 'Simple', use: 'e2e', aspect: 0.5, paths: [wave()] },
  { id: 'loops', name: 'Loop-de-Loop', category: 'Simple', use: 'e2e', aspect: 0.4, paths: [loops()] },
  { id: 'meander', name: 'Meander', category: 'Organic', use: 'e2e', aspect: 0.45, paths: [meander()] },
  { id: 'ribbon', name: 'Ribbon Candy', category: 'Classic', use: 'e2e', aspect: 0.55, paths: [ribbonCandy()] },
  { id: 'zigzag', name: 'Zig Zag', category: 'Geometric', use: 'e2e', aspect: 0.4, paths: [zigzag()] },
  { id: 'piano', name: 'Piano Keys', category: 'Geometric', use: 'e2e', aspect: 0.5, paths: [pianoKeys()] },
  { id: 'scallops', name: 'Clamshell Scallops', category: 'Classic', use: 'e2e', aspect: 0.5, paths: [scallops()] },
  { id: 'baptist', name: 'Baptist Fan', category: 'Classic', use: 'e2e', aspect: 1, paths: [baptistFan()] },
  { id: 'hearts', name: 'Heart Chain', category: 'Novelty', use: 'e2e', aspect: 0.8, paths: [hearts()] },
  { id: 'stars', name: 'Starry Night', category: 'Novelty', use: 'e2e', aspect: 0.9, paths: [stars()] },
  { id: 'swirl', name: 'Double Swirl', category: 'Organic', use: 'e2e', aspect: 0.9, paths: [swirl()] },
  { id: 'pebbles', name: 'Pebbles', category: 'Organic', use: 'e2e', aspect: 0.5, paths: [pebbles()] },
  { id: 'vine', name: 'Leafy Vine', category: 'Floral', use: 'e2e', aspect: 0.6, paths: [vine()] },
  { id: 'plumes', name: 'Plumes', category: 'Floral', use: 'e2e', aspect: 0.5, paths: [plumes()] },
  { id: 'daisy', name: 'Daisy Chain', category: 'Floral', use: 'any', aspect: 1, paths: [daisy()] },
  { id: 'greek', name: 'Greek Key', category: 'Geometric', use: 'e2e', aspect: 0.6, paths: [greekKey()] },
  { id: 'orange-peel', name: 'Orange Peel', category: 'Block', use: 'block', aspect: 1, paths: [orangePeel()] },
  { id: 'echo', name: 'Echo Squares', category: 'Block', use: 'block', aspect: 1, paths: [echoSquares()] },
  { id: 'ditch', name: 'Ditch Outline', category: 'Block', use: 'block', aspect: 1, paths: [ditchOutline()] },
  { id: 'x', name: 'X Marks', category: 'Block', use: 'block', aspect: 1, paths: [xCross()] },
  { id: 'wreath', name: 'Petal Wreath', category: 'Block', use: 'block', aspect: 1, paths: [featherWreath()] },
  { id: 'star8', name: 'Eight-Point Star', category: 'Block', use: 'block', aspect: 1, paths: [star8()] },
  { id: 'hatch', name: 'Cross-Hatch', category: 'Block', use: 'block', aspect: 1, paths: lineGrid() },
].map((p) => ({ ...p, builtIn: true }) as Pattern);

/** Rescale arbitrary paths into the normalized unit box, keeping the true aspect. */
export function normalizePattern(paths: Polyline[], name: string, source?: string): Pattern {
  const b = boundsOf(paths);
  if (!rectValid(b)) throw new Error('The file contains no stitch lines');
  const w = Math.max(b.maxX - b.minX, 1e-9);
  const h = Math.max(b.maxY - b.minY, 1e-9);
  const norm = paths.map((l) => l.map((p) => vec((p.x - b.minX) / w, (p.y - b.minY) / h)));
  return {
    id: 'custom-' + Math.random().toString(36).slice(2, 10),
    name,
    category: 'Imported',
    use: 'any',
    aspect: h / w,
    paths: norm,
    source,
  };
}
