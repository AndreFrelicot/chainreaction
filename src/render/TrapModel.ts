import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { CreateCylinder } from "@babylonjs/core/Meshes/Builders/cylinderBuilder";
import { CreateGround } from "@babylonjs/core/Meshes/Builders/groundBuilder";
import { CreateLathe } from "@babylonjs/core/Meshes/Builders/latheBuilder";
import { CreateTube } from "@babylonjs/core/Meshes/Builders/tubeBuilder";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import type { Scene } from "@babylonjs/core/scene";
import { TRAP, ballSeatHeight } from "../core/trapSpec";

/**
 * Procedural, parametric model of a classic wooden mousetrap (visual only).
 * Produces separate meshes so each part can be thin-instanced with its own material:
 *  - base: rounded, chamfered pine slab (origin: trap origin)
 *  - metal: static wire work — springs, axle, staples, catch arm, trigger plate (origin: trap origin)
 *  - bar: the moving rectangular wire bar with cup arms (origin: pivot, cocked along -X)
 *  - cups: two concave ball supports riding on the bar (origin: pivot)
 * Detail level 0 (low) … 2 (high) controls tessellation.
 */
export interface TrapMeshes {
  base: Mesh;
  metal: Mesh;
  bar: Mesh;
  cups: Mesh;
  shadow: Mesh;
}

export function buildTrapMeshes(scene: Scene, detail: number): TrapMeshes {
  const d = Math.max(0, Math.min(2, detail));
  const seg = [4, 6, 8][d]!;
  const tubeSides = [4, 5, 6][d]!;

  // ---------------------------------------------------------------- wooden base
  const base = new Mesh("trapBase", scene);
  roundedSlab(TRAP.baseLength / 2, TRAP.baseHeight, TRAP.baseWidth / 2, 0.0045, 0.0013, [2, 3, 5][d]!).applyToMesh(base);

  // ---------------------------------------------------------------- static metal
  const parts: Mesh[] = [];
  const tube = (name: string, path: Vector3[], r: number) =>
    CreateTube(name, { path, radius: r, tessellation: tubeSides, cap: Mesh.CAP_ALL }, scene);

  // axle
  const axle = CreateCylinder(
    "axle",
    { height: TRAP.baseWidth - 0.004, diameter: 0.0016, tessellation: tubeSides },
    scene,
  );
  axle.rotation.x = Math.PI / 2;
  axle.position.set(TRAP.pivotX, TRAP.pivotY, 0);
  parts.push(axle);

  // two torsion springs coiled around the axle, with legs pressing on the base
  const coilR = 0.0032;
  const wire = 0.00065;
  const turns = 5;
  const pts = turns * [5, 7, 9][d]!;
  for (const side of [-1, 1]) {
    const path: Vector3[] = [];
    const z0 = side * 0.0065;
    const pitch = (side * 0.0125) / turns;
    // leg along the base toward the trigger side
    const legStart = new Vector3(TRAP.pivotX + 0.03, TRAP.baseHeight + wire, z0);
    path.push(legStart, new Vector3(TRAP.pivotX + 0.004, TRAP.baseHeight + wire, z0));
    for (let i = 0; i <= pts; i++) {
      const a = -Math.PI / 2 + (i / pts) * turns * Math.PI * 2;
      path.push(
        new Vector3(TRAP.pivotX + Math.cos(a) * coilR, TRAP.pivotY + Math.sin(a) * coilR, z0 + (i / pts) * pitch * turns),
      );
    }
    // second leg hooks under the bar
    const zEnd = z0 + pitch * turns;
    path.push(
      new Vector3(TRAP.pivotX - 0.004, TRAP.pivotY + 0.0006, zEnd),
      new Vector3(TRAP.pivotX - 0.012, TRAP.pivotY - 0.0004, side * (TRAP.barWidth / 2 - 0.001)),
    );
    parts.push(tube("spring", path, wire));
  }

  // staples holding the axle and the trigger
  const staple = (x: number, z: number, h: number, w: number, alongX: boolean) => {
    const p: Vector3[] = [];
    const n = 4;
    for (let i = 0; i <= n; i++) {
      const a = Math.PI - (i / n) * Math.PI;
      const ox = Math.cos(a) * w;
      const oy = Math.sin(a) * w * 0.8;
      p.push(alongX ? new Vector3(x + ox, h + oy, z) : new Vector3(x, h + oy, z + ox));
    }
    p.unshift(alongX ? new Vector3(x - w, TRAP.baseHeight - 0.0005, z) : new Vector3(x, TRAP.baseHeight - 0.0005, z - w));
    p.push(alongX ? new Vector3(x + w, TRAP.baseHeight - 0.0005, z) : new Vector3(x, TRAP.baseHeight - 0.0005, z + w));
    parts.push(tube("staple", p, 0.0006));
    // nail-head style fasteners
    for (const s of [-1, 1]) {
      const head = CreateCylinder("head", { height: 0.0005, diameter: 0.0024, tessellation: tubeSides }, scene);
      head.position.set(alongX ? x + s * w : x, TRAP.baseHeight + 0.00025, alongX ? z : z + s * w);
      parts.push(head);
    }
  };
  for (const z of [-(TRAP.baseWidth / 2 - 0.004), TRAP.baseWidth / 2 - 0.004]) staple(TRAP.pivotX, z, TRAP.pivotY, 0.0022, true);
  staple(TRAP.triggerX0 + 0.002, 0, TRAP.baseHeight + 0.0022, 0.003, false);

  // trigger plate (tinned steel) with a small raised pedal
  const plate = new Mesh("plate", scene);
  roundedSlab(
    (TRAP.triggerX1 - TRAP.triggerX0) / 2,
    TRAP.triggerThickness * 0.6,
    TRAP.triggerHalfZ,
    0.003,
    0.0003,
    3,
  ).applyToMesh(plate);
  plate.position.set((TRAP.triggerX0 + TRAP.triggerX1) / 2, TRAP.baseHeight + 0.0002, 0);
  parts.push(plate);
  const pedal = CreateCylinder(
    "pedal",
    { height: 0.0012, diameterTop: 0.012, diameterBottom: 0.016, tessellation: seg * 2 },
    scene,
  );
  pedal.position.set(TRAP.triggerX1 - 0.014, TRAP.baseHeight + TRAP.triggerThickness * 0.6 + 0.0006, 0);
  parts.push(pedal);

  // catch arm: holds the cocked bar
  parts.push(
    tube(
      "catch",
      [
        new Vector3(TRAP.triggerX0 + 0.002, TRAP.baseHeight + 0.0022, 0),
        new Vector3(TRAP.pivotX - 0.01, TRAP.pivotY + 0.0016, 0),
        new Vector3(TRAP.pivotX - TRAP.barLength + 0.002, TRAP.pivotY + 0.0016, 0),
        new Vector3(TRAP.pivotX - TRAP.barLength - 0.0025, TRAP.pivotY - 0.0004, 0),
      ],
      0.00075,
    ),
  );
  const metal = Mesh.MergeMeshes(parts, true, true)!;
  metal.name = "trapMetal";

  // ---------------------------------------------------------------- moving bar (local: pivot origin, along -X)
  const barParts: Mesh[] = [];
  const L = TRAP.barLength;
  const hw = TRAP.barWidth / 2;
  const rr = 0.004;
  const framePath: Vector3[] = [];
  framePath.push(new Vector3(0.0025, 0, -hw + 0.0015), new Vector3(0, 0, -hw));
  arcPts(framePath, -L + rr, -hw + rr, rr, -Math.PI / 2, -Math.PI, seg);
  arcPts(framePath, -L + rr, hw - rr, rr, Math.PI, Math.PI / 2, seg);
  framePath.push(new Vector3(0, 0, hw), new Vector3(0.0025, 0, hw - 0.0015));
  barParts.push(tube("barFrame", framePath, TRAP.wireRadius));
  // loops around the axle
  for (const z of [-hw + 0.0015, hw - 0.0015]) {
    const loop: Vector3[] = [];
    for (let i = 0; i <= seg; i++) {
      const a = (i / seg) * Math.PI * 1.7;
      loop.push(new Vector3(Math.cos(a) * 0.0025, Math.sin(a) * 0.0025, z + (i / seg) * 0.001));
    }
    barParts.push(tube("barLoop", loop, TRAP.wireRadius * 0.8));
  }
  // cup arms and posts
  for (const s of [-1, 1]) {
    barParts.push(
      tube(
        "cupArm",
        [
          new Vector3(-TRAP.cupDist - 0.004, 0, s * hw),
          new Vector3(-TRAP.cupDist, 0, s * TRAP.cupZ),
          new Vector3(-TRAP.cupDist + 0.004, 0, s * hw),
        ],
        TRAP.wireRadius * 0.8,
      ),
    );
    const post = CreateCylinder("post", { height: TRAP.cupHeight, diameter: 0.0022, tessellation: tubeSides }, scene);
    post.position.set(-TRAP.cupDist, TRAP.cupHeight / 2, s * TRAP.cupZ);
    barParts.push(post);
  }
  const bar = Mesh.MergeMeshes(barParts, true, true)!;
  bar.name = "trapBar";

  // ---------------------------------------------------------------- concave cups
  const seat = ballSeatHeight(0.02);
  const Rv = TRAP.cupBowlRadius;
  const rimR = TRAP.cupRimRadius;
  const profile: Vector3[] = [];
  const n = [4, 5, 6][d]!;
  const cupTess = [10, 14, 18][d]!;
  profile.push(new Vector3(0, -0.0006, 0));
  for (let i = 0; i <= n; i++) {
    const r = (i / n) * (rimR + 0.0007);
    profile.push(new Vector3(r, seat - Math.sqrt(Math.max(0, Rv * Rv - r * r)) - 0.0009, 0));
  }
  const rimY = seat - Math.sqrt(Rv * Rv - rimR * rimR);
  profile.push(new Vector3(rimR + 0.0006, rimY + 0.0004, 0));
  for (let i = n; i >= 0; i--) {
    const r = (i / n) * rimR;
    profile.push(new Vector3(Math.max(0.0001, r), seat - Math.sqrt(Math.max(0, Rv * Rv - r * r)), 0));
  }
  const cupParts: Mesh[] = [];
  for (const s of [-1, 1]) {
    const cup = CreateLathe(
      "cup",
      { shape: profile, tessellation: cupTess, sideOrientation: Mesh.FRONTSIDE },
      scene,
    );
    cup.position.set(-TRAP.cupDist, TRAP.cupHeight, s * TRAP.cupZ);
    cupParts.push(cup);
  }
  const cups = Mesh.MergeMeshes(cupParts, true, true)!;
  cups.name = "trapCups";

  // ---------------------------------------------------------------- soft contact shadow quad
  const shadow = CreateGround("trapShadow", { width: TRAP.baseLength * 1.6, height: TRAP.baseWidth * 2.1 }, scene);
  shadow.position.y = 0.0004;
  shadow.bakeCurrentTransformIntoVertices();

  for (const m of [base, metal, bar, cups, shadow]) {
    m.isPickable = false;
    m.alwaysSelectAsActiveMesh = true;
  }
  return { base, metal, bar, cups, shadow };
}

function arcPts(out: Vector3[], cx: number, cz: number, r: number, a0: number, a1: number, n: number): void {
  for (let i = 0; i <= n; i++) {
    const a = a0 + ((a1 - a0) * i) / n;
    out.push(new Vector3(cx + Math.cos(a) * r, 0, cz - Math.sin(a) * r));
  }
}

/**
 * Rounded rectangular slab with chamfered (beveled) top and bottom edges.
 * hx/hz half extents, h height, r vertical corner radius, b bevel size, n segments per corner.
 * UVs: top/bottom planar along X (wood grain), sides wrap.
 */
export function roundedSlab(hx: number, h: number, hz: number, r: number, b: number, n: number): VertexData {
  const outline: { x: number; z: number; nx: number; nz: number }[] = [];
  const corners: [number, number, number][] = [
    [hx - r, hz - r, 0],
    [-hx + r, hz - r, Math.PI / 2],
    [-hx + r, -hz + r, Math.PI],
    [hx - r, -hz + r, (3 * Math.PI) / 2],
  ];
  for (const [cx, cz, a0] of corners) {
    for (let i = 0; i <= n; i++) {
      const a = a0 + (i / n) * (Math.PI / 2);
      outline.push({ x: cx + Math.cos(a) * r, z: cz + Math.sin(a) * r, nx: Math.cos(a), nz: Math.sin(a) });
    }
  }
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const perim = outline.length;
  const uvOf = (x: number, z: number, y: number) => [(x + hx) / (2 * hx), ((z + hz) / (2 * hz)) * 0.35 + y * 4];

  // levels: [y, inset, normalY]
  const levels: [number, number][] = [
    [0, b],
    [b, 0],
    [h - b, 0],
    [h, b],
  ];
  const band = (l0: number, l1: number, ny: number) => {
    const start = positions.length / 3;
    for (const li of [l0, l1]) {
      const [y, inset] = levels[li]!;
      for (const p of outline) {
        positions.push(p.x - p.nx * inset, y, p.z - p.nz * inset);
        const len = Math.hypot(p.nx, ny, p.nz);
        normals.push(p.nx / len, ny / len, p.nz / len);
        const uv = uvOf(p.x, p.z, y);
        uvs.push(uv[0]!, uv[1]!);
      }
    }
    for (let i = 0; i < perim; i++) {
      const j = (i + 1) % perim;
      const a = start + i;
      const bb = start + j;
      const c = start + perim + i;
      const dd = start + perim + j;
      indices.push(a, bb, c, bb, dd, c);
    }
  };
  band(0, 1, -1);
  band(1, 2, 0);
  band(2, 3, 1);
  // caps
  for (const [li, ny] of [
    [3, 1],
    [0, -1],
  ] as const) {
    const [y, inset] = levels[li]!;
    const c = positions.length / 3;
    positions.push(0, y, 0);
    normals.push(0, ny, 0);
    const uvc = uvOf(0, 0, 0);
    uvs.push(uvc[0]!, uvc[1]!);
    for (const p of outline) {
      positions.push(p.x - p.nx * inset, y, p.z - p.nz * inset);
      normals.push(0, ny, 0);
      const uv = uvOf(p.x - p.nx * inset, p.z - p.nz * inset, 0);
      uvs.push(uv[0]!, uv[1]!);
    }
    for (let i = 0; i < perim; i++) {
      const j = (i + 1) % perim;
      if (ny > 0) indices.push(c, c + 1 + i, c + 1 + j);
      else indices.push(c, c + 1 + j, c + 1 + i);
    }
  }
  const vd = new VertexData();
  vd.positions = positions;
  vd.normals = normals;
  vd.uvs = uvs;
  vd.indices = indices;
  return vd;
}
