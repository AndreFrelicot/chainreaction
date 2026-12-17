import { hash01 } from "../core/rng";
import { EventType } from "../core/types";
import { FrameState, type Recording } from "../replay/Recording";
import { hexToRgb, hsv, ramp, srgbToLinear } from "./colors";
import type { VizSettings } from "./VizSettings";

interface Snapshot {
  eventIndex: number;
  t: number;
  data: ArrayBufferLike[];
}

/**
 * Computes ball colors as a pure function of the recorded event log up to time t.
 * Independent from physics: changing any setting re-derives colors from the same recording.
 * Periodic snapshots make scrubbing and reverse playback cheap.
 */
export class VisualizationManager {
  rec: Recording | null = null;
  settings: VizSettings;
  n = 0;
  private processed = 0;
  private processedT = 0;
  private snapshots: Snapshot[] = [];

  // per-ball state
  color = new Float32Array(0); // current (event-driven) color, sRGB
  base = new Float32Array(0);
  gen = new Int16Array(0);
  count = new Uint32Array(0);
  lastT = new Float32Array(0);
  changeT = new Float32Array(0);
  energy = new Float32Array(0);
  acc = new Float32Array(0);
  accT = new Float32Array(0);
  infected = new Int8Array(0);
  infectedAt = new Float32Array(0);
  immune = new Uint8Array(0);
  owner = new Int8Array(0);
  hue = new Float32Array(0);
  /** Activation generation per trap (from events). */
  trapGen = new Int16Array(0);
  trapTime = new Float32Array(0);

  private genColors: [number, number, number][] = [];
  private terrColors: [number, number, number][] = [];
  private tmp = [0, 0, 0];
  private colorsDirty = true;
  private fullDirty = true;
  private dirtyMark = new Uint8Array(0);
  private dirtyBalls: number[] = [];
  /** Inclusive range of ball indices updated by the last writeColors call (for partial GPU upload). */
  dirtyMin = 0;
  dirtyMax = -1;
  reactionEnd = 1;

  constructor(settings: VizSettings) {
    this.settings = settings;
  }

  attach(rec: Recording | null): void {
    this.rec = rec;
    this.reset();
  }

  /** Call after any setting change. */
  reset(): void {
    const rec = this.rec;
    this.genColors = this.settings.generationColors.map((c) => hexToRgb(c));
    this.terrColors = this.settings.territoryColors.map((c) => hexToRgb(c));
    this.processed = 0;
    this.processedT = 0;
    this.snapshots = [];
    this.colorsDirty = true;
    this.fullDirty = true;
    this.dirtyBalls.length = 0;
    if (!rec) return;
    const n = rec.header.nBalls;
    this.n = n;
    this.dirtyMark = new Uint8Array(n);
    this.color = new Float32Array(n * 3);
    this.base = new Float32Array(n * 3);
    this.gen = new Int16Array(n).fill(-1);
    this.count = new Uint32Array(n);
    this.lastT = new Float32Array(n).fill(-1e9);
    this.changeT = new Float32Array(n).fill(-1e9);
    this.energy = new Float32Array(n);
    this.acc = new Float32Array(n);
    this.accT = new Float32Array(n);
    this.infected = new Int8Array(n).fill(-1);
    this.infectedAt = new Float32Array(n).fill(-1e9);
    this.immune = new Uint8Array(n);
    this.owner = new Int8Array(n).fill(-1);
    this.hue = new Float32Array(n).fill(-1);
    this.trapGen = new Int16Array(rec.header.nTraps).fill(-1);
    this.trapTime = new Float32Array(rec.header.nTraps).fill(-1);
    const h = rec.header;
    for (let b = 0; b < n; b++) {
      const c = hexToRgb(h.ballColor[b] ?? 0xf4f1ea);
      this.base.set(c, b * 3);
    }
    // Territory: initial owners by angular sector of the home trap.
    const k = Math.max(2, Math.min(this.terrColors.length, 4));
    for (let b = 0; b < h.nTrapBalls; b++) {
      const trap = h.ballHome[b]!;
      const t = h.layout.traps[trap];
      if (!t) continue;
      const a = Math.atan2(t.z, t.x) + Math.PI;
      this.owner[b] = Math.floor((a / (Math.PI * 2)) * k) % k;
    }
    this.initColors();
  }

  private initColors(): void {
    const s = this.settings;
    for (let b = 0; b < this.n; b++) {
      let r = this.base[b * 3]!,
        g = this.base[b * 3 + 1]!,
        bl = this.base[b * 3 + 2]!;
      if (
        s.colorMode === "generation" ||
        s.colorMode === "infection" ||
        s.colorMode === "rainbow" ||
        s.colorMode === "selective"
      ) {
        [r, g, bl] = s.colorMode === "selective" ? [0.55, 0.55, 0.55] : (this.genColors[0] ?? [1, 1, 1]);
      } else if (s.colorMode === "territory" && this.owner[b]! >= 0) {
        [r, g, bl] = this.terrColors[this.owner[b]!]!;
      } else if (s.colorMode === "collision" && (s.collisionRule === "heatmap" || s.collisionRule === "energy")) {
        ramp(s.ramp, 0, this.tmp);
        [r, g, bl] = this.tmp as [number, number, number];
      }
      this.color[b * 3] = r;
      this.color[b * 3 + 1] = g;
      this.color[b * 3 + 2] = bl;
    }
  }

  private stateArrays(): (Float32Array | Int16Array | Uint32Array | Int8Array | Uint8Array)[] {
    return [
      this.color,
      this.gen,
      this.count,
      this.lastT,
      this.changeT,
      this.energy,
      this.acc,
      this.accT,
      this.infected,
      this.infectedAt,
      this.immune,
      this.owner,
      this.hue,
      this.trapGen,
      this.trapTime,
    ];
  }

  private snapshot(): void {
    this.snapshots.push({
      eventIndex: this.processed,
      t: this.processedT,
      data: this.stateArrays().map((a) => a.slice().buffer),
    });
  }

  private restore(s: Snapshot): void {
    const arrs = this.stateArrays();
    arrs.forEach((a, i) => a.set(new (a.constructor as any)(s.data[i]!)));
    this.processed = s.eventIndex;
    this.processedT = s.t;
    this.colorsDirty = true;
    this.fullDirty = true;
    this.dirtyBalls.length = 0;
    this.dirtyMark.fill(0);
  }

  /** Bring the event-driven state to time t (forward incremental, backward via snapshots). */
  advance(t: number): void {
    const rec = this.rec;
    if (!rec) return;
    if (t < this.processedT - 1e-9) {
      let snap: Snapshot | null = null;
      for (let i = this.snapshots.length - 1; i >= 0; i--)
        if (this.snapshots[i]!.t <= t) {
          snap = this.snapshots[i]!;
          this.snapshots.length = i + 1;
          break;
        }
      if (snap) this.restore(snap);
      else {
        const keep = this.snapshots;
        this.reset();
        this.snapshots = keep.length ? [] : [];
      }
    }
    const ev = rec.events;
    let lastSnapEv = this.snapshots.length ? this.snapshots[this.snapshots.length - 1]!.eventIndex : 0;
    let lastSnapT = this.snapshots.length ? this.snapshots[this.snapshots.length - 1]!.t : 0;
    while (this.processed < ev.count && ev.t[this.processed]! <= t) {
      this.apply(this.processed);
      this.processedT = ev.t[this.processed]!;
      this.processed++;
      if (this.processed - lastSnapEv >= 3000 || this.processedT - lastSnapT >= 2) {
        this.snapshot();
        lastSnapEv = this.processed;
        lastSnapT = this.processedT;
      }
    }
    this.processedT = Math.max(this.processedT, t);
  }

  private setColor(b: number, r: number, g: number, bl: number, t: number): void {
    const b3 = b * 3;
    this.color[b3] = r;
    this.color[b3 + 1] = g;
    this.color[b3 + 2] = bl;
    this.changeT[b] = t;
    this.colorsDirty = true;
    if (!this.fullDirty && !this.dirtyMark[b]) {
      this.dirtyMark[b] = 1;
      this.dirtyBalls.push(b);
    }
  }

  private genColor(g: number): [number, number, number] {
    const c = this.genColors;
    return c[Math.max(0, Math.min(c.length - 1, g))] ?? [1, 1, 1];
  }

  private isInfectious(b: number, t: number): boolean {
    const s = this.settings;
    if (this.infected[b]! < 0) return false;
    if (t < this.infectedAt[b]! + s.incubation) return false;
    if (s.recoveryTime > 0 && t > this.infectedAt[b]! + s.incubation + s.recoveryTime) {
      this.infected[b] = -1;
      if (s.immunity) this.immune[b] = 1;
      const g = this.genColors[0] ?? [1, 1, 1];
      this.setColor(b, g[0] * 0.75, g[1] * 0.75, g[2] * 0.8, t);
      return false;
    }
    return true;
  }

  private infect(b: number, strainColorFrom: number, t: number, ei: number): void {
    const s = this.settings;
    this.infected[b] = this.infected[strainColorFrom]! >= 0 ? this.infected[strainColorFrom]! : 0;
    this.infectedAt[b] = t;
    let r = this.color[strainColorFrom * 3]!,
      g = this.color[strainColorFrom * 3 + 1]!,
      bl = this.color[strainColorFrom * 3 + 2]!;
    if (s.mutation > 0 && hash01(ei, b, 7) < s.mutation) {
      // shift hue
      const mx = Math.max(r, g, bl);
      const shift = (hash01(ei, b, 9) - 0.5) * 0.25;
      const h0 = Math.atan2(Math.sqrt(3) * (g - bl), 2 * r - g - bl) / (2 * Math.PI);
      hsv(h0 + shift, 0.85, mx, this.tmp);
      [r, g, bl] = this.tmp as [number, number, number];
    }
    this.setColor(b, r, g, bl, t + s.incubation);
  }

  private apply(i: number): void {
    const rec = this.rec!;
    const ev = rec.events;
    const s = this.settings;
    const type = ev.type[i]!;
    const t = ev.t[i]!;
    const a = ev.a[i]!;
    const b = ev.b[i]!;
    switch (type) {
      case EventType.LAUNCH: {
        const c = hexToRgb(ev.c[i]!);
        this.base.set(c, a * 3);
        this.gen[a] = 0;
        this.count[a] = 0;
        this.hue[a] = 0;
        if (s.colorMode === "original" || s.colorMode === "collision") this.setColor(a, c[0], c[1], c[2], -1e9);
        else if (s.colorMode === "generation") this.setColor(a, ...this.genColor(0), -1e9);
        else if (s.colorMode === "infection") {
          const strains = Math.max(1, s.infectionStrains);
          const k = b % strains;
          const tc = this.terrColors[k % this.terrColors.length] ?? [1, 0.3, 0.3];
          this.infected[a] = k;
          this.infectedAt[a] = t - s.incubation;
          this.setColor(a, tc[0], tc[1], tc[2], -1e9);
        } else if (s.colorMode === "rainbow") {
          hsv(0, 0.9, 1, this.tmp);
          this.setColor(a, this.tmp[0]!, this.tmp[1]!, this.tmp[2]!, -1e9);
        } else if (s.colorMode === "selective") this.setColor(a, 1, 0.42, 0.1, -1e9);
        else if (s.colorMode === "territory") {
          const k = b % Math.max(2, Math.min(4, this.terrColors.length));
          this.owner[a] = k;
          const tc = this.terrColors[k]!;
          this.setColor(a, tc[0], tc[1], tc[2], -1e9);
        }
        break;
      }
      case EventType.ACTIVATION:
        this.trapGen[a] = ev.g[i]!;
        this.trapTime[a] = t;
        this.reactionEnd = Math.max(this.reactionEnd, t);
        break;
      case EventType.BALL_RELEASE:
      case EventType.BALL_DISTURB: {
        const g = ev.g[i]!;
        this.gen[a] = g;
        const srcTrap = type === EventType.BALL_RELEASE ? b : ev.c[i]!;
        const hue =
          srcTrap >= 0 && this.trapTime[srcTrap]! >= 0
            ? this.trapTime[srcTrap]!
            : type === EventType.BALL_DISTURB
              ? (b >= 0 ? this.hue[b]! : 0)
              : 0;
        this.hue[a] = Math.max(0, hue);
        if (s.colorMode === "generation") this.setColor(a, ...this.genColor(g), t);
        else if (s.colorMode === "rainbow") {
          hsv((this.hue[a]! * 0.18) % 1, 0.9, 1, this.tmp);
          this.setColor(a, this.tmp[0]!, this.tmp[1]!, this.tmp[2]!, t);
        } else if (s.colorMode === "selective") this.setColor(a, 1, 0.42, 0.1, t);
        break;
      }
      case EventType.BALL_BALL:
      case EventType.BALL_TRAP:
      case EventType.BALL_FLOOR:
      case EventType.BALL_WALL: {
        this.count[a]!++;
        this.lastT[a] = t;
        this.energy[a] = ev.v[i]!;
        this.acc[a] = this.acc[a]! * Math.exp(-(t - this.accT[a]!) / 0.5) + 1;
        this.accT[a] = t;
        const isBB = type === EventType.BALL_BALL;
        if (isBB) {
          this.count[b]!++;
          this.lastT[b] = t;
          this.energy[b] = ev.v[i]!;
          this.acc[b] = this.acc[b]! * Math.exp(-(t - this.accT[b]!) / 0.5) + 1;
          this.accT[b] = t;
        }
        const affected =
          (isBB && s.affectBallBall) ||
          (type === EventType.BALL_TRAP && s.affectBallTrap) ||
          ((type === EventType.BALL_FLOOR || type === EventType.BALL_WALL) && s.affectEnv);
        if (s.colorMode === "collision" && affected) this.collisionColor(i, a, isBB ? b : -1, t);
        else if (s.colorMode === "infection" && isBB) {
          const ai = this.isInfectious(a, t);
          const bi = this.isInfectious(b, t);
          if (ai && this.infected[b]! < 0 && !this.immune[b] && hash01(i, 1) < s.infectionProbability) this.infect(b, a, t, i);
          else if (bi && this.infected[a]! < 0 && !this.immune[a] && hash01(i, 2) < s.infectionProbability)
            this.infect(a, b, t, i);
        } else if (s.colorMode === "territory" && isBB) {
          const oa = this.owner[a]!;
          const ob = this.owner[b]!;
          if (oa >= 0 && ob >= 0 && oa !== ob) {
            const win = hash01(i, 3) < 0.5;
            const w = win ? a : b;
            const l = win ? b : a;
            this.owner[l] = this.owner[w]!;
            const tc = this.terrColors[this.owner[w]!]!;
            this.setColor(l, tc[0], tc[1], tc[2], t);
          } else if (oa >= 0 && ob < 0) {
            this.owner[b] = oa;
            const tc = this.terrColors[oa]!;
            this.setColor(b, tc[0], tc[1], tc[2], t);
          } else if (ob >= 0 && oa < 0) {
            this.owner[a] = ob;
            const tc = this.terrColors[ob]!;
            this.setColor(a, tc[0], tc[1], tc[2], t);
          }
        }
        break;
      }
    }
  }

  private collisionColor(i: number, a: number, b: number, t: number): void {
    const s = this.settings;
    const C = this.color;
    const tmp = this.tmp;
    switch (s.collisionRule) {
      case "random":
        hsv(hash01(i, a), 0.75, 1, tmp);
        this.setColor(a, tmp[0]!, tmp[1]!, tmp[2]!, t);
        if (b >= 0) {
          hsv(hash01(i, b, 1), 0.75, 1, tmp);
          this.setColor(b, tmp[0]!, tmp[1]!, tmp[2]!, t);
        }
        break;
      case "exchange":
        if (b >= 0) {
          const ar = C[a * 3]!,
            ag = C[a * 3 + 1]!,
            ab = C[a * 3 + 2]!;
          this.setColor(a, C[b * 3]!, C[b * 3 + 1]!, C[b * 3 + 2]!, t);
          this.setColor(b, ar, ag, ab, t);
        }
        break;
      case "blend":
      case "additive":
      case "subtractive":
        if (b >= 0) {
          const a3 = a * 3;
          const b3 = b * 3;
          let r0: number, r1: number, r2: number;
          if (s.collisionRule === "blend") {
            r0 = (C[a3]! + C[b3]!) * 0.5;
            r1 = (C[a3 + 1]! + C[b3 + 1]!) * 0.5;
            r2 = (C[a3 + 2]! + C[b3 + 2]!) * 0.5;
          } else if (s.collisionRule === "additive") {
            r0 = Math.min(1, C[a3]! + C[b3]! * 0.5);
            r1 = Math.min(1, C[a3 + 1]! + C[b3 + 1]! * 0.5);
            r2 = Math.min(1, C[a3 + 2]! + C[b3 + 2]! * 0.5);
          } else {
            r0 = Math.max(0.08, C[a3]! * C[b3]! * 1.15);
            r1 = Math.max(0.08, C[a3 + 1]! * C[b3 + 1]! * 1.15);
            r2 = Math.max(0.08, C[a3 + 2]! * C[b3 + 2]! * 1.15);
          }
          this.setColor(a, r0, r1, r2, t);
          this.setColor(b, r0, r1, r2, t);
        }
        break;
      case "inherit":
        if (b >= 0) this.setColor(b, C[a * 3]!, C[a * 3 + 1]!, C[a * 3 + 2]!, t);
        break;
      case "propagate":
        if (b >= 0) {
          const white = (x: number) => C[x * 3]! > 0.9 && C[x * 3 + 1]! > 0.9 && C[x * 3 + 2]! > 0.85;
          if (!white(a) && white(b)) this.setColor(b, C[a * 3]!, C[a * 3 + 1]!, C[a * 3 + 2]!, t);
          else if (!white(b) && white(a)) this.setColor(a, C[b * 3]!, C[b * 3 + 1]!, C[b * 3 + 2]!, t);
        }
        break;
      case "heatmap":
        ramp(s.ramp, this.count[a]! / 40, tmp);
        this.setColor(a, tmp[0]!, tmp[1]!, tmp[2]!, t);
        if (b >= 0) {
          ramp(s.ramp, this.count[b]! / 40, tmp);
          this.setColor(b, tmp[0]!, tmp[1]!, tmp[2]!, t);
        }
        break;
      case "energy":
        ramp(s.ramp, this.energy[a]! / s.rampMax, tmp);
        this.setColor(a, tmp[0]!, tmp[1]!, tmp[2]!, t);
        if (b >= 0) this.setColor(b, tmp[0]!, tmp[1]!, tmp[2]!, t);
        break;
    }
  }

  /**
   * Write final linear RGBA instance colors for time t.
   * `state` is the rendered frame (used for velocity-based thermal coloring with `prev`).
   * Returns true if `out` was updated (false when colors are unchanged and upload can be skipped).
   */
  writeColors(t: number, out: Float32Array, state: FrameState, prevT: number, prev: FrameState | null, force = false): boolean {
    const s = this.settings;
    this.advance(t);
    const continuous =
      s.colorMode === "thermal" ||
      (s.colorMode === "collision" && s.colorDecay > 0) ||
      (s.colorMode === "infection" && s.incubation > 0);
    if (!force && !this.colorsDirty && !continuous) return false;
    this.colorsDirty = false;
    const n = Math.min(this.n, out.length >> 2);
    const boost = s.ballLook === "neon" ? 2.2 : 1;
    const mono = s.monochrome;

    // Fast incremental path: only rewrite balls whose event-driven color changed since last frame.
    if (!force && !this.fullDirty && !continuous) {
      const dirty = this.dirtyBalls;
      const mark = this.dirtyMark;
      const col = this.color;
      let minB = n;
      let maxB = -1;
      for (let k = 0; k < dirty.length; k++) {
        const b = dirty[k]!;
        mark[b] = 0;
        if (b >= n) continue;
        const b3 = b * 3;
        let r = col[b3]!;
        let g = col[b3 + 1]!;
        let bl = col[b3 + 2]!;
        if (mono) {
          const l = 0.3 * r + 0.59 * g + 0.11 * bl;
          r = g = bl = l;
        }
        const b4 = b * 4;
        out[b4] = srgbToLinear(r) * boost;
        out[b4 + 1] = srgbToLinear(g) * boost;
        out[b4 + 2] = srgbToLinear(bl) * boost;
        out[b4 + 3] = 1;
        if (b < minB) minB = b;
        if (b > maxB) maxB = b;
      }
      dirty.length = 0;
      this.dirtyMin = minB;
      this.dirtyMax = maxB;
      return maxB >= minB;
    }

    // Full pass (initial/forced frame or continuous time-varying color modes)
    this.fullDirty = false;
    if (this.dirtyBalls.length) {
      for (let k = 0; k < this.dirtyBalls.length; k++) this.dirtyMark[this.dirtyBalls[k]!] = 0;
      this.dirtyBalls.length = 0;
    }
    const tmp = this.tmp;
    const decay = s.colorDecay;
    const thermal = s.colorMode === "thermal";
    const dtv = prev ? Math.max(1e-4, t - prevT) : 0;
    for (let b = 0; b < n; b++) {
      let r: number, g: number, bl: number;
      if (thermal) {
        let v = 0;
        switch (s.thermalMetric) {
          case "speed":
          case "energy": {
            if (prev && prev.visible[b] && state.visible[b]) {
              const b3 = b * 3;
              const dx = state.pos[b3]! - prev.pos[b3]!;
              const dy = state.pos[b3 + 1]! - prev.pos[b3 + 1]!;
              const dz = state.pos[b3 + 2]! - prev.pos[b3 + 2]!;
              const sp = Math.sqrt(dx * dx + dy * dy + dz * dz) / dtv;
              v = s.thermalMetric === "speed" ? sp / s.rampMax : (sp * sp) / (s.rampMax * s.rampMax);
            }
            break;
          }
          case "frequency":
            v = (this.acc[b]! * Math.exp(-(t - this.accT[b]!) / 0.5)) / 4;
            break;
          case "recency":
            v = 1 - Math.min(1, (t - this.lastT[b]!) / Math.max(0.1, s.rampMax));
            break;
        }
        ramp(s.ramp, v, tmp);
        r = tmp[0]!;
        g = tmp[1]!;
        bl = tmp[2]!;
      } else {
        const b3 = b * 3;
        r = this.color[b3]!;
        g = this.color[b3 + 1]!;
        bl = this.color[b3 + 2]!;
        if (decay > 0 && s.colorMode === "collision") {
          const f = Math.min(1, Math.max(0, (t - this.changeT[b]!) / decay));
          r += (this.base[b3]! - r) * f;
          g += (this.base[b3 + 1]! - g) * f;
          bl += (this.base[b3 + 2]! - bl) * f;
        }
        if (s.colorMode === "infection" && this.infected[b]! >= 0 && t < this.infectedAt[b]! + s.incubation) {
          const w = this.genColors[0] ?? [1, 1, 1];
          [r, g, bl] = w;
        }
      }
      if (mono) {
        const l = 0.3 * r + 0.59 * g + 0.11 * bl;
        r = g = bl = l;
      }
      const b4 = b * 4;
      out[b4] = srgbToLinear(r) * boost;
      out[b4 + 1] = srgbToLinear(g) * boost;
      out[b4 + 2] = srgbToLinear(bl) * boost;
      out[b4 + 3] = 1;
    }
    this.dirtyMin = 0;
    this.dirtyMax = n - 1;
    return true;
  }

  /** Share of balls per territory color (for the territory HUD). */
  territoryShares(): number[] {
    const k = Math.max(2, Math.min(4, this.terrColors.length));
    const c = new Array(k).fill(0);
    let tot = 0;
    for (let b = 0; b < this.n; b++)
      if (this.owner[b]! >= 0) {
        c[this.owner[b]!]++;
        tot++;
      }
    return c.map((x) => (tot ? x / tot : 0));
  }

  infectionShare(): number {
    let inf = 0;
    for (let b = 0; b < this.n; b++) if (this.infected[b]! >= 0 || this.immune[b]) inf++;
    return this.n ? inf / this.n : 0;
  }
}
