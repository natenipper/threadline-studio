// Pattern file importers. Each returns stitch polylines in inches, y down.
// Supported: SVG, DXF (R12 & later 2D entities), HPGL / PLT.

import { Mat, Polyline, Vec, IDENTITY, applyLine, mul, vec } from './geometry';

// ---------------------------------------------------------------------------
// SVG path data

const CURVE_STEPS = 24;

function tokenizePath(d: string): (string | number)[] {
  const out: (string | number)[] = [];
  const re = /([MmLlHhVvCcSsQqTtAaZz])|(-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(d))) out.push(m[1] ?? parseFloat(m[2]));
  return out;
}

function arcToPoints(p0: Vec, rx: number, ry: number, phiDeg: number, large: boolean, sweep: boolean, p1: Vec): Vec[] {
  // SVG implementation notes F.6.5: endpoint → centre parameterisation
  if (rx === 0 || ry === 0) return [p1];
  const phi = (phiDeg * Math.PI) / 180;
  const cos = Math.cos(phi);
  const sin = Math.sin(phi);
  const dx = (p0.x - p1.x) / 2;
  const dy = (p0.y - p1.y) / 2;
  const x1 = cos * dx + sin * dy;
  const y1 = -sin * dx + cos * dy;
  rx = Math.abs(rx);
  ry = Math.abs(ry);
  const lam = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry);
  if (lam > 1) {
    rx *= Math.sqrt(lam);
    ry *= Math.sqrt(lam);
  }
  const num = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1;
  const den = rx * rx * y1 * y1 + ry * ry * x1 * x1;
  let co = Math.sqrt(Math.max(0, num / den));
  if (large === sweep) co = -co;
  const cx1 = (co * rx * y1) / ry;
  const cy1 = (-co * ry * x1) / rx;
  const cx = cos * cx1 - sin * cy1 + (p0.x + p1.x) / 2;
  const cy = sin * cx1 + cos * cy1 + (p0.y + p1.y) / 2;
  const ang = (ux: number, uy: number, vx: number, vy: number) => {
    const a = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
    return a;
  };
  const t1 = ang(1, 0, (x1 - cx1) / rx, (y1 - cy1) / ry);
  let dt = ang((x1 - cx1) / rx, (y1 - cy1) / ry, (-x1 - cx1) / rx, (-y1 - cy1) / ry);
  if (!sweep && dt > 0) dt -= 2 * Math.PI;
  if (sweep && dt < 0) dt += 2 * Math.PI;
  const n = Math.max(4, Math.ceil((Math.abs(dt) / (Math.PI / 2)) * CURVE_STEPS / 2));
  const pts: Vec[] = [];
  for (let i = 1; i <= n; i++) {
    const t = t1 + (dt * i) / n;
    const ex = rx * Math.cos(t);
    const ey = ry * Math.sin(t);
    pts.push(vec(cos * ex - sin * ey + cx, sin * ex + cos * ey + cy));
  }
  return pts;
}

export function parsePathData(d: string): Polyline[] {
  const tk = tokenizePath(d);
  const lines: Polyline[] = [];
  let cur: Polyline = [];
  let p = vec(0, 0);
  let start = vec(0, 0);
  let lastCtrl: Vec | null = null;
  let lastCmd = '';
  let i = 0;
  const num = () => tk[i++] as number;
  const flush = () => {
    if (cur.length >= 2) lines.push(cur);
    cur = [];
  };
  const lineTo = (q: Vec) => {
    if (!cur.length) cur.push(p);
    cur.push(q);
    p = q;
  };
  let cmd = '';
  while (i < tk.length) {
    if (typeof tk[i] === 'string') cmd = tk[i++] as string;
    else if (cmd === 'M') cmd = 'L';
    else if (cmd === 'm') cmd = 'l';
    const rel = cmd === cmd.toLowerCase();
    const C = cmd.toUpperCase();
    const ox = rel ? p.x : 0;
    const oy = rel ? p.y : 0;
    switch (C) {
      case 'M': {
        flush();
        p = vec(ox + num(), oy + num());
        start = p;
        cur = [p];
        lastCtrl = null;
        break;
      }
      case 'L':
        lineTo(vec(ox + num(), oy + num()));
        lastCtrl = null;
        break;
      case 'H':
        lineTo(vec((rel ? p.x : 0) + num(), p.y));
        lastCtrl = null;
        break;
      case 'V':
        lineTo(vec(p.x, (rel ? p.y : 0) + num()));
        lastCtrl = null;
        break;
      case 'C':
      case 'S': {
        let c1: Vec;
        if (C === 'C') c1 = vec(ox + num(), oy + num());
        else c1 = lastCtrl && /[CS]/i.test(lastCmd) ? vec(2 * p.x - lastCtrl.x, 2 * p.y - lastCtrl.y) : p;
        const c2 = vec(ox + num(), oy + num());
        const e = vec(ox + num(), oy + num());
        const p0 = p;
        for (let k = 1; k <= CURVE_STEPS; k++) {
          const t = k / CURVE_STEPS;
          const u = 1 - t;
          lineTo(
            vec(
              u * u * u * p0.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * e.x,
              u * u * u * p0.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * e.y,
            ),
          );
        }
        lastCtrl = c2;
        break;
      }
      case 'Q':
      case 'T': {
        let c: Vec;
        if (C === 'Q') c = vec(ox + num(), oy + num());
        else c = lastCtrl && /[QT]/i.test(lastCmd) ? vec(2 * p.x - lastCtrl.x, 2 * p.y - lastCtrl.y) : p;
        const e = vec(ox + num(), oy + num());
        const p0 = p;
        for (let k = 1; k <= CURVE_STEPS; k++) {
          const t = k / CURVE_STEPS;
          const u = 1 - t;
          lineTo(vec(u * u * p0.x + 2 * u * t * c.x + t * t * e.x, u * u * p0.y + 2 * u * t * c.y + t * t * e.y));
        }
        lastCtrl = c;
        break;
      }
      case 'A': {
        const rx = num();
        const ry = num();
        const rot = num();
        const large = num() !== 0;
        const sweep = num() !== 0;
        const e = vec(ox + num(), oy + num());
        for (const q of arcToPoints(p, rx, ry, rot, large, sweep, e)) lineTo(q);
        p = e;
        lastCtrl = null;
        break;
      }
      case 'Z':
        if (cur.length) lineTo(start);
        flush();
        p = start;
        lastCtrl = null;
        break;
      default:
        i++; // skip unknown token
    }
    lastCmd = C;
  }
  flush();
  return lines;
}

export function parseTransform(t: string | null): Mat {
  if (!t) return IDENTITY;
  let m: Mat = IDENTITY;
  const re = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g;
  let r: RegExpExecArray | null;
  while ((r = re.exec(t))) {
    const a = r[2].split(/[\s,]+/).filter(Boolean).map(Number);
    let n: Mat = IDENTITY;
    switch (r[1]) {
      case 'matrix':
        n = [a[0], a[1], a[2], a[3], a[4], a[5]];
        break;
      case 'translate':
        n = [1, 0, 0, 1, a[0] ?? 0, a[1] ?? 0];
        break;
      case 'scale':
        n = [a[0], 0, 0, a[1] ?? a[0], 0, 0];
        break;
      case 'rotate': {
        const rad = ((a[0] ?? 0) * Math.PI) / 180;
        const c = Math.cos(rad);
        const s = Math.sin(rad);
        const cx = a[1] ?? 0;
        const cy = a[2] ?? 0;
        n = [c, s, -s, c, cx - c * cx + s * cy, cy - s * cx - c * cy];
        break;
      }
      case 'skewX':
        n = [1, 0, Math.tan((a[0] * Math.PI) / 180), 1, 0, 0];
        break;
      case 'skewY':
        n = [1, Math.tan((a[0] * Math.PI) / 180), 0, 1, 0, 0];
        break;
    }
    m = mul(m, n);
  }
  return m;
}

/** Inches per SVG user unit, from width/height + viewBox when available. */
function svgUnitScale(svg: Element): number {
  const w = svg.getAttribute('width');
  const vb = svg.getAttribute('viewBox')?.split(/[\s,]+/).map(Number);
  const unit: Record<string, number> = { in: 1, mm: 1 / 25.4, cm: 1 / 2.54, pt: 1 / 72, pc: 1 / 6, px: 1 / 96, '': 1 / 96 };
  if (w) {
    const m = /^([\d.]+)\s*([a-z]*)$/i.exec(w.trim());
    if (m) {
      const inches = parseFloat(m[1]) * (unit[m[2].toLowerCase()] ?? 1 / 96);
      if (vb && vb.length === 4 && vb[2] > 0) return inches / vb[2];
      return unit[m[2].toLowerCase()] ?? 1 / 96;
    }
  }
  return 1 / 96;
}

export function parseSVG(text: string): Polyline[] {
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  const svg = doc.querySelector('svg');
  if (!svg) throw new Error('Not an SVG file');
  const k = svgUnitScale(svg);
  const out: Polyline[] = [];
  const num = (el: Element, a: string) => parseFloat(el.getAttribute(a) ?? '0') || 0;
  const walk = (el: Element, parent: Mat) => {
    const m = mul(parent, parseTransform(el.getAttribute('transform')));
    const tag = el.tagName.toLowerCase().replace(/^.*:/, '');
    if (['defs', 'clippath', 'mask', 'symbol', 'style', 'title', 'metadata'].includes(tag)) return;
    let lines: Polyline[] = [];
    switch (tag) {
      case 'path':
        lines = parsePathData(el.getAttribute('d') ?? '');
        break;
      case 'line':
        lines = [[vec(num(el, 'x1'), num(el, 'y1')), vec(num(el, 'x2'), num(el, 'y2'))]];
        break;
      case 'polyline':
      case 'polygon': {
        const n = (el.getAttribute('points') ?? '').split(/[\s,]+/).filter(Boolean).map(Number);
        const pts: Polyline = [];
        for (let i = 0; i + 1 < n.length; i += 2) pts.push(vec(n[i], n[i + 1]));
        if (tag === 'polygon' && pts.length) pts.push(pts[0]);
        lines = [pts];
        break;
      }
      case 'rect': {
        const x = num(el, 'x');
        const y = num(el, 'y');
        const w = num(el, 'width');
        const h = num(el, 'height');
        lines = [[vec(x, y), vec(x + w, y), vec(x + w, y + h), vec(x, y + h), vec(x, y)]];
        break;
      }
      case 'circle':
      case 'ellipse': {
        const cx = num(el, 'cx');
        const cy = num(el, 'cy');
        const rx = tag === 'circle' ? num(el, 'r') : num(el, 'rx');
        const ry = tag === 'circle' ? rx : num(el, 'ry');
        const pts: Polyline = [];
        for (let i = 0; i <= 72; i++) {
          const a = (Math.PI * 2 * i) / 72;
          pts.push(vec(cx + rx * Math.cos(a), cy + ry * Math.sin(a)));
        }
        lines = [pts];
        break;
      }
    }
    for (const l of lines) if (l.length >= 2) out.push(applyLine(mul([k, 0, 0, k, 0, 0], m), l));
    for (const c of Array.from(el.children)) walk(c, m);
  };
  walk(svg, IDENTITY);
  return out;
}

// ---------------------------------------------------------------------------
// DXF

function bulgeArc(a: Vec, b: Vec, bulge: number): Vec[] {
  if (Math.abs(bulge) < 1e-9) return [b];
  const theta = 4 * Math.atan(bulge);
  const chord = Math.hypot(b.x - a.x, b.y - a.y);
  const r = chord / (2 * Math.sin(theta / 2));
  const mid = vec((a.x + b.x) / 2, (a.y + b.y) / 2);
  const h = r * Math.cos(theta / 2);
  const nx = -(b.y - a.y) / chord;
  const ny = (b.x - a.x) / chord;
  const c = vec(mid.x + nx * h, mid.y + ny * h);
  const a0 = Math.atan2(a.y - c.y, a.x - c.x);
  const n = Math.max(4, Math.ceil(Math.abs(theta) / (Math.PI / 24)));
  const pts: Vec[] = [];
  const rr = Math.abs(r);
  for (let i = 1; i <= n; i++) {
    const t = a0 + (theta * i) / n;
    pts.push(vec(c.x + rr * Math.cos(t), c.y + rr * Math.sin(t)));
  }
  pts[pts.length - 1] = b;
  return pts;
}

export function parseDXF(text: string, unitsToInch = 1): Polyline[] {
  const raw = text.split(/\r?\n/);
  const pairs: [number, string][] = [];
  for (let i = 0; i + 1 < raw.length; i += 2) pairs.push([parseInt(raw[i].trim(), 10), raw[i + 1].trim()]);
  // $INSUNITS: 1 = inches, 4 = mm, 5 = cm
  let insunits = 0;
  for (let i = 0; i < pairs.length; i++)
    if (pairs[i][1] === '$INSUNITS' && pairs[i + 1]) insunits = parseInt(pairs[i + 1][1], 10);
  const k = unitsToInch !== 1 ? unitsToInch : insunits === 4 ? 1 / 25.4 : insunits === 5 ? 1 / 2.54 : 1;

  const start = pairs.findIndex(([c, v]) => c === 2 && v === 'ENTITIES');
  const ents: { type: string; data: [number, string][] }[] = [];
  for (let i = start < 0 ? 0 : start + 1; i < pairs.length; i++) {
    const [c, v] = pairs[i];
    if (c === 0) {
      if (v === 'ENDSEC' || v === 'EOF') break;
      ents.push({ type: v, data: [] });
    } else if (ents.length) ents[ents.length - 1].data.push([c, v]);
  }
  const out: Polyline[] = [];
  const get = (d: [number, string][], code: number, def = 0) => {
    const f = d.find(([c]) => c === code);
    return f ? parseFloat(f[1]) : def;
  };
  let poly: { pts: Vec[]; bulges: number[]; closed: boolean } | null = null;
  for (const e of ents) {
    const d = e.data;
    switch (e.type) {
      case 'LINE':
        out.push([vec(get(d, 10), get(d, 20)), vec(get(d, 11), get(d, 21))]);
        break;
      case 'LWPOLYLINE': {
        const pts: Vec[] = [];
        const bulges: number[] = [];
        let x = 0;
        for (const [c, v] of d) {
          if (c === 10) x = parseFloat(v);
          if (c === 20) {
            pts.push(vec(x, parseFloat(v)));
            bulges.push(0);
          }
          if (c === 42 && bulges.length) bulges[bulges.length - 1] = parseFloat(v);
        }
        out.push(expandBulges(pts, bulges, (get(d, 70) & 1) === 1));
        break;
      }
      case 'POLYLINE':
        poly = { pts: [], bulges: [], closed: (get(d, 70) & 1) === 1 };
        break;
      case 'VERTEX':
        if (poly) {
          poly.pts.push(vec(get(d, 10), get(d, 20)));
          poly.bulges.push(get(d, 42));
        }
        break;
      case 'SEQEND':
        if (poly) out.push(expandBulges(poly.pts, poly.bulges, poly.closed));
        poly = null;
        break;
      case 'ARC':
      case 'CIRCLE': {
        const cx = get(d, 10);
        const cy = get(d, 20);
        const r = get(d, 40);
        const a0 = e.type === 'ARC' ? (get(d, 50) * Math.PI) / 180 : 0;
        let a1 = e.type === 'ARC' ? (get(d, 51) * Math.PI) / 180 : Math.PI * 2;
        if (a1 <= a0) a1 += Math.PI * 2;
        const n = Math.max(6, Math.ceil((a1 - a0) / (Math.PI / 36)));
        const pts: Vec[] = [];
        for (let i = 0; i <= n; i++) {
          const a = a0 + ((a1 - a0) * i) / n;
          pts.push(vec(cx + r * Math.cos(a), cy + r * Math.sin(a)));
        }
        out.push(pts);
        break;
      }
      case 'SPLINE': {
        // use fit points when present, otherwise the control polygon
        const fit: Vec[] = [];
        const ctrl: Vec[] = [];
        let fx = 0;
        let cx = 0;
        for (const [c, v] of d) {
          if (c === 11) fx = parseFloat(v);
          if (c === 21) fit.push(vec(fx, parseFloat(v)));
          if (c === 10) cx = parseFloat(v);
          if (c === 20) ctrl.push(vec(cx, parseFloat(v)));
        }
        out.push(fit.length >= 2 ? fit : ctrl);
        break;
      }
    }
  }
  // DXF is y-up: flip so y grows downward like the quilt
  return out.filter((l) => l.length >= 2).map((l) => l.map((p) => vec(p.x * k, -p.y * k)));
}

function expandBulges(pts: Vec[], bulges: number[], closed: boolean): Vec[] {
  if (!pts.length) return [];
  const out: Vec[] = [pts[0]];
  const n = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < n; i++) out.push(...bulgeArc(pts[i], pts[(i + 1) % pts.length], bulges[i] ?? 0));
  return out;
}

// ---------------------------------------------------------------------------
// HPGL / PLT (plotter units: 1016 per inch, y-up)

export function parseHPGL(text: string): Polyline[] {
  const UNITS = 1016;
  const out: Polyline[] = [];
  let cur: Polyline = [];
  let pos = vec(0, 0);
  let down = false;
  let relative = false;
  const flush = () => {
    if (cur.length >= 2) out.push(cur);
    cur = [];
  };
  const cmds = text.replace(/\r?\n/g, ';').split(/;/);
  for (const raw of cmds) {
    const c = raw.trim();
    if (c.length < 2) continue;
    // a statement may carry several two-letter mnemonics back to back, e.g. "PUPD"
    const re = /([A-Z]{2})([^A-Z]*)/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(c))) {
      const op = m[1].toUpperCase();
      const nums = m[2].split(/[\s,]+/).filter(Boolean).map(Number).filter((n) => !Number.isNaN(n));
      if (op === 'PA') relative = false;
      if (op === 'PR') relative = true;
      if (op === 'PU') {
        down = false;
        flush();
      }
      if (op === 'PD') down = true;
      if (op === 'PU' || op === 'PD' || op === 'PA' || op === 'PR') {
        for (let i = 0; i + 1 < nums.length; i += 2) {
          const np = relative ? vec(pos.x + nums[i], pos.y + nums[i + 1]) : vec(nums[i], nums[i + 1]);
          if (down) {
            if (!cur.length) cur.push(pos);
            cur.push(np);
          }
          pos = np;
        }
      }
    }
  }
  flush();
  return out.map((l) => l.map((p) => vec(p.x / UNITS, -p.y / UNITS)));
}

/**
 * Statler Stitcher / Creative Studio .qli patterns. These are plain text in
 * Galil's motion command language (the controller in the Statler box):
 *   #CAD2DMC          header
 *   CS / VMXY / BGS   clear sequence, vector mode on X and Y, begin motion
 *   VP x,y            straight move to an absolute point (relative to the start)
 *   CR r,θ,Δθ         circular arc: radius, start angle, angle to turn (degrees)
 *   LI dx,dy          straight move by a relative amount
 *   VE / AMS / EN     end of sequence, wait, end of program
 * Units cancel out because imported patterns are scaled to fit, and y points
 * up as in CAD drawings. A new VM/CS sequence starts a new line. Files that are
 * locked to one machine are encrypted and are not readable.
 */
export function parseQLI(text: string): Polyline[] {
  const out: Polyline[] = [];
  let cur: Polyline = [];
  let at = vec(0, 0);
  const flush = () => {
    if (cur.length >= 2) out.push(cur);
    cur = [];
  };
  const nums = (args: string) =>
    args
      .split(/[<>]/)[0]
      .split(',')
      .map((t) => parseFloat(t.trim()));
  const add = (p: Vec) => {
    if (!cur.length) cur.push(at);
    const last = cur[cur.length - 1];
    if (last.x !== p.x || last.y !== p.y) cur.push(p);
    at = p;
  };
  for (const raw of text.split(/[\r\n;]+/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith("'") || /^(REM|NO)\b/i.test(line)) continue;
    const m = /^([A-Z]{2})\s*(.*)$/i.exec(line);
    if (!m) continue;
    const cmd = m[1].toUpperCase();
    const args = m[2];
    if (cmd === 'VP') {
      const [x, y] = nums(args);
      if (Number.isFinite(x) && Number.isFinite(y)) add(vec(x, y));
    } else if (cmd === 'LI') {
      const [dx, dy] = nums(args);
      if (Number.isFinite(dx) && Number.isFinite(dy)) add(vec(at.x + dx, at.y + dy));
    } else if (cmd === 'CR') {
      const [r, th, dth] = nums(args);
      if (![r, th, dth].every(Number.isFinite)) continue;
      const a0 = (th * Math.PI) / 180;
      const da = (dth * Math.PI) / 180;
      const c = vec(at.x - r * Math.cos(a0), at.y - r * Math.sin(a0));
      const n = Math.max(2, Math.ceil(Math.abs(dth) / 6));
      for (let k = 1; k <= n; k++) {
        const a = a0 + (da * k) / n;
        add(vec(c.x + r * Math.cos(a), c.y + r * Math.sin(a)));
      }
    } else if (cmd === 'VM' || cmd === 'CS' || cmd === 'VE' || cmd === 'EN') flush();
  }
  flush();
  if (!out.length)
    throw new Error('No stitch lines found. If this pattern was bought for one machine it is probably locked (encrypted) and can only be used there.');
  // CAD y points up; the app's y points down toward the quilter
  return out.map((l) => l.map((p) => vec(p.x, -p.y)));
}

export function importByName(name: string, text: string): Polyline[] {
  const ext = name.toLowerCase().split('.').pop() ?? '';
  if (ext === 'qli') return parseQLI(text);
  if (ext === 'svg') return parseSVG(text);
  if (ext === 'dxf') return parseDXF(text);
  if (ext === 'plt' || ext === 'hpgl' || ext === 'hgl') return parseHPGL(text);
  // sniff
  if (/<svg[\s>]/i.test(text)) return parseSVG(text);
  if (/\bENTITIES\b/.test(text)) return parseDXF(text);
  if (/^\s*VP\s*-?\d/m.test(text)) return parseQLI(text);
  if (/\b(IN|PU|PD)/.test(text)) return parseHPGL(text);
  throw new Error(`Unsupported file type: .${ext}`);
}
