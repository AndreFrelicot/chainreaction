import { expect, test } from "vitest";
import { createSim } from "./headless";
import { SimDriver } from "../src/sim/SimDriver";
import { Recording } from "../src/replay/Recording";
import { RecordingCache, recordingKey } from "../src/replay/RecordingCache";
import { defaultPhysics } from "../src/core/settings";
import { generateLayout, defaultGeneratorParams } from "../src/editor/LayoutGenerator";
import type { LaunchDef } from "../src/core/types";

const layout = generateLayout({ ...defaultGeneratorParams(), rows: 3, cols: 3 });
const drop = (t: number, x: number): LaunchDef => ({
  t,
  pos: [x, 0.3, 0],
  vel: [0, 0, 0],
  spin: [0, 0, 0],
  color: 0xff0000,
  launcher: 0,
});

test("cache key covers everything the simulation depends on", () => {
  const p = defaultPhysics();
  const a = [drop(0.05, 0), drop(0.5, 0.1)];
  const k = recordingKey(layout, p, a, 240);
  expect(recordingKey(structuredClone(layout), { ...p }, [a[1]!, a[0]!], 240)).toBe(k); // launch order is irrelevant
  expect(recordingKey(layout, { ...p, gravity: 9.8 }, a, 240)).not.toBe(k);
  expect(recordingKey(layout, { ...p, trapsAnchored: true }, a, 240)).not.toBe(k);
  expect(recordingKey(layout, p, [drop(0.05, 0.0001), a[1]!], 240)).not.toBe(k);
  expect(recordingKey(layout, p, a, 120)).not.toBe(k);
  const moved = structuredClone(layout);
  moved.traps[0]!.x += 0.001;
  expect(recordingKey(moved, p, a, 240)).not.toBe(k);
});

test("a cached run is the same recording, and only complete runs are cached", async () => {
  const sim = await createSim();
  const drv = new SimDriver(sim);
  const t = layout.traps[4]!;
  const launches = [drop(0.05, t.x + 0.026)];
  launches[0]!.pos[2] = t.z;
  const rec = new Recording(drv.build(layout, defaultPhysics(), launches, 120));
  while (sim.time < 1) drv.step();
  rec.appendChunk(drv.flush());
  const cache = new RecordingCache();
  const key = recordingKey(layout, defaultPhysics(), launches, 120);
  cache.put(key, rec);
  expect(await cache.get(key)).toBeNull(); // still being computed
  rec.complete = true;
  cache.put(key, rec);
  expect(await cache.get(key)).toBe(rec);
  expect(await cache.get(recordingKey(layout, defaultPhysics(), [], 120))).toBeNull();
  // without IndexedDB (Node) the cache degrades to memory only
  expect(await cache.usage()).toEqual({ entries: 0, bytes: 0 });
});

test("memory level keeps the most recent runs within its budget", async () => {
  const cache = new RecordingCache(1e12, 2);
  const recs: Recording[] = [];
  const keys: string[] = [];
  for (let i = 0; i < 3; i++) {
    const launches = [drop(0.05, i * 0.01)];
    const header = { layout, settings: defaultPhysics(), launches, sampleHz: 120 };
    const r = Object.assign(Object.create(Recording.prototype) as Recording, { complete: true, header, byteSize: () => 10 });
    recs.push(r);
    keys.push(recordingKey(layout, defaultPhysics(), launches, 120));
    cache.put(keys[i]!, r);
  }
  expect(await cache.get(keys[0]!)).toBeNull();
  expect(await cache.get(keys[1]!)).toBe(recs[1]);
  expect(await cache.get(keys[2]!)).toBe(recs[2]);
});

test("a recording is never stored or served under another configuration's key", async () => {
  const sim = await createSim();
  const drv = new SimDriver(sim);
  const a = [drop(0.05, 0)];
  const rec = new Recording(drv.build(layout, defaultPhysics(), a, 120));
  rec.complete = true;
  const cache = new RecordingCache();
  const other = recordingKey(layout, { ...defaultPhysics(), gravity: 3.71 }, a, 120);
  cache.put(other, rec); // e.g. the previous run, still on screen while the next one is built
  expect(await cache.get(other)).toBeNull();
  expect(RecordingCache.matches(recordingKey(layout, defaultPhysics(), a, 120), rec)).toBe(true);
});
