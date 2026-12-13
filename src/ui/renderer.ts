import { App } from '../app';
import { Polyline, Vec } from '../core/geometry';
import { borderSides } from '../core/layout';

const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

export class Renderer {
  private ctx: CanvasRenderingContext2D;
  private raf = 0;
  hover: Vec | null = null;

  constructor(
    private canvas: HTMLCanvasElement,
    private app: App,
  ) {
    this.ctx = canvas.getContext('2d')!;
    app.on('redraw', () => this.request());
    new ResizeObserver(() => this.resize()).observe(canvas.parentElement!);
    this.resize();
  }

  resize() {
    const r = this.canvas.parentElement!.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.max(1, Math.round(r.width * dpr));
    this.canvas.height = Math.max(1, Math.round(r.height * dpr));
    this.canvas.style.width = r.width + 'px';
    this.canvas.style.height = r.height + 'px';
    this.request();
  }

  get size() {
    const dpr = window.devicePixelRatio || 1;
    return { w: this.canvas.width / dpr, h: this.canvas.height / dpr };
  }

  request() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.draw();
    });
  }

  private stroke(lines: Polyline[], color: string, px: number, dash?: number[]) {
    const c = this.ctx;
    const s = this.app.view.scale;
    c.strokeStyle = color;
    c.lineWidth = px / s;
    c.setLineDash(dash ? dash.map((d) => d / s) : []);
    c.beginPath();
    for (const l of lines) {
      if (l.length < 2) continue;
      c.moveTo(l[0].x, l[0].y);
      for (let i = 1; i < l.length; i++) c.lineTo(l[i].x, l[i].y);
    }
    c.stroke();
    c.setLineDash([]);
  }

  /** Small text next to a point, constant size on screen. */
  private label(text: string, p: Vec, color: string) {
    const c = this.ctx;
    const s = this.app.view.scale;
    c.save();
    c.font = `${11 / s}px system-ui, sans-serif`;
    c.fillStyle = color;
    c.fillText(text, p.x + 4 / s, p.y + 13 / s);
    c.restore();
  }

  private dot(p: Vec, r: number, fill: string, stroke?: string) {
    const c = this.ctx;
    const s = this.app.view.scale;
    c.beginPath();
    c.arc(p.x, p.y, r / s, 0, Math.PI * 2);
    c.fillStyle = fill;
    c.fill();
    if (stroke) {
      c.lineWidth = 2 / s;
      c.strokeStyle = stroke;
      c.stroke();
    }
  }

  draw() {
    const { app, ctx: c } = this;
    const { w, h } = this.size;
    const dpr = window.devicePixelRatio || 1;
    const v = app.view;
    const q = app.project.quilt;
    const sew = app.mode === 'sew';

    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.fillStyle = css('--canvas-bg');
    c.fillRect(0, 0, w, h);

    c.setTransform(dpr * v.scale, 0, 0, dpr * v.scale, dpr * v.ox, dpr * v.oy);

    // quilt top
    c.save();
    c.shadowColor = 'rgba(0,0,0,0.35)';
    c.shadowBlur = 18 * dpr;
    c.shadowOffsetY = 6 * dpr;
    c.fillStyle = q.fabric;
    c.fillRect(0, 0, q.width, q.height);
    c.restore();

    // inch grid
    const gridStep = v.scale > 14 ? 1 : v.scale > 5 ? 2 : 6;
    c.beginPath();
    for (let x = 0; x <= q.width + 1e-6; x += gridStep) {
      c.moveTo(x, 0);
      c.lineTo(x, q.height);
    }
    for (let y = 0; y <= q.height + 1e-6; y += gridStep) {
      c.moveTo(0, y);
      c.lineTo(q.width, y);
    }
    c.strokeStyle = 'rgba(60,40,20,0.07)';
    c.lineWidth = 1 / v.scale;
    c.stroke();
    c.beginPath();
    for (let x = 0; x <= q.width + 1e-6; x += 12) {
      c.moveTo(x, 0);
      c.lineTo(x, q.height);
    }
    for (let y = 0; y <= q.height + 1e-6; y += 12) {
      c.moveTo(0, y);
      c.lineTo(q.width, y);
    }
    c.strokeStyle = 'rgba(60,40,20,0.13)';
    c.stroke();

    // passes (sewing fields)
    const passes = app.plan.passes;
    const done = new Set(app.project.progress.completedPasses);
    passes.forEach((p, i) => {
      const active = sew && i === app.currentPass;
      if (!sew && passes.length < 2) return;
      c.fillStyle = active ? 'rgba(80,140,255,0.10)' : i % 2 ? 'rgba(0,0,0,0.025)' : 'rgba(0,0,0,0)';
      c.fillRect(-3, p.bandTop, q.width + 6, Math.min(p.bandBottom, q.height + 3) - p.bandTop);
      if (sew) {
        this.stroke(
          [
            [
              { x: -3, y: p.bandTop },
              { x: q.width + 3, y: p.bandTop },
            ],
          ],
          active ? 'rgba(80,140,255,0.9)' : 'rgba(0,0,0,0.18)',
          active ? 1.5 : 1,
          [6, 4],
        );
      }
    });

    // custom boundary
    if (q.boundary && q.boundary.length >= 3) this.stroke([[...q.boundary, q.boundary[0]]], '#2f9e6b', 2, [8, 5]);

    // border element guides when selected
    const sel = app.selected;
    if (sel?.type === 'border' && !sew) {
      c.fillStyle = 'rgba(124,92,255,0.08)';
      for (const s of borderSides(sel.params, q)) {
        const a = s.map(0, 0);
        const b = s.map(s.len, sel.params.width);
        c.fillRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
      }
    }

    // stitch lines
    if (!sew) {
      for (const el of app.project.elements) {
        if (!el.visible) continue;
        const lines = app.paths.get(el.id) ?? [];
        const isSel = el.id === app.selectedId;
        if (isSel) this.stroke(lines, 'rgba(124,92,255,0.25)', 6);
        this.stroke(lines, el.color, isSel ? 1.8 : 1.3);
      }
    } else {
      passes.forEach((p, i) => {
        const cur = i === app.currentPass;
        const col = done.has(i) ? app.settings.threadColor : cur ? css('--ink-strong') : 'rgba(60,50,40,0.28)';
        this.stroke(p.paths, col, cur ? 1.4 : 1, done.has(i) || cur ? undefined : [3, 3]);
      });
      // stitched so far
      for (const [, trails] of app.trails) this.stroke(trails, app.settings.threadColor, 2.4);
      // start marker
      const cur = passes[app.currentPass];
      if (cur) {
        const start = app.startAt?.point ?? cur.paths[0]?.[0];
        if (start) this.dot(start, 6, '#21c37b', '#fff');
      }
      // reachable field rectangle for current pass
      if (cur && !app.rows) {
        this.stroke(
          [
            [
              { x: -1, y: cur.bandTop },
              { x: app.settings.fieldWidth - app.settings.quiltOffsetX, y: cur.bandTop },
              { x: app.settings.fieldWidth - app.settings.quiltOffsetX, y: cur.bandTop + app.settings.throatDepth },
              { x: -1, y: cur.bandTop + app.settings.throatDepth },
              { x: -1, y: cur.bandTop },
            ],
          ],
          'rgba(80,140,255,0.55)',
          1,
          [2, 4],
        );
      }
      // alignment refs
      for (const k of ['a', 'b'] as const) {
        const ref = app.align[k].quilt;
        if (ref) this.dot(ref, 7, app.align[k].machine ? '#21c37b' : '#f0a030', '#fff');
      }
    }

    // row-by-row rows: plain rectangles on the quilt (the machine follows the marked corners)
    if (app.rows) {
      const W = app.rows.width;
      for (const r of app.rows.rows) {
        const pts = [
          { x: 0, y: r.top },
          { x: W, y: r.top },
          { x: W, y: r.top + r.height },
          { x: 0, y: r.top + r.height },
          { x: 0, y: r.top },
        ];
        const cur = sew && r.index === app.currentPass;
        this.stroke([pts], r.marked ? (cur ? '#21c37b' : 'rgba(33,195,123,0.6)') : 'rgba(80,140,255,0.45)', cur ? 2 : 1.2, r.marked ? undefined : [5, 4]);
        if (r.marked) for (const p of pts.slice(0, 4)) this.dot(p, 3, '#21c37b');
        this.label(`Row ${r.index + 1}${r.marked ? '' : app.rows.marked ? ' (not marked yet)' : ' (preview)'}`, pts[0], r.marked ? '#1a9c62' : 'rgba(60,90,160,0.9)');
      }
    }
    // basting lines (long dashes)
    for (const ps of app.plan.passes) if (ps.baste.length) this.stroke(ps.baste.map((b) => b.line), '#b07a2a', 1.4, [10, 6]);
    // custom areas
    for (const el of app.project.elements)
      if (el.visible && el.type === 'area' && el.params.points.length >= 3)
        this.stroke([[...el.params.points, el.params.points[0]]], '#e07b39', el.id === app.selectedId ? 2.2 : 1.4, [4, 3]);
    if (app.bastePts.length) {
      const pts = app.bastePts.map((p) => app.machineToQuilt(p));
      if (pts.length > 1) this.stroke([pts], '#b07a2a', 2, [10, 6]);
      for (const p of pts) this.dot(p, 5, '#b07a2a', '#fff');
    }
    if (app.rowMark) {
      const row = app.rowMark.row;
      const pts = app.rowMark.pts.map((p) => app.machineToQuilt(p, row));
      if (pts.length > 1) this.stroke([pts], '#f0a030', 2, [6, 4]);
      for (const p of pts) this.dot(p, 6, '#f0a030', '#fff');
    }

    // tool drafts
    if (app.draft.length) {
      const col = app.tool === 'boundary' ? '#2f9e6b' : app.tool === 'area' ? '#e07b39' : '#7c5cff';
      const pts = app.tool !== 'draw' && this.hover ? [...app.draft, this.hover] : app.draft;
      this.stroke([pts], col, 2, app.tool === 'draw' ? undefined : [6, 4]);
      if (app.tool !== 'draw') for (const p of app.draft) this.dot(p, 4, col);
    }
    if (app.teaching && app.teaching.length > 1) this.stroke([app.teaching], '#ff6b8b', 2.2);

    // needle head
    if (app.connected) {
      const hq = app.headQuilt;
      const s = v.scale;
      const st = app.machine;
      const col = st.stitching ? app.settings.threadColor : st.state === 'error' ? '#e5484d' : '#3d8bfd';
      c.beginPath();
      c.arc(hq.x, hq.y, 11 / s, 0, Math.PI * 2);
      c.fillStyle = col + '33';
      c.fill();
      c.lineWidth = 2 / s;
      c.strokeStyle = col;
      c.stroke();
      c.beginPath();
      c.moveTo(hq.x - 18 / s, hq.y);
      c.lineTo(hq.x + 18 / s, hq.y);
      c.moveTo(hq.x, hq.y - 18 / s);
      c.lineTo(hq.x, hq.y + 18 / s);
      c.stroke();
      this.dot(hq, 2.5, col);
    }

    // rulers (screen space)
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.rulers(w, h);
  }

  private rulers(w: number, h: number) {
    const c = this.ctx;
    const v = this.app.view;
    const R = 22;
    c.fillStyle = css('--ruler-bg');
    c.fillRect(0, 0, w, R);
    c.fillRect(0, 0, R, h);
    c.fillStyle = css('--ruler-ink');
    c.strokeStyle = css('--ruler-ink');
    c.font = '10px ui-sans-serif, system-ui';
    c.lineWidth = 1;
    const step = v.scale > 20 ? 1 : v.scale > 8 ? 2 : v.scale > 4 ? 6 : 12;
    const x0 = Math.floor(-v.ox / v.scale / step) * step;
    c.beginPath();
    for (let x = x0; x * v.scale + v.ox < w; x += step) {
      const sx = Math.round(x * v.scale + v.ox) + 0.5;
      if (sx < R) continue;
      c.moveTo(sx, R);
      c.lineTo(sx, R - (x % 12 === 0 ? 10 : 5));
      if (x % (step * 2) === 0 || step >= 6) c.fillText(String(x), sx + 2, 10);
    }
    const y0 = Math.floor(-v.oy / v.scale / step) * step;
    for (let y = y0; y * v.scale + v.oy < h; y += step) {
      const sy = Math.round(y * v.scale + v.oy) + 0.5;
      if (sy < R) continue;
      c.moveTo(R, sy);
      c.lineTo(R - (y % 12 === 0 ? 10 : 5), sy);
      if (y % (step * 2) === 0 || step >= 6) {
        c.save();
        c.translate(9, sy + 2);
        c.rotate(-Math.PI / 2);
        c.fillText(String(y), 0, 0);
        c.restore();
      }
    }
    c.stroke();
    // head marker on rulers
    if (this.app.connected) {
      const hq = this.app.headQuilt;
      const p = this.app.toScreen(hq);
      c.fillStyle = '#3d8bfd';
      c.fillRect(p.x - 1, 0, 2, R);
      c.fillRect(0, p.y - 1, R, 2);
    }
    if (this.hover) {
      const p = this.app.toScreen(this.hover);
      c.fillStyle = 'rgba(124,92,255,0.8)';
      c.fillRect(p.x - 0.5, 0, 1, R);
      c.fillRect(0, p.y - 0.5, R, 1);
    }
    c.fillStyle = css('--ruler-bg');
    c.fillRect(0, 0, R, R);
  }
}
