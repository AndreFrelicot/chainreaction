import { Rng } from "../core/rng";
import { defaultEnclosure } from "../core/settings";
import { LAYOUT_VERSION, type LayoutDef, type TrapDef } from "../core/types";

/** Trap footprint (oriented rectangle in trap local frame), including resting balls. */
export const FOOTPRINT = { cx: -0.004, hx: 0.054, hz: 0.047 };

export const GENERATORS = [
  "grid",
  "hex",
  "rings",
  "spiral",
  "fibonacci",
  "spokes",
  "checkerboard",
  "random",
  "poisson",
  "clusters",
  "corridors",
  "maze",
  "islands",
  "wave",
  "gradient",
  "text",
  "image",
] as const;
export type GeneratorKind = (typeof GENERATORS)[number];

export const GENERATOR_LABELS: Record<GeneratorKind, string> = {
  grid: "Rectangular grid",
  hex: "Hexagonal grid",
  rings: "Concentric circles",
  spiral: "Archimedean spiral",
  fibonacci: "Fibonacci spiral",
  spokes: "Radial spokes",
  checkerboard: "Checkerboard",
  random: "Random uniform",
  poisson: "Poisson disk",
  clusters: "Clusters",
  corridors: "Corridors",
  maze: "Maze",
  islands: "Islands",
  wave: "Wave pattern",
  gradient: "Density gradient",
  text: "Custom text",
  image: "Image / SVG mask",
};

export type YawMode = "fixed" | "random" | "alternate" | "radial" | "inward" | "tangent" | "flow";

export interface GeneratorParams {
  kind: GeneratorKind;
  rows: number;
  cols: number;
  /** Target trap count for count-based generators. */
  count: number;
  spacingX: number;
  spacingZ: number;
  yawMode: YawMode;
  yawBase: number;
  yawJitter: number;
  posJitter: number;
  balls: number;
  color0: number;
  color1: number;
  /** Fraction of balls with the alternate color (0..1). */
  colorMix: number;
  seed: number;
  /** Generator-specific parameter (clusters count, spokes count, island count, wave amplitude…). */
  param: number;
  /** Area for count-based generators (m). */
  areaW: number;
  areaD: number;
  text: string;
  mask: Mask | null;
}

export interface Mask {
  width: number;
  height: number;
  /** Luminance 0..255, row-major. Dark pixels (<128) are filled. */
  data: Uint8Array;
}

export function defaultGeneratorParams(): GeneratorParams {
  return {
    kind: "grid",
    rows: 10,
    cols: 10,
    count: 100,
    spacingX: 0.125,
    spacingZ: 0.11,
    yawMode: "fixed",
    yawBase: 0,
    yawJitter: 0,
    posJitter: 0,
    balls: 2,
    color0: 0xf4f1ea,
    color1: 0xff7a1a,
    colorMix: 0,
    seed: 1,
    param: 4,
    areaW: 1.4,
    areaD: 1.4,
    text: "CHAIN",
    mask: null,
  };
}

interface Pt {
  x: number;
  z: number;
  yaw?: number;
}

export function generateLayout(p: GeneratorParams, name = GENERATOR_LABELS[p.kind]): LayoutDef {
  const rng = new Rng(p.seed);
  let pts: Pt[] = [];
  const sx = p.spacingX;
  const sz = p.spacingZ;
  const W = p.areaW;
  const D = p.areaD;
  switch (p.kind) {
    case "grid":
      pts = gridPts(p.rows, p.cols, sx, sz);
      break;
    case "hex":
      for (let r = 0; r < p.rows; r++)
        for (let c = 0; c < p.cols; c++)
          pts.push({
            x: (c - (p.cols - 1) / 2) * sx + (r % 2 ? sx / 2 : 0),
            z: (r - (p.rows - 1) / 2) * sz * 0.98,
          });
      break;
    case "checkerboard":
      pts = gridPts(p.rows, p.cols, sx * 0.75, sz).filter((_, i) => (Math.floor(i / p.cols) + (i % p.cols)) % 2 === 0);
      break;
    case "rings": {
      pts.push({ x: 0, z: 0 });
      const ringStep = Math.max(sx, sz) * 1.05;
      for (let k = 1; pts.length < p.count; k++) {
        const r = k * ringStep;
        if (k > 400) break;
        // along-ring spacing must clear the long side of the footprint whatever the orientation
        const n = Math.floor((2 * Math.PI * r) / (Math.max(sx, sz) * 1.02));
        const off = rng.next() * Math.PI * 2;
        for (let i = 0; i < n && pts.length < p.count; i++) {
          const a = off + (i / n) * Math.PI * 2;
          pts.push({ x: Math.cos(a) * r, z: Math.sin(a) * r });
        }
      }
      break;
    }
    case "spiral": {
      const b = (Math.max(sx, sz) * 1.08) / (2 * Math.PI);
      let th = 0.6;
      for (let i = 0; i < p.count; i++) {
        const r = b * th + sx * 0.6;
        pts.push({ x: Math.cos(th) * r, z: Math.sin(th) * r });
        th += (Math.max(sx, sz) * 1.02) / Math.max(r, 0.02);
      }
      break;
    }
    case "fibonacci": {
      // Phyllotaxis: neighbor distance ≈ 1.8·c must clear the trap footprint.
      const c = Math.max(sx, sz) * 0.66;
      const ga = Math.PI * (3 - Math.sqrt(5));
      for (let i = 0; i < p.count; i++) {
        const r = c * Math.sqrt(i + 0.5);
        pts.push({ x: Math.cos(i * ga) * r, z: Math.sin(i * ga) * r });
      }
      break;
    }
    case "spokes": {
      const n = Math.max(2, Math.round(p.param));
      pts.push({ x: 0, z: 0 });
      const perSpoke = Math.max(1, Math.ceil((p.count - 1) / n));
      for (let s = 0; s < n; s++) {
        const a = (s / n) * Math.PI * 2;
        // start far enough from the hub for neighboring spokes not to overlap
        const r0 = Math.max(sx * 1.2, (sx * 0.9 * n) / (2 * Math.PI));
        for (let k = 0; k < perSpoke; k++) pts.push({ x: Math.cos(a) * (r0 + k * sx), z: Math.sin(a) * (r0 + k * sx) });
      }
      break;
    }
    case "random":
      for (let i = 0; i < p.count * 25; i++) pts.push({ x: rng.range(-W / 2, W / 2), z: rng.range(-D / 2, D / 2) });
      break;
    case "poisson":
      pts = poisson(W, D, Math.max(sx, sz) * 1.02, rng, p.count);
      break;
    case "clusters": {
      const k = Math.max(1, Math.round(p.param));
      const centers = Array.from({ length: k }, () => ({
        x: rng.range(-W / 2.6, W / 2.6),
        z: rng.range(-D / 2.6, D / 2.6),
      }));
      for (let i = 0; i < p.count * 40 && pts.length < p.count * 3; i++) {
        const c = centers[i % k]!;
        const sd = Math.sqrt(p.count / k) * sx * 0.45;
        pts.push({ x: c.x + rng.normal(0, sd), z: c.z + rng.normal(0, sd) });
      }
      break;
    }
    case "corridors": {
      const lanes = Math.max(1, Math.round(p.param));
      const laneRows = 2;
      const rows = lanes * (laneRows + 1) - 1;
      for (let r = 0; r < rows; r++) {
        if (r % (laneRows + 1) === laneRows) continue;
        for (let c = 0; c < p.cols; c++)
          pts.push({
            x: (c - (p.cols - 1) / 2) * sx,
            z: (r - (rows - 1) / 2) * sz,
          });
      }
      break;
    }
    case "maze":
      pts = mazePts(p.rows, p.cols, sx, sz, rng);
      break;
    case "islands": {
      const k = Math.max(2, Math.round(p.param));
      const per = Math.max(1, Math.round(p.count / k));
      const side = Math.ceil(Math.sqrt(per));
      const ring = Math.min(W, D) * 0.3;
      for (let i = 0; i < k; i++) {
        const a = (i / k) * Math.PI * 2 + 0.3;
        const cx = k === 2 ? (i ? 1 : -1) * ring : Math.cos(a) * ring;
        const cz = k === 2 ? 0 : Math.sin(a) * ring;
        for (const q of gridPts(side, side, sx, sz))
          if (q.x * q.x + q.z * q.z <= (side * sx * 0.55) ** 2) pts.push({ x: cx + q.x, z: cz + q.z });
      }
      break;
    }
    case "wave": {
      const amp = p.param * 0.03;
      const wl = Math.max(0.2, p.cols * sx * 0.5);
      for (let r = 0; r < p.rows; r++)
        for (let c = 0; c < p.cols; c++) {
          const x = (c - (p.cols - 1) / 2) * sx;
          const k = (2 * Math.PI) / wl;
          pts.push({
            x,
            z: (r - (p.rows - 1) / 2) * sz + amp * Math.sin(k * x),
            yaw: -Math.atan(amp * k * Math.cos(k * x)),
          });
        }
      break;
    }
    case "gradient":
      for (const q of gridPts(p.rows, p.cols, sx, sz)) {
        const u = q.x / Math.max(1e-6, (p.cols - 1) * sx) + 0.5;
        if (rng.next() < 1 - u * 0.92) pts.push(q);
      }
      break;
    case "text":
    case "image":
      pts = maskPts(p.mask, W, D, sx, sz);
      break;
  }

  // Orientation
  for (const q of pts) {
    let yaw = p.yawBase;
    switch (p.yawMode) {
      case "random":
        yaw = rng.next() * Math.PI * 2;
        break;
      case "alternate":
        yaw = p.yawBase + (Math.round(q.x / sx + q.z / sz) % 2 ? Math.PI : 0);
        break;
      case "radial":
        yaw = p.yawBase + Math.atan2(-q.z, q.x);
        break;
      case "inward":
        yaw = p.yawBase + Math.atan2(-q.z, q.x) + Math.PI;
        break;
      case "tangent":
        yaw = p.yawBase + Math.atan2(-q.z, q.x) + Math.PI / 2;
        break;
      case "flow":
        yaw = p.yawBase + (q.yaw ?? 0);
        break;
      default:
        yaw = p.yawBase + (q.yaw ?? 0);
    }
    q.yaw = yaw + (p.yawJitter ? rng.normal(0, p.yawJitter) : 0);
    if (p.posJitter) {
      q.x += rng.normal(0, p.posJitter);
      q.z += rng.normal(0, p.posJitter);
    }
  }

  const traps: TrapDef[] = [];
  const hash = new SpatialHash(0.13);
  const limit = p.kind === "random" || p.kind === "clusters" ? p.count : Infinity;
  for (const q of pts) {
    if (traps.length >= limit) break;
    const t: TrapDef = {
      x: q.x,
      z: q.z,
      yaw: q.yaw ?? 0,
      balls: p.balls,
      colors: [rng.next() < p.colorMix ? p.color1 : p.color0, rng.next() < p.colorMix ? p.color1 : p.color0],
      sensitivity: 1,
      group: 0,
    };
    if (hash.overlaps(t, traps)) continue;
    hash.insert(t, traps.length);
    traps.push(t);
  }
  return fitEnclosure({
    version: LAYOUT_VERSION,
    name,
    seed: p.seed,
    traps,
    enclosure: defaultEnclosure(),
  });
}

function gridPts(rows: number, cols: number, sx: number, sz: number): Pt[] {
  const out: Pt[] = [];
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) out.push({ x: (c - (cols - 1) / 2) * sx, z: (r - (rows - 1) / 2) * sz });
  return out;
}

function poisson(W: number, D: number, r: number, rng: Rng, max: number): Pt[] {
  const cell = r / Math.SQRT2;
  const gw = Math.ceil(W / cell);
  const gd = Math.ceil(D / cell);
  const grid = new Int32Array(gw * gd).fill(-1);
  const pts: Pt[] = [];
  const active: number[] = [];
  const add = (x: number, z: number) => {
    pts.push({ x, z });
    active.push(pts.length - 1);
    grid[Math.floor((z + D / 2) / cell) * gw + Math.floor((x + W / 2) / cell)] = pts.length - 1;
  };
  add(rng.range(-W / 4, W / 4), rng.range(-D / 4, D / 4));
  while (active.length && pts.length < max) {
    const ai = Math.floor(rng.next() * active.length);
    const p = pts[active[ai]!]!;
    let found = false;
    for (let k = 0; k < 30; k++) {
      const a = rng.next() * Math.PI * 2;
      const d = r * (1 + rng.next());
      const x = p.x + Math.cos(a) * d;
      const z = p.z + Math.sin(a) * d;
      if (x < -W / 2 || x >= W / 2 || z < -D / 2 || z >= D / 2) continue;
      const gx = Math.floor((x + W / 2) / cell);
      const gz = Math.floor((z + D / 2) / cell);
      let ok = true;
      for (let j = Math.max(0, gz - 2); j <= Math.min(gd - 1, gz + 2) && ok; j++)
        for (let i = Math.max(0, gx - 2); i <= Math.min(gw - 1, gx + 2); i++) {
          const q = grid[j * gw + i]!;
          if (q >= 0 && (pts[q]!.x - x) ** 2 + (pts[q]!.z - z) ** 2 < r * r) {
            ok = false;
            break;
          }
        }
      if (ok) {
        add(x, z);
        found = true;
        break;
      }
    }
    if (!found) active.splice(ai, 1);
  }
  return pts;
}

/** Depth-first maze on a coarse cell grid; traps fill the passages. */
function mazePts(rows: number, cols: number, sx: number, sz: number, rng: Rng): Pt[] {
  const R = Math.max(2, Math.floor(rows / 2));
  const C = Math.max(2, Math.floor(cols / 2));
  const GR = R * 2 + 1;
  const GC = C * 2 + 1;
  const open = new Uint8Array(GR * GC);
  const stack: [number, number][] = [[0, 0]];
  const seen = new Uint8Array(R * C);
  seen[0] = 1;
  open[1 * GC + 1] = 1;
  while (stack.length) {
    const [r, c] = stack[stack.length - 1]!;
    const nb = (
      [
        [r - 1, c],
        [r + 1, c],
        [r, c - 1],
        [r, c + 1],
      ] as [number, number][]
    ).filter(([a, b]) => a >= 0 && b >= 0 && a < R && b < C && !seen[a * C + b]);
    if (!nb.length) {
      stack.pop();
      continue;
    }
    const [nr, nc] = nb[Math.floor(rng.next() * nb.length)]!;
    seen[nr * C + nc] = 1;
    open[(nr * 2 + 1) * GC + nc * 2 + 1] = 1;
    open[(r + nr + 1) * GC + c + nc + 1] = 1;
    stack.push([nr, nc]);
  }
  const out: Pt[] = [];
  for (let r = 0; r < GR; r++)
    for (let c = 0; c < GC; c++) if (open[r * GC + c]) out.push({ x: (c - (GC - 1) / 2) * sx, z: (r - (GR - 1) / 2) * sz });
  return out;
}

function maskPts(mask: Mask | null, W: number, D: number, sx: number, sz: number): Pt[] {
  if (!mask) return [];
  const out: Pt[] = [];
  const aspect = mask.width / mask.height;
  let w = W;
  let d = W / aspect;
  if (d > D) {
    d = D;
    w = D * aspect;
  }
  for (let z = -d / 2 + sz / 2; z < d / 2; z += sz)
    for (let x = -w / 2 + sx / 2; x < w / 2; x += sx) {
      const u = Math.floor(((x + w / 2) / w) * mask.width);
      const v = Math.floor(((d / 2 - z) / d) * mask.height); // the top of the picture is the far side of the table
      if (mask.data[v * mask.width + u]! < 128) out.push({ x, z });
    }
  return out;
}

// ---------------------------------------------------------------- overlap tests

/** Oriented-rectangle (SAT) overlap test between two trap footprints. */
export function trapsOverlap(
  a: { x: number; z: number; yaw: number },
  b: { x: number; z: number; yaw: number },
  margin = 0.002,
): boolean {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  if (dx * dx + dz * dz > 0.03) return false;
  const ca = obb(a),
    cb = obb(b);
  const axes = [ca.ux, ca.uz, cb.ux, cb.uz];
  for (const ax of axes) {
    const pa = proj(ca, ax);
    const pb = proj(cb, ax);
    if (pa[1] + margin <= pb[0] || pb[1] + margin <= pa[0]) return false;
  }
  return true;
}

function obb(t: { x: number; z: number; yaw: number }) {
  const c = Math.cos(t.yaw);
  const s = Math.sin(t.yaw);
  // local +X → world (c, -s) (Babylon RotationY), local +Z → (s, c)
  const ux: [number, number] = [c, -s];
  const uz: [number, number] = [s, c];
  const cx = t.x + FOOTPRINT.cx * c;
  const cz = t.z - FOOTPRINT.cx * s;
  return { cx, cz, ux, uz };
}

function proj(o: ReturnType<typeof obb>, ax: [number, number]): [number, number] {
  const c = o.cx * ax[0] + o.cz * ax[1];
  const r =
    FOOTPRINT.hx * Math.abs(o.ux[0] * ax[0] + o.ux[1] * ax[1]) + FOOTPRINT.hz * Math.abs(o.uz[0] * ax[0] + o.uz[1] * ax[1]);
  return [c - r, c + r];
}

export class SpatialHash {
  private cells = new Map<number, number[]>();
  constructor(private size: number) {}
  private key(cx: number, cz: number) {
    return (cx + 32768) * 65536 + (cz + 32768);
  }
  insert(t: { x: number; z: number }, idx: number): void {
    const k = this.key(Math.floor(t.x / this.size), Math.floor(t.z / this.size));
    let arr = this.cells.get(k);
    if (!arr) this.cells.set(k, (arr = []));
    arr.push(idx);
  }
  query(x: number, z: number, out: number[]): number[] {
    out.length = 0;
    const cx = Math.floor(x / this.size);
    const cz = Math.floor(z / this.size);
    for (let i = -1; i <= 1; i++)
      for (let j = -1; j <= 1; j++) {
        const arr = this.cells.get(this.key(cx + i, cz + j));
        if (arr) out.push(...arr);
      }
    return out;
  }
  overlaps(t: TrapDef, traps: TrapDef[], ignore = -1): boolean {
    const near = this.query(t.x, t.z, []);
    for (const i of near) if (i !== ignore && trapsOverlap(t, traps[i]!)) return true;
    return false;
  }
}

/** Indices of traps that overlap another trap. */
export function findOverlaps(traps: TrapDef[]): Set<number> {
  const hash = new SpatialHash(0.13);
  traps.forEach((t, i) => hash.insert(t, i));
  const bad = new Set<number>();
  const tmp: number[] = [];
  traps.forEach((t, i) => {
    for (const j of hash.query(t.x, t.z, tmp)) if (j !== i && trapsOverlap(t, traps[j]!)) bad.add(i);
  });
  return bad;
}

/** Resize the enclosure around the layout (keeps it centered on the origin). */
/** Size the table to its traps; `min` is the smallest width and depth. */
export function fitEnclosure(layout: LayoutDef, margin = 0.22, min: [number, number] = [0.5, 0.5]): LayoutDef {
  const enc = layout.enclosure;
  if (!enc.autoFit) return layout;
  let mx = 0.15;
  let mz = 0.15;
  for (const t of layout.traps) {
    mx = Math.max(mx, Math.abs(t.x) + 0.06);
    mz = Math.max(mz, Math.abs(t.z) + 0.06);
  }
  enc.width = Math.max(min[0], round2(2 * (mx + margin)));
  enc.depth = Math.max(min[1], round2(2 * (mz + margin)));
  enc.height = Math.max(0.5, Math.min(1.2, round2(0.45 + 0.1 * Math.max(enc.width, enc.depth))));
  return layout;
}

function round2(v: number) {
  return Math.round(v * 100) / 100;
}

export function singleTrapLayout(): LayoutDef {
  return fitEnclosure({
    version: LAYOUT_VERSION,
    name: "Single trap",
    seed: 1,
    traps: [
      {
        x: 0,
        z: 0,
        yaw: 0,
        balls: 2,
        colors: [0xf4f1ea, 0xf4f1ea],
        sensitivity: 1,
        group: 0,
      },
    ],
    enclosure: defaultEnclosure(),
  });
}
