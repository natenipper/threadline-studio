# Threadline Studio

Modern pattern-layout and real-time sewing software for computer-guided
longarm quilting machines. It is a fresh take on what tools like Gammill's
Creative Studio do, built to be faster, clearer and friendlier on a touch
screen next to the machine.

> **Machine connection.** Gammill does not publish the protocol between Creative
> Studio and the Statler / Ascend controller, so this app cannot drive a
> Statler head on its own. It talks to machines through drivers: a built-in
> **virtual longarm**, **USB G-code** controllers (GRBL), and an open
> **network bridge** protocol ([docs/MACHINE_PROTOCOL.md](docs/MACHINE_PROTOCOL.md)).
> Connecting to an Ascend means writing a bridge with Gammill's protocol or
> SDK. Everything on the app side (live position, progress, pause/resume,
> jog, sew-from-here, alignment, teach) is ready and tested against the mock
> bridge.

## Statler listen-only bridge (Windows)

`bridge/statler-listen.ps1` runs on the Windows computer that is wired to a
Gammill Statler controller (tested design: Mod G2, Galil-based, at
`192.168.0.100` on the "Statler" network cable). It reads the needle position
with the controller's read-only `TP` (Tell Position) query, and the on/off
input lines with the read-only `TI` (Tell Inputs) query so the button on the
handles can be used to mark points. It shares both over the network, so
Threadline Studio on a laptop shows the needle live.

* It never sends any other command, and refuses all sew / jog / move requests.
* Input changes are printed in its window ("input 5 is now off"), which shows
  which line the handle button is on. `-NoInputs` turns input reading off.
  Sewing stays in Creative Studio, which can stay connected at the same time.
* Start it by double-clicking `bridge/start-statler-listen.bat`. The window
  shows the address to enter in Threadline Studio (Machine → Network bridge),
  for example `ws://192.168.4.37:8787`.
* Scale and direction (measured by hand, about 1% accuracy; the app's
  alignment absorbs the rest): 3540 counts/inch across (count rises to the
  right), 3523 counts/inch front-to-back (count falls toward the quilter).
  Override with `-CountsPerInchX`, `-CountsPerInchY`, `-SignX`, `-SignY`.

## Run it

```bash
npm install
npm run dev            # http://localhost:5173
npm test               # unit tests (geometry, layout, planner, importers, machine)
npm run build          # static site in dist/
npm run build:single   # one self-contained HTML file in dist-single/ (copy to the machine tablet)
npm run bridge         # mock machine bridge on ws://localhost:8787
```

Works in any modern browser; USB serial needs Chrome or Edge. Your work is
autosaved in the browser, and projects can be saved and opened as files.

## What it does

**Row by row (like Creative Studio)**
- Mark the four corners of the first row with the needle (handle button,
  the "Mark corner" button or the M key), in any order, or click them on screen.
- Enter the quilt length: the rest of the quilt is laid out in rows. With
  "Equal rows" (the default) every row is the same depth, worked out so the
  rows exactly fill the length, with the same repeats across, so the pattern
  looks the same in every row. Without it, a small leftover is folded into
  the last row and a big one makes a short last row (cut off or squashed).
- After each row, advance the quilt and mark the next row's corners: the
  pattern is fitted exactly to them, even when the row is a little crooked.
- Repeats across, stagger, flip alternate rows, right-to-left on alternate rows.
- Beeps on every marked point so you can work without looking at the screen.
- It is the default for a new quilt. Before row 1 is marked, the quilt is
  previewed at a planned row depth. A quilt small enough for one pass is just
  one row.
- Pattern size: repeats across (− / + for bigger / smaller), with the repeat
  size shown, or "natural shape" to keep the pattern's proportions.
- Borders are sewn row by row with everything else: each row sews its piece
  of both side borders (top border in row 1, bottom in the last), and the
  rows' pattern is fitted inside the border. No separate rolling for borders.
  Where a wavy side border crosses the line between two rows, it is cut once,
  on that line, and the next row starts again from exactly that point, so
  the border sews as one unbroken line.
- Custom areas: mark the outline with the needle (or on screen). Other designs
  stop at its edge (optionally running along the edge instead of tying off),
  and the area can be left empty for custom work or filled with its own
  pattern.
- Basting (once, at the start of the quilt, before the first row): Start
  baste at the top of the Sew panel and guide the head by hand; the machine's
  stitch regulator sews at the basting SPI. Stop, roll, start again.

**Design**
- Edge-to-edge (pantograph) rows: repeat width and row height, nesting
  (interlocked rows), stagger, mirror or flip alternate rows, serpentine
  sewing order, sew past the edges, whole-repeats and fill-length buttons.
- Block-by-block: grid, sashing, inset from seams, keep proportions, turn
  every other block, centre or fill buttons.
- Borders: pinwheel-mitred bands with whole repeats on every side.
- Placed motifs: size, rotate, mirror, drag into place, and **knock out**
  the background so rows stop around the motif, optionally **echoing around
  it** instead of tying off.
- Freehand drawing and stitch-in-the-ditch lines.
- Custom sewing boundary (draw it, or trace it with the needle) for
  odd-shaped quilts or quilting one area.
- 23 built-in patterns, plus import of **QLI** (unlocked Statler/Galil
  pattern files), **SVG, DXF and PLT/HPGL** files. Locked (encrypted)
  patterns cannot be read. Import many at once: pick or drop many files,
  whole folders or designers' zip bundles on the Library. One pattern is
  kept per design (QLI first, then DXF, SVG, PLT), into My designs for every
  quilt, with a list of what was skipped and why.

**Pattern Studio** (third button at the top)
- Draw your own patterns: pen tool (click for corners, drag for curves),
  freehand (smoothed into editable curves), and a library of parts
  (loops, curls, hearts, leaves, petals, stars, pebbles, scallops,
  feathers, vines and more) that you drop in, reshape and connect.
- Parts are locked: tap one to select it and drag it anywhere without
  bending it. Drop one of its ends on another line's end to connect them
  (a green ring shows where). "Edit points" (or double-tap the line) unlocks
  its points: drag points and curve handles, double-tap a line to add a
  point, double-tap a point to switch curve/corner. Box select, flip,
  rotate, scale, duplicate, reverse, join.
- Slice (scissors): tap a line to cut it there, or drag across lines to cut
  them all where they cross, then move a piece aside and insert a part.
- Edge-to-edge check: shows the neighbouring repeats, checks that the design
  is one continuous line from the left edge to the right edge, and fixes it
  ("Join all lines", "Ends to edges").
- Edit a copy of any pattern, save to "My designs", or save and use it in
  the quilt straight away.
- Unlimited undo/redo, layers with sewing order, light and dark themes.

**Plan**
- Splits the quilt into **passes** that fit the throat, keeping rows whole
  and telling you exactly how far to advance the quilt each time.
- Joins clipped row pieces along the overhang, sews across tiny gaps, and
  optimizes order to cut down tie-offs and jumps.
- Live estimates: sewing time, thread, bobbins, stitches, tie-offs, with
  warnings when a pass is wider than the carriage travel.
- Printable job sheet, full-size SVG stitch plan, G-code export.

**Safety lock**
- Sew stays locked until the pattern is tied to the real quilt, with no
  override: this row's four corners must be marked with the needle (clicking
  them on screen is not enough). Only freehand work traced with the needle is
  exempt.
- Every stitch is checked to stay inside the marked corners and within the
  throat and carriage travel. If anything is missing, a message says what
  to do, with a button to do it.

**Sew (real time)**
- Big touch-friendly Sew / Pause / Stop, speed override.
- Live needle position on screen, with the sewn line drawn exactly as it
  sews; per-pass and whole-quilt progress with time left.
- Bobbin estimate: tell it when a new bobbin goes in (full, ¾, ½ or ¼) and
  it counts the thread sewn; press "Ran out" when a full bobbin empties and it
  learns how much a full bobbin really holds. Optionally pauses when the
  estimate runs out.
- Trim stops: after each tie-off the machine stops with the needle up; trim
  the thread tails, press Continue (or the handle button) and it moves to the
  next line and starts by itself. Can be turned off in Machine settings.
- **Sew from here**: click any point to restart after a thread break.
- Jog pad and arrow keys, needle up/down, go to start.
- Use the head as a stylus: capture ditch lines and boundaries point by
  point, or **teach** a freehand design by moving the head.
- Progress is remembered, so you can pick up where you left off.

## Keyboard

| Key | Action |
| --- | --- |
| Ctrl+Z / Ctrl+Shift+Z | Undo / redo |
| Ctrl+S | Save project |
| Ctrl+D | Duplicate layer |
| Delete | Delete layer (or last point while placing points) |
| V / H / P / D / B | Select, pan, draw, ditch, boundary tools |
| Enter / Esc | Finish / cancel placing points |
| F | Fit quilt to screen |
| Arrows | Nudge layer (design), jog head (sew); Shift for bigger steps |
| Space | Sew / pause (sew mode); hold to pan (design mode) |

## Code map

```
src/core/geometry.ts   transforms, clipping, simplification, alignment maths
src/core/patterns.ts   built-in pattern library
src/core/layout.ts     edge-to-edge, blocks, borders, motifs, knockouts
src/core/planner.ts    passes, ordering, estimates, machine jobs
src/core/importers.ts  QLI / SVG / DXF / HPGL
src/core/bulkimport.ts many files, folders and zip bundles at once (zip.ts)
src/core/rows.ts       row-by-row layout and mapping
src/core/shapes.ts     Bézier shapes and parts for the Pattern Studio
src/machine/           driver interface, simulator, USB G-code, network bridge
src/app.ts             application state, undo, sewing session
src/ui/                canvas renderer, panels, Pattern Studio
bridge/mock-bridge.mjs reference bridge implementation
```
