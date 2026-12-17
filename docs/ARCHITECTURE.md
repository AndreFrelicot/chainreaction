# Architecture

## Principles

1. **Physics never depends on rendering.** The simulation runs in a Web Worker at a fixed step and knows
   nothing about cameras, colors or playback speed.
2. **Everything visible is derived from a recording.** The worker streams a recording; the main thread
   renders the recording at the playhead. Live view, replay, scrubbing, reverse, slow motion, the auto
   director, audio and export all read the same data, so they are always consistent.
3. **Causality is data.** Every collision, activation, release and lineage transfer is an event in the log.
   Visualizations (generations, infection, territory…) and analytics are pure functions of that log.

## Data flow

```
 UI (panels, transport, editor)                     Web Worker (sim.worker.ts)
        │  build / runTo / launch / step / pause  ┌───────────────────────────────┐
        ├────────────────────────────────────────▶│ SimDriver                      │
        │                                         │  └ Simulation (Havok, 240 Hz)  │
        │  built(header, chunk) / chunk(perf)     │  └ RecordingWriter (deltas)    │
        │◀────────────────────────────────────────┤                               │
        ▼                                         └───────────────────────────────┘
   Recording (frames + events) ──▶ Playback (t, speed, loop, in/out)
        │
        ├─▶ WorldView.applyFrame (instanced traps, bars, balls)
        ├─▶ VisualizationManager (colors from events, snapshots for scrubbing)
        ├─▶ OverlayRenderer (trails, ghosts, causal network)
        ├─▶ AnalyticsEngine (stats, generations, R, series)
        ├─▶ CameraSystem (cameras & director from events)
        ├─▶ AudioEngine (sounds when the playhead crosses events)
        └─▶ ExportManager (offline frame-by-frame rendering)
```

**Precompute (default).** The worker simulates the whole reaction in the background, independently of the
playhead, until it settles. Playback never crawls at the physics speed: when it starts (or catches up with
the computed head) it waits, and resumes at the moment from which it can play to the end at the chosen
speed (including the director's speed ramps) without catching up again, or when the run is complete.
That moment is predicted by `replay/StartPlanner`, fed from the worker's chunks (its own clock, so the
render frame rate does not matter): the physics cost (wall s per simulated s) is modelled as
`g·(C0·traps + C1·fired + K·moving balls + M·activation rate)`, with shape constants calibrated on
measured cascades (`tests/profile.test.ts` → `tests/fixtures/cost-profiles.json`) and the scale `g`
(machine × layout) fitted online; the rest of the cascade is forecast from the remaining traps and the
activation rate (2.2 balls set moving per activation, 2.5 s settling), and the "playhead vs physics"
race is integrated to find its worst point. No estimate is shown until ~3 % of the traps have fired.
The card shows the countdown with a progress bar; after a stall (forecast too optimistic) the forecast
cost gets a 1.3× margin and at least ~1–2 s must be buffered. Replaying the measured profiles
(`tests/startplanner.test.ts`, incl. a 2.5× slower machine) gives ≤ 2 stalls and an end within 3 s of an
oracle that knew the future. "Play now" plays at the physics speed instead. With precompute off, the
worker only stays ahead of the playhead (`lookahead = 0.06 s + 0.25 × speed`).

**Cache** (`replay/RecordingCache`). A completed run is stored under a key hashing everything the
deterministic simulation depends on: layout, physics settings, initial launches, record rate, recording
format, and a build hash of the physics sources and the Havok package (`__SIM_BUILD__`, computed in
`vite.config.ts`). Rebuilding the same configuration (Replay, Reset, reloading a preset, reloading the page)
adopts the cached recording instead of simulating: a few runs stay in memory, more in IndexedDB (LRU,
≤ 600 MB / 40 runs). A run into which balls were launched while it was being computed is not cached (its
launches are applied at the worker's head time, so they do not identify it exactly); Replay rebuilds it
with those launches as initial conditions, and that run is cached.

Launching a ball while the playhead is in the past, or into a cached run, *branches*: the simulation is
rebuilt deterministically with the launches before the playhead plus the new one.

## Modules

| Module | Responsibility |
|---|---|
| `core/` | Types (`LayoutDef`, `PhysicsSettings`, `LaunchDef`, events, trap states), trap dimensions, defaults, physics presets, realistic ranges, seeded RNG |
| `sim/Simulation` | Havok world in its own virtual Babylon scene (never rendered). One thin-instanced body per family: balls (dynamic), bases & triggers (kinematic while moving, static at rest), bars (static ↔ animated), trap-base coupling (bar reaction, riders, ball impacts, lineage). Direct Havok stepping and collision reading, trap state machines, spring actuator, local 960 Hz launch substepping, settled-trap collider simplification, air drag and Magnus, lineage |
| `sim/SimDriver` | Steps the simulation, captures frames at the record rate with per-frame stats, flushes chunks |
| `sim/sim.worker`, `sim/SimClient` | Worker loop (12 ms slices) and its main-thread proxy (promises, chunk streaming, transferables) |
| `sim/TrapBodies` | Rigid-body solver for the trap bases (sequential impulses, corner contacts against table/walls/other bases); Havok sees the bases as kinematic or static proxies |
| `replay/Recording` | Delta-compressed frames: int16 positions (quantum sized to the enclosure: ~0.07 mm on a 1.7 m table, 0.15 mm on 6.7 m), int16 quaternions, only changed balls/traps (ball poses; trap base pose, bar angle and state) per frame, key frames every 0.5 s; interpolation (lerp/slerp); binary save/load |
| `replay/RecordingCache` | Completed runs by configuration key: memory LRU + IndexedDB, invalidated by the physics build hash |
| `replay/Playback` | Transport state: time, speed 0.005×–4×, reverse, loop, in/out, speed curves (director ramps) |
| `render/` | Engine (WebGPU → WebGL2), lights, shadows, procedural IBL, post-processing, environments, procedural trap model, instanced world, acrylic enclosure |
| `editor/` | 17 layout generators, oriented-rectangle overlap tests with a spatial hash, interactive editor with undo/redo |
| `viz/` | Color modes (generations, collision rules, infection, territory, thermal, rainbow, selective), overlays |
| `analytics/` | Statistics at any time, generations and R, time series, CSV/JSON; parameter sweeps in a pool of workers |
| `camera/` | 16 camera types, automatic shot list and speed ramps, keyframes (Catmull-Rom) |
| `audio/` | Procedurally synthesized sound buffers, event-driven voices with budget, panning and compressor |
| `export/` | Offline rendering to WebCodecs (mediabunny MP4/WebM muxing) or PNG ZIP; screenshots |
| `app/` | `Application` (wiring, frame loop, modes), versioned `Project`, presets, `window.chainReaction` |
| `ui/` | Plain DOM + CSS. One panel module per mode, lazily imported |

## Worker protocol (`sim/protocol.ts`)

Main → worker: `build {layout, settings, launches, sampleHz}`, `runTo {t}`, `launch {launch}`,
`step {steps}`, `pause`. Every message carries the build `id`; stale messages are ignored.

Worker → main: `ready`, `built {header, chunk}`, `chunk {chunk, simTime, done, perf}`, `error`.
Chunk arrays are sent as transferables (zero copy).

## Recording format

Version 2 (adds the trap base pose: position and quaternion, since bases move). Version 1 files still load:
their trap poses are taken from the layout. Header (JSON): layout, physics, launches, ball/trap counts, ball radius, sample rate, key-frame interval,
initial colors. Per frame: time, ranges into the changed-ball and changed-trap arrays, 6 stats
(airborne, sleeping, mean speed, max speed, kinetic energy, active). Events: SoA arrays
(type, t, a, b, c, x, y, z, v, g). The binary file (`.crrec`) is `magic, header length, header, padding,
then each array prefixed by its length and 4-byte aligned`.

| Event | a | b | c | v | g |
|---|---|---|---|---|---|
| LAUNCH | ball | launcher | color | speed | 0 |
| BALL_BALL | ball | other ball | – | normal speed | gen |
| BALL_TRAP | ball | trap | part (0 base, 1 trigger, 2 bar) | normal speed | gen |
| BALL_FLOOR / BALL_WALL | ball | – / wall | – | normal speed | gen |
| ACTIVATION | trap | cause ball | source trap | impact speed | trap gen |
| TRAP_FIRE / TRAP_SETTLED | trap | cause ball / – | source / – | – | gen |
| BALL_RELEASE | ball | trap | – | – | gen |
| BALL_DISTURB | ball | hitter ball (−1 = bar) | source trap | speed | new gen |

## Projects

`Project` (JSON, `version` field, migrated on load) contains the layout, generator parameters, physics,
scheduled launches, environment, quality, post-processing, visualization, record rate, camera keyframes
and director style. Layout files are the `layout` part alone and are also accepted as projects.
