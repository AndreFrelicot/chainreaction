import type { LaunchDef, LayoutDef, PhysicsSettings } from "../core/types";
import { Recording } from "../replay/Recording";
import type { FromWorker, ToWorker, WorkerPerf } from "./protocol";

/**
 * Main-thread handle on the simulation worker. Builds simulations, streams the recording,
 * and forwards launches / run targets. The recording is the single source of truth for rendering.
 */
export class SimClient {
  private worker: Worker;
  private id = 0;
  private readyP: Promise<void>;
  private pendingBuild: ((rec: Recording) => void) | null = null;
  recording: Recording | null = null;
  simTime = 0;
  done = false;
  perf: WorkerPerf = { stepMs: 0, substeps: 1, bodies: 0, activeBalls: 0, stepsPerSecond: 0, wallMs: 0 };
  /** Launches applied to the current simulation (initial + interactive), for exact restarts. */
  launches: LaunchDef[] = [];
  layout: LayoutDef | null = null;
  settings: PhysicsSettings | null = null;
  sampleHz = 240;
  /** The current recording came from the cache: the worker holds no matching simulation. */
  cached = false;
  /** Balls were launched into the running simulation (its result no longer matches its initial launches). */
  interactive = false;
  private requested = 0;
  onChunk: ((rec: Recording) => void) | null = null;
  onError: ((msg: string) => void) | null = null;

  constructor() {
    this.worker = new Worker(new URL("./sim.worker.ts", import.meta.url), { type: "module" });
    let resolveReady!: () => void;
    this.readyP = new Promise((r) => (resolveReady = r));
    this.worker.onmessage = (ev: MessageEvent<FromWorker>) => {
      const m = ev.data;
      switch (m.type) {
        case "ready":
          resolveReady();
          break;
        case "built": {
          if (m.id !== this.id) return;
          const rec = new Recording(m.header);
          rec.appendChunk(m.chunk);
          this.recording = rec;
          this.simTime = 0;
          this.done = false;
          this.pendingBuild?.(rec);
          this.pendingBuild = null;
          break;
        }
        case "chunk": {
          if (m.id !== this.id || !this.recording) return;
          this.recording.appendChunk(m.chunk);
          this.simTime = m.simTime;
          this.done = m.done;
          this.recording.complete = m.done;
          this.perf = m.perf;
          this.onChunk?.(this.recording);
          break;
        }
        case "error":
          console.error("[sim worker]", m.message);
          this.onError?.(m.message);
          break;
      }
    };
  }

  ready(): Promise<void> {
    return this.readyP;
  }

  private send(m: ToWorker): void {
    this.worker.postMessage(m);
  }

  /** Start a new simulation. Resolves with the (initially one-frame) recording. */
  build(layout: LayoutDef, settings: PhysicsSettings, launches: LaunchDef[], sampleHz = this.sampleHz): Promise<Recording> {
    this.id++;
    this.layout = layout;
    this.settings = settings;
    this.launches = launches.map((l) => ({ ...l }));
    this.sampleHz = sampleHz;
    this.requested = 0;
    this.done = false;
    this.simTime = 0;
    this.cached = false;
    this.interactive = false;
    this.perf = { stepMs: 0, substeps: 1, bodies: 0, activeBalls: 0, stepsPerSecond: 0, wallMs: 0 };
    const p = new Promise<Recording>((r) => (this.pendingBuild = r));
    this.send({
      type: "build",
      id: this.id,
      layout: structuredClone(layout),
      settings: { ...settings },
      launches: this.launches,
      sampleHz,
    });
    return p;
  }

  /**
   * Use a complete recording from the cache instead of simulating. The worker's current simulation
   * (if any) is stopped and its messages are ignored from now on.
   */
  adopt(rec: Recording, layout: LayoutDef, settings: PhysicsSettings, launches: LaunchDef[], sampleHz: number): void {
    this.send({ type: "pause", id: this.id });
    this.id++;
    this.pendingBuild = null;
    this.recording = rec;
    this.layout = layout;
    this.settings = settings;
    this.launches = launches.map((l) => ({ ...l }));
    this.sampleHz = sampleHz;
    this.simTime = rec.duration;
    this.requested = rec.duration;
    this.done = true;
    this.cached = true;
    this.interactive = false;
  }

  /** Ask the worker to simulate at least until time t. */
  runTo(t: number): void {
    if (t <= this.requested + 1e-6 || this.done) return;
    this.requested = t;
    this.send({ type: "runTo", id: this.id, t });
  }

  launch(l: LaunchDef): void {
    this.interactive = true;
    const def = { ...l, t: Math.max(l.t, this.simTime) };
    this.launches.push(def);
    this.done = false;
    this.requested = this.simTime;
    if (this.recording) this.recording.complete = false;
    this.send({ type: "launch", id: this.id, launch: def });
  }

  step(steps = 1): void {
    this.send({ type: "step", id: this.id, steps });
  }

  pause(): void {
    this.requested = this.simTime;
    this.send({ type: "pause", id: this.id });
  }

  dispose(): void {
    this.worker.terminate();
  }
}
