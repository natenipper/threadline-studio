# Machine bridge protocol (v1)

Threadline Studio controls a longarm through a **driver**. Three drivers ship:

| Driver | Use it for |
| --- | --- |
| Virtual longarm | Practising, previewing a quilt, demos. Behaves like a real head (speeds, pause, jog, hand-moving). |
| USB serial (G-code) | Controllers that speak GRBL-style G-code over USB (DIY and retrofit longarm robots). |
| Network bridge | Any other controller, through a small helper program that speaks this protocol. |

## Why a bridge for Statler / Ascend

Gammill does not publish the protocol between Creative Studio and the
Statler / Ascend motion controller. Threadline Studio does not guess at it:
sending wrong motion commands to a machine with a needle is dangerous. Instead
the app speaks this small open protocol, and a **bridge** program on the machine
computer translates it into whatever the controller understands. A bridge
for the Statler controller would need Gammill's cooperation (an SDK or a
protocol document). Any manufacturer, or a retrofit-kit maker, can implement a
bridge in a day using `bridge/mock-bridge.mjs` as the starting point.

## Transport

* WebSocket, JSON text frames, one message per frame.
* Default address `ws://localhost:8787` (the bridge runs on the machine computer).
* All coordinates are **inches, machine coordinates**: x along the carriage
  (left → right), y front-to-back within the current sewing field (top of
  the field = 0, increasing toward the quilter). The app applies the
  quilt-to-machine transform, including two-point alignment, before sending.

## App → bridge

```jsonc
{ "type": "hello", "client": "threadline-studio", "protocol": 1 }
{ "type": "run", "job": MachineJob }          // sew one pass
{ "type": "pause" }                            // stop at once, needle up, keep position in job
{ "type": "resume" }
{ "type": "stop" }                             // abandon the job
{ "type": "jog", "dx": 0.25, "dy": 0 }         // relative move, needle up
{ "type": "moveTo", "x": 12.5, "y": 3 }        // absolute move, needle up
{ "type": "needle", "down": true }
{ "type": "speed", "factor": 0.8 }             // 0.1 – 2 × planned speed
{ "type": "freeMotion", "spi": 4 }              // stitch regulator on at 4 spi (basting); "spi": null = off. Only sent when the welcome caps include "freeMotion": true
```

### MachineJob

```jsonc
{
  "id": "k3j2h1",
  "passIndex": 0,
  "stitchLength": 742.3,          // inches of stitching in the job
  "ops": [
    { "kind": "travel", "to": { "x": 1, "y": 2 } },                      // needle up
    { "kind": "tie", "at": { "x": 1, "y": 2 }, "dir": { "x": 1, "y": 0 },
      "stitches": 4, "length": 0.08 },                                   // tie-in / tie-off
    { "kind": "stitch", "points": [{ "x": 1, "y": 2 }, { "x": 1.2, "y": 2.1 }, …],
      "source": { "path": 0, "fromSegment": 0 } },                       // stitch-regulated
    { "kind": "pause", "reason": "trim" }                                // stop, needle up, report "paused";
                                                                         // carry on with the next op on "resume"
  ]
}
```

Stitch regulation (stitches per inch) is the controller's job; the app sends
the geometry and the planned stitching / travel speeds come from its settings.

## Bridge → app

```jsonc
{ "type": "welcome", "machine": "Gammill Statler (bridge 1.2)", "protocol": 1,
  "caps": { "jog": true, "moveTo": true, "needle": true, "handPosition": true, "speedOverride": true } }

// Send continuously (≈ 20–30 times a second), including when idle, so the
// screen follows the head when the quilter moves it by hand.
{ "type": "status", "state": "idle|running|paused|moving|error",
  "x": 10.25, "y": 4.5, "needleDown": false, "stitching": false, "message": "optional" }

// While running: how far along the job's stitching the needle is.
{ "type": "progress", "jobId": "k3j2h1", "opIndex": 17, "stitched": 120.4 }

{ "type": "done", "jobId": "k3j2h1", "completed": true }   // false when stopped
{ "type": "log", "message": "free text for the app's log" }
{ "type": "error", "message": "Thread break detected" }
```

`stitched` is what the app uses to draw the "already sewn" line and to track
the bobbin, so it should count only real stitching (not travel), in inches,
from the start of the job.

## Safety expectations for a bridge

* Refuse `run` while a job is running.
* Treat `pause` and `stop` as immediate and highest priority.
* Never move the head with the needle down except for `stitch` and `tie` ops.
* Report thread breaks, bobbin-empty sensors and e-stop as `error` + `status`.

### Stitch length per op

A `stitch` op may carry `"spi": n` (stitches per inch) when it should be sewn
at its own stitch length, for example long basting stitches. Without it, use
the machine's normal stitch length.

### Inputs

A bridge may report controller inputs, such as a button on the handles:
`{"type":"input","number":5,"on":false}`. Send every input's level once after
`welcome` (so the app knows its resting level), then only changes.
