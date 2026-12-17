/**
 * Performance benchmarks (run with `npm run bench`; skipped by `npm test`).
 * Measures, per layout size: build time, idle step cost, and cascade throughput
 * (simulated seconds per wall-clock second) with the default 240 Hz physics.
 */
import { test } from "vitest";
import { writeFileSync } from "node:fs";
import { createSim } from "./headless";
import { defaultPhysics } from "../src/core/settings";
import { generateLayout, defaultGeneratorParams } from "../src/editor/LayoutGenerator";

const SIZES = [1, 25, 100, 500, 1000, 2500];

test.skipIf(!process.env.BENCH)(
  "benchmark",
  async () => {
    const sim = await createSim();
    const rows: string[] = [];
    for (const anchored of [false, true]) {
      const physics = { ...defaultPhysics(), trapsAnchored: anchored };
      rows.push(
        "",
        anchored
          ? "### Traps fixed to the table (`trapsAnchored`)"
          : "### Free traps (default: bases recoil, hop and can be pushed)",
        "",
      );
      rows.push(
        "| Traps | Bodies | Build (ms) | Idle step (ms) | Cascade step (ms, mean) | Sim s / wall s (cascade) | Activated after window |",
      );
      rows.push("|---:|---:|---:|---:|---:|---:|---:|");
      for (const n of SIZES) {
        const side = Math.ceil(Math.sqrt(n));
        const layout = generateLayout({ ...defaultGeneratorParams(), rows: side, cols: Math.ceil(n / side) });
        layout.traps.length = Math.min(layout.traps.length, n);
        const c = layout.traps[Math.floor(layout.traps.length / 2) + Math.floor(side / 2)] ?? layout.traps[0]!;
        const launch = {
          t: 0.02,
          pos: [c.x + 0.026, 0.25, c.z] as [number, number, number],
          vel: [0, 0, 0] as [number, number, number],
          spin: [0, 0, 0] as [number, number, number],
          color: 0,
          launcher: 0,
        };
        let t0 = performance.now();
        sim.build(layout, physics, []);
        const build = performance.now() - t0;
        for (let i = 0; i < 60; i++) sim.step();
        t0 = performance.now();
        for (let i = 0; i < 240; i++) sim.step();
        const idle = (performance.now() - t0) / 240;
        sim.build(layout, physics, [launch]);
        const window = n >= 1000 ? 3 : 5;
        t0 = performance.now();
        let steps = 0;
        while (sim.time < window) {
          sim.step();
          steps++;
        }
        const wall = (performance.now() - t0) / 1000;
        rows.push(
          `| ${layout.traps.length} | ${sim.numBodies()} | ${build.toFixed(0)} | ${idle.toFixed(3)} | ${((wall * 1000) / steps).toFixed(2)} | ${(sim.time / wall).toFixed(2)} | ${sim.activatedCount} (${window} s) |`,
        );
        console.log(rows[rows.length - 1]);
      }
    }
    const out = rows.join("\n");
    writeFileSync(
      "docs/benchmark-results.md",
      `# Benchmark results\n\nNode ${process.version}, ${new Date().toISOString().slice(0, 10)}, Havok WASM, 240 Hz physics (adaptive 960 Hz substeps while bars swing).\n\n${out}\n`,
    );
  },
  3_600_000,
);
