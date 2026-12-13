import { describe, expect, it } from 'vitest';
import {
  apply,
  boundsOf,
  clipPolyline,
  compose,
  dist,
  invert,
  polylineLength,
  rectPolygon,
  rigidFromTwoPoints,
  rotate,
  simplify,
  translate,
  vec,
} from '../src/core/geometry';
import { layoutBlocks, layoutBorder, layoutE2E, layoutRows, makeLookup } from '../src/core/layout';
import { checkQuad, rowLayout, rowPaths, sortCorners, RowsParams } from '../src/core/rows';
import { BUILT_IN_PATTERNS, normalizePattern } from '../src/core/patterns';
import { DEFAULT_SETTINGS, assignPasses, buildJob, makePlan, optimizeOrder, planFromBands } from '../src/core/planner';
import { defaultElement } from '../src/core/project';
import { parseDXF, parseHPGL, parsePathData, parseTransform } from '../src/core/importers';
import { jobToGcode } from '../src/machine/gcode';
import { jobMoves } from '../src/machine/driver';
import { SimulatorDriver } from '../src/machine/simulator';

const quilt = { width: 60, height: 72, fabric: '#fff', boundary: null };

describe('geometry', () => {
  it('composes and inverts transforms', () => {
    const m = compose(rotate(0.7), translate(3, -2));
    const p = vec(1.5, 4);
    const back = apply(invert(m), apply(m, p));
    expect(back.x).toBeCloseTo(p.x);
    expect(back.y).toBeCloseTo(p.y);
  });

  it('clips a line crossing a rectangle', () => {
    const pieces = clipPolyline([vec(-5, 5), vec(15, 5)], rectPolygon({ minX: 0, minY: 0, maxX: 10, maxY: 10 }));
    expect(pieces).toHaveLength(1);
    expect(pieces[0][0].x).toBeCloseTo(0);
    expect(pieces[0][1].x).toBeCloseTo(10);
  });

  it('splits a line that leaves and re-enters a concave boundary', () => {
    const U = [vec(0, 0), vec(3, 0), vec(3, 8), vec(7, 8), vec(7, 0), vec(10, 0), vec(10, 10), vec(0, 10)];
    const pieces = clipPolyline([vec(-1, 4), vec(11, 4)], U);
    expect(pieces).toHaveLength(2);
    expect(polylineLength(pieces[0]) + polylineLength(pieces[1])).toBeCloseTo(6);
  });

  it('simplifies collinear points away', () => {
    const line = [vec(0, 0), vec(1, 0.001), vec(2, 0), vec(3, 0)];
    expect(simplify(line, 0.01)).toHaveLength(2);
  });

  it('solves two-point alignment including rotation', () => {
    const truth = compose(rotate(0.05), translate(1.2, -0.4));
    const a = vec(5, 2);
    const b = vec(40, 9);
    const m = rigidFromTwoPoints(a, b, apply(truth, a), apply(truth, b));
    const probe = vec(20, 15);
    expect(dist(apply(m, probe), apply(truth, probe))).toBeLessThan(1e-9);
  });
});

describe('patterns', () => {
  it('edge-to-edge patterns start and end at the same height so repeats chain', () => {
    for (const p of BUILT_IN_PATTERNS.filter((p) => p.use === 'e2e')) {
      const l = p.paths[0];
      expect(Math.abs(l[0].y - l[l.length - 1].y), p.name).toBeLessThan(0.02);
      expect(l[0].x, p.name).toBeCloseTo(0, 1);
      expect(l[l.length - 1].x, p.name).toBeCloseTo(1, 1);
    }
  });

  it('normalizes imported artwork into the unit box', () => {
    const p = normalizePattern([[vec(10, 20), vec(30, 30)]], 'x');
    const b = boundsOf(p.paths);
    expect(b.minX).toBe(0);
    expect(b.maxX).toBe(1);
    expect(p.aspect).toBeCloseTo(0.5);
  });
});

describe('layout', () => {
  const lookup = makeLookup([]);

  it('fills the quilt with continuous rows, clipped to the overhang', () => {
    const el = defaultElement('e2e', quilt);
    if (el.type !== 'e2e') throw new Error();
    const lines = layoutE2E(el.params, quilt, lookup(el.params.patternId)!);
    const b = boundsOf(lines);
    expect(b.minX).toBeGreaterThanOrEqual(-el.params.overhang - 1e-6);
    expect(b.maxX).toBeLessThanOrEqual(quilt.width + el.params.overhang + 1e-6);
    expect(b.maxY).toBeGreaterThan(quilt.height - 1);
    // continuous rows: about one line per row
    expect(lines.length).toBeLessThan(Math.ceil((quilt.height + 2) / el.params.rowPitch) + 3);
  });

  it('respects a custom boundary', () => {
    const el = defaultElement('e2e', quilt);
    if (el.type !== 'e2e') throw new Error();
    const tri = [vec(0, 0), vec(60, 0), vec(0, 72)];
    const lines = layoutE2E(el.params, { ...quilt, boundary: tri }, lookup('wave')!);
    for (const l of lines) for (const p of l) expect(p.x / 60 + p.y / 72).toBeLessThanOrEqual(1 + 1e-6);
  });

  it('places one design per block', () => {
    const el = defaultElement('block', quilt);
    if (el.type !== 'block') throw new Error();
    const lines = layoutBlocks({ ...el.params, cols: 3, rows: 2 }, lookup('x')!);
    expect(lines).toHaveLength(6);
  });

  it('runs a border around every chosen side', () => {
    const el = defaultElement('border', quilt);
    if (el.type !== 'border') throw new Error();
    const lines = layoutBorder(el.params, quilt, lookup('wave')!);
    const b = boundsOf(lines);
    expect(b.minX).toBeGreaterThanOrEqual(el.params.inset - 1e-6);
    expect(b.maxY).toBeLessThanOrEqual(quilt.height - el.params.inset + 1e-6);
  });
});

describe('planner', () => {
  it('keeps whole rows together and advances between passes', () => {
    const rows = [0, 6, 12, 18, 24, 30].map((y) => [vec(0, y), vec(60, y + 5)]);
    const passes = assignPasses(rows, 18);
    expect(passes.map((p) => p.items.length)).toEqual([3, 3]);
    expect(passes[1].top).toBe(18);
  });

  it('splits a path that is taller than the throat', () => {
    const passes = assignPasses([[vec(0, 0), vec(0, 50)]], 18);
    expect(passes).toHaveLength(3);
    const total = passes.flatMap((p) => p.items).reduce((s, i) => s + polylineLength(i.line), 0);
    expect(total).toBeCloseTo(50);
  });

  it('never advances a sliver: a tall side border is split at the field edge', () => {
    const blockRow = [vec(0, 0.25), vec(60, 11.75)];
    const borderSide = [vec(59, 0.5), vec(59, 66)];
    const passes = assignPasses([blockRow, borderSide], 18);
    expect(passes[0].items).toHaveLength(2);
    for (let i = 1; i < passes.length; i++) expect(passes[i].top - passes[i - 1].top).toBeGreaterThan(4);
  });

  it('orders paths to reduce travel', () => {
    const a = [vec(0, 0), vec(10, 0)];
    const b = [vec(30, 0), vec(20, 0)];
    const c = [vec(10, 1), vec(19, 1)];
    const out = optimizeOrder([a, b, c], vec(0, 0));
    expect(out[1]).toBe(c);
    expect(out[2][0]).toEqual(vec(20, 0)); // reversed so it starts at the nearer end
  });

  it('estimates thread, time and bobbins', () => {
    const plan = makePlan([[vec(0, 0), vec(360, 0)]], { ...DEFAULT_SETTINGS, fieldWidth: 400 });
    expect(plan.stitchLength).toBeCloseTo(360);
    expect(plan.topYards).toBeCloseTo((360 * DEFAULT_SETTINGS.threadFactor) / 36);
    expect(plan.seconds).toBeGreaterThan((360 / DEFAULT_SETTINGS.stitchSpeed) * 60);
    expect(plan.warnings).toHaveLength(0);
  });

  it('builds jobs that tie off, travel and can resume mid-line', () => {
    const plan = makePlan([[vec(0, 0), vec(10, 0)], [vec(20, 0), vec(30, 0)]], DEFAULT_SETTINGS);
    const job = buildJob(plan.passes[0], DEFAULT_SETTINGS, translate(0, 0));
    expect(job.ops.filter((o) => o.kind === 'travel')).toHaveLength(2);
    expect(job.ops.filter((o) => o.kind === 'tie')).toHaveLength(4);
    expect(job.stitchLength).toBeCloseTo(20);
    const resumed = buildJob(plan.passes[0], DEFAULT_SETTINGS, translate(0, 0), { path: 0, segment: 0, t: 0.5 });
    expect(resumed.stitchLength).toBeCloseTo(15);
  });
});

describe('importers', () => {
  it('parses SVG path data with curves and relative moves', () => {
    const lines = parsePathData('M0 0 L10 0 l0 10 C 10 20 20 20 20 10 Z m 5 5 h 3');
    expect(lines).toHaveLength(2);
    expect(lines[0][0]).toEqual(vec(0, 0));
    expect(lines[0][lines[0].length - 1]).toEqual(vec(0, 0));
    expect(lines[1][lines[1].length - 1]).toEqual(vec(8, 5));
  });

  it('parses SVG arcs to the right endpoint', () => {
    const [l] = parsePathData('M0 0 A 5 5 0 0 1 10 0');
    const end = l[l.length - 1];
    expect(end.x).toBeCloseTo(10);
    expect(end.y).toBeCloseTo(0);
    expect(Math.min(...l.map((p) => p.y))).toBeCloseTo(-5, 1);
  });

  it('parses transforms', () => {
    const m = parseTransform('translate(10 5) scale(2)');
    expect(apply(m, vec(1, 1))).toEqual(vec(12, 7));
  });

  it('parses DXF lines and polylines (flipping y)', () => {
    const dxf = ['0', 'SECTION', '2', 'ENTITIES', '0', 'LINE', '10', '0', '20', '0', '11', '4', '21', '2', '0', 'LWPOLYLINE', '90', '2', '70', '0', '10', '1', '20', '1', '10', '3', '20', '1', '0', 'ENDSEC', '0', 'EOF'].join('\n');
    const lines = parseDXF(dxf);
    expect(lines).toHaveLength(2);
    expect(lines[0][1]).toEqual(vec(4, -2));
  });

  it('parses HPGL pen moves', () => {
    const lines = parseHPGL('IN;PU0,0;PD1016,0,1016,1016;PU;PA2032,0;PD3048,0;');
    expect(lines).toHaveLength(2);
    expect(lines[0][2]).toEqual(vec(1, -1));
    expect(lines[1][1]).toEqual(vec(3, -0));
  });
});

describe('machine', () => {
  const plan = makePlan([[vec(0, 0), vec(2, 0), vec(2, 2)]], DEFAULT_SETTINGS);
  const job = buildJob(plan.passes[0], DEFAULT_SETTINGS, translate(0, 0));

  it('flattens a job into moves that end where the stitching ends', () => {
    const moves = jobMoves(job, vec(5, 5));
    expect(moves[0].stitch).toBe(false);
    expect(moves[moves.length - 1].to).toEqual(vec(2, 2));
  });

  it('emits G-code with stitch on/off', () => {
    const g = jobToGcode(job, vec(0, 0), { stitchSpeed: 500, travelSpeed: 1000, invertY: false }).map((l) => l.text);
    expect(g[0]).toContain('G20');
    expect(g).toContain('M3');
    expect(g[g.length - 1]).toBe('M5');
    expect(g.some((l) => l.startsWith('G1 X2 Y2'))).toBe(true);
  });

  it('simulator sews a job and reports progress in real time', async () => {
    const sim = new SimulatorDriver({ stitchSpeed: 600, travelSpeed: 1200, timeScale: 200 });
    await sim.connect();
    const positions: number[] = [];
    sim.on('status', (s) => positions.push(s.pos.x));
    const done = new Promise<{ completed: boolean }>((r) => sim.on('done', r));
    let stitched = 0;
    sim.on('progress', (p) => (stitched = p.stitched));
    await sim.run(job);
    const res = await done;
    await sim.disconnect();
    expect(res.completed).toBe(true);
    expect(stitched).toBeGreaterThanOrEqual(4);
    expect(positions.length).toBeGreaterThan(2);
    expect(sim.status.pos).toEqual(vec(2, 2));
  });
});

describe('knockouts', () => {
  it('stops edge-to-edge rows around a motif', async () => {
    const { layoutElement, makeLookup: ml } = await import('../src/core/layout');
    const { newProject, defaultElement: de } = await import('../src/core/project');
    const { pointInPolygon } = await import('../src/core/geometry');
    const { knockoutShape } = await import('../src/core/layout');
    const project = newProject();
    const motif = de('motif', project.quilt);
    if (motif.type !== 'motif') throw new Error();
    motif.params.knockout = 'oval';
    project.elements.push(motif);
    // echo stitches run exactly on the outline, so test against a slightly smaller one
    const hole = knockoutShape({ ...motif.params, knockoutMargin: motif.params.knockoutMargin - 0.05 })!;
    const rows = layoutElement(project.elements[0], project, ml([]));
    for (const l of rows) for (let i = 1; i < l.length; i++) {
      const mid = { x: (l[i - 1].x + l[i].x) / 2, y: (l[i - 1].y + l[i].y) / 2 };
      expect(pointInPolygon(mid, hole)).toBe(false);
    }
    // echo joins: the rows crossing the motif stay one line each
    const plain = layoutElement(project.elements[0], { ...project, elements: [project.elements[0]] }, ml([]));
    expect(rows.length).toBe(plain.length);
  });
});

// ---------------------------------------------------------------- row by row

describe('row by row', () => {
  const pat = BUILT_IN_PATTERNS.find((p) => p.id === 'wave')!;
  const quad = sortCorners([
    { x: 70, y: 2 },
    { x: 10, y: 2 },
    { x: 10, y: 14 },
    { x: 70, y: 14.2 },
  ]);
  const params = (marks: RowsParams['marks']): RowsParams => ({
    patternId: 'wave',
    repeats: 5,
    stagger: 0.5,
    flipAltH: false,
    flipAltV: false,
    serpentine: true,
    lastRow: 'clip',
    marks,
  });

  it('sorts corners marked in any order', () => {
    expect(quad.tl).toEqual({ x: 10, y: 2 });
    expect(quad.tr).toEqual({ x: 70, y: 2 });
    expect(quad.br).toEqual({ x: 70, y: 14.2 });
    expect(quad.bl).toEqual({ x: 10, y: 14 });
    expect(checkQuad(quad, 18)).toBeNull();
    expect(checkQuad(sortCorners([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 5 }, { x: 1, y: 5 }]), 18)).toMatch(/2″/);
    expect(checkQuad(sortCorners([{ x: 0, y: 0 }, { x: 60, y: 0 }, { x: 0, y: 25 }, { x: 60, y: 25 }]), 18)).toMatch(/reach/);
  });

  it('lays out the whole quilt from the first row and the length', () => {
    const lay = rowLayout(params([quad]), 72, pat)!;
    const h = 12.1;
    expect(lay.rowHeight).toBeCloseTo(h, 6);
    expect(lay.rows.length).toBe(6); // 72 / 12.1 = 5.95 -> 6 rows, last one a bit short
    expect(lay.rows[0].marked).toBe(true);
    expect(lay.rows[1].marked).toBe(false);
    const last = lay.rows[5];
    expect(last.top + last.height).toBeCloseTo(72, 6);
    // a small leftover is folded into the last row instead of making a sliver row
    expect(rowLayout(params([quad]), 73, pat)!.rows.length).toBe(6);
    // a big leftover makes a short last row that cuts the pattern off
    const long = rowLayout(params([quad]), 80, pat)!;
    expect(long.rows.length).toBe(7);
    expect(long.rows[6].patternScale).toBeGreaterThan(1);
  });

  it('fits the pattern exactly into marked corners, crooked or not', () => {
    const row2 = { tl: { x: 10.5, y: 3 }, tr: { x: 70.5, y: 2.6 }, br: { x: 70.5, y: 14.6 }, bl: { x: 10.5, y: 15 } };
    const p = params([quad, row2]);
    const lay = rowLayout(p, 72, pat)!;
    const r1 = rowPaths(p, lay.rows[0], lay.repeats, pat);
    expect(r1.length).toBe(1); // one continuous line across the row
    expect(r1[0][0].x).toBeCloseTo(10, 3);
    expect(r1[0][r1[0].length - 1].x).toBeCloseTo(70, 3);
    const r2 = rowPaths(p, lay.rows[1], lay.repeats, pat);
    // row 2 is sewn right to left, staggered by half a repeat, and stays inside its corners
    const pts = r2.flat();
    expect(r2[0][0].x).toBeGreaterThan(r2[r2.length - 1].slice(-1)[0].x);
    for (const pt of pts) {
      expect(pt.x).toBeGreaterThan(10.5 - 1e-6);
      expect(pt.x).toBeLessThan(70.5 + 1e-6);
      const s = (pt.x - 10.5) / 60;
      expect(pt.y).toBeGreaterThan(3 + (2.6 - 3) * s - 1e-6);
      expect(pt.y).toBeLessThan(15 + (14.6 - 15) * s + 1e-6);
    }
  });

  it('makes one sewing pass per row, stacked down the quilt', () => {
    const p = params([quad]);
    const q = { width: 60, height: 72, fabric: '#fff', boundary: null };
    const perRow = layoutRows(p, q, pat);
    const lay = rowLayout(p, 72, pat)!;
    const plan = planFromBands(lay.rows.map((r, i) => ({ top: r.top, bottom: r.top + r.height, lines: perRow[i] })), DEFAULT_SETTINGS);
    expect(plan.passes.length).toBe(6);
    expect(plan.passes[1].advanceBefore).toBeCloseTo(12.1, 6);
    // quilt coordinates: row 1 starts at the origin, row 2 sits below it
    expect(perRow[0][0][0].x).toBeCloseTo(0, 3);
    expect(perRow[0][0][0].y).toBeGreaterThan(-1e-6);
    for (const pt of perRow[1].flat()) expect(pt.y).toBeGreaterThan(12.1 - 0.3);
  });
});
