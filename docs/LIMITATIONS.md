# Known limitations

Physics approximations are listed in [PHYSICS.md](PHYSICS.md). Other current limitations:

## Simulation & performance

- A full cascade costs mostly Havok's world step. Measured on a desktop CPU (Node, see
  [benchmark-results.md](benchmark-results.md)), as simulated seconds per wall-clock second at the peak of
  a reaction: 100 traps ≈ 2.5× real time, 500 traps ≈ 0.44×, 1000 traps ≈ 0.19×. Free trap bases cost
  about 1.4–2.0× more than traps fixed to the table (3.5×, 0.63×, 0.38×), partly because recoiling bases
  spill more balls and trigger more traps. Layouts of ≥ 150–250 traps can therefore simulate **slower than
  real time** while hundreds of balls are airborne. Playback then waits for the predicted start (see
  ARCHITECTURE.md) and plays smoothly afterwards; the wait on a large layout can be minutes on a laptop.
  The countdown is an estimate: before the peak of the cascade it can be ~30 % short (Big grid: 25 s shown
  for an actual 37 s, converging as the cascade unfolds); the start decision itself is re-checked 4×/s. Finished runs are cached in the browser, so the wait happens once per configuration and physics
  build. Turn on **Traps fixed to table** (Simulate panel) for large layouts. Replays of already simulated time are
  always smooth.
- Havok groups nearby sleeping bodies into one simulation island, so waking one ball would wake all its
  neighbours. Both cradled resting balls and free balls settled on the floor are held inactive and woken
  by swept proximity (see PHYSICS.md). While hundreds of balls are actively flying and bouncing at once,
  Havok's single-threaded WASM solver remains the limiting factor.
- Physics runs on one worker thread (Havok WASM is single-threaded).
- The simulation stops recording after 180 s, or earlier once everything has settled.
- Very large layouts reduce the trap render detail automatically (> 500 and > 1500 traps).

## Rendering

- The causal network is drawn with 1-pixel lines (WebGL/WebGPU line primitives).
- The motion-blur and depth-of-field post-processes are Babylon's screen-space effects, not
  physically based.
- Image-based lighting comes from procedurally generated environments, not photographic HDRIs.
- Only WebGL2 was exercised by the automated browser checks (headless Chromium with SwiftShader);
  WebGPU is used automatically when available but was not part of those checks.

## Phones and tablets

- iOS/iPadOS Safari limits the GPU memory a page may use. On phones and tablets the laboratory starts
  in **Performance** quality (no multisampling, no ambient occlusion, reduced resolution) and loading a
  preset does not raise it. After a GPU allocation failure it reloads once in that mode on any
  device; a second failure shows a message. `?quality=high` (or any level) in the URL overrides this.
- Below 900 px wide (or on a phone held sideways) the panels open as a sheet next to the scene. The layout
  and the gestures are checked with an emulated touch screen in Chromium, not on every device.
- The performance monitor and the keyboard shortcuts are not available in that layout.

## Editor

- Painting tools work on a horizontal plane; layouts are flat (single table height).
- Undo history keeps the last 120 edits per session (not saved in the project).
- Image masks are downsampled to 96 px on their longest side.

## Bundle size

- Both the main app and the physics worker use deep `@babylonjs/core` imports (tree-shaken, with WebGPU
  loaded on demand). The main bundle is ≈ 2.0 MB minified (≈ 510 kB gzipped), the physics worker is
  ≈ 1.2 MB minified, and the Havok WASM binary is ≈ 2.1 MB (≈ 670 kB gzipped).

## Replay & export

- Reverse playback and scrubbing are exact for positions and colors; **audio only plays forward**.
- The sound track of exported videos is AAC in MP4 and Opus in WebM; MP4 falls back to Opus in browsers
  without an AAC encoder (Chrome on Linux).
- Video encoding depends on the browser's WebCodecs support (H.265 is often unavailable); the PNG ZIP
  fallback always works but is large, and the ZIP writer does not use ZIP64 (≤ 4 GB, ≤ 65 535 frames).
- Export resizes the drawing buffer temporarily: the viewport is frozen during an export.

## Analysis

- Parameter sweeps vary one parameter at a time (no 2D sweeps yet).
- Generation/R statistics describe the recorded lineage rules (see PHYSICS.md); with many balls
  colliding, "who caused what" is a modeling choice, not a measurable truth.
- Cross-browser determinism is not guaranteed (floating point differences between WASM engines/CPUs).
