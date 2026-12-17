import type { LaunchDef, LayoutDef, PhysicsSettings } from "../core/types";
import { EventLog } from "../sim/EventLog";

/** Per-frame scalar statistics stored alongside the transforms. */
export const FRAME_STATS = ["airborne", "sleeping", "avgSpeed", "maxSpeed", "kinetic", "active"] as const;
export const N_FRAME_STATS = FRAME_STATS.length;

/**
 * Positions are quantized to int16. Recordings before version 3 used this fixed resolution
 * (0.0625 mm, ±2.05 m range), too small for the larger layouts.
 */
export const POS_Q = 1 / 16000;
const INV_32767 = 1 / 32767;
const PARKED = -32768;
/**
 * Recording format: 2 adds the pose of every trap base (bases move since they became rigid bodies);
 * 3 sizes the position quantum to the enclosure (header.posQ).
 */
export const RECORDING_VERSION = 3;

/**
 * Position quantum (m) whose int16 range covers every place a ball can be recorded in this layout:
 * the enclosure plus the 1.5 m margin past which the simulation parks escaped balls.
 */
export function posQuantum(layout: LayoutDef): number {
  const e = layout.enclosure;
  const reach = Math.max(2, e.width / 2 + 1.6, e.depth / 2 + 1.6, e.height + 0.5);
  return 1 / Math.floor(32000 / reach);
}

/**
 * Header with everything needed to rebuild visuals without the original simulation.
 */
export interface RecordingHeader {
  version: number;
  layout: LayoutDef;
  settings: PhysicsSettings;
  launches: LaunchDef[];
  nBalls: number;
  nTraps: number;
  nTrapBalls: number;
  ballRadius: number;
  sampleHz: number;
  keyEvery: number;
  ballColor: number[];
  ballHome: number[];
  barFinalAngle: number;
  /** Position quantum (m). Absent before version 3: POS_Q. */
  posQ?: number;
}

/**
 * A chunk of frames produced by the recorder (in the simulation worker) and appended to the
 * recording on the main thread. All arrays are transferable.
 */
export interface RecordingChunk {
  times: Float64Array;
  ballCounts: Uint32Array;
  ballIdx: Uint16Array;
  ballPos: Int16Array;
  ballQuat: Int16Array;
  trapCounts: Uint32Array;
  trapIdx: Uint16Array;
  trapAngle: Float32Array;
  trapState: Uint8Array;
  /** Base pose of each trap entry: position (int16, header.posQ) and orientation (int16, /32767). */
  trapPos: Int16Array;
  trapQuat: Int16Array;
  stats: Float32Array;
  events: {
    count: number;
    type: Uint8Array;
    t: Float64Array;
    a: Int32Array;
    b: Int32Array;
    c: Int32Array;
    x: Float32Array;
    y: Float32Array;
    z: Float32Array;
    v: Float32Array;
    g: Int16Array;
  };
}

class Grow<T extends Uint16Array | Int16Array | Float32Array | Uint8Array | Uint32Array | Float64Array> {
  arr: T;
  len = 0;
  constructor(
    private ctor: new (n: number) => T,
    cap = 1024,
  ) {
    this.arr = new ctor(cap);
  }
  reserve(n: number): void {
    if (this.len + n <= this.arr.length) return;
    let cap = this.arr.length * 2;
    while (cap < this.len + n) cap *= 2;
    const a = new this.ctor(cap);
    a.set(this.arr.subarray(0, this.len) as never);
    this.arr = a;
  }
  append(src: ArrayLike<number>): void {
    this.reserve(src.length);
    this.arr.set(src as never, this.len);
    this.len += src.length;
  }
  push(v: number): void {
    if (this.len >= this.arr.length) this.reserve(1);
    this.arr[this.len++] = v;
  }
  push3(a: number, b: number, c: number): void {
    if (this.len + 3 > this.arr.length) this.reserve(3);
    const o = this.len;
    this.arr[o] = a;
    this.arr[o + 1] = b;
    this.arr[o + 2] = c;
    this.len = o + 3;
  }
  push4(a: number, b: number, c: number, d: number): void {
    if (this.len + 4 > this.arr.length) this.reserve(4);
    const o = this.len;
    this.arr[o] = a;
    this.arr[o + 1] = b;
    this.arr[o + 2] = c;
    this.arr[o + 3] = d;
    this.len = o + 4;
  }
  bytes(): number {
    return this.arr.byteLength;
  }
}

/** Reconstructed state of a frame (or interpolated between frames). */
export class FrameState {
  t = 0;
  pos: Float32Array;
  quat: Float32Array;
  visible: Uint8Array;
  trapAngle: Float32Array;
  trapState: Uint8Array;
  /** Base pose of each trap: origin (bottom centre of the base) and orientation (x, y, z, w). */
  trapPos: Float32Array;
  trapQuat: Float32Array;
  constructor(nBalls: number, nTraps: number) {
    this.pos = new Float32Array(nBalls * 3);
    this.quat = new Float32Array(nBalls * 4);
    this.visible = new Uint8Array(nBalls);
    this.trapAngle = new Float32Array(nTraps);
    this.trapState = new Uint8Array(nTraps);
    this.trapPos = new Float32Array(nTraps * 3);
    this.trapQuat = new Float32Array(nTraps * 4);
  }
  copyFrom(o: FrameState): void {
    this.t = o.t;
    this.pos.set(o.pos);
    this.quat.set(o.quat);
    this.visible.set(o.visible);
    this.trapAngle.set(o.trapAngle);
    this.trapState.set(o.trapState);
    this.trapPos.set(o.trapPos);
    this.trapQuat.set(o.trapQuat);
  }
  /** Trap bases at their layout pose (on the table, turned by their yaw). */
  setLayoutPoses(layout: LayoutDef): void {
    layout.traps.forEach((t, i) => {
      this.trapPos[i * 3] = t.x;
      this.trapPos[i * 3 + 1] = 0;
      this.trapPos[i * 3 + 2] = t.z;
      this.trapQuat[i * 4] = 0;
      this.trapQuat[i * 4 + 1] = Math.sin(t.yaw / 2);
      this.trapQuat[i * 4 + 2] = 0;
      this.trapQuat[i * 4 + 3] = Math.cos(t.yaw / 2);
    });
  }
}

/**
 * Recorded simulation: delta-compressed frames of quantized transforms with periodic full keyframes,
 * plus the complete event log. Rendering only ever reads from a recording, so live view, replay,
 * scrubbing, reverse playback and export share one code path.
 */
export class Recording {
  header: RecordingHeader;
  frames = 0;
  private times = new Grow(Float64Array);
  private ballStart = new Grow(Uint32Array);
  private ballCount = new Grow(Uint32Array);
  private ballIdx = new Grow(Uint16Array, 8192);
  private ballPos = new Grow(Int16Array, 8192 * 3);
  private ballQuat = new Grow(Int16Array, 8192 * 4);
  private trapStart = new Grow(Uint32Array);
  private trapCount = new Grow(Uint32Array);
  private trapIdx = new Grow(Uint16Array);
  private trapAngle = new Grow(Float32Array);
  private trapStateArr = new Grow(Uint8Array);
  private statsArr = new Grow(Float32Array);
  private trapPosArr = new Grow(Int16Array);
  private trapQuatArr = new Grow(Int16Array);
  readonly events = new EventLog(4096);
  /** Simulation finished (settled or stopped). */
  complete = false;

  // reconstruction cache
  private cache: FrameState;
  private cacheFrame = -1;

  /** Position quantum of this recording (m). */
  readonly q: number;

  constructor(header: RecordingHeader) {
    this.header = header;
    this.q = header.posQ ?? POS_Q;
    this.cache = new FrameState(header.nBalls, header.nTraps);
    this.cache.setLayoutPoses(header.layout);
  }

  get duration(): number {
    return this.frames ? this.times.arr[this.frames - 1]! : 0;
  }

  timeOf(f: number): number {
    return this.times.arr[Math.max(0, Math.min(this.frames - 1, f))]!;
  }

  /** Frame index with time ≤ t. */
  frameAt(t: number): number {
    let lo = 0;
    let hi = this.frames - 1;
    if (hi < 0) return -1;
    if (t >= this.times.arr[hi]!) return hi;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.times.arr[mid]! <= t) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  stat(f: number, k: number): number {
    return this.statsArr.arr[f * N_FRAME_STATS + k]!;
  }

  appendChunk(c: RecordingChunk): void {
    const F = c.times.length;
    this.times.append(c.times);
    this.ballStart.reserve(F);
    this.ballCount.reserve(F);
    this.trapStart.reserve(F);
    this.trapCount.reserve(F);
    let bo = this.ballIdx.len;
    let to = this.trapIdx.len;
    const bStart = this.ballStart.arr;
    const bCount = this.ballCount.arr;
    const tStart = this.trapStart.arr;
    const tCount = this.trapCount.arr;
    const baseF = this.ballStart.len;
    for (let f = 0; f < F; f++) {
      const bc = c.ballCounts[f]!;
      const tc = c.trapCounts[f]!;
      bStart[baseF + f] = bo;
      bCount[baseF + f] = bc;
      bo += bc;
      tStart[baseF + f] = to;
      tCount[baseF + f] = tc;
      to += tc;
    }
    this.ballStart.len = baseF + F;
    this.ballCount.len = baseF + F;
    this.trapStart.len = baseF + F;
    this.trapCount.len = baseF + F;
    this.ballIdx.append(c.ballIdx);
    this.ballPos.append(c.ballPos);
    this.ballQuat.append(c.ballQuat);
    this.trapIdx.append(c.trapIdx);
    this.trapAngle.append(c.trapAngle);
    this.trapStateArr.append(c.trapState);
    this.trapPosArr.append(c.trapPos);
    this.trapQuatArr.append(c.trapQuat);
    this.statsArr.append(c.stats);
    const e = c.events;
    this.events.appendBatch(e.count, e.type, e.t, e.a, e.b, e.c, e.x, e.y, e.z, e.v, e.g);
    this.frames += F;
  }

  private applyFrame(f: number, s: FrameState): void {
    const q = this.q;
    const bs = this.ballStart.arr[f]!;
    const bc = this.ballCount.arr[f]!;
    const idx = this.ballIdx.arr;
    const bp = this.ballPos.arr;
    const bq = this.ballQuat.arr;
    const sVis = s.visible;
    const sPos = s.pos;
    const sQuat = s.quat;
    const bEnd = bs + bc;
    for (let k = bs; k < bEnd; k++) {
      const b = idx[k]!;
      const k3 = k * 3;
      const px = bp[k3]!;
      if (px === PARKED) {
        sVis[b] = 0;
        continue;
      }
      sVis[b] = 1;
      const b3 = b * 3;
      sPos[b3] = px * q;
      sPos[b3 + 1] = bp[k3 + 1]! * q;
      sPos[b3 + 2] = bp[k3 + 2]! * q;
      const b4 = b * 4;
      const k4 = k * 4;
      sQuat[b4] = bq[k4]! * INV_32767;
      sQuat[b4 + 1] = bq[k4 + 1]! * INV_32767;
      sQuat[b4 + 2] = bq[k4 + 2]! * INV_32767;
      sQuat[b4 + 3] = bq[k4 + 3]! * INV_32767;
    }
    const ts = this.trapStart.arr[f]!;
    const tc = this.trapCount.arr[f]!;
    const tIdx = this.trapIdx.arr;
    const tAng = this.trapAngle.arr;
    const tSt = this.trapStateArr.arr;
    const tp = this.trapPosArr.arr;
    const tq = this.trapQuatArr.arr;
    const sTAng = s.trapAngle;
    const sTSt = s.trapState;
    const sTPos = s.trapPos;
    const sTQuat = s.trapQuat;
    const tEnd = ts + tc;
    for (let k = ts; k < tEnd; k++) {
      const i = tIdx[k]!;
      sTAng[i] = tAng[k]!;
      sTSt[i] = tSt[k]!;
      const i3 = i * 3;
      const k3 = k * 3;
      sTPos[i3] = tp[k3]! * q;
      sTPos[i3 + 1] = tp[k3 + 1]! * q;
      sTPos[i3 + 2] = tp[k3 + 2]! * q;
      const i4 = i * 4;
      const k4 = k * 4;
      sTQuat[i4] = tq[k4]! * INV_32767;
      sTQuat[i4 + 1] = tq[k4 + 1]! * INV_32767;
      sTQuat[i4 + 2] = tq[k4 + 2]! * INV_32767;
      sTQuat[i4 + 3] = tq[k4 + 3]! * INV_32767;
    }
    s.t = this.times.arr[f]!;
  }

  /** Reconstruct the exact recorded state of frame f. Returns an internal buffer (do not keep). */
  stateAt(f: number): FrameState {
    f = Math.max(0, Math.min(this.frames - 1, f));
    const K = this.header.keyEvery;
    const key = Math.floor(f / K) * K;
    let from: number;
    if (this.cacheFrame >= key && this.cacheFrame <= f) from = this.cacheFrame + 1;
    else from = key;
    for (let g = from; g <= f; g++) this.applyFrame(g, this.cache);
    this.cacheFrame = f;
    return this.cache;
  }

  /**
   * Interpolated state at time t written into `out`: positions are lerped and orientations
   * slerped between the two recorded frames surrounding t. Trap states are taken from the earlier frame.
   */
  sample(t: number, out: FrameState): void {
    if (!this.frames) return;
    const f = this.frameAt(t);
    const a = this.stateAt(f);
    out.copyFrom(a);
    out.t = t;
    if (f + 1 >= this.frames) return;
    const t0 = this.times.arr[f]!;
    const t1 = this.times.arr[f + 1]!;
    const u = Math.max(0, Math.min(1, (t - t0) / Math.max(1e-9, t1 - t0)));
    if (u <= 0) return;
    // Only balls that change in frame f+1 need interpolation.
    const q = this.q;
    const bs = this.ballStart.arr[f + 1]!;
    const bc = this.ballCount.arr[f + 1]!;
    const idx = this.ballIdx.arr;
    const bp = this.ballPos.arr;
    const bq = this.ballQuat.arr;
    const aVis = a.visible;
    const aPos = a.pos;
    const oPos = out.pos;
    const aQuat = a.quat;
    const oQuat = out.quat;
    const bEnd = bs + bc;
    for (let k = bs; k < bEnd; k++) {
      const b = idx[k]!;
      const k3 = k * 3;
      const px = bp[k3]!;
      if (px === PARKED || !aVis[b]) continue;
      const b3 = b * 3;
      const p0 = aPos[b3]!;
      const p1 = aPos[b3 + 1]!;
      const p2 = aPos[b3 + 2]!;
      oPos[b3] = p0 + (px * q - p0) * u;
      oPos[b3 + 1] = p1 + (bp[k3 + 1]! * q - p1) * u;
      oPos[b3 + 2] = p2 + (bp[k3 + 2]! * q - p2) * u;
      slerpInto(aQuat, b * 4, bq, k * 4, u, oQuat);
    }
    const ts = this.trapStart.arr[f + 1]!;
    const tc = this.trapCount.arr[f + 1]!;
    const tIdx = this.trapIdx.arr;
    const tAng = this.trapAngle.arr;
    const tp = this.trapPosArr.arr;
    const tq = this.trapQuatArr.arr;
    const aTAng = a.trapAngle;
    const oTAng = out.trapAngle;
    const aTPos = a.trapPos;
    const oTPos = out.trapPos;
    const aTQuat = a.trapQuat;
    const oTQuat = out.trapQuat;
    const tEnd = ts + tc;
    for (let k = ts; k < tEnd; k++) {
      const i = tIdx[k]!;
      const a0 = aTAng[i]!;
      oTAng[i] = a0 + (tAng[k]! - a0) * u;
      const i3 = i * 3;
      const k3 = k * 3;
      const p0 = aTPos[i3]!;
      const p1 = aTPos[i3 + 1]!;
      const p2 = aTPos[i3 + 2]!;
      oTPos[i3] = p0 + (tp[k3]! * q - p0) * u;
      oTPos[i3 + 1] = p1 + (tp[k3 + 1]! * q - p1) * u;
      oTPos[i3 + 2] = p2 + (tp[k3 + 2]! * q - p2) * u;
      slerpInto(aTQuat, i * 4, tq, k * 4, u, oTQuat);
    }
  }

  /** Approximate memory used by the recording (bytes). */
  byteSize(): number {
    return (
      this.times.bytes() +
      this.ballStart.bytes() +
      this.ballCount.bytes() +
      this.ballIdx.bytes() +
      this.ballPos.bytes() +
      this.ballQuat.bytes() +
      this.trapStart.bytes() +
      this.trapCount.bytes() +
      this.trapIdx.bytes() +
      this.trapAngle.bytes() +
      this.trapStateArr.bytes() +
      this.trapPosArr.bytes() +
      this.trapQuatArr.bytes() +
      this.statsArr.bytes() +
      this.events.byteSize()
    );
  }

  /** Trim everything after time t (used when the simulation is restarted from a later edit). */
  get lastTime(): number {
    return this.duration;
  }

  // ---------------------------------------------------------------- serialization

  serialize(): Blob {
    const parts: BlobPart[] = [];
    const header = new TextEncoder().encode(JSON.stringify({ ...this.header, frames: this.frames, events: this.events.count }));
    const lenBuf = new Uint32Array([0x43524543, header.length]);
    parts.push(lenBuf, header);
    // align what follows on 4 bytes (the reader skips the same padding)
    const hpad = (4 - (header.length % 4)) % 4;
    if (hpad) parts.push(new Uint8Array(hpad));
    const add = (a: {
      arr: ArrayBufferView & { length: number; subarray(a: number, b: number): ArrayBufferView };
      len: number;
    }) => {
      parts.push(new Uint32Array([a.len]), a.arr.subarray(0, a.len) as unknown as BlobPart);
      // keep 4-byte alignment
      const pad = (4 - ((a.arr.subarray(0, a.len) as unknown as ArrayBufferView).byteLength % 4)) % 4;
      if (pad) parts.push(new Uint8Array(pad));
    };
    for (const g of this.growables()) add(g as never);
    const e = this.events;
    const evArrays = [e.type, e.t, e.a, e.b, e.c, e.x, e.y, e.z, e.v, e.g];
    for (const arr of evArrays) add({ arr: arr as never, len: e.count });
    return new Blob(parts, { type: "application/octet-stream" });
  }

  private growables() {
    return [
      this.times,
      this.ballStart,
      this.ballCount,
      this.ballIdx,
      this.ballPos,
      this.ballQuat,
      this.trapStart,
      this.trapCount,
      this.trapIdx,
      this.trapAngle,
      this.trapStateArr,
      this.statsArr,
      this.trapPosArr,
      this.trapQuatArr,
    ];
  }

  static async deserialize(buf: ArrayBuffer): Promise<Recording> {
    const u32 = new Uint32Array(buf, 0, 2);
    if (u32[0] !== 0x43524543) throw new Error("Not a Chain Reaction recording");
    const hlen = u32[1]!;
    const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, hlen))) as RecordingHeader & {
      frames: number;
      events: number;
    };
    const rec = new Recording(header);
    let off = 8 + hlen;
    off += (4 - (off % 4)) % 4;
    const view = new DataView(buf);
    const read = <T extends ArrayBufferView>(ctor: {
      new (b: ArrayBuffer, o: number, n: number): T;
      BYTES_PER_ELEMENT: number;
    }): T => {
      const n = view.getUint32(off, true);
      off += 4;
      const bytes = n * ctor.BYTES_PER_ELEMENT;
      // Zero-copy view when offset satisfies element alignment (always true for 1/2/4-byte elements).
      const out = off % ctor.BYTES_PER_ELEMENT === 0 ? new ctor(buf, off, n) : new ctor(buf.slice(off, off + bytes), 0, n);
      off += bytes + ((4 - (bytes % 4)) % 4);
      return out;
    };
    // version 1 recordings have no trap poses: the bases stay at their layout pose
    const v1 = (header.version ?? 1) < 2;
    const gs = rec.growables().slice(0, v1 ? 12 : 14);
    const ctors = [
      Float64Array,
      Uint32Array,
      Uint32Array,
      Uint16Array,
      Int16Array,
      Int16Array,
      Uint32Array,
      Uint32Array,
      Uint16Array,
      Float32Array,
      Uint8Array,
      Float32Array,
      Int16Array,
      Int16Array,
    ];
    gs.forEach((g, i) => (g as Grow<never>).append(read(ctors[i] as never) as never));
    if (v1) {
      const pose = new FrameState(0, header.nTraps);
      pose.setLayoutPoses(header.layout);
      const idx = rec.trapIdx;
      for (let k = 0; k < idx.len; k++) {
        const i = idx.arr[k]!;
        rec.trapPosArr.push3(
          Math.round(pose.trapPos[i * 3]! / rec.q),
          Math.round(pose.trapPos[i * 3 + 1]! / rec.q),
          Math.round(pose.trapPos[i * 3 + 2]! / rec.q),
        );
        const q = pose.trapQuat;
        rec.trapQuatArr.push4(
          Math.round(q[i * 4]! * 32767),
          Math.round(q[i * 4 + 1]! * 32767),
          Math.round(q[i * 4 + 2]! * 32767),
          Math.round(q[i * 4 + 3]! * 32767),
        );
      }
      rec.header.version = RECORDING_VERSION;
    }
    const e = rec.events;
    const evCtors = [
      Uint8Array,
      Float64Array,
      Int32Array,
      Int32Array,
      Int32Array,
      Float32Array,
      Float32Array,
      Float32Array,
      Float32Array,
      Int16Array,
    ];
    const evs = evCtors.map((c) => read(c as never) as unknown as ArrayLike<number>);
    e.appendBatch(header.events, evs[0]!, evs[1]!, evs[2]!, evs[3]!, evs[4]!, evs[5]!, evs[6]!, evs[7]!, evs[8]!, evs[9]!);
    rec.frames = header.frames;
    rec.complete = true;
    return rec;
  }
}

function slerpInto(qa: Float32Array, oa: number, qbq: Int16Array, ob: number, u: number, out: Float32Array): void {
  const ax = qa[oa]!,
    ay = qa[oa + 1]!,
    az = qa[oa + 2]!,
    aw = qa[oa + 3]!;
  let bx = qbq[ob]! * INV_32767,
    by = qbq[ob + 1]! * INV_32767,
    bz = qbq[ob + 2]! * INV_32767,
    bw = qbq[ob + 3]! * INV_32767;
  let d = ax * bx + ay * by + az * bz + aw * bw;
  if (d < 0) {
    d = -d;
    bx = -bx;
    by = -by;
    bz = -bz;
    bw = -bw;
  }
  let s0: number, s1: number;
  if (d > 0.9995) {
    s0 = 1 - u;
    s1 = u;
  } else {
    const th = Math.acos(d > 1 ? 1 : d);
    const invSn = 1 / Math.sin(th);
    s0 = Math.sin((1 - u) * th) * invSn;
    s1 = Math.sin(u * th) * invSn;
  }
  let x = s0 * ax + s1 * bx,
    y = s0 * ay + s1 * by,
    z = s0 * az + s1 * bz,
    w = s0 * aw + s1 * bw;
  const l = 1 / Math.sqrt(x * x + y * y + z * z + w * w);
  x *= l;
  y *= l;
  z *= l;
  w *= l;
  out[oa] = x;
  out[oa + 1] = y;
  out[oa + 2] = z;
  out[oa + 3] = w;
}

// ---------------------------------------------------------------- writer (simulation side)

export interface RecorderSource {
  nBalls: number;
  nTraps: number;
  time: number;
  ballPos: Float32Array;
  ballQuat: Float32Array;
  ballMode: Uint8Array;
  trapAngle: Float32Array;
  trapState: Uint8Array;
  trapPos: Float32Array;
  trapQuat: Float32Array;
}

/**
 * Captures frames from a running simulation and packs them into transferable chunks.
 * Only balls/traps that changed since the last captured frame are written (plus periodic keyframes).
 */
export class RecordingWriter {
  private lastPos: Int16Array;
  private lastQuat: Int16Array;
  private lastRawMode: Uint8Array;
  private lastRawPos: Float32Array;
  private lastRawQuat: Float32Array;
  private lastTrapAngle: Float32Array;
  private lastTrapState: Uint8Array;
  private lastTrapPos: Int16Array;
  private lastTrapQuat: Int16Array;
  private lastRawTrapPos: Float32Array;
  private lastRawTrapQuat: Float32Array;
  private frame = 0;
  private times: number[] = [];
  private ballCounts: number[] = [];
  private trapCounts: number[] = [];
  private ballIdx = new Grow(Uint16Array, 4096);
  private ballPos = new Grow(Int16Array, 4096 * 3);
  private ballQuat = new Grow(Int16Array, 4096 * 4);
  private trapIdx = new Grow(Uint16Array, 512);
  private trapAng = new Grow(Float32Array, 512);
  private trapSt = new Grow(Uint8Array, 512);
  private trapP = new Grow(Int16Array, 512 * 3);
  private trapQ = new Grow(Int16Array, 512 * 4);
  private stats = new Grow(Float32Array, 512);

  private readonly posMax: number;
  private readonly invQ: number;

  constructor(
    n: number,
    nTraps: number,
    private keyEvery: number,
    q: number = POS_Q,
  ) {
    this.posMax = 32767 * q;
    this.invQ = 1 / q;
    this.lastPos = new Int16Array(n * 3);
    this.lastQuat = new Int16Array(n * 4);
    this.lastRawMode = new Uint8Array(n).fill(255);
    this.lastRawPos = new Float32Array(n * 3).fill(NaN);
    this.lastRawQuat = new Float32Array(n * 4).fill(NaN);
    this.lastTrapAngle = new Float32Array(nTraps);
    this.lastTrapState = new Uint8Array(nTraps);
    this.lastTrapPos = new Int16Array(nTraps * 3);
    this.lastTrapQuat = new Int16Array(nTraps * 4);
    this.lastRawTrapPos = new Float32Array(nTraps * 3).fill(NaN);
    this.lastRawTrapQuat = new Float32Array(nTraps * 4).fill(NaN);
  }

  capture(src: RecorderSource, stats: ArrayLike<number>): void {
    const key = this.frame % this.keyEvery === 0;
    const force = key || this.frame === 0;
    const posMax = this.posMax;
    const negMax = -posMax;
    const invQ = this.invQ;

    let bc = 0;
    const nBalls = src.nBalls;
    const bMode = src.ballMode;
    const bPos = src.ballPos;
    const bQuat = src.ballQuat;
    const lp = this.lastPos;
    const lq = this.lastQuat;
    const lrm = this.lastRawMode;
    const lrp = this.lastRawPos;
    const lrq = this.lastRawQuat;
    for (let b = 0; b < nBalls; b++) {
      const m = bMode[b]!;
      const b3 = b * 3;
      const b4 = b * 4;
      if (!force && m === lrm[b]) {
        if (m === 0) continue;
        if (
          bPos[b3] === lrp[b3] &&
          bPos[b3 + 1] === lrp[b3 + 1] &&
          bPos[b3 + 2] === lrp[b3 + 2] &&
          bQuat[b4] === lrq[b4] &&
          bQuat[b4 + 1] === lrq[b4 + 1] &&
          bQuat[b4 + 2] === lrq[b4 + 2] &&
          bQuat[b4 + 3] === lrq[b4 + 3]
        ) {
          continue;
        }
      }
      let q0: number, q1: number, q2: number;
      let r0: number, r1: number, r2: number, r3: number;
      if (m === 0) {
        q0 = PARKED;
        q1 = 0;
        q2 = 0;
        r0 = 0;
        r1 = 0;
        r2 = 0;
        r3 = 32767;
      } else {
        const vx = bPos[b3]!;
        const vy = bPos[b3 + 1]!;
        const vz = bPos[b3 + 2]!;
        q0 = Math.round((vx < negMax ? negMax : vx > posMax ? posMax : vx) * invQ);
        q1 = Math.round((vy < negMax ? negMax : vy > posMax ? posMax : vy) * invQ);
        q2 = Math.round((vz < negMax ? negMax : vz > posMax ? posMax : vz) * invQ);
        const qx = bQuat[b4]!;
        const qy = bQuat[b4 + 1]!;
        const qz = bQuat[b4 + 2]!;
        const qw = bQuat[b4 + 3]!;
        const sc = qw < 0 ? -32767 : 32767;
        r0 = Math.round(qx * sc);
        r1 = Math.round(qy * sc);
        r2 = Math.round(qz * sc);
        r3 = Math.round(qw * sc);
        lrp[b3] = vx;
        lrp[b3 + 1] = vy;
        lrp[b3 + 2] = vz;
        lrq[b4] = qx;
        lrq[b4 + 1] = qy;
        lrq[b4 + 2] = qz;
        lrq[b4 + 3] = qw;
      }
      lrm[b] = m;
      const changed =
        force ||
        lp[b3] !== q0 ||
        lp[b3 + 1] !== q1 ||
        lp[b3 + 2] !== q2 ||
        Math.abs(lq[b4]! - r0) > 3 ||
        Math.abs(lq[b4 + 1]! - r1) > 3 ||
        Math.abs(lq[b4 + 2]! - r2) > 3 ||
        Math.abs(lq[b4 + 3]! - r3) > 3;
      if (!changed) continue;
      lp[b3] = q0;
      lp[b3 + 1] = q1;
      lp[b3 + 2] = q2;
      lq[b4] = r0;
      lq[b4 + 1] = r1;
      lq[b4 + 2] = r2;
      lq[b4 + 3] = r3;
      this.ballIdx.push(b);
      this.ballPos.push3(q0, q1, q2);
      this.ballQuat.push4(r0, r1, r2, r3);
      bc++;
    }

    let tc = 0;
    const nTraps = src.nTraps;
    const tAng = src.trapAngle;
    const tSt = src.trapState;
    const tPos = src.trapPos;
    const tQuat = src.trapQuat;
    const ltp = this.lastTrapPos;
    const ltq = this.lastTrapQuat;
    const lta = this.lastTrapAngle;
    const lts = this.lastTrapState;
    const lrtp = this.lastRawTrapPos;
    const lrtq = this.lastRawTrapQuat;
    for (let i = 0; i < nTraps; i++) {
      const a = tAng[i]!;
      const s = tSt[i]!;
      const i3 = i * 3;
      const i4 = i * 4;
      const px = tPos[i3]!;
      const py = tPos[i3 + 1]!;
      const pz = tPos[i3 + 2]!;
      const qx = tQuat[i4]!;
      const qy = tQuat[i4 + 1]!;
      const qz = tQuat[i4 + 2]!;
      const qw = tQuat[i4 + 3]!;
      if (
        !force &&
        a === lta[i] &&
        s === lts[i] &&
        px === lrtp[i3] &&
        py === lrtp[i3 + 1] &&
        pz === lrtp[i3 + 2] &&
        qx === lrtq[i4] &&
        qy === lrtq[i4 + 1] &&
        qz === lrtq[i4 + 2] &&
        qw === lrtq[i4 + 3]
      ) {
        continue;
      }
      lrtp[i3] = px;
      lrtp[i3 + 1] = py;
      lrtp[i3 + 2] = pz;
      lrtq[i4] = qx;
      lrtq[i4 + 1] = qy;
      lrtq[i4 + 2] = qz;
      lrtq[i4 + 3] = qw;
      const q0 = Math.round((px < negMax ? negMax : px > posMax ? posMax : px) * invQ);
      const q1 = Math.round((py < negMax ? negMax : py > posMax ? posMax : py) * invQ);
      const q2 = Math.round((pz < negMax ? negMax : pz > posMax ? posMax : pz) * invQ);
      const sc = qw < 0 ? -32767 : 32767;
      const r0 = Math.round(qx * sc);
      const r1 = Math.round(qy * sc);
      const r2 = Math.round(qz * sc);
      const r3 = Math.round(qw * sc);
      const moved =
        ltp[i3] !== q0 ||
        ltp[i3 + 1] !== q1 ||
        ltp[i3 + 2] !== q2 ||
        ltq[i4] !== r0 ||
        ltq[i4 + 1] !== r1 ||
        ltq[i4 + 2] !== r2 ||
        ltq[i4 + 3] !== r3;
      if (!force && !moved && a === lta[i] && s === lts[i]) continue;
      lta[i] = a;
      lts[i] = s;
      ltp[i3] = q0;
      ltp[i3 + 1] = q1;
      ltp[i3 + 2] = q2;
      ltq[i4] = r0;
      ltq[i4 + 1] = r1;
      ltq[i4 + 2] = r2;
      ltq[i4 + 3] = r3;
      this.trapIdx.push(i);
      this.trapAng.push(a);
      this.trapSt.push(s);
      this.trapP.push3(q0, q1, q2);
      this.trapQ.push4(r0, r1, r2, r3);
      tc++;
    }
    this.stats.append(stats);
    this.times.push(src.time);
    this.ballCounts.push(bc);
    this.trapCounts.push(tc);
    this.frame++;
  }

  get pendingFrames(): number {
    return this.times.length;
  }

  /** Flush captured frames together with the new events. */
  flush(events: EventLog, eventFrom: number): RecordingChunk {
    const n = events.count - eventFrom;
    const ev = {
      count: n,
      type: events.type.slice(eventFrom, events.count),
      t: events.t.slice(eventFrom, events.count),
      a: events.a.slice(eventFrom, events.count),
      b: events.b.slice(eventFrom, events.count),
      c: events.c.slice(eventFrom, events.count),
      x: events.x.slice(eventFrom, events.count),
      y: events.y.slice(eventFrom, events.count),
      z: events.z.slice(eventFrom, events.count),
      v: events.v.slice(eventFrom, events.count),
      g: events.g.slice(eventFrom, events.count),
    };
    const chunk: RecordingChunk = {
      times: new Float64Array(this.times),
      ballCounts: new Uint32Array(this.ballCounts),
      ballIdx: this.ballIdx.arr.slice(0, this.ballIdx.len),
      ballPos: this.ballPos.arr.slice(0, this.ballPos.len),
      ballQuat: this.ballQuat.arr.slice(0, this.ballQuat.len),
      trapCounts: new Uint32Array(this.trapCounts),
      trapIdx: this.trapIdx.arr.slice(0, this.trapIdx.len),
      trapAngle: this.trapAng.arr.slice(0, this.trapAng.len),
      trapState: this.trapSt.arr.slice(0, this.trapSt.len),
      trapPos: this.trapP.arr.slice(0, this.trapP.len),
      trapQuat: this.trapQ.arr.slice(0, this.trapQ.len),
      stats: this.stats.arr.slice(0, this.stats.len),
      events: ev,
    };
    this.times = [];
    this.ballCounts = [];
    this.trapCounts = [];
    this.ballIdx.len = this.ballPos.len = this.ballQuat.len = 0;
    this.trapIdx.len = this.trapAng.len = this.trapSt.len = this.stats.len = 0;
    this.trapP.len = this.trapQ.len = 0;
    return chunk;
  }
}

export function chunkTransferables(c: RecordingChunk): ArrayBuffer[] {
  const e = c.events;
  return [
    c.times,
    c.ballCounts,
    c.ballIdx,
    c.ballPos,
    c.ballQuat,
    c.trapCounts,
    c.trapIdx,
    c.trapAngle,
    c.trapState,
    c.trapPos,
    c.trapQuat,
    c.stats,
    e.type,
    e.t,
    e.a,
    e.b,
    e.c,
    e.x,
    e.y,
    e.z,
    e.v,
    e.g,
  ].map((a) => a.buffer as ArrayBuffer);
}
