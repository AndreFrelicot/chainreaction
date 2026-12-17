/**
 * Physics cost profiles (run with `PROFILE_OUT=file.json PRESET_IDS=classic,big npx vitest run tests/profile.test.ts`;
 * skipped by `npm test`). Records, every 1/30 s of simulated time: [sim time, physics wall time,
 * traps fired, moving balls]. Used to calibrate src/replay/StartPlanner.ts (tests/fixtures/cost-profiles.json).
 */
import { test } from "vitest";
import { writeFileSync } from "node:fs";
import { createSim } from "./headless";
import { SimDriver } from "../src/sim/SimDriver";
import { PRESETS } from "../src/app/presets";

test.skipIf(!process.env.PROFILE_OUT)(
  "cost profile",
  async () => {
    const sim = await createSim();
    const out: Record<string, unknown> = {};
    for (const id of (process.env.PRESET_IDS ?? "classic").split(",")) {
      const p = PRESETS.find((x) => x.id === id)!.build();
      const drv = new SimDriver(sim);
      drv.maxTime = 40;
      drv.build(p.layout, p.physics, p.schedule, 60);
      const rows: number[][] = [];
      let wall = 0;
      let next = 0;
      while (!(drv.done() && sim.pendingLaunches() === 0)) {
        const a = performance.now();
        drv.step();
        wall += performance.now() - a;
        if (drv.pendingFrames > 50) drv.flush();
        if (sim.time >= next) {
          let active = 0;
          for (let b = 0; b < sim.nBalls; b++) if (sim.ballMode[b] === 2 && sim.ballStill[b]! < 30) active++;
          rows.push([sim.time, wall / 1000, sim.activatedCount, active]);
          next += 1 / 30;
        }
      }
      out[id] = { nTraps: p.layout.traps.length, rows };
      writeFileSync(process.env.PROFILE_OUT!, JSON.stringify(out));
    }
  },
  3_600_000,
);
