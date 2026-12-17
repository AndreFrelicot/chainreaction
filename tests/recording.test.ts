import { expect, test } from "vitest";
import { createSim } from "./headless";
import { SimDriver } from "../src/sim/SimDriver";
import { Recording, FrameState, posQuantum } from "../src/replay/Recording";
import { defaultPhysics } from "../src/core/settings";
import { generateLayout, defaultGeneratorParams } from "../src/editor/LayoutGenerator";
import { AnalyticsEngine } from "../src/analytics/AnalyticsEngine";
import { EventType } from "../src/core/types";

async function record(seconds: number) {
  const sim = await createSim();
  const drv = new SimDriver(sim);
  const layout = generateLayout({ ...defaultGeneratorParams(), rows: 5, cols: 5 });
  const t = layout.traps[12]!;
  const header = drv.build(layout, defaultPhysics(), [{ t: 0.05, pos: [t.x + 0.026, 0.3, t.z], vel: [0, 0, 0], spin: [0, 0, 0], color: 0xff0000, launcher: 0 }], 120);
  const rec = new Recording(header);
  const truth: { t: number; pos: Float32Array; trapPos: Float32Array; trapQuat: Float32Array }[] = [];
  let nextCheck = 0.1;
  while (sim.time < seconds) {
    drv.step();
    if (sim.time >= nextCheck) {
      drv.step(true);
      truth.push({ t: sim.time, pos: sim.ballPos.slice(), trapPos: sim.trapPos.slice(), trapQuat: sim.trapQuat.slice() });
      nextCheck += 0.25;
    }
    if (drv.pendingFrames >= 60) rec.appendChunk(drv.flush());
  }
  rec.appendChunk(drv.flush());
  rec.complete = true;
  return { sim, rec, truth };
}

test("recorded frames reproduce simulated positions (quantization only)", async () => {
  const { rec, truth, sim } = await record(3);
  const st = new FrameState(rec.header.nBalls, rec.header.nTraps);
  for (const s of truth) {
    rec.sample(s.t, st);
    for (let b = 0; b < sim.nBalls; b++) {
      if (!st.visible[b]) continue;
      for (let k = 0; k < 3; k++) expect(Math.abs(st.pos[b * 3 + k]! - s.pos[b * 3 + k]!)).toBeLessThan(rec.q * 2);
    }
  }
});

test("recorded frames reproduce the moving trap bases (quantization only)", async () => {
  const { rec, truth, sim } = await record(3);
  const st = new FrameState(rec.header.nBalls, rec.header.nTraps);
  let moved = 0;
  for (const s of truth) {
    rec.sample(s.t, st);
    for (let i = 0; i < sim.nTraps; i++) {
      for (let k = 0; k < 3; k++) expect(Math.abs(st.trapPos[i * 3 + k]! - s.trapPos[i * 3 + k]!)).toBeLessThan(rec.q * 2);
      // same rotation (q and −q are the same orientation), within the int16 quantization
      let d = 0;
      for (let k = 0; k < 4; k++) d += st.trapQuat[i * 4 + k]! * s.trapQuat[i * 4 + k]!;
      const sg = d < 0 ? -1 : 1;
      for (let k = 0; k < 4; k++) expect(Math.abs(st.trapQuat[i * 4 + k]! - sg * s.trapQuat[i * 4 + k]!)).toBeLessThan(2 / 32767);
      const t = rec.header.layout.traps[i]!;
      if (Math.hypot(s.trapPos[i * 3]! - t.x, s.trapPos[i * 3 + 2]! - t.z) > 0.001) moved++;
    }
  }
  // the firing trap (and the traps it hit) left their places
  expect(moved).toBeGreaterThan(0);
});

test("scrubbing backwards and forwards gives identical states", async () => {
  const { rec } = await record(2);
  const a = new FrameState(rec.header.nBalls, rec.header.nTraps);
  const b = new FrameState(rec.header.nBalls, rec.header.nTraps);
  rec.sample(1.7, a);
  rec.sample(0.2, b);
  rec.sample(0.9, b);
  rec.sample(1.7, b);
  expect(Array.from(b.pos)).toEqual(Array.from(a.pos));
  expect(Array.from(b.trapAngle)).toEqual(Array.from(a.trapAngle));
});

test("binary save/load round-trip preserves frames, events and analytics", async () => {
  const { rec } = await record(2);
  const buf = await rec.serialize().arrayBuffer();
  const back = await Recording.deserialize(buf);
  expect(back.frames).toBe(rec.frames);
  expect(back.events.count).toBe(rec.events.count);
  const a = new FrameState(rec.header.nBalls, rec.header.nTraps);
  const b = new FrameState(rec.header.nBalls, rec.header.nTraps);
  for (const t of [0, 0.5, 1.33, 1.99]) {
    rec.sample(t, a);
    back.sample(t, b);
    expect(Array.from(b.pos)).toEqual(Array.from(a.pos));
    expect(Array.from(b.trapPos)).toEqual(Array.from(a.trapPos));
    expect(Array.from(b.trapQuat)).toEqual(Array.from(a.trapQuat));
  }
  const s1 = new AnalyticsEngine();
  s1.attach(rec);
  const s2 = new AnalyticsEngine();
  s2.attach(back);
  expect(s2.at(1.5)).toEqual(s1.at(1.5));
});

test("analytics: generation counts add up to the number of activations", async () => {
  const { rec } = await record(4);
  const a = new AnalyticsEngine();
  a.attach(rec);
  let acts = 0;
  for (let i = 0; i < rec.events.count; i++) if (rec.events.type[i] === EventType.ACTIVATION) acts++;
  const g = a.generations();
  expect(g.counts.slice(1).reduce((s, v) => s + v, 0)).toBe(acts);
  expect(a.at(rec.duration).activated).toBe(acts);
});

test("the position range covers the whole enclosure of large layouts", () => {
  for (const [w, d] of [[1.7, 1.5], [4.2, 3.8], [6.7, 6.4], [12, 9]] as const) {
    const q = posQuantum({ enclosure: { width: w, depth: d, height: 0.5 } } as never);
    expect(32767 * q).toBeGreaterThan(Math.max(w, d) / 2 + 1.5);
    expect(q).toBeLessThan(0.0005);
  }
});
