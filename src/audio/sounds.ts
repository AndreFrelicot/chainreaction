import { Rng } from "../core/rng";
import { EventType, TrapPart } from "../core/types";
import type { EventLog } from "../sim/EventLog";

export interface AudioSettings {
  enabled: boolean;
  master: number;
  traps: number;
  impacts: number;
  /** Pitch follows playback speed in slow motion. */
  slowmoPitch: boolean;
  maxVoicesPerFrame: number;
}

export type SoundKind = "snap" | "ballBall" | "ballWood" | "ballFloor" | "ballWall" | "ballMetal";

/** One sound to play: what, how loud, where, and when (seconds after the start of the frame). */
export interface Voice {
  kind: SoundKind;
  gain: number;
  x: number;
  y: number;
  z: number;
  delay: number;
}

/** Synthesize every sample (mono, several variants per kind) at the given sample rate. */
export function synthSounds(sr: number): Map<SoundKind, Float32Array[]> {
  const make = (n: number, f: (rng: Rng) => Float32Array) => Array.from({ length: n }, (_, i) => f(new Rng(100 + i * 17)));
  // Celluloid ball hits: short, bright, hollow "tock" with a resonance around 2–4 kHz.
  const tock =
    (f0: number, decay: number, noiseAmt: number, dur = 0.08) =>
    (r: Rng) =>
      synth(sr, dur, (t) => {
        const f = f0 * r.range(0.92, 1.08);
        return (
          (Math.sin(2 * Math.PI * f * t) * 0.6 + Math.sin(2 * Math.PI * f * 2.31 * t) * 0.25) * Math.exp(-t * decay) +
          noise(r) * Math.exp(-t * 900) * noiseAmt
        );
      });
  return new Map<SoundKind, Float32Array[]>([
    // Trap snap: a sharp wooden crack + metallic bar ring + spring buzz.
    [
      "snap",
      make(5, (r) =>
        synth(sr, 0.32, (t) => {
          const crack = noise(r) * Math.exp(-t * 220) * 1.1;
          const body = Math.sin(2 * Math.PI * (310 + r.range(-25, 25)) * t) * Math.exp(-t * 40) * 0.5;
          const ring =
            (Math.sin(2 * Math.PI * 2350 * t) * 0.2 +
              Math.sin(2 * Math.PI * 3720 * t) * 0.12 +
              Math.sin(2 * Math.PI * 5140 * t) * 0.06) *
            Math.exp(-t * 18);
          const buzz = Math.sin(2 * Math.PI * 180 * t + 3 * Math.sin(2 * Math.PI * 23 * t)) * Math.exp(-t * 28) * 0.15;
          return crack + body + ring + buzz;
        }),
      ),
    ],
    ["ballBall", make(6, tock(3300, 95, 0.5, 0.05))],
    ["ballWood", make(6, tock(1250, 70, 0.6))],
    ["ballFloor", make(6, tock(1650, 60, 0.45))],
    ["ballWall", make(4, tock(900, 45, 0.3, 0.12))],
    ["ballMetal", make(4, tock(4200, 40, 0.35, 0.1))],
  ]);
}

/**
 * Sounds of the events recorded in (from, to], spread over `span` seconds of output.
 * `frames`: how many 60 Hz frames that span stands for (the voice budget is per 60 Hz frame).
 */
export function voicesBetween(ev: EventLog, from: number, to: number, span: number, s: AudioSettings, frames = 1): Voice[] {
  const i0 = ev.upperBound(from);
  const i1 = ev.upperBound(to);
  const voices: Voice[] = [];
  for (let i = i0; i < i1; i++) {
    const v = ev.v[i]!;
    let kind: SoundKind;
    let gain: number;
    switch (ev.type[i]) {
      case EventType.TRAP_FIRE:
        kind = "snap";
        gain = s.traps;
        break;
      case EventType.BALL_BALL:
        kind = "ballBall";
        gain = s.impacts * Math.min(1, v / 2.5);
        break;
      case EventType.BALL_TRAP:
        kind = ev.c[i] === TrapPart.BASE ? "ballWood" : "ballMetal";
        gain = s.impacts * Math.min(1, v / 3);
        break;
      case EventType.BALL_FLOOR:
        kind = "ballFloor";
        gain = s.impacts * Math.min(1, v / 3);
        break;
      case EventType.BALL_WALL:
        kind = "ballWall";
        gain = s.impacts * Math.min(1, v / 3);
        break;
      default:
        continue;
    }
    if (gain < 0.02) continue;
    const delay = ((ev.t[i]! - from) / Math.max(1e-6, to - from)) * span;
    voices.push({ kind, gain, x: ev.x[i]!, y: ev.y[i]!, z: ev.z[i]!, delay });
  }
  // Over budget: keep the loudest.
  const max = Math.max(1, Math.round(s.maxVoicesPerFrame * frames));
  if (voices.length > max) voices.sort((a, b) => b.gain - a.gain).length = max;
  // Many simultaneous voices: lower each to keep the sum under control.
  const crowd = 1 / Math.sqrt(Math.max(1, voices.length / frames / 4));
  for (const v of voices) v.gain *= crowd;
  return voices;
}

/** Pitch of the sounds at a playback speed. */
export function pitchAt(speed: number, s: AudioSettings): number {
  return s.slowmoPitch ? Math.max(0.25, Math.min(1, 0.35 + 0.65 * Math.sqrt(speed))) : 1;
}

/** Add a mono sample to a stereo mix at frame `at` (equal-power pan, linear resampling by `rate`). */
export function mixInto(left: Float32Array, right: Float32Array, sample: Float32Array, at: number, rate: number, gain: number, pan: number): void {
  const angle = ((pan + 1) * Math.PI) / 4;
  const gl = Math.cos(angle) * gain;
  const gr = Math.sin(angle) * gain;
  const n = Math.min(Math.floor((sample.length - 1) / rate), left.length - at);
  for (let i = Math.max(0, -at); i < n; i++) {
    const p = i * rate;
    const k = p | 0;
    const v = sample[k]! + (sample[k + 1]! - sample[k]!) * (p - k);
    left[at + i]! += v * gl;
    right[at + i]! += v * gr;
  }
}

function synth(sr: number, dur: number, f: (t: number) => number): Float32Array {
  const n = Math.round(sr * dur);
  const out = new Float32Array(n);
  let peak = 1e-6;
  for (let i = 0; i < n; i++) {
    out[i] = f(i / sr);
    peak = Math.max(peak, Math.abs(out[i]!));
  }
  // 2 ms fade-out to avoid a click at the end (the attack transient is intentional); normalize.
  const fade = Math.round(sr * 0.002);
  for (let i = 0; i < fade && i < n; i++) {
    out[n - 1 - i]! *= i / fade;
  }
  const k = 0.7 / peak;
  for (let i = 0; i < n; i++) out[i]! *= k;
  return out;
}

function noise(r: Rng): number {
  return r.next() * 2 - 1;
}
