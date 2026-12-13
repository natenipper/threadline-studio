#!/usr/bin/env node
// Reference machine bridge for Threadline Studio.
//
// Speaks the open JSON-over-WebSocket protocol in docs/MACHINE_PROTOCOL.md and
// simulates a longarm head, so the full real-time loop (app ⇄ bridge ⇄ head)
// can be tested over a network. To drive a real controller, replace the
// `Head` class with code that talks to that controller and keep the message
// handling as is.
//
//   npm run bridge              # listens on ws://localhost:8787
//   PORT=9000 npm run bridge

import { WebSocketServer } from 'ws';

const PORT = Number(process.env.PORT ?? 8787);
const PROTOCOL = 1;
const STITCH_IPM = Number(process.env.STITCH_IPM ?? 540);
const TRAVEL_IPM = Number(process.env.TRAVEL_IPM ?? 1200);
const TIME_SCALE = Number(process.env.TIME_SCALE ?? 4);

/** Flatten a job (same rules as the app) into straight moves. */
function jobMoves(job, start) {
  const moves = [];
  let at = start;
  const push = (to, stitch, opIndex) => {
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
    } else if (op.kind === 'tie') {
      const d = op.dir.x || op.dir.y ? op.dir : { x: 1, y: 0 };
      const len = op.length / Math.max(1, op.stitches);
      for (let k = 0; k < op.stitches; k++) {
        const out = k % 2 === 0;
        push({ x: op.at.x + (out ? d.x * len : 0), y: op.at.y + (out ? d.y * len : 0) }, true, i);
      }
      push(op.at, true, i);
    }
  });
  return moves;
}

class Head {
  pos = { x: 0, y: 0 };
  state = 'idle';
  needleDown = false;
  stitching = false;
  speed = 1;
  job = null;
  moves = [];
  i = 0;
  done = 0;
  stitched = 0;
  target = null;

  run(job) {
    this.job = job;
    this.moves = jobMoves(job, this.pos);
    this.i = 0;
    this.done = 0;
    this.stitched = 0;
    this.state = 'running';
  }

  tick(dt, emit) {
    dt *= TIME_SCALE;
    if (this.target && this.state === 'moving') {
      const d = Math.hypot(this.target.x - this.pos.x, this.target.y - this.pos.y);
      const step = (TRAVEL_IPM / 60) * dt;
      if (d <= step) {
        this.pos = this.target;
        this.target = null;
        this.state = 'idle';
      } else {
        const k = step / d;
        this.pos = { x: this.pos.x + (this.target.x - this.pos.x) * k, y: this.pos.y + (this.target.y - this.pos.y) * k };
      }
      return;
    }
    if (this.state !== 'running' || !this.job) return;
    let budget = dt;
    let opIndex = 0;
    while (budget > 0 && this.i < this.moves.length) {
      const m = this.moves[this.i];
      if (m.pause) {
        // tied off: wait (needle up) until the client sends resume
        this.i++;
        this.done = 0;
        this.state = 'paused';
        this.stitching = false;
        this.needleDown = false;
        emit({ type: 'log', message: 'Paused: trim the thread' });
        return;
      }
      const v = ((m.stitch ? STITCH_IPM : TRAVEL_IPM) * this.speed) / 60;
      const len = Math.hypot(m.to.x - m.from.x, m.to.y - m.from.y);
      const left = len - this.done;
      this.stitching = m.stitch;
      opIndex = m.opIndex;
      if (v * budget >= left) {
        budget -= left / v;
        if (m.stitch) this.stitched += left;
        this.i++;
        this.done = 0;
        this.pos = m.to;
      } else {
        this.done += v * budget;
        if (m.stitch) this.stitched += v * budget;
        const k = len ? this.done / len : 1;
        this.pos = { x: m.from.x + (m.to.x - m.from.x) * k, y: m.from.y + (m.to.y - m.from.y) * k };
        budget = 0;
      }
    }
    this.needleDown = this.stitching;
    emit({ type: 'progress', jobId: this.job.id, opIndex, stitched: this.stitched });
    if (this.i >= this.moves.length) {
      emit({ type: 'done', jobId: this.job.id, completed: true });
      this.job = null;
      this.state = 'idle';
      this.stitching = false;
      this.needleDown = false;
    }
  }
}

const wss = new WebSocketServer({ port: PORT });
console.log(`Threadline mock bridge listening on ws://localhost:${PORT} (protocol v${PROTOCOL})`);

wss.on('connection', (ws, req) => {
  console.log('client connected from', req.socket.remoteAddress);
  const head = new Head();
  const send = (m) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(m));
  let last = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    head.tick((now - last) / 1000, send);
    last = now;
    send({ type: 'status', state: head.state, x: head.pos.x, y: head.pos.y, needleDown: head.needleDown, stitching: head.stitching });
  }, 33);

  ws.on('message', (raw) => {
    let m;
    try {
      m = JSON.parse(String(raw));
    } catch {
      return send({ type: 'error', message: 'Bad JSON' });
    }
    switch (m.type) {
      case 'hello':
        if (m.protocol !== PROTOCOL) send({ type: 'log', message: `Client protocol ${m.protocol}, bridge ${PROTOCOL}` });
        send({ type: 'welcome', machine: 'Mock longarm', protocol: PROTOCOL, caps: { sew: true, jog: true, moveTo: true, needle: true, handPosition: true, speedOverride: true } });
        break;
      case 'run':
        if (head.state === 'running') return send({ type: 'error', message: 'Busy' });
        head.run(m.job);
        console.log(`run job ${m.job.id}: pass ${m.job.passIndex + 1}, ${m.job.ops.length} ops`);
        break;
      case 'pause':
        if (head.state === 'running') head.state = 'paused';
        head.stitching = false;
        break;
      case 'resume':
        if (head.state === 'paused') head.state = 'running';
        break;
      case 'stop':
        if (head.job) send({ type: 'done', jobId: head.job.id, completed: false });
        head.job = null;
        head.state = 'idle';
        head.stitching = false;
        break;
      case 'jog':
        if (head.state === 'idle' || head.state === 'moving') {
          const base = head.target ?? head.pos;
          head.target = { x: base.x + m.dx, y: base.y + m.dy };
          head.state = 'moving';
        }
        break;
      case 'moveTo':
        if (head.state === 'idle' || head.state === 'moving') {
          head.target = { x: m.x, y: m.y };
          head.state = 'moving';
        }
        break;
      case 'needle':
        head.needleDown = !!m.down;
        break;
      case 'speed':
        head.speed = Math.max(0.1, Math.min(2, Number(m.factor) || 1));
        break;
      default:
        send({ type: 'log', message: `Unknown message ${m.type}` });
    }
  });
  ws.on('close', () => {
    clearInterval(timer);
    console.log('client disconnected');
  });
});
