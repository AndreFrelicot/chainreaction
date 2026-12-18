/**
 * Physical acceptance tests: run the real Havok simulation headless (Node + NullEngine).
 * Each test maps to an acceptance criterion of the specification.
 */
import { beforeAll, describe, expect, test } from "vitest";
import { createSim } from "./headless";
import { defaultPhysics } from "../src/core/settings";
import { EventType, TrapPart, type LaunchDef, type LayoutDef } from "../src/core/types";
import { generateLayout, defaultGeneratorParams, singleTrapLayout, fitEnclosure } from "../src/editor/LayoutGenerator";
import type { Simulation } from "../src/sim/Simulation";
import { HARDWARE, TRAP, ballSeatHeight } from "../src/core/trapSpec";

let sim: Simulation;
beforeAll(async () => {
  sim = await createSim();
});

const drop = (x: number, z: number, t = 0.05, y = 0.3): LaunchDef => ({
  t,
  pos: [x, y, z],
  vel: [0, 0, 0],
  spin: [0, 0, 0],
  color: 0xff7a1a,
  launcher: 0,
});

/** Trigger plate center of a trap (local x = 26 mm). */
const triggerOf = (t: { x: number; z: number; yaw: number }): [number, number] => [
  t.x + 0.026 * Math.cos(t.yaw),
  t.z - 0.026 * Math.sin(t.yaw),
];

function grid(rows: number, cols: number, spacing = 0.125): LayoutDef {
  const l = generateLayout({ ...defaultGeneratorParams(), rows, cols, spacingX: spacing, spacingZ: spacing * 0.88 });
  fitEnclosure(l);
  return l;
}

function run(until: number): void {
  while (sim.time < until && !(sim.time > 0.2 && sim.isSettled())) sim.step();
}

function activations(): { t: number; trap: number; ball: number; gen: number }[] {
  const ev = sim.events;
  const out = [];
  for (let i = 0; i < ev.count; i++)
    if (ev.type[i] === EventType.ACTIVATION) out.push({ t: ev.t[i]!, trap: ev.a[i]!, ball: ev.b[i]!, gen: ev.g[i]! });
  return out;
}

describe("stability", () => {
  test("a 10×10 layout at rest stays at rest for 60 s (no spontaneous activation)", () => {
    sim.build(grid(10, 10), defaultPhysics(), []);
    const start = sim.ballPos.slice(0, sim.nTrapBalls * 3);
    while (sim.time < 60) sim.step();
    expect(sim.activatedCount).toBe(0);
    let maxDrift = 0;
    for (let b = 0; b < sim.nTrapBalls; b++)
      maxDrift = Math.max(
        maxDrift,
        Math.hypot(
          sim.ballPos[b * 3]! - start[b * 3]!,
          sim.ballPos[b * 3 + 1]! - start[b * 3 + 1]!,
          sim.ballPos[b * 3 + 2]! - start[b * 3 + 2]!,
        ),
      );
    // resting balls stay in their cups
    expect(maxDrift).toBeLessThan(0.001);
  });

  test("resting balls sit in the cups at the expected height", () => {
    const p = defaultPhysics();
    sim.build(singleTrapLayout(), p, []);
    for (let i = 0; i < 120; i++) sim.step();
    for (let b = 0; b < sim.nTrapBalls; b++) expect(Math.abs(sim.ballPos[b * 3 + 1]! - sim.ballPos[1]!)).toBeLessThan(1e-4);
    expect(sim.ballPos[1]!).toBeGreaterThan(ballSeatHeight(p.ballRadius) * 0.5);
  });
});

describe("causality", () => {
  test("a ball dropped on the trigger activates the trap, which launches its balls", () => {
    const l = singleTrapLayout();
    const [x, z] = triggerOf(l.traps[0]!);
    sim.build(l, defaultPhysics(), [drop(x, z)]);
    run(1.5);
    const acts = activations();
    expect(acts.length).toBe(1);
    expect(acts[0]!.gen).toBe(1);
    expect(sim.uncausedActivations).toBe(0);
    // the trap's own balls were thrown: they rose above the cups
    expect(sim.events.count).toBeGreaterThan(3);
    const releases = Array.from({ length: sim.events.count }, (_, i) => i).filter(
      (i) => sim.events.type[i] === EventType.BALL_RELEASE,
    );
    expect(releases.length).toBe(2);
  });

  test("a ball that misses every trap activates nothing", () => {
    const l = singleTrapLayout();
    sim.build(l, defaultPhysics(), [drop(0.25, 0.25)]);
    run(2);
    expect(sim.activatedCount).toBe(0);
  });

  test("a ball landing beside the trap, brushing only the wooden base, does not trigger", () => {
    const l = singleTrapLayout();
    const t = l.traps[0]!;
    // base half-width 23 mm + ball radius 20 mm: the ball lands on the table touching the base edge
    sim.build(l, defaultPhysics(), [drop(t.x - 0.03, t.z + 0.044, 0.05, 0.05)]);
    run(1);
    expect(sim.activatedCount).toBe(0);
  });

  test("every activation in a cascade has a traceable cause and happens at most once", () => {
    const l = grid(8, 8);
    const center = l.traps[27]!;
    sim.build(l, defaultPhysics(), [drop(...triggerOf(center))]);
    run(15);
    const acts = activations();
    expect(acts.length).toBeGreaterThan(5);
    expect(sim.uncausedActivations).toBe(0);
    const seen = new Set<number>();
    for (const a of acts) {
      expect(seen.has(a.trap)).toBe(false);
      seen.add(a.trap);
      expect(a.ball).toBeGreaterThanOrEqual(0);
      expect(a.gen).toBeGreaterThanOrEqual(1);
    }
    // each activation coincides with a recorded contact of the causing ball on that trap's trigger
    const ev = sim.events;
    for (const a of acts) {
      let found = false;
      for (let i = 0; i < ev.count && !found; i++)
        found =
          ev.type[i] === EventType.BALL_TRAP &&
          ev.a[i] === a.ball &&
          ev.b[i] === a.trap &&
          ev.c[i] === TrapPart.TRIGGER &&
          Math.abs(ev.t[i]! - a.t) < 0.02;
      expect(found).toBe(true);
    }
    // generation n+1 traps are only activated by balls of generation n (lineage is consistent)
    const genOfTrap = new Map(acts.map((a) => [a.trap, a.gen]));
    for (let i = 0; i < ev.count; i++) {
      if (ev.type[i] !== EventType.ACTIVATION) continue;
      const src = ev.c[i]!;
      if (src >= 0) expect(genOfTrap.get(src)).toBe(ev.g[i]! - 1);
    }
  });

  test("the reaction can stop: widely spaced traps are not all reached", () => {
    const l = grid(8, 8, 0.32);
    sim.build(l, defaultPhysics(), [drop(...triggerOf(l.traps[27]!))]);
    run(15);
    expect(sim.activatedCount).toBeGreaterThanOrEqual(1);
    expect(sim.activatedCount).toBeLessThan(l.traps.length);
  });

  test("a ball set down gently on the trigger (below the threshold) does not fire it", () => {
    const l = singleTrapLayout();
    const [x, z] = triggerOf(l.traps[0]!);
    // trigger top ≈ 11 mm; a 20 mm ball released 1.5 mm above contact hits at ≈ 0.17 m/s < 0.35 m/s
    sim.build(l, defaultPhysics(), [drop(x, z, 0.05, 0.011 + 0.02 + 0.0015)]);
    run(1);
    expect(sim.activatedCount).toBe(0);
  });

  test("the same gentle drop fires a hypersensitive trap", () => {
    const l = singleTrapLayout();
    const [x, z] = triggerOf(l.traps[0]!);
    sim.build(l, { ...defaultPhysics(), sensitivity: 0.05 }, [drop(x, z, 0.05, 0.011 + 0.02 + 0.0015)]);
    run(1);
    expect(sim.activatedCount).toBe(1);
  });
});

describe("trap kinetics", () => {
  const tilt = (i: number) => {
    const q = sim.trapQuat;
    return (2 * Math.asin(Math.min(1, Math.hypot(q[i * 4]!, q[i * 4 + 2]!))) * 180) / Math.PI;
  };

  test("a firing trap recoils and jumps, then comes back to rest on the table", () => {
    const l = singleTrapLayout();
    const [x, z] = triggerOf(l.traps[0]!);
    sim.build(l, defaultPhysics(), [drop(x, z)]);
    let maxY = 0;
    let maxTilt = 0;
    while (sim.time < 3) {
      sim.step();
      maxY = Math.max(maxY, sim.trapPos[1]!);
      maxTilt = Math.max(maxTilt, tilt(0));
    }
    expect(sim.activatedCount).toBe(1);
    // the snap of the bar throws the 30 g trap off the table
    expect(maxY).toBeGreaterThan(0.005);
    expect(maxTilt).toBeGreaterThan(5);
    // and it lands somewhere else, resting on the table again
    const t = l.traps[0]!;
    expect(Math.hypot(sim.trapPos[0]! - t.x, sim.trapPos[2]! - t.z)).toBeGreaterThan(0.001);
    expect(Math.abs(sim.trapPos[1]!)).toBeLessThan(0.0005);
    expect(sim.trapVel[0]! ** 2 + sim.trapVel[1]! ** 2 + sim.trapVel[2]! ** 2).toBe(0);
  });

  test("balls never sink under the table or teleport when a trap they left moves", () => {
    // Regression: a ball thrown off its cup and frozen on the floor was carried back to its
    // home trap's (flipped) cup seat when that base was later nudged, ending up under the table.
    const l = grid(10, 10);
    const R = defaultPhysics().ballRadius;
    sim.build(l, defaultPhysics(), [drop(...triggerOf(l.traps[45]!))]);
    const h = 1 / defaultPhysics().stepHz;
    const prev = sim.ballPos.slice();
    const prevVel = sim.ballVel.slice();
    const prevMode = sim.ballMode.slice();
    let worstY = Infinity;
    let teleports = 0;
    while (sim.time < 6) {
      prev.set(sim.ballPos);
      prevVel.set(sim.ballVel);
      prevMode.set(sim.ballMode);
      sim.step();
      for (let b = 0; b < sim.nBalls; b++) {
        // parked balls (launch pool) are off-stage: entering the scene is not a jump
        if (sim.ballMode[b] === 0 || prevMode[b] === 0) continue;
        const b3 = b * 3;
        worstY = Math.min(worstY, sim.ballPos[b3 + 1]!);
        const d = Math.hypot(sim.ballPos[b3]! - prev[b3]!, sim.ballPos[b3 + 1]! - prev[b3 + 1]!, sim.ballPos[b3 + 2]! - prev[b3 + 2]!);
        const v0 = Math.hypot(prevVel[b3]!, prevVel[b3 + 1]!, prevVel[b3 + 2]!);
        const v1 = Math.hypot(sim.ballVel[b3]!, sim.ballVel[b3 + 1]!, sim.ballVel[b3 + 2]!);
        // displacement must be explained by the ball's own velocity
        if (d > 1.5 * Math.max(v0, v1) * h + 0.005) teleports++;
      }
    }
    expect(sim.activatedCount).toBeGreaterThan(50);
    expect(worstY).toBeGreaterThan(R * 0.6);
    expect(teleports).toBe(0);
  });

  test("traps knocked over rest on their metal parts, not sunk into the table", () => {
    // Regression: only the 8 corners of the wooden block touched the table, so a trap lying upside
    // down or on its side sank its cups, springs and bar into the table.
    const l = grid(10, 10);
    sim.build(l, defaultPhysics(), [drop(...triggerOf(l.traps[45]!))]);
    const n = sim.trapPos.length / 3;
    const p = [0, 0, 0];
    /** Height above the table of the lowest point of sphere (x, y, z, r) of trap i, in its trap frame. */
    const lowest = (i: number, x: number, y: number, z: number, r: number) => {
      const q = sim.trapQuat;
      const [qx, qy, qz, qw] = [q[i * 4]!, q[i * 4 + 1]!, q[i * 4 + 2]!, q[i * 4 + 3]!];
      // y component of q·(x, y, z)·q*
      const ry = 2 * (qx * qy + qw * qz) * x + (1 - 2 * (qx * qx + qz * qz)) * y + 2 * (qy * qz - qw * qx) * z;
      return sim.trapPos[i * 3 + 1]! + ry - r;
    };
    let worst = Infinity;
    let maxTilt = 0;
    while (sim.time < 6) {
      sim.step();
      for (let i = 0; i < n; i++) {
        maxTilt = Math.max(maxTilt, tilt(i));
        const hw = HARDWARE.base;
        for (let k = 0; k < hw.length; k += 4) worst = Math.min(worst, lowest(i, hw[k]!, hw[k + 1]!, hw[k + 2]!, hw[k + 3]!));
        const c = Math.cos(sim.trapAngle[i]!);
        const s = Math.sin(sim.trapAngle[i]!);
        const bar = HARDWARE.bar;
        for (let k = 0; k < bar.length; k += 4) {
          p[0] = TRAP.pivotX + bar[k]! * c + bar[k + 1]! * s;
          p[1] = TRAP.pivotY - bar[k]! * s + bar[k + 1]! * c;
          worst = Math.min(worst, lowest(i, p[0], p[1], bar[k + 2]!, bar[k + 3]!));
        }
      }
    }
    // Some traps were thrown over. Their metal used to sink 20 mm into the table; now it dips at
    // most ~1.5 mm during a hard landing (the wooden corners dip ~2.5 mm) and settles within 0.5 mm.
    expect(maxTilt).toBeGreaterThan(90);
    expect(worst).toBeGreaterThan(-0.002);
  });

  test("a ball thrown against a base pushes it without firing it", () => {
    const l = singleTrapLayout();
    const t = l.traps[0]!;
    // rolling at 1.5 m/s along +x into the back end of the base (local −x end, away from the trigger)
    sim.build(l, defaultPhysics(), [
      { t: 0.05, pos: [t.x - 0.2, 0.021, t.z], vel: [1.5, 0, 0], spin: [0, 0, 0], color: 0xff7a1a, launcher: 0 },
    ]);
    run(2);
    expect(sim.activatedCount).toBe(0);
    expect(sim.trapPos[0]! - t.x).toBeGreaterThan(0.0005);
    expect(sim.uncausedActivations).toBe(0);
  });

  test("anchored traps never move, and launch as before", () => {
    const l = singleTrapLayout();
    const [x, z] = triggerOf(l.traps[0]!);
    sim.build(l, { ...defaultPhysics(), trapsAnchored: true }, [drop(x, z)]);
    let maxV = 0;
    while (sim.time < 1) {
      sim.step();
      for (let b = 0; b < sim.nTrapBalls; b++) maxV = Math.max(maxV, sim.speed(b));
    }
    expect(sim.activatedCount).toBe(1);
    expect(Array.from(sim.trapPos)).toEqual([l.traps[0]!.x, 0, l.traps[0]!.z]);
    expect(maxV).toBeGreaterThan(4.5);
  });

  test("bases resting on the table do not move by themselves", () => {
    const l = grid(6, 6);
    sim.build(l, defaultPhysics(), []);
    const p0 = sim.trapPos.slice();
    const q0 = sim.trapQuat.slice();
    while (sim.time < 10) sim.step();
    expect(Array.from(sim.trapPos)).toEqual(Array.from(p0));
    expect(Array.from(sim.trapQuat)).toEqual(Array.from(q0));
  });
});

describe("determinism & reset", () => {
  test("identical inputs give an identical reaction", () => {
    const l = grid(6, 6);
    const launches = [drop(...triggerOf(l.traps[14]!))];
    const sig = () => {
      sim.build(l, defaultPhysics(), launches);
      run(6);
      const a = activations();
      return `${a.length}|${a.map((x) => `${x.trap}@${x.t.toFixed(5)}`).join(",")}|${sim.ballPos[0]!.toFixed(6)}`;
    };
    expect(sig()).toBe(sig());
  });

  test("rebuilding restores the initial configuration and does not leak bodies", () => {
    const l = grid(5, 5);
    sim.build(l, defaultPhysics(), []);
    const bodies = sim.numBodies();
    const p0 = sim.ballPos.slice();
    for (let k = 0; k < 15; k++) {
      sim.build(l, defaultPhysics(), [drop(...triggerOf(l.traps[12]!))]);
      for (let i = 0; i < 200; i++) sim.step();
    }
    sim.build(l, defaultPhysics(), []);
    expect(sim.numBodies()).toBe(bodies);
    expect(Array.from(sim.ballPos)).toEqual(Array.from(p0));
    expect(sim.activatedCount).toBe(0);
  });
});
