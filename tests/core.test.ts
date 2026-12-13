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
import { applyKnockouts, layoutBlocks, layoutBorder, layoutE2E, layoutElement, layoutRows, makeLookup } from '../src/core/layout';
import { checkQuad, rowLayout, rowPaths, rowToMachine, rowToQuilt, sortCorners, RowsParams } from '../src/core/rows';
import { BUILT_IN_PATTERNS, normalizePattern } from '../src/core/patterns';
import { DEFAULT_SETTINGS, assignPasses, buildJob, makePlan, optimizeOrder, planFromBands, splitIntoRows } from '../src/core/planner';
import { defaultElement, newProject } from '../src/core/project';
import { importByName, parseDXF, parseHPGL, parsePathData, parseQLI, parseTransform } from '../src/core/importers';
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
  const params = (marks: RowsParams['marks'], evenRows = false): RowsParams => ({
    patternId: 'wave',
    repeats: 5,
    depth: 12,
    stagger: 0.5,
    flipAltH: false,
    flipAltV: false,
    serpentine: true,
    lastRow: 'clip',
    evenRows,
    marks,
  });
  const Q = (height: number) => ({ width: 60, height });

  it('is the default for a new quilt', () => {
    const el = newProject().elements[0];
    expect(el.type).toBe('rows');
  });

  it('sorts corners marked in any order and checks them', () => {
    expect(quad.tl).toEqual({ x: 10, y: 2 });
    expect(quad.tr).toEqual({ x: 70, y: 2 });
    expect(quad.br).toEqual({ x: 70, y: 14.2 });
    expect(quad.bl).toEqual({ x: 10, y: 14 });
    expect(checkQuad(quad, 18)).toBeNull();
    expect(checkQuad(sortCorners([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 5 }, { x: 1, y: 5 }]), 18)).toMatch(/2″/);
    expect(checkQuad(sortCorners([{ x: 0, y: 0 }, { x: 60, y: 0 }, { x: 0, y: 25 }, { x: 60, y: 25 }]), 18)).toMatch(/reach/);
  });

  it('previews rows at the planned depth before anything is marked', () => {
    const lay = rowLayout(params([]), Q(72), pat);
    expect(lay.marked).toBe(false);
    expect(lay.rows.length).toBe(6);
    expect(lay.rows.every((r) => !r.marked && Math.abs(r.height - 12) < 1e-9)).toBe(true);
  });

  it('lays out the whole quilt from the first row and the length', () => {
    const lay = rowLayout(params([quad]), Q(72), pat);
    expect(lay.rowHeight).toBeCloseTo(12.1, 6);
    expect(lay.rows.length).toBe(6);
    expect(lay.rows[0].marked).toBe(true);
    expect(lay.rows[1].marked).toBe(false);
    const last = lay.rows[5];
    expect(last.top + last.height).toBeCloseTo(72, 6);
    expect(rowLayout(params([quad]), Q(73), pat).rows.length).toBe(6);
    const long = rowLayout(params([quad]), Q(80), pat);
    expect(long.rows.length).toBe(7);
    expect(long.rows[6].patternScale).toBeGreaterThan(1);
  });

  it('maps each row onto its own marked corners, exactly at all four', () => {
    const row2 = { tl: { x: 10.5, y: 3 }, tr: { x: 70.5, y: 2.6 }, br: { x: 70.5, y: 14.6 }, bl: { x: 10.5, y: 15.2 } };
    const lay = rowLayout(params([quad, row2]), Q(72), pat);
    const r = lay.rows[1];
    const W = lay.width;
    const close = (a: { x: number; y: number }, b: { x: number; y: number }) => expect(dist(a, b)).toBeLessThan(1e-6);
    close(rowToMachine(lay, r, { x: 0, y: r.top }), row2.tl);
    close(rowToMachine(lay, r, { x: W, y: r.top }), row2.tr);
    close(rowToMachine(lay, r, { x: W, y: r.top + r.height }), row2.br);
    close(rowToMachine(lay, r, { x: 0, y: r.top + r.height }), row2.bl);
    // and back again
    const q = { x: 23.4, y: r.top + 5.1 };
    close(rowToQuilt(lay, r, rowToMachine(lay, r, q)), q);
  });

  it('makes one continuous line per row inside the row, alternate rows reversed', () => {
    const p = params([quad]);
    const lay = rowLayout(p, Q(72), pat);
    const r1 = rowPaths(p, lay, lay.rows[0], pat);
    expect(r1.length).toBe(1);
    expect(r1[0][0].x).toBeCloseTo(0, 3);
    expect(r1[0][r1[0].length - 1].x).toBeCloseTo(lay.width, 3);
    const r2 = rowPaths(p, lay, lay.rows[1], pat);
    expect(r2[0][0].x).toBeGreaterThan(r2[r2.length - 1].slice(-1)[0].x);
    for (const pt of r2.flat()) {
      expect(pt.y).toBeGreaterThanOrEqual(lay.rows[1].top - 1e-9);
      expect(pt.y).toBeLessThanOrEqual(lay.rows[1].top + lay.rows[1].height + 1e-9);
    }
  });

  it('can make all rows the same depth so they fill the length exactly', () => {
    const lay = rowLayout(params([quad], true), Q(80), pat);
    expect(lay.rows.length).toBe(7); // 80 / 12.1 = 6.6 -> 7 equal-ish rows
    const later = lay.rows.slice(1).map((r) => r.height);
    for (const h of later) expect(h).toBeCloseTo(later[0], 6);
    const last = lay.rows[lay.rows.length - 1];
    expect(last.top + last.height).toBeCloseTo(80, 6);
    expect(last.patternScale).toBe(1);
  });

  it('joins a wiggly border once per row, on the row line', () => {
    // a line wiggling across y = 12 several times on its way down
    const line = Array.from({ length: 201 }, (_, i) => ({ x: 2 + 0.6 * Math.sin(i / 3), y: i * 0.12 + Math.sin(i) * 0.8 }));
    const rows = [{ top: 0, height: 12 }, { top: 12, height: 12 }];
    const parts = splitIntoRows([line], rows, 1.5);
    expect(parts[0].length).toBe(1);
    expect(parts[1].length).toBe(1);
    const end = parts[0][0][parts[0][0].length - 1];
    expect(end.y).toBeCloseTo(12, 9);
    expect(dist(end, parts[1][0][0])).toBeLessThan(1e-9);
    // nothing dropped
    const len = (ls: { x: number; y: number }[][]) => ls.reduce((a, l) => a + polylineLength(l), 0);
    expect(len(parts.flat().map((l) => l))).toBeCloseTo(polylineLength(line), 6);
  });

  it('sews borders and custom areas a row at a time', () => {
    const project = newProject();
    const rows = project.elements[0];
    if (rows.type !== 'rows') throw new Error();
    rows.params.marks = [quad];
    const border = defaultElement('border', project.quilt);
    const area = defaultElement('area', project.quilt);
    if (area.type === 'area') area.params.points = [{ x: 20, y: 20 }, { x: 40, y: 20 }, { x: 40, y: 40 }, { x: 20, y: 40 }];
    project.elements.push(border, area);
    const lookup = makeLookup([]);
    const lay = rowLayout(rows.params, project.quilt, pat);
    const perRow = layoutRows(rows.params, project.quilt, lookup('meander')!);
    const borderLines = layoutElement(border, project, lookup);
    const bands = lay.rows.map((r, i) => ({
      top: r.top,
      bottom: r.top + r.height,
      lines: [...applyKnockouts(perRow[i].lines, rows, project), ...splitIntoRows(borderLines, lay.rows, 1.5)[i]],
    }));
    const plan = planFromBands(bands, DEFAULT_SETTINGS);
    expect(plan.passes.length).toBe(lay.rows.length);
    // every row has border on both sides
    for (const ps of plan.passes) {
      const xs = ps.paths.flat().map((v) => v.x);
      expect(Math.min(...xs)).toBeLessThan(6);
      expect(Math.max(...xs)).toBeGreaterThan(54);
    }
    // nothing sewn inside the custom area (except along its edge)
    const inside = plan.passes.flatMap((ps) => ps.paths.flat()).filter((v) => v.x > 20.05 && v.x < 39.95 && v.y > 20.05 && v.y < 39.95);
    expect(inside.length).toBe(0);
  });
});

describe('QLI (Statler) import', () => {
  it('reads straight moves and arcs, with y flipped to point down', () => {
    const lines = parseQLI('#CAD2DMC\nCS\nVMXY\nVP 0,0\nVP 100,0\nCR 50,180,-180\nVE\nAMS\nEN\n');
    expect(lines.length).toBe(1);
    const l = lines[0];
    expect(l[1]).toEqual({ x: 100, y: -0 });
    // half circle of radius 50 from (100,0) to (200,0), bulging up in CAD = negative y here
    expect(l[l.length - 1].x).toBeCloseTo(200, 6);
    expect(Math.min(...l.map((p) => p.y))).toBeCloseTo(-50, 1);
  });
  it('starts a new line at a new sequence and is found by its contents', () => {
    const text = 'CS\nVMXY\nVP 0,0\nVP 10,10\nVE\nCS\nVMXY\nVP 20,0\nVP 30,0\nVE\nEN';
    expect(parseQLI(text).length).toBe(2);
    expect(importByName('pattern.txt', text).length).toBe(2);
  });
  it('explains locked files', () => {
    expect(() => parseQLI('\u0013\u00a7 binary')).toThrow(/locked/);
  });
});

import { PARTS, checkE2E, designToPattern, flattenShape, joinAll, patternToDesign, snapEnds, splitSegment, Design } from '../src/core/shapes';

describe('pattern studio shapes', () => {
  it('every part builds clean, in-box shapes', () => {
    for (const part of PARTS) {
      const shapes = part.make();
      expect(shapes.length, part.id).toBeGreaterThan(0);
      for (const s of shapes) {
        for (const p of flattenShape(s)) {
          expect(Number.isFinite(p.x) && Number.isFinite(p.y), part.id).toBe(true);
          expect(p.x).toBeGreaterThan(-0.2);
          expect(p.x).toBeLessThan(1.2);
        }
      }
    }
  });

  it('splitting a segment keeps the curve where it was', () => {
    const s = PARTS.find((p) => p.id === 'arc')!.make()[0];
    const before = flattenShape(s);
    const n = s.anchors.length;
    splitSegment(s, 0, 0.5);
    expect(s.anchors.length).toBe(n + 1);
    const after = flattenShape(s);
    expect(after[0].x).toBeCloseTo(before[0].x, 6);
    expect(after[after.length - 1].y).toBeCloseTo(before[before.length - 1].y, 6);
  });

  it('joins lines into one continuous repeat and round-trips to a pattern', () => {
    const line = (x0: number, x1: number) => ({ anchors: [{ p: { x: x0, y: 2 }, smooth: false }, { p: { x: x1, y: 2.2 }, smooth: false }], closed: false });
    const d: Design = { width: 10, height: 4, kind: 'e2e', shapes: [line(6, 9.8), line(0.3, 5)] };
    expect(checkE2E(d).length).toBeGreaterThan(0);
    d.shapes = joinAll(d.shapes, { x: 0, y: 2 });
    expect(d.shapes.length).toBe(1);
    snapEnds(d);
    expect(checkE2E(d)).toEqual([]);
    const pat = designToPattern(d, 'my-test', 'Test');
    expect(pat.paths.length).toBe(1);
    expect(pat.paths[0][0].x).toBeCloseTo(0, 6);
    expect(pat.paths[0][pat.paths[0].length - 1].x).toBeCloseTo(1, 6);
    expect(patternToDesign(pat).shapes.length).toBe(1);
  });
});

import { importMany } from '../src/core/bulkimport';

describe('bulk import', () => {
  it('reads a zip bundle: one pattern per design, best format first, nested zips, skips the rest', async () => {
    const fs = await import('node:fs' as string); // tests run in Node; the app itself has no Node types
    const data = new Uint8Array(fs.readFileSync(new URL('./bundle.zip', import.meta.url)));
    const res = await importMany([{ name: 'bundle.zip', data }], ['Simple Wave']);
    const names = res.patterns.map((p) => p.name).sort();
    expect(names).toEqual(['Arc Wave', 'Zig zag']);
    const arc = res.patterns.find((p) => p.name === 'Arc Wave')!;
    expect(arc.source).toBe('Arc Wave.qli'); // QLI preferred over the SVG
    expect(arc.category).toBe('Imported');
    const skipped = Object.fromEntries(res.skipped.map((s) => [s.name, s.reason]));
    expect(skipped['Simple Wave']).toMatch(/already/);
    expect(skipped['Locked One']).toMatch(/locked/i);
    expect(skipped['Only HQF']).toMatch(/can't read/);
  });
});

import { crossings, cutShape } from '../src/core/shapes';

describe('slicing', () => {
  const line = PARTS.find((p) => p.id === 'wave')!.make()[0];
  it('cuts an open line into pieces that meet where the cut was, without moving the curve', () => {
    const cuts = [...crossings(line, { x: 0.3, y: -1 }, { x: 0.3, y: 2 }), ...crossings(line, { x: 0.7, y: -1 }, { x: 0.7, y: 2 })];
    const pieces = cutShape(line, cuts);
    expect(pieces.length).toBe(cuts.length + 1);
    for (let i = 1; i < pieces.length; i++) {
      const end = pieces[i - 1].anchors.at(-1)!.p;
      expect(Math.hypot(end.x - pieces[i].anchors[0].p.x, end.y - pieces[i].anchors[0].p.y)).toBeLessThan(1e-9);
    }
    expect(pieces[0].anchors[0].p).toEqual(line.anchors[0].p);
    expect(pieces.at(-1)!.anchors.at(-1)!.p).toEqual(line.anchors.at(-1)!.p);
    const total = (ls: typeof pieces) => ls.reduce((s, p) => s + polylineLen(flattenShape(p, 200)), 0);
    expect(total(pieces)).toBeCloseTo(total([line]), 2);
  });
  it('two cuts in the same curve segment', () => {
    const pieces = cutShape(line, [{ seg: 2, t: 0.25 }, { seg: 2, t: 0.75 }]);
    expect(pieces.length).toBe(3);
    const mid = pieces[1];
    expect(mid.anchors.length).toBe(2);
  });
  it('a closed shape opens at the first cut and splits at the second', () => {
    const circle = PARTS.find((p) => p.id === 'circle')!.make()[0];
    const pieces = cutShape(circle, crossings(circle, { x: -1, y: 0.5 }, { x: 2, y: 0.5 }));
    expect(pieces.length).toBe(2);
    expect(pieces.every((p) => !p.closed)).toBe(true);
    const one = cutShape(circle, [{ seg: 1, t: 0.5 }]);
    expect(one.length).toBe(1);
    expect(one[0].anchors[0].p).toEqual(one[0].anchors.at(-1)!.p);
  });
});

function polylineLen(l: { x: number; y: number }[]) {
  let s = 0;
  for (let i = 1; i < l.length; i++) s += Math.hypot(l[i].x - l[i - 1].x, l[i].y - l[i - 1].y);
  return s;
}


describe('trim stops', () => {
  const pass = { index: 0, bandTop: 0, bandBottom: 10, advanceBefore: 0, paths: [[{ x: 0, y: 0 }, { x: 5, y: 0 }], [{ x: 10, y: 0 }, { x: 15, y: 0 }], [{ x: 15.1, y: 0 }, { x: 20, y: 0 }]], baste: [], stitchLength: 0 } as never;
  it('stops after each tie-off, before travelling to the next line (not for gaps it sews across)', () => {
    const job = buildJob(pass, { ...DEFAULT_SETTINGS, trimPause: true }, [1, 0, 0, 1, 0, 0]);
    const kinds = job.ops.map((o) => o.kind);
    expect(kinds.filter((k) => k === 'pause').length).toBe(1);
    const i = kinds.indexOf('pause');
    expect(kinds[i - 1]).toBe('tie');
    expect(kinds[i + 1]).toBe('travel');
    expect(jobMoves(job, { x: 0, y: 0 }).filter((m) => m.pause).length).toBe(1);
  });
  it('can be turned off', () => {
    const job = buildJob(pass, { ...DEFAULT_SETTINGS, trimPause: false }, [1, 0, 0, 1, 0, 0]);
    expect(job.ops.some((o) => o.kind === 'pause')).toBe(false);
  });
});
