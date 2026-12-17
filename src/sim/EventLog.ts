import type { EventTypeId } from "../core/types";

/**
 * Append-only structure-of-arrays event log backed by growable typed arrays.
 * Event fields: type, t (sim time), a/b/c (indexed object ids), x/y/z (position), v (intensity), g (generation).
 */
export class EventLog {
  count = 0;
  private cap: number;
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

  constructor(capacity = 4096) {
    this.cap = capacity;
    this.type = new Uint8Array(capacity);
    this.t = new Float64Array(capacity);
    this.a = new Int32Array(capacity);
    this.b = new Int32Array(capacity);
    this.c = new Int32Array(capacity);
    this.x = new Float32Array(capacity);
    this.y = new Float32Array(capacity);
    this.z = new Float32Array(capacity);
    this.v = new Float32Array(capacity);
    this.g = new Int16Array(capacity);
  }

  private grow(minCap = this.cap * 2): void {
    let n = this.cap * 2;
    while (n < minCap) n *= 2;
    const g = <T extends Uint8Array | Float64Array | Int32Array | Float32Array | Int16Array>(arr: T): T => {
      const out = new (arr.constructor as new (n: number) => T)(n);
      out.set(arr as never);
      return out;
    };
    this.type = g(this.type);
    this.t = g(this.t);
    this.a = g(this.a);
    this.b = g(this.b);
    this.c = g(this.c);
    this.x = g(this.x);
    this.y = g(this.y);
    this.z = g(this.z);
    this.v = g(this.v);
    this.g = g(this.g);
    this.cap = n;
  }

  /** Bulk-append a SoA batch of events in one pass (avoids per-event growth and scalar copying). */
  appendBatch(
    count: number,
    type: ArrayLike<number>,
    t: ArrayLike<number>,
    a: ArrayLike<number>,
    b: ArrayLike<number>,
    c: ArrayLike<number>,
    x: ArrayLike<number>,
    y: ArrayLike<number>,
    z: ArrayLike<number>,
    v: ArrayLike<number>,
    g: ArrayLike<number>,
  ): void {
    if (count <= 0) return;
    if (this.count + count > this.cap) this.grow(this.count + count);
    const off = this.count;
    this.type.set(type, off);
    this.t.set(t, off);
    this.a.set(a, off);
    this.b.set(b, off);
    this.c.set(c, off);
    this.x.set(x, off);
    this.y.set(y, off);
    this.z.set(z, off);
    this.v.set(v, off);
    this.g.set(g, off);
    this.count = off + count;
  }

  push(type: EventTypeId, t: number, a: number, b = -1, c = -1, x = 0, y = 0, z = 0, v = 0, g = -1): number {
    if (this.count >= this.cap) this.grow();
    const i = this.count++;
    this.type[i] = type;
    this.t[i] = t;
    this.a[i] = a;
    this.b[i] = b;
    this.c[i] = c;
    this.x[i] = x;
    this.y[i] = y;
    this.z[i] = z;
    this.v[i] = v;
    this.g[i] = g;
    return i;
  }

  clear(): void {
    this.count = 0;
  }

  /** Index of the first event with time > t (binary search). */
  upperBound(t: number): number {
    let lo = 0;
    let hi = this.count;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.t[mid]! <= t) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  byteSize(): number {
    return this.cap * (1 + 8 + 4 * 3 + 4 * 4 + 2);
  }

  /** Compact copy (trimmed to count). */
  clone(): EventLog {
    const e = new EventLog(Math.max(16, this.count));
    e.count = this.count;
    e.type.set(this.type.subarray(0, this.count));
    e.t.set(this.t.subarray(0, this.count));
    e.a.set(this.a.subarray(0, this.count));
    e.b.set(this.b.subarray(0, this.count));
    e.c.set(this.c.subarray(0, this.count));
    e.x.set(this.x.subarray(0, this.count));
    e.y.set(this.y.subarray(0, this.count));
    e.z.set(this.z.subarray(0, this.count));
    e.v.set(this.v.subarray(0, this.count));
    e.g.set(this.g.subarray(0, this.count));
    return e;
  }
}
