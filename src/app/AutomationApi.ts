import type { CameraMode } from "../camera/CameraSystem";
import type { LaunchDef, LayoutDef, PhysicsSettings } from "../core/types";
import type { ExportSettings } from "../export/ExportManager";
import { generateLayout, type GeneratorParams } from "../editor/LayoutGenerator";
import type { StatsAt } from "../analytics/AnalyticsEngine";
import type { Ui } from "../ui/Ui";
import type { Mode } from "./Application";
import { PRESETS } from "./presets";
import { migrateProject, type Project } from "./Project";
import type { VizSettings } from "../viz/VizSettings";

/** Serialize a project to JSON (masks and transient data stripped). */
export function projectToJSON(ui: Pick<Ui, "app">): string {
  const app = ui.app;
  const p: Project = { ...app.project, generator: { ...app.project.generator, mask: null } };
  const c = app.sm.orbit;
  p.camera = { alpha: c.alpha, beta: c.beta, radius: c.radius, target: [c.target.x, c.target.y, c.target.z] };
  return JSON.stringify(p, null, 1);
}

/**
 * Programmatic control of the laboratory, exposed as `window.chainReaction`.
 * Every method is safe to call from the browser console or from automation (e.g. Playwright).
 */
export function createAutomationApi(ui: Ui) {
  const app = ui.app;
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const api = {
    version: "1.0",
    /** Preset ids and titles. */
    listPresets: () => PRESETS.map((p) => ({ id: p.id, title: p.title, description: p.description })),
    /** Load a preset (does not start playback unless `play` is true). */
    async loadPreset(id: string, play = false): Promise<void> {
      const p = PRESETS.find((x) => x.id === id);
      if (!p) throw new Error(`Unknown preset "${id}"`);
      await app.loadProject(p.build(), play);
    },
    getProject: (): Project => JSON.parse(projectToJSON(ui)),
    async loadProject(json: string | object, play = false): Promise<void> {
      await app.loadProject(migrateProject(typeof json === "string" ? JSON.parse(json) : json), play);
    },
    getLayout: (): LayoutDef => structuredClone(app.project.layout),
    /** Replace the layout and rebuild the simulation. */
    async setLayout(layout: LayoutDef): Promise<void> {
      app.project.layout = structuredClone(layout);
      await app.rebuild();
    },
    /** Generate a layout from generator parameters (see GeneratorParams) and rebuild. */
    async generate(params: Partial<GeneratorParams>): Promise<number> {
      app.project.generator = { ...app.project.generator, ...params };
      app.project.layout = generateLayout(app.project.generator);
      await app.rebuild();
      return app.project.layout.traps.length;
    },
    getPhysics: (): PhysicsSettings => ({ ...app.project.physics }),
    /** Change physics parameters and rebuild (physics changes apply to a fresh simulation). */
    async setPhysics(patch: Partial<PhysicsSettings>): Promise<void> {
      Object.assign(app.project.physics, patch);
      await app.rebuild();
    },
    setViz(patch: Partial<VizSettings>): void {
      Object.assign(app.project.viz, patch);
      app.applyVizLooks();
      app.refreshViz();
    },
    /** Release a ball now (or at time `t`). Position in meters, table top at y = 0. */
    launch(l: Partial<LaunchDef> & { pos: [number, number, number] }): void {
      app.launch({ vel: [0, 0, 0], spin: [0, 0, 0], color: 0xff6a1a, launcher: 0, ...l });
    },
    /** Add a scheduled release to the project's timeline (applied on reset). */
    schedule(l: LaunchDef): void {
      app.project.schedule.push(l);
      app.emit("schedule");
    },
    play: () => void (app.playback.playing = true),
    pause: () => void (app.playback.playing = false),
    seek(t: number): void {
      app.playback.t = Math.max(0, Math.min(t, app.recording?.duration ?? 0));
    },
    setSpeed(s: number): void {
      app.playback.speed = s;
    },
    reset: () => app.reset(),
    restart: () => app.restart(),
    setMode: (m: Mode) => app.setMode(m),
    setCamera(mode: CameraMode): void {
      ui.tools.cameras?.setMode(mode);
    },
    /** Simulate (headless in the worker) until time t or until everything settles. */
    async runUntil(t: number, timeoutMs = 300000): Promise<StatsAt> {
      const t0 = performance.now();
      app.sim.runTo(t);
      while (app.recording && app.recording.duration < t - 1e-3 && !app.recording.complete) {
        if (performance.now() - t0 > timeoutMs) throw new Error("runUntil timed out");
        await wait(50);
      }
      return api.getStats();
    },
    /** Simulate until the reaction has settled (or maxTime). */
    async runToEnd(maxTime = 180, timeoutMs = 600000): Promise<StatsAt> {
      return api.runUntil(maxTime, timeoutMs);
    },
    getStats(t?: number): StatsAt {
      const rec = app.recording;
      if (!rec) throw new Error("No simulation");
      return app.analytics.at(t ?? rec.duration);
    },
    getGenerations: () => app.analytics.generations(),
    exportCSV: (dt = 0.02) => app.analytics.toCSV(dt),
    exportJSON: () => app.analytics.toJSON(),
    /** Binary replay file of the current recording. */
    saveRecording: (): Blob => {
      if (!app.recording) throw new Error("No simulation");
      return app.recording.serialize();
    },
    /** PNG of the current playhead. */
    screenshot(opts: Partial<ExportSettings> = {}): Promise<Blob> {
      return ui.tools.exporter.screenshot({ ...ui.tools.exportSettings, ...opts });
    },
    /** Offline-rendered video of the current recording (In/Out range by default). */
    async exportVideo(opts: Partial<ExportSettings> = {}, onProgress?: (frame: number, frames: number) => void): Promise<Blob> {
      const r = await ui.tools.exporter.exportVideo(
        { ...ui.tools.exportSettings, ...opts },
        (p: { frame: number; frames: number }) => onProgress?.(p.frame, p.frames),
      );
      return r.blob;
    },
    /** Subscribe to app events: "chunk", "rebuild", "launch", "mode", "project", "layout". Returns an unsubscribe function. */
    on: (evt: string, fn: () => void) => app.on(evt, fn),
  };
  return api;
}

export type AutomationApi = ReturnType<typeof createAutomationApi>;
