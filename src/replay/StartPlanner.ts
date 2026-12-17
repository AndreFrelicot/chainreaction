/**
 * Smart playback start: while the physics is being precomputed, predict the earliest wall-clock
 * moment at which playback can start at a given speed and then run to the end without catching
 * up with the physics (no stall).
 *
 * The physics cost (wall seconds per simulated second) is modelled as
 *     cost = g · (C0·traps + C1·fired + K·active + M·activationRate)
 * where the shape constants were calibrated on recorded cascades (Classic, Hexagon, Sunflower,
 * Star burst, Random, Big grid) and the machine/layout scale g is fitted online to the measured
 * cost, weighting recent and busy windows. The rest of the cascade is forecast from the trap
 * count and the activation rate seen so far (balls released per activation, exponential
 * settling), then integrated to find the worst point of the "playhead vs physics" race.
 *
 * Nothing is predicted before the cascade has started (a few % of the traps fired): the start
 * time is unknown until then, and playback only starts early if the simulation completes.
 */

const C0 = 7e-5; // per trap, idle
const C1 = 1.5e-4; // per fired trap (balls resting/rolling in the enclosure)
const K = 0.0029; // per active ball
const M = 0.0098; // per activation per second (trigger + bar + release)
const BETA = 2.2; // balls set in motion per activation
const TAU = 2.5; // settling time constant of moving balls (s)
const RHO = 0.9; // expected share of traps that eventually fire
const DT = 1 / 30; // sample / forecast step (sim s)

export interface StartEstimate {
  /** Wall time (performance.now()/1000) at which playback can start; Infinity if unknown yet. */
  startAt: number;
  /** True while the cascade has not started: the estimate is not meaningful. */
  estimating: boolean;
}

export class StartPlanner {
  private sim: number[] = [];
  private wall: number[] = [];
  private fired: number[] = [];
  private active: number[] = [];

  constructor(private nTraps: number) {}

  reset(nTraps: number): void {
    this.nTraps = nTraps;
    this.sim.length = this.wall.length = this.fired.length = this.active.length = 0;
  }

  get samples(): number {
    return this.sim.length;
  }

  /** Record the physics head: simulated time reached at wall time `wallS`. */
  add(simT: number, wallS: number, fired: number, active: number): void {
    const n = this.sim.length;
    if (n && simT < this.sim[n - 1]! + DT - 1e-9) return;
    this.sim.push(simT);
    this.wall.push(wallS);
    this.fired.push(fired);
    this.active.push(active);
  }

  private startThreshold(): number {
    return Math.max(1, Math.min(this.nTraps, Math.max(2, 0.03 * this.nTraps)));
  }

  private rate(k: number, span = 9): number {
    const j = Math.max(0, k - span);
    return (this.fired[k]! - this.fired[j]!) / Math.max(1e-6, this.sim[k]! - this.sim[j]!);
  }

  private model(n: number, a: number, f: number): number {
    return C0 * this.nTraps + C1 * f + K * n + M * a;
  }

  /**
   * Earliest wall time to start playing from playhead `p` at `speed` (times the optional speed
   * ramp `curve(t)`, e.g. the director's slow motion) without stalling.
   * `margin` inflates the forecast cost (use > 1 after a stall).
   */
  estimate(p: number, speed: number, margin = 1, curve: ((t: number) => number) | null = null): StartEstimate {
    const i = this.sim.length - 1;
    const N = this.nTraps;
    if (i < 6 || this.fired[i]! < this.startThreshold()) return { startAt: Infinity, estimating: true };
    const s = Math.max(1e-3, speed);
    // wall time the playhead needs to cover [a, b] of sim time
    const playDt = (a: number, b: number) => (b - a) / (s * Math.max(1e-3, curve ? curve((a + b) / 2) : 1));
    const t0 = this.sim[i]!;
    const F0 = this.fired[i]!;
    // machine/layout scale: weighted ratio of the measured cost to the model
    let num = 0;
    let den = 0;
    for (let k = 6; k <= i; k += 3) {
      const dt = this.sim[k]! - this.sim[k - 6]!;
      if (dt <= 0) continue;
      const c = (this.wall[k]! - this.wall[k - 6]!) / dt;
      const n = (this.active[k]! + this.active[k - 6]!) / 2;
      const a = (this.fired[k]! - this.fired[k - 6]!) / dt;
      const m = this.model(n, a, this.fired[k]!);
      const w = Math.exp(-(t0 - this.sim[k]!) / 1.5) * m;
      num += w * c;
      den += w * m;
    }
    const g = Math.max(0.8, den > 0 ? num / den : 1);
    // activation forecast
    const a = this.rate(i);
    let apk = 0;
    for (let k = 9; k <= i; k++) apk = Math.max(apk, this.rate(k));
    let R = Math.max(0, RHO * N - F0);
    const peaked = F0 > 0.25 * RHO * N && a < 0.5 * apk;
    const arate = peaked ? Math.max(a, 0.5 * apk) : Math.max(a, apk, N / 3);
    // a stalled cascade: remaining activations fade with the time since the last one
    let j = i;
    while (j > 0 && this.fired[j - 1] === F0) j--;
    R *= Math.exp(-Math.max(0, t0 - this.sim[j]! - 0.3) / 1.5);
    // past part of the race (frames already computed)
    let best = -Infinity;
    let play = 0; // playhead wall time from p
    let prev = p;
    for (let k = 0; k <= i; k++) {
      const tk = this.sim[k]!;
      if (tk < p) continue;
      play += playDt(prev, tk);
      prev = tk;
      best = Math.max(best, this.wall[k]! - play);
    }
    // future part: integrate the forecast cost
    let t = Math.max(t0, p);
    if (t0 < p) play = 0;
    let W = this.wall[i]!;
    let n = this.active[i]!;
    let f = F0;
    let rem = R;
    while (t < t0 + 300) {
      const da = rem > 0 ? Math.min(rem, arate * DT) : 0;
      rem -= da;
      f += da;
      n += BETA * da - (n / TAU) * DT;
      const c = g * this.model(n, da / DT, f) * margin;
      W += c * DT;
      play += playDt(t, t + DT);
      t += DT;
      best = Math.max(best, W - play);
      if (rem <= 0 && c < 0.5 / s && n < 5) break;
    }
    return { startAt: best, estimating: false };
  }
}
