import { expect, test } from "vitest";
import { GENERATORS, defaultGeneratorParams, findOverlaps, generateLayout, trapsOverlap, type GeneratorKind } from "../src/editor/LayoutGenerator";
import { migrateLayout } from "../src/app/Project";

const mask = { width: 8, height: 4, data: new Uint8Array(32).map((_, i) => (i % 3 ? 0 : 255)) };

test.each(GENERATORS.map((g) => [g]))("generator %s produces a valid, overlap-free layout inside its enclosure", (kind) => {
  const p = { ...defaultGeneratorParams(), kind: kind as GeneratorKind, count: 150, mask };
  const l = generateLayout(p);
  expect(l.traps.length).toBeGreaterThan(5);
  expect(findOverlaps(l.traps).size).toBe(0);
  for (const t of l.traps) {
    expect(Math.abs(t.x)).toBeLessThan(l.enclosure.width / 2);
    expect(Math.abs(t.z)).toBeLessThan(l.enclosure.depth / 2);
  }
});

test.each([["rings"], ["spiral"], ["fibonacci"], ["spokes"], ["random"], ["poisson"]])("count-driven generator %s reaches most of the requested count", (kind) => {
  const l = generateLayout({ ...defaultGeneratorParams(), kind: kind as GeneratorKind, count: 200, areaW: 3, areaD: 3 });
  expect(l.traps.length).toBeGreaterThanOrEqual(150);
});

test("generation is deterministic for a given seed", () => {
  const p = { ...defaultGeneratorParams(), kind: "random" as GeneratorKind, count: 80 };
  expect(JSON.stringify(generateLayout(p))).toBe(JSON.stringify(generateLayout(p)));
});

test("overlap test: coincident traps overlap, distant ones do not", () => {
  const a = { x: 0, z: 0, yaw: 0 };
  expect(trapsOverlap(a, { x: 0.02, z: 0, yaw: 1 })).toBe(true);
  expect(trapsOverlap(a, { x: 0.125, z: 0, yaw: 0 })).toBe(false);
});

test("layout JSON round-trip preserves everything", () => {
  const l = generateLayout({ ...defaultGeneratorParams(), rows: 4, cols: 5, colorMix: 0.5 });
  expect(migrateLayout(JSON.parse(JSON.stringify(l)))).toEqual(l);
});
