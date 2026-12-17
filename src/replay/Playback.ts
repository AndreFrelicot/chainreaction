/**
 * Playback clock: maps wall-clock time to simulation time. Completely independent from the
 * physics step: changing speed or direction never changes what is simulated, only what is shown.
 */
export const SPEEDS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2, 4] as const;

export class Playback {
  t = 0;
  speed = 1;
  playing = false;
  reverse = false;
  loop = false;
  inPoint = 0;
  outPoint = Number.POSITIVE_INFINITY;
  /** True when the playhead is waiting for the physics worker. */
  physicsLimited = false;
  /** Optional time-remapping (speed ramp) function: returns a speed multiplier for a sim time. */
  speedCurve: ((t: number) => number) | null = null;

  /** Put the in marker at the playhead; an out marker at or before it is cleared. */
  markIn(): void {
    this.inPoint = this.t;
    if (this.outPoint <= this.t) this.outPoint = Number.POSITIVE_INFINITY;
  }

  /** Put the out marker at the playhead; an in marker at or after it is cleared. */
  markOut(): void {
    this.outPoint = this.t;
    if (this.inPoint >= this.t) this.inPoint = 0;
  }

  /** Advance the playhead. `available` = recorded duration, `complete` = no more frames will come. */
  update(dtWall: number, available: number, complete: boolean): void {
    this.physicsLimited = false;
    if (!this.playing) return;
    const curve = this.speedCurve ? this.speedCurve(this.t) : 1;
    const dt = Math.min(dtWall, 0.1) * this.speed * curve * (this.reverse ? -1 : 1);
    let t = this.t + dt;
    const end = Math.min(this.outPoint, complete ? available : Number.POSITIVE_INFINITY);
    const start = this.inPoint;
    if (!this.reverse) {
      if (t > available && !complete && available < this.outPoint) {
        t = available;
        this.physicsLimited = true;
      } else if (t >= end) {
        if (this.loop) t = start + (t - end) % Math.max(1e-6, end - start);
        else {
          t = end;
          this.playing = false;
        }
      }
    } else if (t <= start) {
      if (this.loop) t = Math.min(end, available);
      else {
        t = start;
        this.playing = false;
      }
    }
    this.t = Math.max(0, t);
  }

  /** How far ahead the worker should simulate for smooth playback. */
  lookahead(): number {
    return 0.06 + this.speed * 0.25;
  }

  faster(): void {
    const i = SPEEDS.findIndex((s) => s >= this.speed - 1e-9);
    this.speed = SPEEDS[Math.min(SPEEDS.length - 1, i + 1)]!;
  }

  slower(): void {
    const i = SPEEDS.findIndex((s) => s >= this.speed - 1e-9);
    this.speed = SPEEDS[Math.max(0, i - 1)]!;
  }
}
