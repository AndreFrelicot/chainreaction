/// <reference lib="webworker" />
import HavokPhysics from "@babylonjs/havok";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { chunkTransferables } from "../replay/Recording";
import type { FromWorker, ToWorker } from "./protocol";
import { SimDriver } from "./SimDriver";
import { Simulation } from "./Simulation";

/**
 * Simulation worker: owns the Havok world and runs the physics at its own pace,
 * streaming recorded frames to the main thread. Rendering never blocks physics and vice versa.
 */
declare const self: DedicatedWorkerGlobalScope;

let driver: SimDriver | null = null;
let buildId = 0;
let target = 0;
let running = false;
let done = false;
let stepCount = 0;
let lastPerfReset = performance.now();
let sps = 0;
const queue: ToWorker[] = [];
let ready = false;

function post(msg: FromWorker, transfer: Transferable[] = []): void {
  self.postMessage(msg, transfer);
}

async function init(): Promise<void> {
  const hk = await HavokPhysics();
  const engine = new NullEngine();
  driver = new SimDriver(new Simulation(hk, engine));
  ready = true;
  post({ type: "ready" });
  for (const m of queue.splice(0)) handle(m);
}

function flushChunk(): void {
  if (!driver?.header) return;
  const chunk = driver.flush();
  const sim = driver.sim;
  const now = performance.now();
  if (now - lastPerfReset > 500) {
    sps = (stepCount * 1000) / (now - lastPerfReset);
    lastPerfReset = now;
    stepCount = 0;
  }
  let active = 0;
  for (let b = 0; b < sim.nBalls; b++) if (sim.ballMode[b] === 2 && sim.ballStill[b]! < 30) active++;
  post(
    {
      type: "chunk",
      id: buildId,
      chunk,
      simTime: sim.time,
      done,
      perf: { stepMs: sim.lastStepMs, substeps: sim.substeps, bodies: sim.numBodies(), activeBalls: active, stepsPerSecond: sps, wallMs: performance.timeOrigin + now },
    },
    chunkTransferables(chunk),
  );
}

function pump(): void {
  if (!driver?.header || !running) return;
  const sim = driver.sim;
  const t0 = performance.now();
  // Run for up to ~12 ms, then yield so messages (launches, pause, retarget) are processed.
  while (sim.time < target - 1e-9 && !done) {
    driver.step();
    stepCount++;
    if (driver.done() && sim.pendingLaunches() === 0) done = true;
    if (performance.now() - t0 > 12) break;
  }
  if (driver.pendingFrames > 0) flushChunk();
  if (sim.time >= target - 1e-9 || done) {
    running = false;
    return;
  }
  setTimeout(pump, 0);
}

function handle(m: ToWorker): void {
  if (!ready || !driver) {
    queue.push(m);
    return;
  }
  try {
    switch (m.type) {
      case "build": {
        buildId = m.id;
        const header = driver.build(m.layout, m.settings, m.launches, m.sampleHz);
        target = 0;
        done = false;
        running = false;
        // the physics speed is measured per simulation
        stepCount = 0;
        sps = 0;
        lastPerfReset = performance.now();
        const chunk = driver.flush();
        post({ type: "built", id: m.id, header, chunk }, chunkTransferables(chunk));
        break;
      }
      case "runTo": {
        if (m.id !== buildId) return;
        target = Math.max(target, m.t);
        if (!running && !done) {
          running = true;
          setTimeout(pump, 0);
        }
        break;
      }
      case "launch": {
        if (m.id !== buildId) return;
        driver.sim.scheduleLaunch(m.launch);
        done = false;
        break;
      }
      case "step": {
        if (m.id !== buildId) return;
        for (let i = 0; i < m.steps; i++) driver.step(i === m.steps - 1);
        target = driver.sim.time;
        done = driver.done() && driver.sim.pendingLaunches() === 0;
        flushChunk();
        break;
      }
      case "pause":
        target = driver.sim.time;
        break;
    }
  } catch (e) {
    post({ type: "error", message: e instanceof Error ? (e.stack ?? e.message) : String(e) });
  }
}

self.onmessage = (ev: MessageEvent<ToWorker>) => handle(ev.data);
init().catch((e) => post({ type: "error", message: String(e) }));
