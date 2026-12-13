// Common interface every machine connection implements. The app only talks
// to this interface, so new machines/controllers are added as new drivers.

import { Vec } from '../core/geometry';
import { MachineJob } from '../core/planner';

export type MachineState = 'disconnected' | 'connecting' | 'idle' | 'running' | 'paused' | 'moving' | 'error';

export interface MachineStatus {
  state: MachineState;
  /** Needle position in machine coordinates (inches). */
  pos: Vec;
  needleDown: boolean;
  stitching: boolean;
  message?: string;
}

export interface MachineProgress {
  jobId: string;
  opIndex: number;
  /** Inches of stitching completed in this job. */
  stitched: number;
}

export interface DriverCapabilities {
  /** Can run sewing jobs. False for a listen-only connection that only reports position. */
  sew: boolean;
  jog: boolean;
  moveTo: boolean;
  needle: boolean;
  /** Head can be moved by hand and the position is reported back (teach / point capture). */
  handPosition: boolean;
  speedOverride: boolean;
  /** Stitch-regulated free motion: the machine stitches as the head is moved by hand (used for basting). */
  freeMotion?: boolean;
}

type Events = {
  status: MachineStatus;
  progress: MachineProgress;
  done: { jobId: string; completed: boolean };
  log: string;
  /** A controller input (e.g. a button on the handles) changed. */
  input: { number: number; on: boolean };
};

export class Emitter<E extends Record<string, unknown>> {
  private handlers: { [K in keyof E]?: ((v: E[K]) => void)[] } = {};
  on<K extends keyof E>(k: K, fn: (v: E[K]) => void): () => void {
    (this.handlers[k] ??= []).push(fn);
    return () => {
      this.handlers[k] = this.handlers[k]!.filter((f) => f !== fn);
    };
  }
  protected emit<K extends keyof E>(k: K, v: E[K]) {
    for (const fn of this.handlers[k] ?? []) fn(v);
  }
}

export abstract class MachineDriver extends Emitter<Events> {
  abstract readonly kind: string;
  abstract readonly label: string;
  abstract readonly caps: DriverCapabilities;
  status: MachineStatus = { state: 'disconnected', pos: { x: 0, y: 0 }, needleDown: false, stitching: false };

  abstract connect(): Promise<void>;
  abstract disconnect(): Promise<void>;
  abstract run(job: MachineJob): Promise<void>;
  abstract pause(): void;
  abstract resume(): void;
  abstract stop(): void;
  abstract jog(dx: number, dy: number): void;
  abstract moveTo(p: Vec): void;
  abstract setNeedle(down: boolean): void;
  /** Speed override as a multiple of the job's planned speed (0.1 – 2). */
  abstract setSpeedFactor(f: number): void;

  /** Turn stitch-regulated free motion on at this many stitches per inch, or off (null). */
  setFreeMotion(spi: number | null): void {
    void spi;
  }

  protected setStatus(patch: Partial<MachineStatus>) {
    this.status = { ...this.status, ...patch };
    this.emit('status', this.status);
  }
  protected log(msg: string) {
    this.emit('log', msg);
  }
}

export interface Move {
  from: Vec;
  to: Vec;
  stitch: boolean;
  opIndex: number;
  /** Stop here (needle up) until resumed. */
  pause?: 'trim';
}

/** Flatten a job into straight moves (tie-offs become tiny back-and-forth stitches). */
export function jobMoves(job: MachineJob, start: Vec): Move[] {
  const moves: Move[] = [];
  let at = start;
  const push = (to: Vec, stitch: boolean, opIndex: number) => {
    if (Math.hypot(to.x - at.x, to.y - at.y) < 1e-9 && !stitch) return;
    moves.push({ from: at, to, stitch, opIndex });
    at = to;
  };
  job.ops.forEach((op, i) => {
    if (op.kind === 'pause') moves.push({ from: at, to: at, stitch: false, opIndex: i, pause: op.reason });
    else if (op.kind === 'travel') push(op.to, false, i);
    else if (op.kind === 'stitch') {
      if (Math.hypot(op.points[0].x - at.x, op.points[0].y - at.y) > 1e-6) push(op.points[0], false, i);
      for (const p of op.points.slice(1)) push(p, true, i);
    } else {
      // tie-off: stitch in place back and forth along the path direction
      const d = op.dir.x || op.dir.y ? op.dir : { x: 1, y: 0 };
      const len = op.length / Math.max(1, op.stitches);
      for (let k = 0; k < op.stitches; k++) {
        const s = k % 2 === 0 ? 1 : -1;
        push({ x: op.at.x + d.x * len * (s > 0 ? 1 : 0), y: op.at.y + d.y * len * (s > 0 ? 1 : 0) }, true, i);
      }
      push(op.at, true, i);
    }
  });
  return moves;
}
