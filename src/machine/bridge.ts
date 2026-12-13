// Network bridge driver. Talks a small JSON protocol over WebSocket to a
// helper program running next to the machine (see docs/MACHINE_PROTOCOL.md).
// This is the integration point for controllers whose native protocol must
// be spoken by a separate process, such as a manufacturer-supplied SDK.

import { Vec } from '../core/geometry';
import { MachineJob } from '../core/planner';
import { DriverCapabilities, MachineDriver, MachineState } from './driver';

export const PROTOCOL_VERSION = 1;

export type ClientMessage =
  | { type: 'hello'; client: string; protocol: number }
  | { type: 'run'; job: MachineJob }
  | { type: 'pause' }
  | { type: 'resume' }
  | { type: 'stop' }
  | { type: 'jog'; dx: number; dy: number }
  | { type: 'moveTo'; x: number; y: number }
  | { type: 'needle'; down: boolean }
  | { type: 'speed'; factor: number }
  | { type: 'freeMotion'; spi: number | null };

export type BridgeMessage =
  | { type: 'welcome'; machine: string; protocol: number; caps?: Partial<DriverCapabilities> }
  | { type: 'status'; state: MachineState; x: number; y: number; needleDown?: boolean; stitching?: boolean; message?: string }
  | { type: 'progress'; jobId: string; opIndex: number; stitched: number }
  | { type: 'done'; jobId: string; completed: boolean }
  | { type: 'log'; message: string }
  | { type: 'input'; number: number; on: boolean }
  | { type: 'error'; message: string };

export class BridgeDriver extends MachineDriver {
  readonly kind = 'bridge';
  label = 'Network bridge';
  caps: DriverCapabilities = { sew: true, jog: true, moveTo: true, needle: true, handPosition: true, speedOverride: true, freeMotion: false };
  private ws: WebSocket | null = null;
  private lastStatus = 0;
  private watchdog: ReturnType<typeof setInterval> | null = null;

  constructor(public url: string) {
    super();
  }

  connect(): Promise<void> {
    this.setStatus({ state: 'connecting', message: `Connecting to ${this.url}…` });
    return new Promise((resolve, reject) => {
      let ws: WebSocket;
      try {
        ws = new WebSocket(this.url);
      } catch (e) {
        this.setStatus({ state: 'disconnected', message: 'Invalid bridge address' });
        return reject(e);
      }
      this.ws = ws;
      const timeout = setTimeout(() => {
        ws.close();
        this.setStatus({ state: 'disconnected', message: 'Bridge did not answer' });
        reject(new Error('Bridge did not answer'));
      }, 5000);
      ws.onopen = () => this.send({ type: 'hello', client: 'threadline-studio', protocol: PROTOCOL_VERSION });
      ws.onerror = () => {
        clearTimeout(timeout);
        this.setStatus({ state: 'disconnected', message: 'Could not reach the bridge' });
        reject(new Error('Could not reach the bridge'));
      };
      ws.onclose = () => {
        if (this.watchdog) clearInterval(this.watchdog);
        this.watchdog = null;
        this.setStatus({ state: 'disconnected', message: 'Bridge connection closed', stitching: false });
      };
      ws.onmessage = (ev) => {
        let msg: BridgeMessage;
        try {
          msg = JSON.parse(String(ev.data));
        } catch {
          return;
        }
        if (msg.type === 'welcome') {
          clearTimeout(timeout);
          this.label = `Bridge: ${msg.machine}`;
          this.caps = { ...this.caps, ...msg.caps };
          this.setStatus({ state: 'idle', message: `Connected to ${msg.machine}` });
          this.lastStatus = Date.now();
          if (this.watchdog) clearInterval(this.watchdog);
          this.watchdog = setInterval(() => {
            if (Date.now() - this.lastStatus > 3000 && this.status.state !== 'disconnected')
              this.setStatus({ state: 'error', message: 'Connected, but no position updates are arriving. Check the bridge window on the machine computer.' });
          }, 1000);
          resolve();
        } else this.handle(msg);
      };
    });
  }

  private handle(msg: BridgeMessage) {
    switch (msg.type) {
      case 'status':
        this.lastStatus = Date.now();
        this.setStatus({
          state: msg.state,
          pos: { x: msg.x, y: msg.y },
          needleDown: msg.needleDown ?? this.status.needleDown,
          stitching: msg.stitching ?? false,
          message: msg.message ?? this.status.message,
        });
        break;
      case 'progress':
        this.emit('progress', { jobId: msg.jobId, opIndex: msg.opIndex, stitched: msg.stitched });
        break;
      case 'done':
        this.emit('done', { jobId: msg.jobId, completed: msg.completed });
        break;
      case 'log':
        this.log(msg.message);
        break;
      case 'input':
        if (typeof msg.number === 'number') this.emit('input', { number: msg.number, on: !!msg.on });
        break;
      case 'error':
        this.setStatus({ state: 'error', message: msg.message });
        break;
    }
  }

  private send(m: ClientMessage) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m));
  }

  async disconnect() {
    if (this.watchdog) clearInterval(this.watchdog);
    this.watchdog = null;
    this.ws?.close();
    this.ws = null;
    this.setStatus({ state: 'disconnected', message: undefined });
  }
  async run(job: MachineJob) {
    this.send({ type: 'run', job });
  }
  pause() {
    this.send({ type: 'pause' });
  }
  resume() {
    this.send({ type: 'resume' });
  }
  stop() {
    this.send({ type: 'stop' });
  }
  jog(dx: number, dy: number) {
    this.send({ type: 'jog', dx, dy });
  }
  moveTo(p: Vec) {
    this.send({ type: 'moveTo', x: p.x, y: p.y });
  }
  setNeedle(down: boolean) {
    this.send({ type: 'needle', down });
  }
  setSpeedFactor(factor: number) {
    this.send({ type: 'speed', factor });
  }
  setFreeMotion(spi: number | null) {
    if (this.caps.freeMotion) this.send({ type: 'freeMotion', spi });
  }
}
