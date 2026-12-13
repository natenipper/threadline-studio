// A virtual longarm. Behaves like a real connection: it moves at realistic
// speeds, reports position continuously, can be paused, stopped, jogged and
// "pushed by hand" (drag the head on the canvas) for teach and point capture.

import { Vec } from '../core/geometry';
import { MachineJob } from '../core/planner';
import { DriverCapabilities, MachineDriver, Move, jobMoves } from './driver';

export interface SimOptions {
  stitchSpeed: number; // in/min
  travelSpeed: number; // in/min
  /** Demo time multiplier so a quilt can be previewed quickly. */
  timeScale: number;
}

export class SimulatorDriver extends MachineDriver {
  readonly kind = 'simulator';
  readonly label = 'Virtual longarm (simulator)';
  readonly caps: DriverCapabilities = { sew: true, jog: true, moveTo: true, needle: true, handPosition: true, speedOverride: true, freeMotion: true };
  /** Free-motion stitches per inch, or null when off. */
  freeMotionSpi: number | null = null;

  opts: SimOptions;
  private timer: ReturnType<typeof setInterval> | null = null;
  private moves: Move[] = [];
  private moveIdx = 0;
  private moveDone = 0; // inches done of current move
  private job: MachineJob | null = null;
  private stitched = 0;
  private speedFactor = 1;
  private manualTarget: Vec | null = null;
  private last = 0;

  constructor(opts: SimOptions) {
    super();
    this.opts = opts;
  }

  /** The virtual machine's handle button (input 1, reads off when pressed like a pulled-up switch). */
  pressHandle() {
    this.emit('input', { number: 1, on: false });
    setTimeout(() => this.emit('input', { number: 1, on: true }), 120);
  }

  async connect() {
    this.setStatus({ state: 'connecting', message: 'Starting virtual machine…' });
    await new Promise((r) => setTimeout(r, 250));
    this.setStatus({ state: 'idle', message: 'Virtual longarm ready' });
    this.last = now();
    this.timer = setInterval(() => this.tick(), 16);
  }

  async disconnect() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.job = null;
    this.setStatus({ state: 'disconnected', message: undefined, stitching: false });
  }

  async run(job: MachineJob) {
    if (this.status.state === 'running') throw new Error('Machine is busy');
    this.job = job;
    this.moves = jobMoves(job, this.status.pos);
    this.moveIdx = 0;
    this.moveDone = 0;
    this.stitched = 0;
    this.manualTarget = null;
    this.setStatus({ state: 'running', message: `Sewing pass ${job.passIndex + 1}` });
  }

  pause() {
    if (this.status.state === 'running') this.setStatus({ state: 'paused', stitching: false, message: 'Paused' });
  }
  resume() {
    if (this.status.state === 'paused' && this.job) this.setStatus({ state: 'running', message: `Sewing pass ${this.job.passIndex + 1}` });
  }
  stop() {
    const job = this.job;
    this.job = null;
    this.moves = [];
    this.manualTarget = null;
    this.setStatus({ state: 'idle', stitching: false, needleDown: false, message: 'Stopped' });
    if (job) this.emit('done', { jobId: job.id, completed: false });
  }

  jog(dx: number, dy: number) {
    if (this.busy()) return;
    const base = this.manualTarget ?? this.status.pos;
    this.moveTo({ x: base.x + dx, y: base.y + dy });
  }

  moveTo(p: Vec) {
    if (this.busy()) return;
    this.manualTarget = { ...p };
    this.setStatus({ state: 'moving' });
  }

  /** Simulates the quilter pushing the head by its handles. */
  handMove(p: Vec) {
    if (this.busy()) return;
    this.manualTarget = null;
    this.setStatus({ pos: { ...p }, state: 'idle' });
  }

  setFreeMotion(spi: number | null) {
    this.freeMotionSpi = spi;
    this.setStatus({ stitching: spi !== null, needleDown: spi !== null });
  }

  setNeedle(down: boolean) {
    this.setStatus({ needleDown: down });
  }

  setSpeedFactor(f: number) {
    this.speedFactor = Math.max(0.1, Math.min(2, f));
  }

  private busy() {
    return this.status.state === 'running' || this.status.state === 'paused';
  }

  private tick() {
    const t = now();
    const dt = Math.min(0.1, (t - this.last) / 1000) * this.opts.timeScale;
    this.last = t;
    if (this.manualTarget && this.status.state === 'moving') {
      const p = this.status.pos;
      const d = Math.hypot(this.manualTarget.x - p.x, this.manualTarget.y - p.y);
      const step = (this.opts.travelSpeed / 60) * dt;
      if (d <= step) {
        this.setStatus({ pos: this.manualTarget, state: 'idle' });
        this.manualTarget = null;
      } else {
        const k = step / d;
        this.setStatus({ pos: { x: p.x + (this.manualTarget.x - p.x) * k, y: p.y + (this.manualTarget.y - p.y) * k } });
      }
      return;
    }
    if (this.status.state !== 'running' || !this.job) return;
    let budgetSec = dt;
    let pos = this.status.pos;
    let stitching = false;
    let opIndex = 0;
    while (budgetSec > 0 && this.moveIdx < this.moves.length) {
      const m = this.moves[this.moveIdx];
      if (m.pause) {
        // tied off: wait with the needle up for the thread to be trimmed
        this.moveIdx++;
        this.moveDone = 0;
        this.setStatus({ pos, state: 'paused', stitching: false, needleDown: false, message: 'Trim the thread' });
        this.emit('progress', { jobId: this.job.id, opIndex: m.opIndex, stitched: this.stitched });
        return;
      }
      const speed = ((m.stitch ? this.opts.stitchSpeed : this.opts.travelSpeed) * this.speedFactor) / 60;
      const len = Math.hypot(m.to.x - m.from.x, m.to.y - m.from.y);
      const left = len - this.moveDone;
      const can = speed * budgetSec;
      stitching = m.stitch;
      opIndex = m.opIndex;
      if (can >= left) {
        budgetSec -= left / speed;
        if (m.stitch) this.stitched += left;
        this.moveIdx++;
        this.moveDone = 0;
        pos = m.to;
      } else {
        this.moveDone += can;
        if (m.stitch) this.stitched += can;
        const k = len ? this.moveDone / len : 1;
        pos = { x: m.from.x + (m.to.x - m.from.x) * k, y: m.from.y + (m.to.y - m.from.y) * k };
        budgetSec = 0;
      }
    }
    this.setStatus({ pos, stitching, needleDown: stitching });
    this.emit('progress', { jobId: this.job.id, opIndex, stitched: this.stitched });
    if (this.moveIdx >= this.moves.length) {
      const id = this.job.id;
      this.job = null;
      this.setStatus({ state: 'idle', stitching: false, needleDown: false, message: 'Pass complete' });
      this.emit('done', { jobId: id, completed: true });
    }
  }
}

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
