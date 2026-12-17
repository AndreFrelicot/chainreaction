import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { AnalyticsEngine } from "../analytics/AnalyticsEngine";
import { fitEnclosure } from "../editor/LayoutGenerator";
import type { LaunchDef, LayoutDef } from "../core/types";
import { EnclosureView } from "../render/EnclosureView";
import { QUALITY, SceneManager } from "../render/SceneManager";
import { WorldView } from "../render/WorldView";
import { FrameState, type Recording } from "../replay/Recording";
import { Playback } from "../replay/Playback";
import { RecordingCache, recordingKey } from "../replay/RecordingCache";
import { StartPlanner } from "../replay/StartPlanner";
import { EventType } from "../core/types";
import { SimClient } from "../sim/SimClient";
import { TouchTracker } from "../tools/touch";
import { toast } from "../ui/controls";
import { VisualizationManager } from "../viz/VisualizationManager";
import { defaultProject, type Project } from "./Project";
import { UserPresets } from "./userPresets";

export type Mode = "build" | "simulate" | "analyze" | "direct" | "export";

type Listener = () => void;

/** Width and depth of the empty table shown when a layout is drawn from scratch (m). */
const BLANK_TABLE: [number, number] = [2.4, 1.8];

/**
 * Application root. Owns the project, the simulation client, the recording, the playback clock
 * and the render loop. UI panels and tools plug in through `on*` hooks and public methods.
 */
export class Application {
  readonly sm = new SceneManager();
  world!: WorldView;
  enclosure!: EnclosureView;
  sim!: SimClient;
  readonly playback = new Playback();
  viz!: VisualizationManager;
  readonly analytics = new AnalyticsEngine();
  project: Project = defaultProject();
  mode: Mode = "simulate";
  recording: Recording | null = null;
  /** Layout changed since the simulation was built. */
  layoutDirty = true;
  /** Rendered (interpolated) state. */
  frame: FrameState = new FrameState(0, 0);
  private prevFrame: FrameState = new FrameState(0, 0);
  private prevFrameT = 0;
  canvas!: HTMLCanvasElement;
  /**
   * Precompute: the worker simulates to the end of the reaction in the background instead of just
   * ahead of the playhead, and playback waits (buffers) rather than crawling at the physics speed.
   */
  simulateAhead = true;
  /** Playback is paused until enough physics is precomputed to play smoothly. */
  buffering = false;
  /** Predicts when buffered playback can start without catching up with the physics. */
  readonly planner = new StartPlanner(0);
  /**
   * While buffering: predicted wall time (performance.now() ms) at which playback starts, smoothed
   * for display; null while the cascade has not started (no meaningful estimate yet).
   */
  startAt: number | null = null;
  /** Wall time (ms) the current wait started. */
  bufferSince = 0;
  /** Playhead caught up with the physics after playback had started (re-buffers use a margin). */
  private stalls = 0;
  /** Playback was started by the planner (or the user chose to crawl): it is not held back. */
  private committed = false;
  private lastEstimate = 0;
  private rawStartAt = Infinity;
  private estimateSpeed = 0;
  private firedSeen: { rec: Recording | null; n: number; fired: number } = { rec: null, n: 0, fired: 0 };
  /** The user chose to play at the physics speed instead of waiting (until the next rebuild). */
  allowCrawl = false;
  /** Completed simulations, reused instead of recomputed. */
  readonly cache = new RecordingCache();
  /** Cache key of the simulation being computed, until it completes and is stored. */
  private cacheKey: string | null = null;
  /** The recording `cacheKey` belongs to (only that one may be stored under it). */
  private cacheRec: Recording | null = null;
  /** Incremented by every rebuild: an older rebuild still awaiting must not attach its result. */
  private rebuildToken = 0;
  /** Number of recordings built (used to label restarts). */
  buildCount = 0;
  private lastWall = performance.now();
  fps = 0;
  frameMs = 0;
  drawCalls = 0;
  private listeners: Record<string, Set<Listener>> = {};
  /** Per-frame hooks (tools, overlays, director, audio…). Called with wall dt. */
  /** The displayed recording came from a file: no live simulation behind it. */
  replayOnly = false;
  /** Set by offline exports: the interactive loop must not render while frames are captured. */
  renderPaused = false;
  readonly frameHooks = new Set<(dt: number) => void>();
  /** Update the trails, ghosts and network at the playhead (offline exports do not run the frame hooks). */
  drawOverlays: () => void = () => {};
  /** Hooks run before rendering to position the camera (director). */
  readonly cameraHooks = new Set<(t: number, dt: number) => void>();
  previewMode = false;
  /** A layout is being drawn from scratch: keep a roomy table until it is simulated. */
  private blankTable = false;
  /** Experiments the user saved in this browser; emits "presets" when the list changes. */
  readonly userPresets = new UserPresets(() => this.emit("presets"));
  touch!: TouchTracker;

  async init(): Promise<void> {
    this.canvas = document.getElementById("canvas") as HTMLCanvasElement;
    this.touch = new TouchTracker(this.canvas);
    await this.sm.init(this.canvas);
    this.project.quality = this.sm.quality;
    this.world = new WorldView(this.sm);
    this.enclosure = new EnclosureView(this.sm);
    this.viz = new VisualizationManager(this.project.viz);
    this.sim = new SimClient();
    this.sim.onChunk = (rec) => {
      // feed the start planner from the worker's own clock (independent of the render frame rate)
      if (rec === this.recording && this.simulateAhead && !rec.complete)
        this.planner.add(this.sim.simTime, this.sim.perf.wallMs / 1000, this.firedCount(rec), this.sim.perf.activeBalls);
      this.emit("chunk");
    };
    this.sim.onError = (m) => toast("Simulation error: " + m.split("\n")[0], true, 6000);
    await this.sim.ready();
    this.sm.engine.runRenderLoop(() => this.frameTick());
  }

  on(evt: string, fn: Listener): () => void {
    (this.listeners[evt] ??= new Set()).add(fn);
    return () => this.listeners[evt]!.delete(fn);
  }

  emit(evt: string): void {
    this.listeners[evt]?.forEach((f) => f());
  }

  // ---------------------------------------------------------------- project / layout

  /** Replace the project (preset load, file load…) and rebuild everything. */
  async loadProject(p: Project, autoLaunch = false): Promise<void> {
    this.project = p;
    this.blankTable = false;
    this.viz.settings = p.viz;
    this.sm.post = p.post;
    // On phones/tablets a project or preset must not raise the quality beyond what the GPU can hold;
    // the user can still pick a higher level in the panel.
    if (this.sm.safeMode) p.quality = this.sm.quality;
    if (this.sm.quality !== p.quality) this.sm.applyQuality(p.quality);
    await this.sm.setEnvironment(p.environment);
    this.applyVizLooks();
    this.layoutDirty = true;
    await this.rebuild(p.schedule);
    if (autoLaunch) this.playback.playing = true;
    if (p.camera) {
      const c = this.sm.orbit;
      c.alpha = p.camera.alpha;
      c.beta = p.camera.beta;
      c.radius = p.camera.radius;
      c.target = new Vector3(...p.camera.target);
    } else this.frameCamera();
    this.emit("project");
  }

  /** Start over: no traps, no releases, default physics and look. Only the rendering quality is kept. */
  async newExperiment(): Promise<void> {
    const p = defaultProject();
    p.quality = this.sm.quality;
    p.layout = { ...p.layout, name: "Untitled", traps: [] };
    await this.loadProject(p);
    this.showBlankTable();
  }

  /** Show an empty table large enough to draw on. */
  showBlankTable(): void {
    this.blankTable = true;
    this.layoutChanged();
    this.frameCamera();
  }

  /** Layout edited (editor): refresh the visual preview without rebuilding physics. */
  layoutChanged(): void {
    this.layoutDirty = true;
    const layout = this.project.layout;
    fitEnclosure(layout, undefined, this.blankTable ? BLANK_TABLE : undefined);
    const q = QUALITY[this.sm.quality];
    const nBalls = layout.traps.reduce((s, t) => s + Math.max(0, Math.min(2, t.balls)), 0);
    this.world.build(
      layout,
      nBalls,
      this.project.physics.ballRadius,
      this.trapDetail(layout.traps.length, q.trapDetail),
      q.ballSegments,
    );
    this.enclosure.build(layout.enclosure);
    this.sm.setStage(Math.max(layout.enclosure.width, layout.enclosure.depth));
    const st = WorldView.previewState(layout, this.project.physics.ballRadius, nBalls);
    this.world.applyFrame(st);
    const cols = this.world.ballColors;
    let b = 0;
    for (const t of layout.traps)
      for (let k = 0; k < Math.max(0, Math.min(2, t.balls)); k++, b++) {
        const c = t.colors[k] ?? 0xf4f1ea;
        cols[b * 4] = srgb(((c >> 16) & 255) / 255);
        cols[b * 4 + 1] = srgb(((c >> 8) & 255) / 255);
        cols[b * 4 + 2] = srgb((c & 255) / 255);
        cols[b * 4 + 3] = 1;
      }
    this.world.updateBallColors();
    this.sm.invalidateShadows();
    this.previewMode = true;
    this.emit("layout");
  }

  trapDetail(n: number, preferred: number): number {
    if (n > 1500) return 0;
    if (n > 500) return Math.min(preferred, 1);
    return preferred;
  }

  /** Build a fresh simulation from the project (layout + physics + scheduled launches). */
  async rebuild(launches: LaunchDef[] = this.project.schedule): Promise<Recording> {
    const p = this.project;
    fitEnclosure(p.layout);
    this.playback.playing = false;
    this.playback.t = 0;
    this.playback.inPoint = 0;
    this.playback.outPoint = Number.POSITIVE_INFINITY;
    this.buffering = false;
    this.allowCrawl = false;
    const key = recordingKey(p.layout, p.physics, launches, p.recordHz);
    const token = ++this.rebuildToken;
    // until the new recording exists the frame loop still sees the previous one: no key is bound
    this.cacheKey = null;
    this.cacheRec = null;
    const cached = launches.length ? await this.cache.get(key) : null;
    if (token !== this.rebuildToken) return this.recording!; // superseded by a newer rebuild
    let rec: Recording;
    if (cached) {
      this.sim.adopt(cached, p.layout, p.physics, launches, p.recordHz);
      rec = cached;
    } else {
      rec = await this.sim.build(p.layout, p.physics, launches, p.recordHz);
      if (token !== this.rebuildToken) return this.recording!;
      if (launches.length) {
        this.cacheKey = key;
        this.cacheRec = rec;
      }
    }
    this.replayOnly = false;
    this.attachRecording(rec);
    this.layoutDirty = false;
    this.buildCount++;
    this.emit("rebuild");
    return rec;
  }

  attachRecording(rec: Recording): void {
    this.recording = rec;
    const h = rec.header;
    const q = QUALITY[this.sm.quality];
    this.world.build(h.layout, h.nBalls, h.ballRadius, this.trapDetail(h.nTraps, q.trapDetail), q.ballSegments);
    this.enclosure.build(h.layout.enclosure);
    this.sm.setStage(Math.max(h.layout.enclosure.width, h.layout.enclosure.depth));
    this.frame = new FrameState(h.nBalls, h.nTraps);
    this.prevFrame = new FrameState(h.nBalls, h.nTraps);
    this.viz.attach(rec);
    this.analytics.attach(rec);
    this.planner.reset(h.nTraps);
    this.stalls = 0;
    this.committed = false;
    this.startAt = null;
    this.previewMode = false;
    this.sm.invalidateShadows();
    this.renderAt(this.playback.t, true);
  }

  /**
   * Show a recording loaded from a file. It is replay-only: the physics is not re-run unless the
   * user resets (which rebuilds a live simulation from the recording's layout and physics).
   */
  loadRecording(rec: Recording): void {
    this.project.layout = structuredClone(rec.header.layout);
    this.project.physics = { ...rec.header.settings };
    this.playback.playing = false;
    this.playback.t = 0;
    this.playback.inPoint = 0;
    this.playback.outPoint = Number.POSITIVE_INFINITY;
    this.replayOnly = true;
    this.layoutDirty = false;
    this.attachRecording(rec);
    this.emit("project");
  }

  /** Reset: rebuild with only the scheduled launches (fresh initial conditions). */
  async reset(): Promise<void> {
    await this.rebuild(this.project.schedule);
    toast("Reset — initial configuration restored");
  }

  /** Restart with identical initial conditions, including every interactive launch. */
  async restart(): Promise<void> {
    const all = dedupeLaunches(this.sim.launches.map((l) => ({ ...l })));
    await this.rebuild(all);
    this.playback.playing = true;
    toast("Restarted with identical initial conditions");
  }

  /** Release a ball now (at the current simulation head). */
  launch(l: Omit<LaunchDef, "t"> & { t?: number }): void {
    if (!this.recording) return;
    if (this.replayOnly) {
      toast("This recording was loaded from a file (replay only). Press Reset (R) to simulate its layout live.", true);
      return;
    }
    const head = this.sim.simTime;
    const t = l.t ?? Math.max(this.playback.t, head);
    // A cached recording has no live simulation behind it: a new ball always re-simulates from t = 0.
    if ((this.playback.t < head - 0.02 || this.sim.cached) && l.t === undefined) {
      // Branch: re-simulate deterministically up to the playhead, then add the launch.
      const keep = this.sim.launches.filter((x) => x.t <= this.playback.t + 1e-6);
      const at = this.playback.t;
      void this.rebuild([...keep, { ...l, t: at } as LaunchDef]).then(() => {
        this.playback.t = 0;
        this.seekWhenAvailable(at);
      });
      toast("Branching: re-simulating from t=0 with the new launch");
      return;
    }
    this.sim.launch({ ...l, t } as LaunchDef);
    this.playback.playing = true;
    this.emit("launch");
  }

  private seekWhenAvailable(t: number): void {
    this.sim.runTo(t + 0.05);
    const check = () => {
      if (this.recording && this.recording.duration >= t - 1e-6) {
        this.playback.t = t;
        this.playback.playing = true;
      } else setTimeout(check, 30);
    };
    check();
  }

  setLayout(layout: LayoutDef): void {
    this.project.layout = layout;
    this.layoutChanged();
  }

  applyVizLooks(): void {
    const v = this.project.viz;
    this.world.setBallLook(v.ballLook);
    this.world.setTrapLook(v.trapLook);
    this.enclosure.xray = v.enclosureXray;
    if (this.recording) this.enclosure.applyVisibility(this.recording.header.layout.enclosure);
  }

  // ---------------------------------------------------------------- frame loop

  private frameTick(): void {
    if (this.renderPaused) return;
    const now = performance.now();
    const dt = Math.min(0.1, (now - this.lastWall) / 1000);
    this.lastWall = now;
    this.fps = this.fps * 0.92 + (dt > 0 ? 1 / dt : 0) * 0.08;
    const rec = this.recording;
    let sceneMoved = false;
    if (rec && !this.previewMode) {
      const complete = rec.complete || this.replayOnly || this.sim.done;
      this.playback.update(dt, rec.duration, complete);
      // keep the worker ahead of the playhead (or running to the end when precomputing)
      const ahead = this.simulateAhead ? 1e9 : this.playback.t + this.playback.lookahead();
      if (!this.replayOnly && (this.playback.playing || this.simulateAhead || this.buffering)) {
        this.sim.runTo(this.simulateAhead ? ahead : Math.min(ahead, this.playback.outPoint + 0.1));
      }
      this.updateBuffering(rec, complete, now);
      if (
        this.cacheKey &&
        rec === this.cacheRec &&
        rec.complete &&
        rec === this.sim.recording &&
        !this.sim.interactive &&
        !this.sim.cached
      ) {
        this.cache.put(this.cacheKey, rec);
        this.cacheKey = null;
        this.cacheRec = null;
      }
      sceneMoved = this.renderAt(this.playback.t, false);
    }
    this.sm.setShadowsLive(sceneMoved);
    for (const h of this.frameHooks) h(dt);
    for (const h of this.cameraHooks) h(this.playback.t, dt);
    const eng = this.sm.engine as any;
    eng._drawCalls?.fetchNewFrame?.();
    const t0 = performance.now();
    this.sm.scene.render();
    this.frameMs = this.frameMs * 0.9 + (performance.now() - t0) * 0.1;
    this.drawCalls = eng._drawCalls?.current ?? this.sm.scene.getActiveMeshes().length;
  }

  /** Physics speed of the worker, in simulated seconds per wall-clock second (0 when idle). */
  simRate(): number {
    if (this.sim.done) return 0;
    return this.sim.perf.stepsPerSecond / (this.project.physics.stepHz || 240);
  }

  /** Number of trap activations recorded so far (incremental). */
  private firedCount(rec: Recording): number {
    const c = this.firedSeen;
    if (c.rec !== rec) {
      c.rec = rec;
      c.n = 0;
      c.fired = 0;
    }
    const ev = rec.events;
    for (let i = c.n; i < ev.count; i++) if (ev.type[i] === EventType.ACTIVATION) c.fired++;
    c.n = ev.count;
    return c.fired;
  }

  /**
   * Smart playback: when the playhead catches up with the physics, pause and wait instead of
   * crawling. The StartPlanner forecasts the rest of the cascade and the physics cost, and
   * playback resumes at the earliest moment from which it can run to the end at the chosen speed
   * without catching up again (or when the simulation completes).
   */
  private updateBuffering(rec: Recording, complete: boolean, nowMs: number): void {
    const pb = this.playback;
    if (!this.simulateAhead) {
      // without precompute the worker only runs just ahead of the playhead: follow it instead
      if (this.buffering) this.playNow();
      return;
    }
    if (!pb.playing && !this.buffering) this.committed = false;
    // Hold playback back until the planner says it can run to the end without stalling (the
    // ETA is known before real-time playback starts); a stall after that re-buffers with a margin.
    const hold =
      pb.playing &&
      !pb.reverse &&
      !complete &&
      pb.outPoint > rec.duration && // a loop already computed never stalls
      !this.allowCrawl &&
      !this.buffering &&
      !this.committed;
    if ((pb.physicsLimited && !this.allowCrawl) || hold) {
      pb.playing = false;
      if (!this.buffering) {
        if (this.committed) this.stalls++;
        this.committed = false;
        this.bufferSince = nowMs;
        this.startAt = null;
        this.lastEstimate = 0;
      }
      this.buffering = true;
    }
    if (!this.buffering) return;
    if (complete) return this.resume();
    const speed = pb.speed;
    if (nowMs - this.lastEstimate > 250 || speed !== this.estimateSpeed) {
      const e = this.planner.estimate(pb.t, speed, this.stalls ? 1.3 : 1, pb.speedCurve);
      this.rawStartAt = e.startAt * 1000 - performance.timeOrigin; // planner works in epoch seconds
      if (e.estimating || !Number.isFinite(this.rawStartAt)) this.startAt = null;
      else if (this.startAt === null || speed !== this.estimateSpeed) this.startAt = this.rawStartAt;
      else this.startAt += 0.3 * (this.rawStartAt - this.startAt);
      this.estimateSpeed = speed;
      this.lastEstimate = nowMs;
    }
    const ahead = rec.duration - pb.t;
    const sNow = speed * (pb.speedCurve ? pb.speedCurve(pb.t) : 1);
    const minAhead = this.stalls ? Math.min(2, 0.5 + sNow) : 0.1;
    if (this.rawStartAt <= nowMs && ahead >= minAhead) this.resume();
  }

  private resume(): void {
    this.buffering = false;
    this.committed = true;
    this.startAt = null;
    this.playback.playing = true;
  }

  /** Stop waiting for the physics; playback stays paused. */
  cancelBuffering(): void {
    this.buffering = false;
    this.startAt = null;
  }

  /** Play what is computed now, following the physics at its own speed when it catches up. */
  playNow(): void {
    this.buffering = false;
    this.allowCrawl = true;
    this.playback.reverse = false;
    this.playback.playing = true;
  }

  /** Reconstruct and display the recorded state at time t. Returns true if any transform moved. */
  renderAt(t: number, force: boolean): boolean {
    const rec = this.recording;
    if (!rec || !rec.frames) return false;
    if (!force && t === this.frame.t && !this.vizDirty) {
      const enc = rec.header.layout.enclosure;
      const cam = this.sm.activeCamera.globalPosition;
      this.enclosure.fadeTowardCamera(cam.x, cam.z, enc);
      return false;
    }
    const needPrev = this.project.viz.colorMode === "thermal";
    if (needPrev) this.prevFrame.copyFrom(this.frame);
    this.prevFrameT = this.frame.t;
    rec.sample(t, this.frame);
    const moved = this.world.applyFrame(this.frame);
    if (moved && force) this.sm.invalidateShadows();
    const contiguous = needPrev && Math.abs(t - this.prevFrameT) < 0.1 && t !== this.prevFrameT;
    const colorsChanged = this.viz.writeColors(
      t,
      this.world.ballColors,
      this.frame,
      this.prevFrameT,
      contiguous ? this.prevFrame : null,
      force || this.vizDirty,
    );
    if (colorsChanged) this.world.updateBallColors(this.viz.dirtyMin, this.viz.dirtyMax);
    this.vizDirty = false;
    const enc = rec.header.layout.enclosure;
    const cam = this.sm.activeCamera.globalPosition;
    this.enclosure.fadeTowardCamera(cam.x, cam.z, enc);
    return moved;
  }
  vizDirty = false;

  /** Visualization settings changed: recompute colors from the recording. */
  refreshViz(): void {
    this.viz.settings = this.project.viz;
    this.viz.reset();
    this.applyVizLooks();
    this.vizDirty = true;
    this.renderAt(this.playback.t, true);
  }

  frameCamera(): void {
    const enc = this.project.layout.enclosure;
    const s = Math.max(enc.width, enc.depth);
    const c = this.sm.orbit;
    c.target = new Vector3(0, 0.04, 0);
    // a portrait view has less room on the sides
    c.radius = Math.max(0.35, s * (this.sm.portraitView ? 1.45 : 1.15));
    c.alpha = -Math.PI / 2.6;
    c.beta = 0.95;
  }

  setMode(m: Mode): void {
    const prev = this.mode;
    this.mode = m;
    this.blankTable &&= m === "build";
    if (prev === "build" && m !== "build" && this.layoutDirty) void this.rebuild();
    if (m === "build") {
      this.playback.playing = false;
      this.cancelBuffering();
      this.layoutChanged();
    }
    this.emit("mode");
  }
}

function srgb(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function dedupeLaunches(l: LaunchDef[]): LaunchDef[] {
  const seen = new Set<string>();
  return l.filter((x) => {
    const k = JSON.stringify(x);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
