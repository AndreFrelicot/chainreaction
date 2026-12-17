import { expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { StartPlanner } from "../src/replay/StartPlanner";

/** Measured physics cost profiles: rows of [sim time, physics wall time, traps fired, moving balls]. */
const PROFILES = JSON.parse(readFileSync(new URL("./fixtures/cost-profiles.json", import.meta.url), "utf8")) as Record<
  string,
  { nTraps: number; rows: number[][] }
>;

/** Replays a profile as if computed live, with the app's buffering policy. */
function play(rows: number[][], nTraps: number, speed: number) {
  const planner = new StartPlanner(nTraps);
  const end = rows[rows.length - 1]![0]!;
  let k = 0;
  let p = 0;
  let playing = false;
  let stalls = 0;
  let first = -1;
  let wall = 0;
  const dtw = 0.05;
  while (wall < 2000) {
    while (k + 1 < rows.length && rows[k + 1]![1]! <= wall) {
      k++;
      const r = rows[k]!;
      planner.add(r[0]!, r[1]!, r[2]!, r[3]!);
    }
    const head = rows[k]![0]!;
    const done = k === rows.length - 1;
    if (playing) {
      p += speed * dtw;
      if (p >= end) break;
      if (p > head && !done) {
        p = head;
        playing = false;
        stalls++;
      }
    } else {
      const est = planner.estimate(p, speed, stalls ? 1.3 : 1);
      if (done || (est.startAt <= wall && (stalls === 0 || head - p >= Math.min(2, 0.5 + speed)))) {
        playing = true;
        if (first < 0) first = wall;
      }
    }
    wall += dtw;
  }
  // ideal: the earliest stall-free start
  let ideal = 0;
  for (const r of rows) ideal = Math.max(ideal, r[1]! - r[0]! / speed);
  return { first, stalls, late: wall - (ideal + end / speed), ideal };
}

const scaled = (rows: number[][], f: number) => rows.map(([t, w, a, n]) => [t!, w! * f, a!, n!]);

test.each([
  ["big", 1, 1],
  ["big", 1, 0.5],
  ["big", 2.5, 1],
  ["hex", 2.5, 1],
  ["hex", 2.5, 0.5],
  ["sunflower", 2.5, 1],
])("%s on a %s× slower machine at %s× speed: starts close to the ideal moment, at most 2 stalls", (name, slow, speed) => {
  const prof = PROFILES[name]!;
  const r = play(scaled(prof.rows, slow), prof.nTraps, speed);
  expect(r.stalls).toBeLessThanOrEqual(2);
  // finishes within 3 s of a player that knew the future
  expect(r.late).toBeLessThan(3);
  expect(r.late).toBeGreaterThan(-0.1);
});

test("no estimate before the cascade has started", () => {
  const prof = PROFILES.big!;
  const pl = new StartPlanner(prof.nTraps);
  for (const r of prof.rows.slice(0, 20)) pl.add(r[0]!, r[1]!, r[2]!, r[3]!);
  expect(pl.estimate(0, 1).estimating).toBe(true);
  for (const r of prof.rows.slice(20, 60)) pl.add(r[0]!, r[1]!, r[2]!, r[3]!);
  const e = pl.estimate(0, 1);
  expect(e.estimating).toBe(false);
  expect(Number.isFinite(e.startAt)).toBe(true);
});
