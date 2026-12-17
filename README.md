# Chain Reaction — interactive physics laboratory

[![Chain Reaction: hundreds of mousetraps launching table tennis balls](public/cover.jpg)](https://chainreaction.andrefrelicot.dev)

**[▶ Open the laboratory](https://chainreaction.andrefrelicot.dev)** — runs in the browser, on desktop and on phones.

A browser laboratory for the classic **mousetrap and table-tennis-ball chain reaction**: build a layout of
spring-loaded traps each holding two 40 mm / 2.7 g balls, drop or throw a ball, and watch the reaction
propagate. Then replay it, slow it down to 0.005×, analyze it like a scientist, direct it like a film and
export it as video.

Built with **Babylon.js 9** (WebGPU with WebGL2 fallback), **Havok Physics** (WASM), TypeScript (strict) and Vite.

## Quick start

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # type-check + production bundle in dist/
npm run preview    # serve the production build
npm test           # headless physics/replay/generator tests (Node + Havok)
npm run bench      # performance benchmarks → docs/benchmark-results.md
```

Append `?engine=webgl` to the URL to force WebGL2 instead of WebGPU.

## Getting started in the app

The SIMULATE screen opens with only the essentials on the left:

- **Start reaction** (or Enter) runs the experiment from its initial configuration: the preset's launch, or a
  ball dropped on the trigger of the central trap. **Replay** re-runs it with identical conditions
  (including balls you added), **Reset** goes back to the start.
- **Click in the scene** to add balls: Drop, Throw (slingshot), Rain (several balls) or Look (camera only).
- **Presets**: one click loads and starts any of the 20 ready-made experiments (also in the top bar).
- **Your presets**: **Save current** (or Ctrl+S) keeps the experiment in this browser and adds it to the preset list;
  the same dialog downloads it as a project file, to back it up or open it on another device.
- **Start from scratch** in BUILD empties the table and resets the experiment to its defaults.

- **Smart playback**: the whole reaction is precomputed in the background. When the physics is slower than
  real time (large layouts), playback waits with a countdown ("Smooth 1× playback starts in ≈ 24 s") and
  starts at the predicted moment from which it can run to the end without catching up with the physics.
  Finished runs are cached in the browser (memory + IndexedDB), so Replay, Reset, reloading a preset or the
  page replays them instantly. Settings → Physics quality shows the cache size and can clear it.

Every setting (physics, rendering, visualization, audio) lives in the **Settings** panel on the right, hidden
by default and with its sections collapsed; the launcher's own options are collapsed below the presets.
Rarely used playback controls (single physics step, in/out markers) are behind the **⋯** button of the
transport bar. Sections remember whether you opened them.

On phones and small tablets the panels open as a sheet next to the scene. Tap to release a ball, drag to orbit,
pinch to zoom, drag with two fingers to pan; in BUILD, one finger draws and two fingers move the camera.

## What it does

| Mode | Purpose |
|---|---|
| **BUILD** | Layout editor: 17 generators (grid, hexagon, rings, spiral, Fibonacci, spokes, checkerboard, random, Poisson disk, clusters, corridors, maze, islands, wave, density gradient, text, image/SVG mask), tools (select/move, pencil, brush, eraser, line, rectangle, circle, attribute painting), rotate/mirror/duplicate, grid & angle snapping, live overlap detection (red), undo/redo, layout save/load (versioned JSON). |
| **SIMULATE** | Drop (click) or throw (slingshot drag with predicted trajectory) balls, multi-ball patterns, scheduled releases; physics parameters with realistic-range indication and presets; environments, quality and post-processing; visualization modes. |
| **ANALYZE** | Live statistics, activations per generation, reproduction factor R per generation (sub/critical/supercritical), time series, activation map, CSV/JSON export, recording save/load, headless parameter sweeps. |
| **DIRECT** | 16 camera types, an automatic director (shot list from the recorded events, cuts, slow-motion speed ramps, 4 styles), manual camera keyframes. |
| **EXPORT** | Offline frame-by-frame rendering to MP4 (H.264/H.265) or WebM (VP9/AV1) through WebCodecs, or a PNG sequence ZIP; 6 aspect ratios, 720p–4K, 24–120 fps, time scale; supersampled and transparent PNG stills. |

The preset gallery (**Presets** in the top bar, or the list in SIMULATE) loads 20 ready-made experiments.

## How the simulation works (in one paragraph)

Physics runs in a **Web Worker** with Havok at a fixed 240 Hz step (adaptive 960 Hz sub-steps while trap
bars swing). Every trap is a state machine (READY → ACTIVATED → MOVING → SETTLED); a trap activates only
when a ball's measured normal impact speed on its trigger plate exceeds the threshold, and its spring-driven
bar then *physically* throws the balls resting in its cups. The trap itself is a free 30 g body: the
spring's reaction makes it recoil and hop, and balls or other traps can push it (or pin all traps with
**Traps fixed to table**). Nothing is scripted: each activation records the
ball that caused it, that ball's lineage (generation and source trap) and the time. The worker streams a
compact recording (int16-quantized delta frames + event log); **the 3D view always renders from that
recording**, so live view, replay, scrubbing, reverse, slow motion and export are the same code path and
playback speed never alters the physics. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and
[docs/PHYSICS.md](docs/PHYSICS.md).

## Keyboard shortcuts

| Key | Action |
|---|---|
| Space / Shift+Space | Play-pause / play in reverse |
| ← / → | Previous / next recorded frame |
| . | Single physics step |
| [ / ] | Slower / faster (0.005× … 4×) |
| Home / End | Start / live head |
| I / O / L | In marker / out marker / loop |
| R / Shift+R | Reset / restart with identical initial conditions (outside BUILD) |
| 1 … 5 | BUILD, SIMULATE, ANALYZE, DIRECT, EXPORT |
| C | Cycle camera type |
| P | Quick screenshot |
| M | Sound on/off (in BUILD: mirror selection) |
| F | Distraction-free fullscreen |
| Tab / Shift+Tab | Toggle left / right panel |
| Ctrl+S / Ctrl+O | Save (to your presets or to a file) / open a project file |
| Ctrl+Z / Ctrl+Shift+Z | Undo / redo (BUILD) |
| V P B E L G O A | BUILD tools: select, pencil, brush, eraser, line, rectangle, circle, attributes |
| R / Shift+R / Alt+R | BUILD: rotate selection ±15° / as a group |
| Ctrl+A / Ctrl+D / Delete | BUILD: select all / duplicate / delete |
| ? | Help |

In BUILD the left mouse button belongs to the tools: orbit with the middle button, pan with the right one.

## Automation

`window.chainReaction` exposes the laboratory to scripts (load presets, generate layouts, set physics,
launch balls, run headless until a time, read statistics, export CSV/JSON, screenshots and videos).
See [docs/AUTOMATION.md](docs/AUTOMATION.md).

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — modules, data flow, worker protocol, recording format
- [docs/PHYSICS.md](docs/PHYSICS.md) — model, parameters, approximations
- [docs/LIMITATIONS.md](docs/LIMITATIONS.md) — known limitations
- [docs/AUTOMATION.md](docs/AUTOMATION.md) — scripting API
- [docs/benchmark-results.md](docs/benchmark-results.md) — measured performance

## Project layout

```
src/
  core/        types, settings & presets, trap dimensions, seeded RNG
  sim/         Simulation (Havok), SimDriver (recording), worker + client
  replay/      Recording (delta frames, events, serialization), Playback (transport)
  render/      SceneManager (engine, lights, IBL, post), WorldView (instanced traps/balls),
               TrapModel (procedural mousetrap), EnclosureView, Environments, textures
  editor/      LayoutGenerator (17 generators, overlap tests), LayoutEditor (tools, undo), masks
  viz/         VisualizationManager (color modes), OverlayRenderer (trails, ghosts, causal network)
  analytics/   AnalyticsEngine (stats, generations, R), ExperimentRunner (sweeps in workers)
  camera/      CameraSystem (16 cameras, auto director, keyframes)
  audio/       AudioEngine (procedural Web Audio)
  export/      ExportManager (WebCodecs via mediabunny, PNG ZIP), zip writer
  app/         Application (orchestration), Project (versioned JSON), presets, automation API
  ui/          HTML/CSS interface: panels per mode, transport/timeline, HUD, charts
tests/         Vitest suites running the real Havok simulation headless
scripts/       shot.mjs — headless browser smoke test / screenshot helper
```

## License

[MIT](LICENSE)

---

Created by [André Frélicot](https://andrefrelicot.dev), December 2026.
