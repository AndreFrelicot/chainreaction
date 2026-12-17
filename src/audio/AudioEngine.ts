import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { Application } from "../app/Application";
import { Rng } from "../core/rng";
import { mixInto, pitchAt, synthSounds, voicesBetween, type AudioSettings, type SoundKind, type Voice } from "./sounds";

export function defaultAudio(): AudioSettings {
  return { enabled: true, master: 0.7, traps: 0.9, impacts: 0.6, slowmoPitch: true, maxVoicesPerFrame: 18 };
}

/** Sound track of an exported video, built frame by frame along with the images. */
export interface SoundTrack {
  /** Add the sounds between two recording times, heard during output frame `i`. Call it after rendering the frame (camera). */
  frame(i: number, from: number, to: number): void;
  render(): Promise<AudioBuffer>;
}

/**
 * Procedural sound: every sample is synthesized at startup (no audio files). Sounds are scheduled
 * from the recording's event log as the playhead crosses events, so audio matches replays,
 * scrubbing direction (forward only) and slow motion.
 */
export class AudioEngine {
  settings = defaultAudio();
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private buffers = new Map<SoundKind, AudioBuffer[]>();
  private lastT = -1;
  private rng = new Rng(7);
  private tmp = new Vector3();

  constructor(private app: Application) {
    // Browsers only start audio from a user gesture, and for a finger that is the release, not the press.
    // The listeners stay: phones also stop the audio after a call or when the page goes to the background.
    const unlock = () => void this.ensure().catch(() => {});
    for (const type of ["pointerdown", "pointerup", "touchend", "keydown"]) window.addEventListener(type, unlock, true);
    app.frameHooks.add(() => this.tick());
    app.on("rebuild", () => (this.lastT = -1));
  }

  private async ensure(): Promise<void> {
    if (this.ctx) {
      if (this.ctx.state !== "running") await this.ctx.resume();
      return;
    }
    // iOS: play like a video does, even when the phone is in silent mode
    const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
    if (session) session.type = "playback";
    const ctx = new AudioContext({ latencyHint: "interactive" });
    this.ctx = ctx;
    this.master = this.createMaster(ctx);
    for (const [kind, samples] of synthSounds(ctx.sampleRate))
      this.buffers.set(
        kind,
        samples.map((data) => {
          const b = ctx.createBuffer(1, data.length, ctx.sampleRate);
          b.copyToChannel(data as Float32Array<ArrayBuffer>, 0);
          return b;
        }),
      );
  }

  /** Master volume and compressor, shared by the live output and the exported track. */
  private createMaster(ctx: BaseAudioContext): GainNode {
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -18;
    comp.knee.value = 12;
    comp.ratio.value = 6;
    comp.attack.value = 0.002;
    comp.release.value = 0.12;
    const master = ctx.createGain();
    master.gain.value = this.settings.master;
    master.connect(comp).connect(ctx.destination);
    return master;
  }

  setMaster(v: number): void {
    this.settings.master = v;
    if (this.master) this.master.gain.value = v;
  }

  /**
   * Offline sound track for `frames` output frames at `fps`: the same sounds as live playback, placed at
   * their exact time. Voices are mixed here rather than as audio nodes (a long export has tens of thousands).
   */
  createTrack(frames: number, fps: number): SoundTrack {
    const sr = 48000;
    const samples = synthSounds(sr);
    const rng = new Rng(7);
    const left = new Float32Array(Math.ceil((frames / fps) * sr));
    const right = new Float32Array(left.length);
    return {
      frame: (i, from, to) => {
        const rec = this.app.recording;
        if (!rec || to <= from) return;
        const rate = pitchAt((to - from) * fps, this.settings);
        for (const v of voicesBetween(rec.events, from, to, 1 / fps, this.settings, 60 / fps)) {
          const list = samples.get(v.kind)!;
          const { pan, gain } = this.place(v);
          const at = Math.round((i / fps + v.delay) * sr);
          mixInto(left, right, list[rng.int(0, list.length - 1)]!, at, rate * rng.range(0.96, 1.04), gain, pan);
        }
      },
      render: () => {
        const ctx = new OfflineAudioContext(2, left.length, sr);
        const mix = ctx.createBuffer(2, left.length, sr);
        mix.copyToChannel(left, 0);
        mix.copyToChannel(right, 1);
        const src = ctx.createBufferSource();
        src.buffer = mix;
        src.connect(this.createMaster(ctx));
        src.start();
        return ctx.startRendering();
      },
    };
  }

  private tick(): void {
    const app = this.app;
    const rec = app.recording;
    const t = app.playback.t;
    const prev = this.lastT;
    this.lastT = t;
    if (!rec || !this.ctx || !this.settings.enabled || this.ctx.state !== "running") return;
    if (app.renderPaused || !app.playback.playing || prev < 0 || t <= prev || t - prev > 0.5) return;
    const voices = voicesBetween(rec.events, prev, t, 0.016, this.settings);
    if (!voices.length) return;
    const speed = app.playback.speed * (app.playback.speedCurve ? app.playback.speedCurve(t) : 1);
    const rate = pitchAt(speed, this.settings);
    for (const v of voices) this.play(v, rate);
  }

  /** Volume and stereo position of a sound seen from the active camera. */
  private place(v: Voice): { pan: number; gain: number } {
    const cam = this.app.sm.scene.activeCamera;
    if (!cam) return { pan: 0, gain: v.gain };
    this.tmp.set(v.x, v.y, v.z);
    const p = Vector3.TransformCoordinates(this.tmp, cam.getViewMatrix());
    const d = Math.max(0.05, p.length());
    const pan = Math.max(-1, Math.min(1, p.x / Math.max(0.2, Math.abs(p.z))));
    return { pan: pan * 0.8, gain: v.gain * Math.min(1.5, 0.45 / d + 0.15) };
  }

  private play(v: Voice, rate: number): void {
    const ctx = this.ctx!;
    const list = this.buffers.get(v.kind);
    if (!list?.length) return;
    const { pan, gain } = this.place(v);
    const src = ctx.createBufferSource();
    src.buffer = list[this.rng.int(0, list.length - 1)]!;
    src.playbackRate.value = rate * this.rng.range(0.96, 1.04);
    const g = ctx.createGain();
    g.gain.value = gain;
    const p = ctx.createStereoPanner();
    p.pan.value = pan;
    src.connect(g).connect(p).connect(this.master!);
    src.start(ctx.currentTime + v.delay);
  }
}
