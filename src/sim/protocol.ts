import type { LaunchDef, LayoutDef, PhysicsSettings } from "../core/types";
import type { RecordingChunk, RecordingHeader } from "../replay/Recording";

export type ToWorker =
  | { type: "build"; id: number; layout: LayoutDef; settings: PhysicsSettings; launches: LaunchDef[]; sampleHz: number }
  | { type: "runTo"; id: number; t: number }
  | { type: "launch"; id: number; launch: LaunchDef }
  | { type: "step"; id: number; steps: number }
  | { type: "pause"; id: number };

export interface WorkerPerf {
  stepMs: number;
  substeps: number;
  bodies: number;
  activeBalls: number;
  stepsPerSecond: number;
  /** Wall clock when the chunk was posted (epoch ms: performance.timeOrigin + performance.now()). */
  wallMs: number;
}

export type FromWorker =
  | { type: "ready" }
  | { type: "built"; id: number; header: RecordingHeader; chunk: RecordingChunk }
  | { type: "chunk"; id: number; chunk: RecordingChunk; simTime: number; done: boolean; perf: WorkerPerf }
  | { type: "error"; message: string };
