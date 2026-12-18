import { TRAP_METAL, TRAP_WOOD } from "../core/settings";
import { HARDWARE, TRAP } from "../core/trapSpec";

/**
 * Rigid-body dynamics of the mousetrap bases.
 *
 * A trap base is a 30 g block of 96 × 46 × 9.5 mm. Havok cannot keep a body that light and thin
 * at rest on a plane at 240 Hz with its real inertia: the contact solver makes it creep and spin
 * on its own (see docs/PHYSICS.md). The bases are therefore integrated here, with an
 * impulse-based solver at ~1 kHz, and Havok only sees them as kinematic bodies following the
 * computed poses (so balls still bounce off moving bases exactly).
 *
 * Each base is a box with its 8 corners as contact points, against the table, the enclosure walls
 * and the other bases (corner of one inside the box of the other). The metal parts (springs, catch
 * arm, bar and cups, see HARDWARE) add contact spheres against the table, the walls and the ceiling,
 * so a trap lying upside down or on its side rests on them. External pushes (the bar's
 * reaction, balls in the cups, balls hitting the block) are accumulated as impulses at points and
 * applied at the start of the next step.
 */

const HALF_L = TRAP.baseLength / 2;
const HALF_W = TRAP.baseWidth / 2;
const HEIGHT = TRAP.baseHeight;
const HALF_H = HEIGHT * 0.5;
const FULL_L = TRAP.baseLength;
const FULL_W = TRAP.baseWidth;
/** Contacts are created when a corner is closer than this to a surface (speculative contacts). */
const CONTACT_MARGIN = 0.002;
/** Penetration tolerated without position correction (m). */
const SLOP = 1e-4;
/** Fraction of the penetration removed per substep. */
const BAUMGARTE = 0.2;
/** Normal approach speed under which impacts do not bounce (m/s). */
const BOUNCE_MIN = 0.15;
const ITERATIONS = 4;
/** Approach speed at which a moving base sets a resting one moving (m/s); slower pushes find it fixed. */
const WAKE_SPEED = 0.05;
/** Restitution of a wooden corner hitting a surface. */
export const BASE_RESTITUTION = 0.25;
/** Squared centre-to-centre reach beyond which two boxes cannot touch within CONTACT_MARGIN. */
const BOX_REACH = 2 * Math.hypot(HALF_L, HALF_W, HEIGHT) + CONTACT_MARGIN;
const BOX_REACH_SQ = BOX_REACH * BOX_REACH;
const HW_BASE = HARDWARE.base;
const HW_BAR = HARDWARE.bar;
const N_HW = (HW_BASE.length + HW_BAR.length) / 4;

/** One plane surface: n·p ≥ d is outside. */
export interface Plane {
  nx: number;
  ny: number;
  nz: number;
  d: number;
  friction: number;
}

// contact float record layout (body indices and flags live in separate typed arrays)
const C_N = 0; // normal (from B to A)
const C_RA = 3;
const C_RB = 6;
const C_T1 = 9;
const C_T2 = 12;
const C_KN = 15;
const C_KT1 = 16;
const C_KT2 = 17;
const C_TGT = 18;
const C_MU = 19;
const C_JN = 20;
const C_JT1 = 21;
const C_JT2 = 22;
const C_STRIDE = 23;

export class TrapBodies {
  n = 0;
  mass = 0.03;
  private invMass = 1 / 0.03;
  /** Inverse principal inertia (body frame). */
  readonly invI = new Float64Array(3);
  /** Linear velocity of the centre of mass and angular velocity (world). */
  v = new Float64Array(0);
  w = new Float64Array(0);
  /** Centre of mass in the base frame. */
  com = new Float64Array(0);
  /** Pending linear impulse and angular impulse about the centre of mass (world). */
  imp = new Float64Array(0);
  ang = new Float64Array(0);
  /** Resting bases hit by a moving one during the last step, and the base that hit each of them. */
  readonly woken: number[] = [];
  readonly wokenBy: number[] = [];
  gravity = 9.81;
  planes: Plane[] = [];
  /** Friction between two bases. */
  baseFriction = TRAP_WOOD.friction;
  /** Bar angle of each trap (rad, 0 = cocked): places the bar's metal parts. */
  barAngle: ArrayLike<number> = new Float32Array(0);

  // per-body cache for the current substep
  private rot = new Float64Array(0); // 9 per body
  private comW = new Float64Array(0); // 3 per body
  private orig = new Float64Array(0); // 3 per body (base origin = pos)
  private boxMid = new Float64Array(0); // 3 per body (box centre in world)
  private boxHalf = new Float64Array(0); // 3 per body (world AABB half-extents)
  private invIw = new Float64Array(0); // 9 per body (symmetric)
  private cornersW = new Float64Array(0); // 24 per body (8 world corners)
  private hwW = new Float64Array(0); // 3 per hardware sphere per body (world centres)
  private hwStamp = new Int32Array(0);
  private stamp = new Int32Array(0);
  private cornerStamp = new Int32Array(0);
  private stampNow = 0;
  private wokenStamp = new Int32Array(0);
  private wokenStampNow = 0;

  // contact buffers (SoA split between floats and integer ids/flags)
  private contactCap = 64;
  private contacts = new Float64Array(64 * C_STRIDE);
  private cA = new Int32Array(64);
  private cB = new Int32Array(64);
  private cBLive = new Uint8Array(64);
  private cWake = new Uint8Array(64);
  private nContacts = 0;

  // precomputed plane wood-plane friction & active plane scratch list
  private planeMu = new Float64Array(16);
  private planeMuMetal = new Float64Array(16);
  private hitPlanes = new Int32Array(16);

  private readonly tmp = new Float64Array(3);
  private live = new Uint8Array(0);

  reset(n: number, mass: number, inertia: [number, number, number], comY: number): void {
    this.n = n;
    this.mass = mass;
    this.invMass = 1 / mass;
    this.invI[0] = 1 / inertia[0];
    this.invI[1] = 1 / inertia[1];
    this.invI[2] = 1 / inertia[2];
    this.v = new Float64Array(n * 3);
    this.w = new Float64Array(n * 3);
    this.com = new Float64Array(n * 3);
    for (let i = 0; i < n; i++) this.com[i * 3 + 1] = comY;
    this.imp = new Float64Array(n * 3);
    this.ang = new Float64Array(n * 3);
    this.rot = new Float64Array(n * 9);
    this.comW = new Float64Array(n * 3);
    this.orig = new Float64Array(n * 3);
    this.boxMid = new Float64Array(n * 3);
    this.boxHalf = new Float64Array(n * 3);
    this.invIw = new Float64Array(n * 9);
    this.cornersW = new Float64Array(n * 24);
    this.stamp = new Int32Array(n);
    this.cornerStamp = new Int32Array(n);
    this.hwW = new Float64Array(n * N_HW * 3);
    this.hwStamp = new Int32Array(n);
    this.stampNow = 0;
    this.wokenStamp = new Int32Array(n);
    this.wokenStampNow = 0;
    this.live = new Uint8Array(n);
    this.woken.length = 0;
    this.wokenBy.length = 0;
  }

  /** Centre of mass of base i in world space. */
  comWorld(i: number, pos: Float32Array, quat: Float32Array, out: Float64Array | number[]): void {
    const q = i * 4;
    rot3(quat[q]!, quat[q + 1]!, quat[q + 2]!, quat[q + 3]!, this.com[i * 3]!, this.com[i * 3 + 1]!, this.com[i * 3 + 2]!, out);
    out[0] = out[0]! + pos[i * 3]!;
    out[1] = out[1]! + pos[i * 3 + 1]!;
    out[2] = out[2]! + pos[i * 3 + 2]!;
  }

  /** Queue an impulse (N·s) applied at a world point. */
  addImpulse(
    i: number,
    pos: Float32Array,
    quat: Float32Array,
    px: number,
    py: number,
    pz: number,
    jx: number,
    jy: number,
    jz: number,
  ): void {
    const c = this.tmp;
    this.comWorld(i, pos, quat, c);
    const rx = px - c[0]!;
    const ry = py - c[1]!;
    const rz = pz - c[2]!;
    const i3 = i * 3;
    this.imp[i3] += jx;
    this.imp[i3 + 1] += jy;
    this.imp[i3 + 2] += jz;
    this.ang[i3] += ry * jz - rz * jy;
    this.ang[i3 + 1] += rz * jx - rx * jz;
    this.ang[i3 + 2] += rx * jy - ry * jx;
  }

  /** Queue an angular impulse (N·m·s, world). */
  addAngularImpulse(i: number, ax: number, ay: number, az: number): void {
    const i3 = i * 3;
    this.ang[i3] += ax;
    this.ang[i3 + 1] += ay;
    this.ang[i3 + 2] += az;
  }

  clearMotion(i: number): void {
    const i3 = i * 3;
    this.v[i3] = 0;
    this.v[i3 + 1] = 0;
    this.v[i3 + 2] = 0;
    this.w[i3] = 0;
    this.w[i3 + 1] = 0;
    this.w[i3 + 2] = 0;
    this.imp[i3] = 0;
    this.imp[i3 + 1] = 0;
    this.imp[i3 + 2] = 0;
    this.ang[i3] = 0;
    this.ang[i3 + 1] = 0;
    this.ang[i3 + 2] = 0;
  }

  /**
   * Advance the bases in `list` by h (in `nsub` substeps). `pairs` holds (i, j) couples of bases
   * that may touch during the step; j may be a frozen base, which then acts as a fixed obstacle and
   * gets the reaction queued (it is reported in `woken`). Poses are updated in place.
   */
  step(
    list: readonly number[],
    count: number,
    h: number,
    nsub: number,
    pos: Float32Array,
    quat: Float32Array,
    pairs: readonly number[],
    nPairs: number,
  ): void {
    const hs = h / nsub;
    const v = this.v;
    const w = this.w;
    const live = this.live;
    const im = this.invMass;
    const ghs = this.gravity * hs;
    this.woken.length = 0;
    this.wokenBy.length = 0;
    this.wokenStampNow++;

    // Precompute combined wood-plane friction for this step.
    const planes = this.planes;
    const nPlanes = planes.length;
    if (nPlanes > this.planeMu.length) {
      this.planeMu = new Float64Array(nPlanes);
      this.planeMuMetal = new Float64Array(nPlanes);
      this.hitPlanes = new Int32Array(nPlanes);
    }
    const wf = TRAP_WOOD.friction;
    const mf = TRAP_METAL.friction;
    for (let p = 0; p < nPlanes; p++) {
      this.planeMu[p] = Math.sqrt(wf * planes[p]!.friction);
      this.planeMuMetal[p] = Math.sqrt(mf * planes[p]!.friction);
    }

    // One fresh stamp for the entire step: moving bodies invalidate their own stamp in integrate(),
    // while static neighbour obstacles stay cached across all substeps.
    this.stampNow++;
    const imp = this.imp;
    const ang = this.ang;
    const invIw = this.invIw;
    for (let k = 0; k < count; k++) {
      const i = list[k]!;
      live[i] = 1;
      this.cache(i, pos, quat);
      const i3 = i * 3;
      const ix = imp[i3]!;
      const iy = imp[i3 + 1]!;
      const iz = imp[i3 + 2]!;
      if (ix !== 0 || iy !== 0 || iz !== 0) {
        v[i3] += ix * im;
        v[i3 + 1] += iy * im;
        v[i3 + 2] += iz * im;
        imp[i3] = imp[i3 + 1] = imp[i3 + 2] = 0;
      }
      const ax = ang[i3]!;
      const ay = ang[i3 + 1]!;
      const az = ang[i3 + 2]!;
      if (ax !== 0 || ay !== 0 || az !== 0) {
        const o = i * 9;
        w[i3] += invIw[o]! * ax + invIw[o + 1]! * ay + invIw[o + 2]! * az;
        w[i3 + 1] += invIw[o + 3]! * ax + invIw[o + 4]! * ay + invIw[o + 5]! * az;
        w[i3 + 2] += invIw[o + 6]! * ax + invIw[o + 7]! * ay + invIw[o + 8]! * az;
        ang[i3] = ang[i3 + 1] = ang[i3 + 2] = 0;
      }
    }

    const mid = this.boxMid;
    const half = this.boxHalf;
    const cw = this.comW;
    for (let s = 0; s < nsub; s++) {
      for (let k = 0; k < count; k++) {
        const i = list[k]!;
        if (s > 0) this.cache(i, pos, quat);
        v[i * 3 + 1] -= ghs;
      }
      this.nContacts = 0;
      for (let k = 0; k < count; k++) {
        this.planeContacts(list[k]!, hs, nPlanes);
        this.hardwareContacts(list[k]!, hs, nPlanes);
      }
      for (let p = 0; p < nPairs; p++) {
        const a = pairs[p * 2]!;
        const b = pairs[p * 2 + 1]!;
        this.cache(a, pos, quat);
        this.cache(b, pos, quat);
        const a3 = a * 3;
        const b3 = b * 3;
        // Exact conservative world-AABB overlap test with CONTACT_MARGIN
        if (
          Math.abs(mid[a3]! - mid[b3]!) > half[a3]! + half[b3]! + CONTACT_MARGIN ||
          Math.abs(mid[a3 + 1]! - mid[b3 + 1]!) > half[a3 + 1]! + half[b3 + 1]! + CONTACT_MARGIN ||
          Math.abs(mid[a3 + 2]! - mid[b3 + 2]!) > half[a3 + 2]! + half[b3 + 2]! + CONTACT_MARGIN
        )
          continue;
        const dcx = cw[a3]! - cw[b3]!;
        const dcy = cw[a3 + 1]! - cw[b3 + 1]!;
        const dcz = cw[a3 + 2]! - cw[b3 + 2]!;
        if (dcx * dcx + dcy * dcy + dcz * dcz > BOX_REACH_SQ) continue;
        this.boxContacts(a, b, hs);
        this.boxContacts(b, a, hs);
      }
      this.solve();
      for (let k = 0; k < count; k++) this.integrate(list[k]!, hs, pos, quat);
    }
    for (let k = 0; k < count; k++) live[list[k]!] = 0;
  }

  /** Rotation matrix, world origin, world centre of mass, world AABB and symmetric world inverse inertia. */
  private cache(i: number, pos: Float32Array, quat: Float32Array): void {
    if (this.stamp[i] === this.stampNow) return;
    this.stamp[i] = this.stampNow;
    const q = i * 4;
    const x = quat[q]!,
      y = quat[q + 1]!,
      z = quat[q + 2]!,
      ww = quat[q + 3]!;
    const xx = x * x,
      yy = y * y,
      zz = z * z;
    const xy = x * y,
      xz = x * z,
      yz = y * z;
    const xw = x * ww,
      yw = y * ww,
      zw = z * ww;
    const r0 = 1 - 2 * (yy + zz);
    const r1 = 2 * (xy - zw);
    const r2 = 2 * (xz + yw);
    const r3 = 2 * (xy + zw);
    const r4 = 1 - 2 * (xx + zz);
    const r5 = 2 * (yz - xw);
    const r6 = 2 * (xz - yw);
    const r7 = 2 * (yz + xw);
    const r8 = 1 - 2 * (xx + yy);
    const r = this.rot;
    const o = i * 9;
    r[o] = r0;
    r[o + 1] = r1;
    r[o + 2] = r2;
    r[o + 3] = r3;
    r[o + 4] = r4;
    r[o + 5] = r5;
    r[o + 6] = r6;
    r[o + 7] = r7;
    r[o + 8] = r8;

    const i3 = i * 3;
    const px = pos[i3]!;
    const py = pos[i3 + 1]!;
    const pz = pos[i3 + 2]!;
    this.orig[i3] = px;
    this.orig[i3 + 1] = py;
    this.orig[i3 + 2] = pz;

    const c = this.com;
    const cx = c[i3]!,
      cy = c[i3 + 1]!,
      cz = c[i3 + 2]!;
    this.comW[i3] = px + r0 * cx + r1 * cy + r2 * cz;
    this.comW[i3 + 1] = py + r3 * cx + r4 * cy + r5 * cz;
    this.comW[i3 + 2] = pz + r6 * cx + r7 * cy + r8 * cz;

    // World AABB of the box (centre + half-extents)
    this.boxMid[i3] = px + r1 * HALF_H;
    this.boxMid[i3 + 1] = py + r4 * HALF_H;
    this.boxMid[i3 + 2] = pz + r7 * HALF_H;
    this.boxHalf[i3] = Math.abs(r0) * HALF_L + Math.abs(r1) * HALF_H + Math.abs(r2) * HALF_W;
    this.boxHalf[i3 + 1] = Math.abs(r3) * HALF_L + Math.abs(r4) * HALF_H + Math.abs(r5) * HALF_W;
    this.boxHalf[i3 + 2] = Math.abs(r6) * HALF_L + Math.abs(r7) * HALF_H + Math.abs(r8) * HALF_W;

    // Symmetric I⁻¹_world = R diag(invI) Rᵀ (6 unique entries)
    const a = this.invI[0]!,
      b = this.invI[1]!,
      d = this.invI[2]!;
    const a0 = r0 * a,
      b1 = r1 * b,
      d2 = r2 * d;
    const a3 = r3 * a,
      b4 = r4 * b,
      d5 = r5 * d;
    const a6 = r6 * a,
      b7 = r7 * b,
      d8 = r8 * d;
    const m01 = a0 * r3 + b1 * r4 + d2 * r5;
    const m02 = a0 * r6 + b1 * r7 + d2 * r8;
    const m12 = a3 * r6 + b4 * r7 + d5 * r8;
    const m = this.invIw;
    m[o] = a0 * r0 + b1 * r1 + d2 * r2;
    m[o + 1] = m01;
    m[o + 2] = m02;
    m[o + 3] = m01;
    m[o + 4] = a3 * r3 + b4 * r4 + d5 * r5;
    m[o + 5] = m12;
    m[o + 6] = m02;
    m[o + 7] = m12;
    m[o + 8] = a6 * r6 + b7 * r7 + d8 * r8;
  }

  /** Lazily compute the 8 world-space corner positions of base i once per pose. */
  private ensureCorners(i: number): void {
    if (this.cornerStamp[i] === this.stampNow) return;
    this.cornerStamp[i] = this.stampNow;
    const r = this.rot;
    const o = i * 9;
    const r0 = r[o]!,
      r1 = r[o + 1]!,
      r2 = r[o + 2]!;
    const r3 = r[o + 3]!,
      r4 = r[o + 4]!,
      r5 = r[o + 5]!;
    const r6 = r[o + 6]!,
      r7 = r[o + 7]!,
      r8 = r[o + 8]!;
    const i3 = i * 3;
    // Corner 0: (-HALF_L, 0, -HALF_W)
    const p0x = this.orig[i3]! - r0 * HALF_L - r2 * HALF_W;
    const p0y = this.orig[i3 + 1]! - r3 * HALF_L - r5 * HALF_W;
    const p0z = this.orig[i3 + 2]! - r6 * HALF_L - r8 * HALF_W;
    // Edge vectors in world space
    const exx = r0 * FULL_L,
      exy = r3 * FULL_L,
      exz = r6 * FULL_L;
    const eyx = r1 * HEIGHT,
      eyy = r4 * HEIGHT,
      eyz = r7 * HEIGHT;
    const ezx = r2 * FULL_W,
      ezy = r5 * FULL_W,
      ezz = r8 * FULL_W;
    const out = this.cornersW;
    const c = i * 24;
    // Order matches: for x of [-HALF_L, HALF_L], y of [0, HEIGHT], z of [-HALF_W, HALF_W]
    out[c] = p0x;
    out[c + 1] = p0y;
    out[c + 2] = p0z;
    out[c + 3] = p0x + ezx;
    out[c + 4] = p0y + ezy;
    out[c + 5] = p0z + ezz;
    const p2x = p0x + eyx,
      p2y = p0y + eyy,
      p2z = p0z + eyz;
    out[c + 6] = p2x;
    out[c + 7] = p2y;
    out[c + 8] = p2z;
    out[c + 9] = p2x + ezx;
    out[c + 10] = p2y + ezy;
    out[c + 11] = p2z + ezz;
    const p4x = p0x + exx,
      p4y = p0y + exy,
      p4z = p0z + exz;
    out[c + 12] = p4x;
    out[c + 13] = p4y;
    out[c + 14] = p4z;
    out[c + 15] = p4x + ezx;
    out[c + 16] = p4y + ezy;
    out[c + 17] = p4z + ezz;
    const p6x = p4x + eyx,
      p6y = p4y + eyy,
      p6z = p4z + eyz;
    out[c + 18] = p6x;
    out[c + 19] = p6y;
    out[c + 20] = p6z;
    out[c + 21] = p6x + ezx;
    out[c + 22] = p6y + ezy;
    out[c + 23] = p6z + ezz;
  }

  /** n·((I⁻¹ (r×n)) × r) */
  private angularMass(i: number, rx: number, ry: number, rz: number, nx: number, ny: number, nz: number): number {
    const cx = ry * nz - rz * ny;
    const cy = rz * nx - rx * nz;
    const cz = rx * ny - ry * nx;
    const m = this.invIw;
    const o = i * 9;
    const tx = m[o]! * cx + m[o + 1]! * cy + m[o + 2]! * cz;
    const ty = m[o + 3]! * cx + m[o + 4]! * cy + m[o + 5]! * cz;
    const tz = m[o + 6]! * cx + m[o + 7]! * cy + m[o + 8]! * cz;
    return nx * (ty * rz - tz * ry) + ny * (tz * rx - tx * rz) + nz * (tx * ry - ty * rx);
  }

  private planeContacts(i: number, hs: number, nPlanes: number): void {
    const i3 = i * 3;
    const mx = this.boxMid[i3]!,
      my = this.boxMid[i3 + 1]!,
      mz = this.boxMid[i3 + 2]!;
    const hx = this.boxHalf[i3]!,
      hy = this.boxHalf[i3 + 1]!,
      hz = this.boxHalf[i3 + 2]!;
    const planes = this.planes;
    const hits = this.hitPlanes;
    let nHit = 0;
    for (let p = 0; p < nPlanes; p++) {
      const pl = planes[p]!;
      const minDist =
        pl.nx * mx +
        pl.ny * my +
        pl.nz * mz -
        pl.d -
        (Math.abs(pl.nx) * hx + Math.abs(pl.ny) * hy + Math.abs(pl.nz) * hz);
      if (minDist <= CONTACT_MARGIN) hits[nHit++] = p;
    }
    if (nHit === 0) return;

    this.ensureCorners(i);
    const cw = this.comW;
    const cwx = cw[i3]!,
      cwy = cw[i3 + 1]!,
      cwz = cw[i3 + 2]!;
    const corners = this.cornersW;
    const c0 = i * 24;
    const planeMu = this.planeMu;

    if (nHit === 1) {
      const p = hits[0]!;
      const pl = planes[p]!;
      const nx = pl.nx,
        ny = pl.ny,
        nz = pl.nz,
        d = pl.d;
      const mu = planeMu[p]!;
      if (nx === 0 && ny === 1 && nz === 0) {
        // Common floor fast path: dist = py - d, n = (0,1,0), t1 = (0,0,-1), t2 = (-1,0,0)
        for (let k = 0; k < 24; k += 3) {
          const py = corners[c0 + k + 1]!;
          const dist = py - d;
          if (dist > CONTACT_MARGIN) continue;
          const px = corners[c0 + k]!;
          const pz = corners[c0 + k + 2]!;
          this.addFloorContact(i, px - cwx, py - cwy, pz - cwz, dist, mu, hs);
        }
      } else {
        for (let k = 0; k < 24; k += 3) {
          const px = corners[c0 + k]!;
          const py = corners[c0 + k + 1]!;
          const pz = corners[c0 + k + 2]!;
          const dist = nx * px + ny * py + nz * pz - d;
          if (dist > CONTACT_MARGIN) continue;
          this.addContact(i, -1, nx, ny, nz, px - cwx, py - cwy, pz - cwz, 0, 0, 0, dist, mu, hs);
        }
      }
      return;
    }

    for (let k = 0; k < 24; k += 3) {
      const px = corners[c0 + k]!;
      const py = corners[c0 + k + 1]!;
      const pz = corners[c0 + k + 2]!;
      const rx = px - cwx;
      const ry = py - cwy;
      const rz = pz - cwz;
      for (let hi = 0; hi < nHit; hi++) {
        const p = hits[hi]!;
        const pl = planes[p]!;
        const dist = pl.nx * px + pl.ny * py + pl.nz * pz - pl.d;
        if (dist > CONTACT_MARGIN) continue;
        this.addContact(i, -1, pl.nx, pl.ny, pl.nz, rx, ry, rz, 0, 0, 0, dist, planeMu[p]!, hs);
      }
    }
  }

  /** World centres of base i's hardware spheres (fixed ones, then the bar's) once per pose. */
  private ensureHardware(i: number): void {
    if (this.hwStamp[i] === this.stampNow) return;
    this.hwStamp[i] = this.stampNow;
    const r = this.rot;
    const o = i * 9;
    const r0 = r[o]!,
      r1 = r[o + 1]!,
      r2 = r[o + 2]!;
    const r3 = r[o + 3]!,
      r4 = r[o + 4]!,
      r5 = r[o + 5]!;
    const r6 = r[o + 6]!,
      r7 = r[o + 7]!,
      r8 = r[o + 8]!;
    const i3 = i * 3;
    const ox = this.orig[i3]!,
      oy = this.orig[i3 + 1]!,
      oz = this.orig[i3 + 2]!;
    const th = this.barAngle[i] ?? 0;
    const c = Math.cos(th);
    const s = Math.sin(th);
    const out = this.hwW;
    let w = i * N_HW * 3;
    const n = HW_BASE.length + HW_BAR.length;
    for (let k = 0; k < n; k += 4) {
      let x: number, y: number, z: number;
      if (k < HW_BASE.length) {
        x = HW_BASE[k]!;
        y = HW_BASE[k + 1]!;
        z = HW_BASE[k + 2]!;
      } else {
        // bar frame → trap frame: rotation about Z by −θ, then the pivot offset
        const j = k - HW_BASE.length;
        const bx = HW_BAR[j]!;
        const by = HW_BAR[j + 1]!;
        x = TRAP.pivotX + bx * c + by * s;
        y = TRAP.pivotY - bx * s + by * c;
        z = HW_BAR[j + 2]!;
      }
      out[w++] = ox + r0 * x + r1 * y + r2 * z;
      out[w++] = oy + r3 * x + r4 * y + r5 * z;
      out[w++] = oz + r6 * x + r7 * y + r8 * z;
    }
  }

  /** Hardware spheres of base i against the planes (table, walls, ceiling). */
  private hardwareContacts(i: number, hs: number, nPlanes: number): void {
    const r = this.rot;
    const o = i * 9;
    const i3 = i * 3;
    // Every sphere lies within HARDWARE.reach of the pivot axis centre.
    const px = this.orig[i3]! + r[o]! * TRAP.pivotX + r[o + 1]! * TRAP.pivotY;
    const py = this.orig[i3 + 1]! + r[o + 3]! * TRAP.pivotX + r[o + 4]! * TRAP.pivotY;
    const pz = this.orig[i3 + 2]! + r[o + 6]! * TRAP.pivotX + r[o + 7]! * TRAP.pivotY;
    const planes = this.planes;
    const hits = this.hitPlanes;
    let nHit = 0;
    for (let p = 0; p < nPlanes; p++) {
      const pl = planes[p]!;
      if (pl.nx * px + pl.ny * py + pl.nz * pz - pl.d - HARDWARE.reach <= CONTACT_MARGIN) hits[nHit++] = p;
    }
    if (nHit === 0) return;

    this.ensureHardware(i);
    const cw = this.comW;
    const cwx = cw[i3]!,
      cwy = cw[i3 + 1]!,
      cwz = cw[i3 + 2]!;
    const hw = this.hwW;
    const h0 = i * N_HW * 3;
    const muMetal = this.planeMuMetal;
    for (let k = 0; k < N_HW; k++) {
      const cx = hw[h0 + k * 3]!;
      const cy = hw[h0 + k * 3 + 1]!;
      const cz = hw[h0 + k * 3 + 2]!;
      const k4 = k * 4;
      const rad = k4 < HW_BASE.length ? HW_BASE[k4 + 3]! : HW_BAR[k4 - HW_BASE.length + 3]!;
      for (let hi = 0; hi < nHit; hi++) {
        const p = hits[hi]!;
        const pl = planes[p]!;
        const dist = pl.nx * cx + pl.ny * cy + pl.nz * cz - pl.d - rad;
        if (dist > CONTACT_MARGIN) continue;
        // contact on the sphere's surface, facing the plane
        const qx = cx - pl.nx * rad - cwx;
        const qy = cy - pl.ny * rad - cwy;
        const qz = cz - pl.nz * rad - cwz;
        if (pl.nx === 0 && pl.ny === 1 && pl.nz === 0) this.addFloorContact(i, qx, qy, qz, dist, muMetal[p]!, hs);
        else this.addContact(i, -1, pl.nx, pl.ny, pl.nz, qx, qy, qz, 0, 0, 0, dist, muMetal[p]!, hs);
      }
    }
  }

  /** Corners of base a inside (or within the margin of) the box of base b. */
  private boxContacts(a: number, b: number, hs: number): void {
    this.ensureCorners(a);
    const r = this.rot;
    const ob = b * 9;
    const r0 = r[ob]!,
      r1 = r[ob + 1]!,
      r2 = r[ob + 2]!;
    const r3 = r[ob + 3]!,
      r4 = r[ob + 4]!,
      r5 = r[ob + 5]!;
    const r6 = r[ob + 6]!,
      r7 = r[ob + 7]!,
      r8 = r[ob + 8]!;
    const a3 = a * 3;
    const b3 = b * 3;
    const box = this.orig[b3]!;
    const boy = this.orig[b3 + 1]!;
    const boz = this.orig[b3 + 2]!;
    const cw = this.comW;
    const cax = cw[a3]!,
      cay = cw[a3 + 1]!,
      caz = cw[a3 + 2]!;
    const cbx = cw[b3]!,
      cby = cw[b3 + 1]!,
      cbz = cw[b3 + 2]!;
    const corners = this.cornersW;
    const c0 = a * 24;
    const m = CONTACT_MARGIN;
    const limX = HALF_L + m;
    const limZ = HALF_W + m;
    const limY = HEIGHT + m;
    const aLive = this.live[a] === 1;
    const mu = this.baseFriction;

    for (let k = 0; k < 24; k += 3) {
      const px = corners[c0 + k]!;
      const py = corners[c0 + k + 1]!;
      const pz = corners[c0 + k + 2]!;
      // corner in b's frame: Rᵀ (p − origin), checked axis by axis for early rejection
      const dx = px - box;
      const dy = py - boy;
      const dz = pz - boz;
      const ux = r0 * dx + r3 * dy + r6 * dz;
      if (ux < -limX || ux > limX) continue;
      const uz = r2 * dx + r5 * dy + r8 * dz;
      if (uz < -limZ || uz > limZ) continue;
      const uy = r1 * dx + r4 * dy + r7 * dz;
      if (uy < -m || uy > limY) continue;

      // face of least penetration
      let depth = HALF_L - ux;
      let f = 0;
      const d1 = ux + HALF_L;
      if (d1 < depth) {
        depth = d1;
        f = 1;
      }
      const d2 = HEIGHT - uy;
      if (d2 < depth) {
        depth = d2;
        f = 2;
      }
      if (uy < depth) {
        depth = uy;
        f = 3;
      }
      const d4 = HALF_W - uz;
      if (d4 < depth) {
        depth = d4;
        f = 4;
      }
      const d5 = uz + HALF_W;
      if (d5 < depth) {
        depth = d5;
        f = 5;
      }

      const ax = f >> 1;
      const sgn = f & 1 ? -1 : 1;
      // b's local axis `ax` (column of R) in world, pointing out of b
      const nx = r[ob + ax]! * sgn;
      const ny = r[ob + 3 + ax]! * sgn;
      const nz = r[ob + 6 + ax]! * sgn;
      const rax = px - cax;
      const ray = py - cay;
      const raz = pz - caz;
      const rbx = px - cbx;
      const rby = py - cby;
      const rbz = pz - cbz;
      // the moving body is always the first one of a contact
      if (aLive) this.addContact(a, b, nx, ny, nz, rax, ray, raz, rbx, rby, rbz, -depth, mu, hs);
      else this.addContact(b, a, -nx, -ny, -nz, rbx, rby, rbz, rax, ray, raz, -depth, mu, hs);
    }
  }

  private growContacts(): void {
    const cap = this.contactCap * 2;
    const nc = new Float64Array(cap * C_STRIDE);
    nc.set(this.contacts);
    this.contacts = nc;
    const na = new Int32Array(cap);
    na.set(this.cA);
    this.cA = na;
    const nb = new Int32Array(cap);
    nb.set(this.cB);
    this.cB = nb;
    const nl = new Uint8Array(cap);
    nl.set(this.cBLive);
    this.cBLive = nl;
    const nw = new Uint8Array(cap);
    nw.set(this.cWake);
    this.cWake = nw;
    this.contactCap = cap;
  }

  /** Fast path for floor contacts: b = -1, n = (0, 1, 0), t1 = (0, 0, -1), t2 = (-1, 0, 0). */
  private addFloorContact(a: number, rax: number, ray: number, raz: number, dist: number, mu: number, hs: number): void {
    const idx = this.nContacts;
    if (idx >= this.contactCap) this.growContacts();
    this.nContacts = idx + 1;
    const im = this.invMass;
    const m = this.invIw;
    const mo = a * 9;
    const m00 = m[mo]!,
      m01 = m[mo + 1]!,
      m02 = m[mo + 2]!;
    const m11 = m[mo + 4]!,
      m12 = m[mo + 5]!;
    const m22 = m[mo + 8]!;
    // n = (0,1,0): r × n = (-raz, 0, rax), angularMass = (r×n)ᵀ I⁻¹ (r×n)
    const kn = im + raz * raz * m00 - 2 * rax * raz * m02 + rax * rax * m22;
    // t1 = (0,0,-1): r × t1 = (-ray, rax, 0)
    const kt1 = im + ray * ray * m00 - 2 * rax * ray * m01 + rax * rax * m11;
    // t2 = (-1,0,0): r × t2 = (0, -raz, ray)
    const kt2 = im + raz * raz * m11 - 2 * ray * raz * m12 + ray * ray * m22;

    const a3 = a * 3;
    const vn = this.v[a3 + 1]! + this.w[a3 + 2]! * rax - this.w[a3]! * raz;
    let tgt: number;
    if (dist > 0) tgt = -dist / hs;
    else tgt = -dist > SLOP ? (BAUMGARTE * (-dist - SLOP)) / hs : 0;
    if (vn < -BOUNCE_MIN && dist + vn * hs < 0) tgt = Math.max(tgt, -BASE_RESTITUTION * vn);

    this.cA[idx] = a;
    this.cB[idx] = -1;
    this.cBLive[idx] = 0;
    this.cWake[idx] = 0;
    const c = this.contacts;
    const o = idx * C_STRIDE;
    c[o + C_N] = 0;
    c[o + C_N + 1] = 1;
    c[o + C_N + 2] = 0;
    c[o + C_RA] = rax;
    c[o + C_RA + 1] = ray;
    c[o + C_RA + 2] = raz;
    c[o + C_RB] = 0;
    c[o + C_RB + 1] = 0;
    c[o + C_RB + 2] = 0;
    c[o + C_T1] = 0;
    c[o + C_T1 + 1] = 0;
    c[o + C_T1 + 2] = -1;
    c[o + C_T2] = -1;
    c[o + C_T2 + 1] = 0;
    c[o + C_T2 + 2] = 0;
    c[o + C_KN] = 1 / kn;
    c[o + C_KT1] = 1 / kt1;
    c[o + C_KT2] = 1 / kt2;
    c[o + C_TGT] = tgt;
    c[o + C_MU] = mu;
    c[o + C_JN] = 0;
    c[o + C_JT1] = 0;
    c[o + C_JT2] = 0;
  }

  private addContact(
    a: number,
    b: number,
    nx: number,
    ny: number,
    nz: number,
    rax: number,
    ray: number,
    raz: number,
    rbx: number,
    rby: number,
    rbz: number,
    dist: number,
    mu: number,
    hs: number,
  ): void {
    const idx = this.nContacts;
    if (idx >= this.contactCap) this.growContacts();
    this.nContacts = idx + 1;
    const bLive = b >= 0 && this.live[b] === 1;
    const im = this.invMass;

    // tangent basis
    let t1x: number, t1y: number, t1z: number;
    if (Math.abs(nx) < 0.9) {
      t1x = 0;
      t1y = nz;
      t1z = -ny;
    } else {
      t1x = -nz;
      t1y = 0;
      t1z = nx;
    }
    const tl = 1 / Math.sqrt(t1x * t1x + t1y * t1y + t1z * t1z);
    t1x *= tl;
    t1y *= tl;
    t1z *= tl;
    const t2x = ny * t1z - nz * t1y;
    const t2y = nz * t1x - nx * t1z;
    const t2z = nx * t1y - ny * t1x;

    let kn = im + this.angularMass(a, rax, ray, raz, nx, ny, nz);
    let kt1 = im + this.angularMass(a, rax, ray, raz, t1x, t1y, t1z);
    let kt2 = im + this.angularMass(a, rax, ray, raz, t2x, t2y, t2z);
    if (bLive) {
      kn += im + this.angularMass(b, rbx, rby, rbz, nx, ny, nz);
      kt1 += im + this.angularMass(b, rbx, rby, rbz, t1x, t1y, t1z);
      kt2 += im + this.angularMass(b, rbx, rby, rbz, t2x, t2y, t2z);
    }

    // relative normal velocity now
    const v = this.v;
    const w = this.w;
    const a3 = a * 3;
    let vx = v[a3]! + w[a3 + 1]! * raz - w[a3 + 2]! * ray;
    let vy = v[a3 + 1]! + w[a3 + 2]! * rax - w[a3]! * raz;
    let vz = v[a3 + 2]! + w[a3]! * ray - w[a3 + 1]! * rax;
    if (bLive) {
      const b3 = b * 3;
      vx -= v[b3]! + w[b3 + 1]! * rbz - w[b3 + 2]! * rby;
      vy -= v[b3 + 1]! + w[b3 + 2]! * rbx - w[b3]! * rbz;
      vz -= v[b3 + 2]! + w[b3]! * rby - w[b3 + 1]! * rbx;
    }
    const vn = vx * nx + vy * ny + vz * nz;

    let tgt: number;
    if (dist > 0)
      tgt = -dist / hs; // speculative: may close the gap, not more
    else tgt = -dist > SLOP ? (BAUMGARTE * (-dist - SLOP)) / hs : 0;
    if (vn < -BOUNCE_MIN && dist + vn * hs < 0) tgt = Math.max(tgt, -BASE_RESTITUTION * vn);

    this.cA[idx] = a;
    this.cB[idx] = b;
    this.cBLive[idx] = bLive ? 1 : 0;
    this.cWake[idx] = b >= 0 && !bLive && vn < -WAKE_SPEED ? 1 : 0;
    const c = this.contacts;
    const o = idx * C_STRIDE;
    c[o + C_N] = nx;
    c[o + C_N + 1] = ny;
    c[o + C_N + 2] = nz;
    c[o + C_RA] = rax;
    c[o + C_RA + 1] = ray;
    c[o + C_RA + 2] = raz;
    c[o + C_RB] = rbx;
    c[o + C_RB + 1] = rby;
    c[o + C_RB + 2] = rbz;
    c[o + C_T1] = t1x;
    c[o + C_T1 + 1] = t1y;
    c[o + C_T1 + 2] = t1z;
    c[o + C_T2] = t2x;
    c[o + C_T2 + 1] = t2y;
    c[o + C_T2 + 2] = t2z;
    c[o + C_KN] = 1 / kn;
    c[o + C_KT1] = 1 / kt1;
    c[o + C_KT2] = 1 / kt2;
    c[o + C_TGT] = tgt;
    c[o + C_MU] = mu;
    c[o + C_JN] = 0;
    c[o + C_JT1] = 0;
    c[o + C_JT2] = 0;
  }

  private solve(): void {
    const nc = this.nContacts;
    if (!nc) return;
    const c = this.contacts;
    const cA = this.cA;
    const cB = this.cB;
    const cBLive = this.cBLive;
    const cWake = this.cWake;
    const v = this.v;
    const w = this.w;
    const invIw = this.invIw;
    const im = this.invMass;

    for (let it = 0; it < ITERATIONS; it++) {
      for (let k = 0; k < nc; k++) {
        const o = k * C_STRIDE;
        const a = cA[k]!;
        const a3 = a * 3;
        const oa = a * 9;
        const bLive = cBLive[k] === 1;
        const b = cB[k]!;
        const b3 = b * 3;
        const ob = b * 9;

        const rax = c[o + C_RA]!,
          ray = c[o + C_RA + 1]!,
          raz = c[o + C_RA + 2]!;
        const rbx = c[o + C_RB]!,
          rby = c[o + C_RB + 1]!,
          rbz = c[o + C_RB + 2]!;
        const nx = c[o + C_N]!,
          ny = c[o + C_N + 1]!,
          nz = c[o + C_N + 2]!;

        // Relative velocity at contact point (for normal impulse)
        let rvx = v[a3]! + w[a3 + 1]! * raz - w[a3 + 2]! * ray;
        let rvy = v[a3 + 1]! + w[a3 + 2]! * rax - w[a3]! * raz;
        let rvz = v[a3 + 2]! + w[a3]! * ray - w[a3 + 1]! * rax;
        if (bLive) {
          rvx -= v[b3]! + w[b3 + 1]! * rbz - w[b3 + 2]! * rby;
          rvy -= v[b3 + 1]! + w[b3 + 2]! * rbx - w[b3]! * rbz;
          rvz -= v[b3 + 2]! + w[b3]! * rby - w[b3 + 1]! * rbx;
        }

        const vn = rvx * nx + rvy * ny + rvz * nz;
        const old = c[o + C_JN]!;
        const jn = Math.max(0, old + (c[o + C_TGT]! - vn) * c[o + C_KN]!);
        c[o + C_JN] = jn;
        if (jn !== old) {
          const dj = jn - old;
          const jx = dj * nx;
          const jy = dj * ny;
          const jz = dj * nz;
          v[a3] += jx * im;
          v[a3 + 1] += jy * im;
          v[a3 + 2] += jz * im;
          const tax = ray * jz - raz * jy;
          const tay = raz * jx - rax * jz;
          const taz = rax * jy - ray * jx;
          w[a3] += invIw[oa]! * tax + invIw[oa + 1]! * tay + invIw[oa + 2]! * taz;
          w[a3 + 1] += invIw[oa + 3]! * tax + invIw[oa + 4]! * tay + invIw[oa + 5]! * taz;
          w[a3 + 2] += invIw[oa + 6]! * tax + invIw[oa + 7]! * tay + invIw[oa + 8]! * taz;
          if (bLive) {
            v[b3] -= jx * im;
            v[b3 + 1] -= jy * im;
            v[b3 + 2] -= jz * im;
            const tbx = rby * jz - rbz * jy;
            const tby = rbz * jx - rbx * jz;
            const tbz = rbx * jy - rby * jx;
            w[b3] -= invIw[ob]! * tbx + invIw[ob + 1]! * tby + invIw[ob + 2]! * tbz;
            w[b3 + 1] -= invIw[ob + 3]! * tbx + invIw[ob + 4]! * tby + invIw[ob + 5]! * tbz;
            w[b3 + 2] -= invIw[ob + 6]! * tbx + invIw[ob + 7]! * tby + invIw[ob + 8]! * tbz;
          }
          // Recompute relative velocity after normal push (for friction)
          rvx = v[a3]! + w[a3 + 1]! * raz - w[a3 + 2]! * ray;
          rvy = v[a3 + 1]! + w[a3 + 2]! * rax - w[a3]! * raz;
          rvz = v[a3 + 2]! + w[a3]! * ray - w[a3 + 1]! * rax;
          if (bLive) {
            rvx -= v[b3]! + w[b3 + 1]! * rbz - w[b3 + 2]! * rby;
            rvy -= v[b3 + 1]! + w[b3 + 2]! * rbx - w[b3]! * rbz;
            rvz -= v[b3 + 2]! + w[b3]! * rby - w[b3 + 1]! * rbx;
          }
        }

        // friction (circular cone)
        const lim = c[o + C_MU]! * jn;
        const o1 = c[o + C_JT1]!;
        const o2 = c[o + C_JT2]!;
        if (lim === 0 && o1 === 0 && o2 === 0) continue;

        const t1x = c[o + C_T1]!,
          t1y = c[o + C_T1 + 1]!,
          t1z = c[o + C_T1 + 2]!;
        const t2x = c[o + C_T2]!,
          t2y = c[o + C_T2 + 1]!,
          t2z = c[o + C_T2 + 2]!;
        const v1 = rvx * t1x + rvy * t1y + rvz * t1z;
        const v2 = rvx * t2x + rvy * t2y + rvz * t2z;
        let j1 = o1 - v1 * c[o + C_KT1]!;
        let j2 = o2 - v2 * c[o + C_KT2]!;
        const jl2 = j1 * j1 + j2 * j2;
        if (jl2 > lim * lim) {
          const f = lim / Math.sqrt(jl2);
          j1 *= f;
          j2 *= f;
        }
        c[o + C_JT1] = j1;
        c[o + C_JT2] = j2;
        const dj1 = j1 - o1;
        const dj2 = j2 - o2;
        if (dj1 !== 0 || dj2 !== 0) {
          // Apply combined tangential impulse dj1·t1 + dj2·t2 in one pass
          const jx = dj1 * t1x + dj2 * t2x;
          const jy = dj1 * t1y + dj2 * t2y;
          const jz = dj1 * t1z + dj2 * t2z;
          v[a3] += jx * im;
          v[a3 + 1] += jy * im;
          v[a3 + 2] += jz * im;
          const tax = ray * jz - raz * jy;
          const tay = raz * jx - rax * jz;
          const taz = rax * jy - ray * jx;
          w[a3] += invIw[oa]! * tax + invIw[oa + 1]! * tay + invIw[oa + 2]! * taz;
          w[a3 + 1] += invIw[oa + 3]! * tax + invIw[oa + 4]! * tay + invIw[oa + 5]! * taz;
          w[a3 + 2] += invIw[oa + 6]! * tax + invIw[oa + 7]! * tay + invIw[oa + 8]! * taz;
          if (bLive) {
            v[b3] -= jx * im;
            v[b3 + 1] -= jy * im;
            v[b3 + 2] -= jz * im;
            const tbx = rby * jz - rbz * jy;
            const tby = rbz * jx - rbx * jz;
            const tbz = rbx * jy - rby * jx;
            w[b3] -= invIw[ob]! * tbx + invIw[ob + 1]! * tby + invIw[ob + 2]! * tbz;
            w[b3 + 1] -= invIw[ob + 3]! * tbx + invIw[ob + 4]! * tby + invIw[ob + 5]! * tbz;
            w[b3 + 2] -= invIw[ob + 6]! * tbx + invIw[ob + 7]! * tby + invIw[ob + 8]! * tbz;
          }
        }
      }
    }

    // a resting base hit by a moving one gets the reaction at the start of its next step
    const ws = this.wokenStamp;
    const wNow = this.wokenStampNow;
    for (let k = 0; k < nc; k++) {
      if (!cWake[k]) continue;
      const o = k * C_STRIDE;
      const jn = c[o + C_JN]!;
      if (jn <= 0) continue;
      const a = cA[k]!;
      const b = cB[k]!;
      const nx = c[o + C_N]!,
        ny = c[o + C_N + 1]!,
        nz = c[o + C_N + 2]!;
      const jt1 = c[o + C_JT1]!;
      const jt2 = c[o + C_JT2]!;
      const jx = -(jn * nx + jt1 * c[o + C_T1]! + jt2 * c[o + C_T2]!);
      const jy = -(jn * ny + jt1 * c[o + C_T1 + 1]! + jt2 * c[o + C_T2 + 1]!);
      const jz = -(jn * nz + jt1 * c[o + C_T1 + 2]! + jt2 * c[o + C_T2 + 2]!);
      const rbx = c[o + C_RB]!,
        rby = c[o + C_RB + 1]!,
        rbz = c[o + C_RB + 2]!;
      const b3 = b * 3;
      this.imp[b3] += jx;
      this.imp[b3 + 1] += jy;
      this.imp[b3 + 2] += jz;
      this.ang[b3] += rby * jz - rbz * jy;
      this.ang[b3 + 1] += rbz * jx - rbx * jz;
      this.ang[b3 + 2] += rbx * jy - rby * jx;
      if (ws[b] !== wNow) {
        ws[b] = wNow;
        this.woken.push(b);
        this.wokenBy.push(a);
      }
    }
  }

  private integrate(i: number, hs: number, pos: Float32Array, quat: Float32Array): void {
    const i3 = i * 3;
    const q = i * 4;
    const v = this.v;
    const w = this.w;
    const cw = this.comW;
    const cx = cw[i3]! + v[i3]! * hs;
    const cy = cw[i3 + 1]! + v[i3 + 1]! * hs;
    const cz = cw[i3 + 2]! + v[i3 + 2]! * hs;
    const wx = w[i3]!,
      wy = w[i3 + 1]!,
      wz = w[i3 + 2]!;
    let qx = quat[q]!,
      qy = quat[q + 1]!,
      qz = quat[q + 2]!,
      qw = quat[q + 3]!;
    // exact rotation by ω·hs: q' = Δq ⊗ q
    const wl = Math.sqrt(wx * wx + wy * wy + wz * wz);
    if (wl > 1e-12) {
      const half = 0.5 * wl * hs;
      const s = Math.sin(half) / wl;
      const dx = wx * s,
        dy = wy * s,
        dz = wz * s,
        dw = Math.cos(half);
      const nx = dw * qx + dx * qw + dy * qz - dz * qy;
      const ny = dw * qy - dx * qz + dy * qw + dz * qx;
      const nz = dw * qz + dx * qy - dy * qx + dz * qw;
      const nw = dw * qw - dx * qx - dy * qy - dz * qz;
      const l = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz + nw * nw);
      qx = nx * l;
      qy = ny * l;
      qz = nz * l;
      qw = nw * l;
    }
    quat[q] = qx;
    quat[q + 1] = qy;
    quat[q + 2] = qz;
    quat[q + 3] = qw;
    const comx = this.com[i3]!,
      comy = this.com[i3 + 1]!,
      comz = this.com[i3 + 2]!;
    const tx = 2 * (qy * comz - qz * comy);
    const ty = 2 * (qz * comx - qx * comz);
    const tz = 2 * (qx * comy - qy * comx);
    pos[i3] = cx - (comx + qw * tx + (qy * tz - qz * ty));
    pos[i3 + 1] = cy - (comy + qw * ty + (qz * tx - qx * tz));
    pos[i3 + 2] = cz - (comz + qw * tz + (qx * ty - qy * tx));
    this.stamp[i] = -1;
    this.cornerStamp[i] = -1;
    this.hwStamp[i] = -1;
  }
}

/** Rotate (x, y, z) by the unit quaternion q. */
export function rot3(
  qx: number,
  qy: number,
  qz: number,
  qw: number,
  x: number,
  y: number,
  z: number,
  out: Float64Array | number[],
): void {
  const tx = 2 * (qy * z - qz * y);
  const ty = 2 * (qz * x - qx * z);
  const tz = 2 * (qx * y - qy * x);
  out[0] = x + qw * tx + (qy * tz - qz * ty);
  out[1] = y + qw * ty + (qz * tx - qx * tz);
  out[2] = z + qw * tz + (qx * ty - qy * tx);
}
