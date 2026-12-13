// USB serial driver for G-code motion controllers (GRBL protocol), using the
// browser's Web Serial API (Chrome / Edge). Streams moves with GRBL's
// character-counting flow control and polls real-time status reports so the
// screen follows the needle live.

import { Vec } from '../core/geometry';
import { MachineJob } from '../core/planner';
import { DriverCapabilities, MachineDriver } from './driver';
import { GcodeLine, jobToGcode } from './gcode';

// Minimal Web Serial typings (not yet in TypeScript's DOM lib)
interface SerialPortLike {
  open(o: { baudRate: number }): Promise<void>;
  close(): Promise<void>;
  readable: ReadableStream<Uint8Array> | null;
  writable: WritableStream<Uint8Array> | null;
}
interface SerialLike {
  requestPort(): Promise<SerialPortLike>;
}

export interface SerialOptions {
  baudRate: number;
  stitchSpeed: number;
  travelSpeed: number;
  invertY: boolean;
  /** GRBL reports in mm unless $13=1. */
  reportsInches: boolean;
}

const RX_BUFFER = 120; // GRBL has 128 bytes; keep headroom

export class SerialGcodeDriver extends MachineDriver {
  readonly kind = 'serial-gcode';
  readonly label = 'USB serial (G-code / GRBL controller)';
  readonly caps: DriverCapabilities = { sew: true, jog: true, moveTo: true, needle: true, handPosition: true, speedOverride: true };

  private port: SerialPortLike | null = null;
  private writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  private reading = false;
  private poll: ReturnType<typeof setInterval> | null = null;
  private queue: GcodeLine[] = [];
  private inFlight: GcodeLine[] = [];
  private job: MachineJob | null = null;
  private stitched = 0;
  private enc = new TextEncoder();

  constructor(public opts: SerialOptions) {
    super();
  }

  static supported() {
    return typeof navigator !== 'undefined' && 'serial' in navigator;
  }

  async connect() {
    if (!SerialGcodeDriver.supported()) throw new Error('This browser has no Web Serial support. Use Chrome or Edge on the machine computer.');
    this.setStatus({ state: 'connecting', message: 'Choose the controller’s USB port…' });
    const serial = (navigator as unknown as { serial: SerialLike }).serial;
    try {
      this.port = await serial.requestPort();
      await this.port.open({ baudRate: this.opts.baudRate });
    } catch (e) {
      this.setStatus({ state: 'disconnected', message: 'No port selected' });
      throw e;
    }
    this.writer = this.port.writable!.getWriter();
    this.readLoop();
    await this.writeRaw('\r\n\r\n');
    await new Promise((r) => setTimeout(r, 500));
    await this.writeRaw('G20 G90\n');
    this.poll = setInterval(() => void this.writeRaw('?'), 120);
    this.setStatus({ state: 'idle', message: 'Controller connected' });
  }

  async disconnect() {
    if (this.poll) clearInterval(this.poll);
    this.reading = false;
    try {
      this.writer?.releaseLock();
      await this.port?.close();
    } catch {
      /* already closed */
    }
    this.port = null;
    this.setStatus({ state: 'disconnected', message: undefined });
  }

  async run(job: MachineJob) {
    this.job = job;
    this.stitched = 0;
    this.queue = jobToGcode(job, this.status.pos, {
      stitchSpeed: this.opts.stitchSpeed,
      travelSpeed: this.opts.travelSpeed,
      invertY: this.opts.invertY,
    });
    this.inFlight = [];
    this.setStatus({ state: 'running', message: `Sewing pass ${job.passIndex + 1}` });
    await this.pump();
  }

  pause() {
    void this.writeRaw('!'); // feed hold
    this.setStatus({ state: 'paused', message: 'Paused (feed hold)' });
  }
  resume() {
    void this.writeRaw('~'); // cycle start
    this.setStatus({ state: 'running' });
  }
  stop() {
    this.queue = [];
    this.inFlight = [];
    void this.writeBytes(new Uint8Array([0x18])); // soft reset
    const job = this.job;
    this.job = null;
    this.setStatus({ state: 'idle', stitching: false, message: 'Stopped' });
    if (job) this.emit('done', { jobId: job.id, completed: false });
  }
  jog(dx: number, dy: number) {
    const ys = this.opts.invertY ? -1 : 1;
    void this.writeRaw(`$J=G20 G91 X${dx.toFixed(4)} Y${(dy * ys).toFixed(4)} F${this.opts.travelSpeed}\n`);
  }
  moveTo(p: Vec) {
    const ys = this.opts.invertY ? -1 : 1;
    void this.writeRaw(`$J=G20 G90 X${p.x.toFixed(4)} Y${(p.y * ys).toFixed(4)} F${this.opts.travelSpeed}\n`);
  }
  setNeedle(down: boolean) {
    void this.writeRaw(down ? 'M3\n' : 'M5\n');
    this.setStatus({ needleDown: down });
  }
  setSpeedFactor(f: number) {
    // GRBL feed override: reset to 100% (0x90) then step ±10% (0x91 / 0x92)
    const steps = Math.round((f - 1) * 10);
    const bytes = [0x90, ...Array(Math.abs(steps)).fill(steps > 0 ? 0x91 : 0x92)];
    void this.writeBytes(new Uint8Array(bytes));
  }

  private async pump() {
    const used = () => this.inFlight.reduce((s, l) => s + l.text.length + 1, 0);
    while (this.queue.length && used() + this.queue[0].text.length + 1 <= RX_BUFFER) {
      const line = this.queue.shift()!;
      this.inFlight.push(line);
      await this.writeRaw(line.text + '\n');
    }
  }

  private onLine(line: string) {
    if (line.startsWith('<')) return this.onReport(line);
    if (line === 'ok' || line.startsWith('error')) {
      if (line.startsWith('error')) this.log(`Controller: ${line}`);
      const done = this.inFlight.shift();
      if (done && this.job) {
        this.stitched += done.stitchInches;
        this.emit('progress', { jobId: this.job.id, opIndex: done.opIndex, stitched: this.stitched });
        void this.pump();
        if (!this.queue.length && !this.inFlight.length) {
          const id = this.job.id;
          this.job = null;
          // last line acknowledged = planned, not yet finished moving; the report loop will show Idle
          this.emit('done', { jobId: id, completed: true });
        }
      }
      return;
    }
    if (line.startsWith('ALARM')) this.setStatus({ state: 'error', message: line });
    else if (line) this.log(line);
  }

  private onReport(r: string) {
    const body = r.slice(1, -1).split('|');
    const state = body[0].split(':')[0];
    const posField = body.find((f) => f.startsWith('MPos:') || f.startsWith('WPos:'));
    const patch: Parameters<MachineDriver['setStatus']>[0] = {};
    if (posField) {
      const [x, y] = posField.slice(5).split(',').map(Number);
      const k = this.opts.reportsInches ? 1 : 1 / 25.4;
      patch.pos = { x: x * k, y: y * k * (this.opts.invertY ? -1 : 1) };
    }
    if (state === 'Hold') patch.state = 'paused';
    else if (state === 'Alarm') patch.state = 'error';
    else if (state === 'Jog') patch.state = 'moving';
    else if (state === 'Run') patch.state = this.job ? 'running' : 'moving';
    else if (state === 'Idle' && !this.job) patch.state = 'idle';
    this.setStatus(patch);
  }

  private async readLoop() {
    if (!this.port?.readable) return;
    this.reading = true;
    const reader = this.port.readable.getReader();
    const dec = new TextDecoder();
    let buf = '';
    try {
      while (this.reading) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf('\n')) >= 0) {
          this.onLine(buf.slice(0, nl).trim());
          buf = buf.slice(nl + 1);
        }
      }
    } catch (e) {
      this.setStatus({ state: 'error', message: `Serial read failed: ${(e as Error).message}` });
    } finally {
      reader.releaseLock();
    }
  }

  private writeRaw(s: string) {
    return this.writeBytes(this.enc.encode(s));
  }
  private async writeBytes(b: Uint8Array) {
    if (!this.writer) return;
    await this.writer.write(b);
  }
}
