import { EventType } from "../core/types";
import { FRAME_STATS, type Recording } from "../replay/Recording";

export interface StatsAt {
  t: number;
  totalTraps: number;
  readyTraps: number;
  activated: number;
  remaining: number;
  activationPct: number;
  totalBalls: number;
  airborne: number;
  sleeping: number;
  collisions: number;
  ballBall: number;
  activationsPerSecond: number;
  maxActivationRate: number;
  maxAirborne: number;
  duration: number;
  maxGeneration: number;
  avgSpeed: number;
  maxSpeed: number;
  kinetic: number;
  launched: number;
}

export interface GenerationStats {
  counts: number[];
  /** Effective reproduction factor per generation: activations(g+1)/activations(g). */
  R: number[];
  regime: "subcritical" | "critical" | "supercritical" | "unknown";
  meanR: number;
}

/**
 * Derives scientific statistics from a recording (events + per-frame stats). Pure analysis:
 * it never touches the physics. Incremental: indexes are rebuilt only when new events arrive.
 */
export class AnalyticsEngine {
  rec: Recording | null = null;
  private indexedEvents = -1;
  actTimes: number[] = [];
  actGen: number[] = [];
  actMaxGenPrefix: number[] = [];
  actTrap: number[] = [];
  actCause: number[] = [];
  actSource: number[] = [];
  collTimes: number[] = [];
  bbTimes: number[] = [];
  launchTimes: number[] = [];
  readyTraps = 0;
  totalBallsInPlay = 0;

  attach(rec: Recording | null): void {
    this.rec = rec;
    this.indexedEvents = -1;
    this.index();
  }

  index(): void {
    const rec = this.rec;
    if (!rec || rec.events.count === this.indexedEvents) return;
    if (this.indexedEvents < 0) {
      this.actTimes = [];
      this.actGen = [];
      this.actMaxGenPrefix = [];
      this.actTrap = [];
      this.actCause = [];
      this.actSource = [];
      this.collTimes = [];
      this.bbTimes = [];
      this.launchTimes = [];
      this.indexedEvents = 0;
      this.readyTraps = rec.header.layout.traps.filter((t) => t.balls > 0).length;
      this.totalBallsInPlay = rec.header.nTrapBalls;
    }
    const ev = rec.events;
    for (let i = this.indexedEvents; i < ev.count; i++) {
      const ty = ev.type[i];
      const t = ev.t[i]!;
      if (ty === EventType.ACTIVATION) {
        const g = ev.g[i]!;
        this.actTimes.push(t);
        this.actGen.push(g);
        const prevMax = this.actMaxGenPrefix.length ? this.actMaxGenPrefix[this.actMaxGenPrefix.length - 1]! : 0;
        this.actMaxGenPrefix.push(g > prevMax ? g : prevMax);
        this.actTrap.push(ev.a[i]!);
        this.actCause.push(ev.b[i]!);
        this.actSource.push(ev.c[i]!);
      } else if (ty === EventType.BALL_BALL) {
        this.bbTimes.push(t);
        this.collTimes.push(t);
      } else if (ty === EventType.BALL_TRAP || ty === EventType.BALL_FLOOR || ty === EventType.BALL_WALL) this.collTimes.push(t);
      else if (ty === EventType.LAUNCH) this.launchTimes.push(t);
    }
    this.indexedEvents = ev.count;
  }

  /** Number of entries ≤ t in a sorted array. */
  static countUntil(arr: number[], t: number): number {
    let lo = 0;
    let hi = arr.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (arr[m]! <= t) lo = m + 1;
      else hi = m;
    }
    return lo;
  }

  at(t: number): StatsAt {
    this.index();
    const rec = this.rec;
    const C = AnalyticsEngine.countUntil;
    const activated = C(this.actTimes, t);
    const f = rec ? rec.frameAt(t) : -1;
    const st = (k: number) => (rec && f >= 0 ? rec.stat(f, k) : 0);
    const launched = C(this.launchTimes, t);
    const maxGen = activated > 0 ? this.actMaxGenPrefix[activated - 1]! : 0;
    const window = 0.5;
    const rate = (activated - C(this.actTimes, t - window)) / window;
    const first = this.actTimes[0];
    const dur = activated && first !== undefined ? this.actTimes[activated - 1]! - first : 0;
    return {
      t,
      totalTraps: rec?.header.nTraps ?? 0,
      readyTraps: this.readyTraps,
      activated,
      remaining: this.readyTraps - activated,
      activationPct: this.readyTraps ? (100 * activated) / this.readyTraps : 0,
      totalBalls: this.totalBallsInPlay + launched,
      airborne: st(0),
      sleeping: st(1),
      collisions: C(this.collTimes, t),
      ballBall: C(this.bbTimes, t),
      activationsPerSecond: rate,
      maxActivationRate: this.maxRate(t),
      maxAirborne: this.maxStat(0, t),
      duration: dur,
      maxGeneration: maxGen,
      avgSpeed: st(2),
      maxSpeed: st(3),
      kinetic: st(4),
      launched,
    };
  }

  /** Lightweight O(log N) stats for the live HUD (skips full-recording maxRate / maxAirborne scans). */
  hudAt(t: number): {
    readyTraps: number;
    activated: number;
    activationPct: number;
    airborne: number;
    maxGeneration: number;
    activationsPerSecond: number;
    collisions: number;
    avgSpeed: number;
  } {
    this.index();
    const rec = this.rec;
    const C = AnalyticsEngine.countUntil;
    const activated = C(this.actTimes, t);
    const f = rec ? rec.frameAt(t) : -1;
    const window = 0.5;
    return {
      readyTraps: this.readyTraps,
      activated,
      activationPct: this.readyTraps ? (100 * activated) / this.readyTraps : 0,
      airborne: rec && f >= 0 ? rec.stat(f, 0) : 0,
      maxGeneration: activated > 0 ? this.actMaxGenPrefix[activated - 1]! : 0,
      activationsPerSecond: (activated - C(this.actTimes, t - window)) / window,
      collisions: C(this.collTimes, t),
      avgSpeed: rec && f >= 0 ? rec.stat(f, 2) : 0,
    };
  }

  private maxRate(t: number): number {
    const n = AnalyticsEngine.countUntil(this.actTimes, t);
    let best = 0;
    let j = 0;
    for (let i = 0; i < n; i++) {
      while (this.actTimes[i]! - this.actTimes[j]! > 0.5) j++;
      best = Math.max(best, (i - j + 1) / 0.5);
    }
    return best;
  }

  private maxStatCache = new Map<string, number>();
  private maxStat(k: number, t: number): number {
    const rec = this.rec;
    if (!rec) return 0;
    const f = rec.frameAt(t);
    const key = k + ":" + f;
    const c = this.maxStatCache.get(key);
    if (c !== undefined) return c;
    let m = 0;
    for (let i = 0; i <= f; i += 2) m = Math.max(m, rec.stat(i, k));
    if (this.maxStatCache.size > 200) this.maxStatCache.clear();
    this.maxStatCache.set(key, m);
    return m;
  }

  generations(t = Number.POSITIVE_INFINITY): GenerationStats {
    this.index();
    const n = AnalyticsEngine.countUntil(this.actTimes, t);
    const counts: number[] = [];
    for (let i = 0; i < n; i++) {
      const g = this.actGen[i]!;
      while (counts.length <= g) counts.push(0);
      counts[g]!++;
    }
    // Launcher balls are generation 0 "sources": treat the number of launches as N0.
    const n0 = Math.max(1, AnalyticsEngine.countUntil(this.launchTimes, t));
    if (counts.length) counts[0] = n0;
    const R: number[] = [];
    for (let g = 0; g + 1 < counts.length; g++) R.push(counts[g]! > 0 ? counts[g + 1]! / counts[g]! : 0);
    // Exclude the last generations (truncated by finite size) when estimating the regime.
    const usable = R.slice(1, Math.max(2, R.length - 1));
    const meanR = usable.length ? usable.reduce((a, b) => a + b, 0) / usable.length : (R[0] ?? 0);
    let regime: GenerationStats["regime"] = "unknown";
    if (R.length >= 2) regime = meanR < 0.85 ? "subcritical" : meanR > 1.15 ? "supercritical" : "critical";
    return { counts, R, regime, meanR };
  }

  /** Time series sampled every dt seconds. */
  series(dt = 0.05): {
    t: Float32Array;
    cumulative: Float32Array;
    rate: Float32Array;
    airborne: Float32Array;
    collisions: Float32Array;
    kinetic: Float32Array;
  } {
    this.index();
    const rec = this.rec!;
    const n = Math.max(2, Math.ceil(rec.duration / dt) + 1);
    const out = {
      t: new Float32Array(n),
      cumulative: new Float32Array(n),
      rate: new Float32Array(n),
      airborne: new Float32Array(n),
      collisions: new Float32Array(n),
      kinetic: new Float32Array(n),
    };
    const C = AnalyticsEngine.countUntil;
    for (let i = 0; i < n; i++) {
      const t = i * dt;
      out.t[i] = t;
      out.cumulative[i] = C(this.actTimes, t);
      out.rate[i] = (C(this.actTimes, t) - C(this.actTimes, t - 0.25)) / 0.25;
      out.collisions[i] = (C(this.collTimes, t) - C(this.collTimes, t - 0.25)) / 0.25;
      const f = rec.frameAt(t);
      out.airborne[i] = f >= 0 ? rec.stat(f, 0) : 0;
      out.kinetic[i] = f >= 0 ? rec.stat(f, 4) : 0;
    }
    return out;
  }

  /** Longest causal chain (list of trap indices from root to leaf). */
  longestChain(): number[] {
    this.index();
    const parent = new Map<number, number>();
    const genOf = new Map<number, number>();
    for (let i = 0; i < this.actTrap.length; i++) {
      parent.set(this.actTrap[i]!, this.actSource[i]!);
      genOf.set(this.actTrap[i]!, this.actGen[i]!);
    }
    let best = -1;
    let bestG = -1;
    for (const [trap, g] of genOf)
      if (g > bestG) {
        bestG = g;
        best = trap;
      }
    const chain: number[] = [];
    let cur = best;
    const guard = new Set<number>();
    while (cur >= 0 && !guard.has(cur)) {
      chain.push(cur);
      guard.add(cur);
      cur = parent.get(cur) ?? -1;
    }
    return chain.reverse();
  }

  toCSV(dt = 0.05): string {
    const s = this.series(dt);
    const rows = ["time_s,cumulative_activations,activation_rate_per_s,airborne_balls,collision_rate_per_s,kinetic_energy_J"];
    for (let i = 0; i < s.t.length; i++)
      rows.push(
        [
          s.t[i]!.toFixed(3),
          s.cumulative[i],
          s.rate[i]!.toFixed(2),
          s.airborne[i],
          s.collisions[i]!.toFixed(2),
          s.kinetic[i]!.toExponential(4),
        ].join(","),
      );
    return rows.join("\n");
  }

  toJSON(): object {
    const rec = this.rec!;
    const final = this.at(rec.duration);
    const gens = this.generations();
    return {
      generatedBy: "Chain Reaction",
      layout: { name: rec.header.layout.name, traps: rec.header.nTraps, seed: rec.header.layout.seed },
      physics: rec.header.settings,
      summary: final,
      generations: gens,
      longestChain: this.longestChain(),
      activations: this.actTimes.map((t, i) => ({
        t,
        trap: this.actTrap[i],
        gen: this.actGen[i],
        causeBall: this.actCause[i],
        sourceTrap: this.actSource[i],
      })),
      frameStatsNames: FRAME_STATS,
      note: "Reproduction factor and criticality are educational analogies to neutron chain reactions.",
    };
  }
}
