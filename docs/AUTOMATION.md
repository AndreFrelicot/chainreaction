# Automation API — `window.chainReaction`

Available once the application has loaded. All methods can be called from the browser console or from
a browser automation tool. Units are SI; the table top is y = 0; x/z are horizontal.

```js
const cr = window.chainReaction;

cr.listPresets();                       // [{ id, title, description }]
await cr.loadPreset("classic");         // load (add `true` to start playing)
await cr.generate({ kind: "hex", rows: 12, cols: 12 });   // returns the trap count
await cr.setPhysics({ gravity: 3.71 }); // rebuilds the simulation
cr.launch({ pos: [0.03, 0.3, 0] });     // drop a ball now (vel, spin, color, launcher optional)
cr.schedule({ t: 1, pos: [0, 0.3, 0.2], vel: [0, 0, 0], spin: [0, 0, 0], color: 0xff0000, launcher: 1 });

const stats = await cr.runUntil(10);    // simulate headless (in the worker) until t = 10 s or settled
cr.getStats(2.5);                       // statistics at t = 2.5 s
cr.getGenerations();                    // { counts, R, regime, meanR }
cr.exportCSV(0.02);                     // time series as CSV text
cr.exportJSON();                        // summary + every activation with its cause

cr.play(); cr.pause(); cr.seek(1.2); cr.setSpeed(0.1);
await cr.reset(); await cr.restart();
cr.setMode("direct");                   // build | simulate | analyze | direct | export
cr.setCamera("director");               // see CAMERA_MODES in src/camera/CameraSystem.ts
cr.setViz({ colorMode: "generation", trails: true });

const png = await cr.screenshot({ resolution: 1080, aspect: "16:9", supersample: 2, transparent: false });
const video = await cr.exportVideo({ format: "mp4-avc", resolution: 1080, fps: 60, speed: 0.25 },
  (frame, frames) => console.log(frame, frames));
const rec = cr.saveRecording();         // Blob (.crrec)

const project = cr.getProject();        // plain object, JSON-serializable
await cr.loadProject(project);
const off = cr.on("chunk", () => {});   // events: chunk, rebuild, launch, mode, project, layout
off();
```

## Reference

| Method | Returns | Notes |
|---|---|---|
| `listPresets()` | array | |
| `loadPreset(id, play?)` | Promise | |
| `getProject()` / `loadProject(json, play?)` | object / Promise | JSON is migrated to the current version |
| `getLayout()` / `setLayout(layout)` | object / Promise | `setLayout` rebuilds |
| `generate(params)` | Promise<number> | partial `GeneratorParams` (`src/editor/LayoutGenerator.ts`) |
| `getPhysics()` / `setPhysics(patch)` | object / Promise | `setPhysics` rebuilds |
| `setViz(patch)` | void | `VizSettings` (`src/viz/VizSettings.ts`) |
| `launch(l)` | void | at the current head; branches if the playhead is in the past |
| `schedule(l)` | void | added to the project timeline, used on reset |
| `play() pause() seek(t) setSpeed(s)` | void | |
| `reset()` / `restart()` | Promise | restart keeps interactive launches |
| `runUntil(t, timeoutMs?)` / `runToEnd(maxTime?)` | Promise<Stats> | |
| `getStats(t?)` / `getGenerations()` | object | |
| `exportCSV(dt?)` / `exportJSON()` | string / object | |
| `saveRecording()` | Blob | binary replay file |
| `screenshot(opts?)` / `exportVideo(opts?, onProgress?)` | Promise<Blob> | `ExportSettings` (`src/export/ExportManager.ts`) |
| `setMode(m)` / `setCamera(mode)` | void | |
| `on(evt, fn)` | unsubscribe function | |

## Headless smoke test

`scripts/shot.mjs` drives a headless Chromium (playwright-core, using a locally installed Playwright
Chromium) against the dev server, runs an optional script in the page and saves a screenshot:

```bash
npm run dev &
node scripts/shot.mjs "http://localhost:5173/?engine=webgl" out.png my-script.js
```
