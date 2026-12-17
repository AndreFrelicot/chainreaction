import type { LaunchDef, LayoutDef, PhysicsSettings } from "../core/types";
import {
  N_FRAME_STATS,
  posQuantum,
  RECORDING_VERSION,
  type RecordingChunk,
  type RecordingHeader,
  RecordingWriter,
} from "../replay/Recording";
import { BallMode, Simulation } from "./Simulation";

/**
 * Drives a Simulation and records it. Used inside the simulation worker, by headless tests
 * and by the batch experiment runner. Rendering-agnostic.
 */
export class SimDriver {
  writer: RecordingWriter | null = null;
  header: RecordingHeader | null = null;
  private nextSample = 0;
  private sampleDt = 1 / 120;
  private eventFrom = 0;
  private stats = new Float32Array(N_FRAME_STATS);
  /** Simulation time limit (s). */
  maxTime = 180;

  constructor(readonly sim: Simulation) {}

  build(layout: LayoutDef, settings: PhysicsSettings, launches: LaunchDef[], sampleHz: number): RecordingHeader {
    const sim = this.sim;
    sim.build(layout, settings, launches);
    this.sampleDt = 1 / Math.min(sampleHz, settings.stepHz);
    this.nextSample = 0;
    this.eventFrom = 0;
    const keyEvery = Math.max(30, Math.round(0.5 / this.sampleDt));
    const posQ = posQuantum(layout);
    this.writer = new RecordingWriter(sim.nBalls, sim.nTraps, keyEvery, posQ);
    this.header = {
      version: RECORDING_VERSION,
      layout,
      settings,
      launches: sim.launches.map((l) => ({ ...l })),
      nBalls: sim.nBalls,
      nTraps: sim.nTraps,
      nTrapBalls: sim.nTrapBalls,
      ballRadius: settings.ballRadius,
      sampleHz: 1 / this.sampleDt,
      keyEvery,
      ballColor: Array.from(sim.ballColor),
      ballHome: Array.from(sim.ballHome),
      barFinalAngle: sim.barFinalAngle,
      posQ,
    };
    this.capture();
    return this.header;
  }

  /** Advance one physics step; capture a frame when a sample time is crossed (or when forced). */
  step(forceCapture = false): void {
    this.sim.step();
    if (forceCapture || this.sim.time + 1e-9 >= this.nextSample) this.capture();
  }

  capture(): void {
    const sim = this.sim;
    const st = this.stats;
    let airborne = 0;
    let sleeping = 0;
    let sum = 0;
    let max = 0;
    let ke = 0;
    let active = 0;
    const rAir = sim.settings.ballRadius + 0.03;
    const halfM = 0.5 * sim.settings.ballMass;
    const mode = sim.ballMode;
    const vel = sim.ballVel;
    const pos = sim.ballPos;
    const still = sim.ballStill;
    const nBalls = sim.nBalls;
    for (let b = 0; b < nBalls; b++) {
      const bm = mode[b];
      if (bm !== BallMode.FREE) {
        if (bm === BallMode.RESTING) sleeping++;
        continue;
      }
      active++;
      const b3 = b * 3;
      const vx = vel[b3]!;
      const vy = vel[b3 + 1]!;
      const vz = vel[b3 + 2]!;
      const v2 = vx * vx + vy * vy + vz * vz;
      if (v2 === 0) {
        if (still[b]! > 30) sleeping++;
        continue;
      }
      const v = Math.sqrt(v2);
      sum += v;
      if (v > max) max = v;
      ke += halfM * v2;
      if (still[b]! > 30) sleeping++;
      else if (pos[b3 + 1]! > rAir && v > 0.15) airborne++;
    }
    st[0] = airborne;
    st[1] = sleeping;
    st[2] = active ? sum / active : 0;
    st[3] = max;
    st[4] = ke;
    st[5] = active;
    this.writer!.capture(sim, st);
    while (this.nextSample <= sim.time + 1e-9) this.nextSample += this.sampleDt;
  }

  get pendingFrames(): number {
    return this.writer?.pendingFrames ?? 0;
  }

  flush(): RecordingChunk {
    const c = this.writer!.flush(this.sim.events, this.eventFrom);
    this.eventFrom = this.sim.events.count;
    return c;
  }

  /** Finished: nothing moves, no pending launches, or time limit reached. */
  done(): boolean {
    return this.sim.time >= this.maxTime || (this.sim.time > 0.05 && this.sim.isSettled());
  }
}
