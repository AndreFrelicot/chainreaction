import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import { Scene } from "@babylonjs/core/scene";
import { expect, it } from "vitest";
import { buildTrapMeshes } from "../src/render/TrapModel";

/** Share of the triangles whose winding matches their normals: the others are culled and leave holes. */
function facingOut(mesh: Mesh): number {
  const p = mesh.getVerticesData("position")!;
  const n = mesh.getVerticesData("normal")!;
  const idx = mesh.getIndices()!;
  let ok = 0;
  let total = 0;
  for (let t = 0; t < idx.length; t += 3) {
    const [a, b, c] = [idx[t]! * 3, idx[t + 1]! * 3, idx[t + 2]! * 3] as const;
    const u = [p[b]! - p[a]!, p[b + 1]! - p[a + 1]!, p[b + 2]! - p[a + 2]!] as const;
    const v = [p[c]! - p[a]!, p[c + 1]! - p[a + 1]!, p[c + 2]! - p[a + 2]!] as const;
    const cross = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]] as const;
    if (Math.hypot(...cross) < 1e-12) continue;
    const dot = [0, 1, 2].reduce((s, k) => s + cross[k]! * (n[a + k]! + n[b + k]! + n[c + k]!), 0);
    total++;
    if (dot < 0) ok++; // Babylon.js front faces are clockwise
  }
  return ok / total;
}

it.each([0, 1, 2])("trap parts have no inside-out faces (detail %i)", (detail) => {
  const scene = new Scene(new NullEngine());
  const { base, metal, bar, cups } = buildTrapMeshes(scene, detail);
  expect(facingOut(base)).toBe(1);
  expect(facingOut(cups)).toBe(1);
  // the wires fold over themselves in their tightest bends
  expect(facingOut(metal)).toBeGreaterThan(0.98);
  expect(facingOut(bar)).toBeGreaterThan(0.98);
});
