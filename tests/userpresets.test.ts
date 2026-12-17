import { expect, test } from "vitest";
import { defaultProject, migrateProject } from "../src/app/Project";
import { PRESETS } from "../src/app/presets";
import { handReleases, makeUserPreset, toPreset } from "../src/app/userPresets";
import { fitEnclosure } from "../src/editor/LayoutGenerator";
import { recordingKey } from "../src/replay/RecordingCache";
import type { Project } from "../src/app/Project";

const key = (p: Project) => recordingKey(p.layout, p.physics, p.schedule, p.recordHz);

test("a saved experiment loads back as the same simulation", () => {
  for (const id of ["classic", "moon", "neon"]) {
    const src = PRESETS.find((p) => p.id === id)!.build();
    const u = makeUserPreset([], "  Mine ", JSON.stringify({ ...src, generator: { ...src.generator, mask: null } }));
    const back = toPreset(u).build();
    expect(u.name).toBe("Mine");
    expect(back.name).toBe("Mine");
    expect(u.traps).toBe(src.layout.traps.length);
    expect(key(back)).toBe(key(src));
    expect(back.environment).toBe(src.environment);
    expect(back.viz).toEqual(src.viz);
    // every load is a fresh copy: editing a loaded preset never alters the saved one
    back.layout.traps.length = 0;
    expect(toPreset(u).build().layout.traps.length).toBe(u.traps);
  }
});

test("saving under an existing name replaces that preset only", () => {
  const json = JSON.stringify(defaultProject());
  const a = makeUserPreset([], "Spiral", json);
  const b = makeUserPreset([a], "Other", json);
  expect(b.id).not.toBe(a.id);
  expect(makeUserPreset([a, b], " spiral", json).id).toBe(a.id);
});

test("a preset without a release still starts; an empty table has nothing to start", () => {
  const p = defaultProject();
  expect(p.schedule).toHaveLength(0);
  expect(toPreset(makeUserPreset([], "x", JSON.stringify(p))).build().schedule).toHaveLength(1);
  p.layout.traps = [];
  const empty = toPreset(makeUserPreset([], "x", JSON.stringify(p))).build();
  expect(empty.schedule).toHaveLength(0);
  expect(empty.layout.traps).toHaveLength(0);
});

test("only the balls released by hand are added to the saved schedule", () => {
  const p = PRESETS[0]!.build();
  const extra = { ...p.schedule[0]!, t: 2 };
  expect(handReleases([...p.schedule, extra, { ...extra }], p.schedule)).toEqual([extra]);
  expect(handReleases(p.schedule, p.schedule)).toEqual([]);
});

test("the table drawn from scratch stays roomy, then fits its traps", () => {
  const l = migrateProject(defaultProject()).layout;
  l.traps = l.traps.slice(0, 1).map((t) => ({ ...t, x: 0, z: 0 }));
  fitEnclosure(l, undefined, [2.4, 1.8]);
  expect([l.enclosure.width, l.enclosure.depth]).toEqual([2.4, 1.8]);
  l.traps.push({ ...l.traps[0]!, x: 2 });
  fitEnclosure(l, undefined, [2.4, 1.8]);
  expect(l.enclosure.width).toBeGreaterThan(4);
  l.traps.pop();
  fitEnclosure(l);
  expect(l.enclosure.width).toBeLessThan(1);
});
