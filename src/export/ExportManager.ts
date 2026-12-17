import { Color4 } from "@babylonjs/core/Maths/math.color";
import {
  AudioBufferSource,
  BufferTarget,
  CanvasSource,
  Mp4OutputFormat,
  Output,
  QUALITY_HIGH,
  QUALITY_MEDIUM,
  QUALITY_VERY_HIGH,
  WebMOutputFormat,
  canEncodeVideo,
  getFirstEncodableAudioCodec,
  type AudioCodec,
  type VideoCodec,
} from "mediabunny";
import type { Application } from "../app/Application";
import type { AudioEngine } from "../audio/AudioEngine";
import { ZipWriter } from "./zip";

export const ASPECTS: [string, number][] = [
  ["16:9", 16 / 9],
  ["9:16", 9 / 16],
  ["1:1", 1],
  ["4:5", 4 / 5],
  ["4:3", 4 / 3],
  ["21:9", 21 / 9],
];

/** Resolution presets by the short side. */
export const RESOLUTIONS: [string, number][] = [
  ["720p", 720],
  ["1080p", 1080],
  ["1440p", 1440],
  ["4K", 2160],
];

export const FPS = [24, 25, 30, 50, 60, 120];

export type VideoFormat = "mp4-avc" | "mp4-hevc" | "webm-vp9" | "webm-av1" | "png-zip";

export const VIDEO_FORMATS: [VideoFormat, string][] = [
  ["mp4-avc", "MP4 · H.264"],
  ["mp4-hevc", "MP4 · H.265"],
  ["webm-vp9", "WebM · VP9"],
  ["webm-av1", "WebM · AV1"],
  ["png-zip", "PNG sequence (ZIP)"],
];

export interface ExportSettings {
  aspect: string;
  resolution: number;
  fps: number;
  format: VideoFormat;
  quality: "medium" | "high" | "very-high";
  /** Recording seconds per output second (0.25 = 4× slow motion). Speed ramps of the active camera apply on top. */
  speed: number;
  useInOut: boolean;
  /** Add the sounds of the reaction (not in a PNG sequence). */
  sound: boolean;
  /** Screenshot supersampling factor. */
  supersample: number;
  transparent: boolean;
}

export function defaultExportSettings(): ExportSettings {
  return {
    aspect: "16:9",
    resolution: 1080,
    fps: 60,
    format: "mp4-avc",
    quality: "high",
    speed: 1,
    useInOut: true,
    sound: true,
    supersample: 2,
    transparent: false,
  };
}

export function outputSize(s: Pick<ExportSettings, "aspect" | "resolution">): [number, number] {
  const a = ASPECTS.find((x) => x[0] === s.aspect)?.[1] ?? 16 / 9;
  const short = s.resolution;
  let w = a >= 1 ? Math.round(short * a) : short;
  let h = a >= 1 ? short : Math.round(short / a);
  // Encoders need even dimensions.
  w += w % 2;
  h += h % 2;
  return [w, h];
}

export interface ExportProgress {
  frame: number;
  frames: number;
  phase: string;
}

/**
 * Offline (frame-by-frame) export: the render loop is paused, the engine is resized to the target
 * resolution and each frame is rendered from the recording at an exact time, so output is smooth
 * whatever the machine speed and independent from physics cost.
 */
export class ExportManager {
  busy = false;
  private cancelled = false;

  constructor(
    private app: Application,
    private audio: AudioEngine,
  ) {}

  cancel(): void {
    this.cancelled = true;
  }

  static async supported(format: VideoFormat, w: number, h: number): Promise<boolean> {
    if (format === "png-zip") return true;
    if (typeof VideoEncoder === "undefined") return false;
    const codec = codecOf(format);
    try {
      return await canEncodeVideo(codec, { width: w, height: h });
    } catch {
      return false;
    }
  }

  /** Audio codec this browser can put in the format: AAC in MP4 when available, else Opus. Null: no sound. */
  static async audioCodec(format: VideoFormat): Promise<AudioCodec | null> {
    if (format === "png-zip" || typeof AudioEncoder === "undefined") return null;
    const codecs: AudioCodec[] = format.startsWith("webm") ? ["opus"] : ["aac", "opus"];
    return getFirstEncodableAudioCodec(codecs, { numberOfChannels: 2, sampleRate: 48000, quality: QUALITY_HIGH });
  }

  /** Render one still image at the given size with supersampling. */
  async screenshot(s: ExportSettings, w?: number, h?: number): Promise<Blob> {
    const [W, H] = w && h ? [w, h] : outputSize(s);
    const ss = Math.max(1, Math.min(4, Math.round(s.supersample)));
    // Keep the render target within GPU limits.
    const maxSide = this.app.sm.engine.getCaps().maxTextureSize || 8192;
    const k = Math.min(ss, maxSide / Math.max(W, H));
    const rw = Math.round(W * k);
    const rh = Math.round(H * k);
    return this.withOffline(rw, rh, s.transparent, async () => {
      this.renderFrame(this.app.playback.t, 0);
      const bmp = await createImageBitmap(this.app.canvas);
      const out = document.createElement("canvas");
      out.width = W;
      out.height = H;
      const ctx = out.getContext("2d")!;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(bmp, 0, 0, W, H);
      bmp.close();
      return await new Promise<Blob>((res, rej) =>
        out.toBlob((b) => (b ? res(b) : rej(new Error("PNG encoding failed"))), "image/png"),
      );
    });
  }

  /** Time range to export (recording seconds). */
  range(s: ExportSettings): [number, number] {
    const pb = this.app.playback;
    const dur = this.app.recording?.duration ?? 0;
    if (s.useInOut) return [Math.max(0, pb.inPoint), Math.min(dur, Number.isFinite(pb.outPoint) ? pb.outPoint : dur)];
    return [0, dur];
  }

  /** Output frame times (recording seconds), honoring the export speed and the camera speed ramps. */
  frameTimes(s: ExportSettings): number[] {
    const [t0, t1] = this.range(s);
    const curve = this.app.playback.speedCurve;
    const times: number[] = [];
    let t = t0;
    const dt = 1 / s.fps;
    while (t <= t1 + 1e-9 && times.length < 200000) {
      times.push(t);
      t += dt * s.speed * (curve ? curve(t) : 1);
    }
    return times;
  }

  async exportVideo(s: ExportSettings, onProgress: (p: ExportProgress) => void): Promise<{ blob: Blob; name: string }> {
    const app = this.app;
    if (!app.recording) throw new Error("Nothing to export: run a simulation first");
    const [W, H] = outputSize(s);
    const [, t1] = this.range(s);
    // Make sure the recording covers the range.
    if (!app.replayOnly && app.recording.duration < t1 - 1e-3 && !app.recording.complete) {
      onProgress({ frame: 0, frames: 0, phase: "Simulating…" });
      app.sim.runTo(t1);
      while (app.recording.duration < t1 - 1e-3 && !app.recording.complete && !this.cancelled) await sleep(50);
    }
    const times = this.frameTimes(s);
    if (times.length < 2) throw new Error("Export range is empty (check In/Out markers)");
    this.cancelled = false;
    if (s.format === "png-zip") return this.exportPngZip(s, times, W, H, onProgress);

    const codec = codecOf(s.format);
    if (!(await ExportManager.supported(s.format, W, H)))
      throw new Error(`${codec.toUpperCase()} encoding is not supported by this browser at ${W}×${H}`);
    const webm = s.format.startsWith("webm");
    const target = new BufferTarget();
    const output = new Output({
      format: webm ? new WebMOutputFormat() : new Mp4OutputFormat({ fastStart: "in-memory" }),
      target,
    });
    const quality = s.quality === "very-high" ? QUALITY_VERY_HIGH : s.quality === "high" ? QUALITY_HIGH : QUALITY_MEDIUM;
    const audioCodec = s.sound ? await ExportManager.audioCodec(s.format) : null;
    return this.withOffline(W, H, false, async () => {
      const source = new CanvasSource(app.canvas, { codec, quality, keyFrameInterval: 1 });
      output.addVideoTrack(source, { frameRate: s.fps });
      const track = audioCodec ? this.audio.createTrack(times.length, s.fps) : null;
      const audioSource = audioCodec ? new AudioBufferSource({ codec: audioCodec, quality: QUALITY_HIGH }) : null;
      if (audioSource) output.addAudioTrack(audioSource);
      await output.start();
      try {
        for (let i = 0; i < times.length; i++) {
          if (this.cancelled) {
            await output.cancel();
            throw new Error("Export cancelled");
          }
          this.renderFrame(times[i]!, i ? 1 / s.fps : 0);
          const added = source.add(i / s.fps, 1 / s.fps); // captures the canvas now
          // the sounds heard while this frame is shown; the last frame has no next time
          if (i + 1 < times.length) track?.frame(i, times[i]!, times[i + 1]!);
          await added;
          if (i % 4 === 0) {
            onProgress({ frame: i + 1, frames: times.length, phase: "Encoding" });
            await sleep(0);
          }
        }
        onProgress({ frame: times.length, frames: times.length, phase: "Finalizing" });
        if (track && audioSource) await audioSource.add(await track.render());
        await output.finalize();
      } catch (e) {
        if (output.state !== "canceled" && output.state !== "finalized") await output.cancel().catch(() => {});
        throw e;
      }
      const blob = new Blob([target.buffer!], { type: webm ? "video/webm" : "video/mp4" });
      return { blob, name: `chain-reaction-${W}x${H}-${s.fps}fps.${webm ? "webm" : "mp4"}` };
    });
  }

  private async exportPngZip(s: ExportSettings, times: number[], W: number, H: number, onProgress: (p: ExportProgress) => void) {
    const zip = new ZipWriter();
    return this.withOffline(W, H, s.transparent, async () => {
      for (let i = 0; i < times.length; i++) {
        if (this.cancelled) throw new Error("Export cancelled");
        this.renderFrame(times[i]!, i ? 1 / s.fps : 0);
        const blob = await new Promise<Blob>((res, rej) =>
          this.app.canvas.toBlob((b) => (b ? res(b) : rej(new Error("PNG encoding failed"))), "image/png"),
        );
        zip.add(`frame_${String(i).padStart(6, "0")}.png`, new Uint8Array(await blob.arrayBuffer()));
        onProgress({ frame: i + 1, frames: times.length, phase: "Rendering PNG" });
      }
      return { blob: zip.finish(), name: `chain-reaction-${W}x${H}-${s.fps}fps-png.zip` };
    });
  }

  /**
   * Render the recording at time t (dt = output frame interval, for camera smoothing), then the scene.
   * The canvas must be read in the same task: WebGPU submits its commands in endFrame() and the
   * canvas is cleared once control returns to the browser.
   */
  private renderFrame(t: number, dt: number): void {
    const app = this.app;
    app.playback.t = t;
    app.renderAt(t, true);
    for (const h of app.cameraHooks) h(t, dt);
    app.drawOverlays();
    const engine = app.sm.engine;
    engine.beginFrame();
    app.sm.scene.render();
    engine.endFrame();
  }

  /** Pause the interactive loop, resize the drawing buffer, run fn, restore everything. */
  private async withOffline<T>(w: number, h: number, transparent: boolean, fn: () => Promise<T>): Promise<T> {
    const app = this.app;
    const sm = app.sm;
    const engine = sm.engine;
    if (this.busy) throw new Error("An export is already running");
    this.busy = true;
    const wasPlaying = app.playback.playing;
    const t = app.playback.t;
    app.playback.playing = false;
    app.renderPaused = true;
    sm.sizeLocked = true;
    const scaling = engine.getHardwareScalingLevel();
    const clear = sm.scene.clearColor.clone();
    const fog = sm.scene.fogEnabled;
    const envVisible = sm.envRoot?.isEnabled() ?? true;
    try {
      engine.setHardwareScalingLevel(1);
      engine.setSize(w, h);
      if (transparent) {
        sm.scene.clearColor = new Color4(0, 0, 0, 0);
        sm.scene.fogEnabled = false;
        sm.envRoot?.setEnabled(false);
      }
      return await fn();
    } finally {
      sm.scene.clearColor = clear;
      sm.scene.fogEnabled = fog;
      sm.envRoot?.setEnabled(envVisible);
      engine.setHardwareScalingLevel(scaling);
      sm.sizeLocked = false;
      sm.resize();
      app.playback.t = t;
      app.playback.playing = wasPlaying;
      app.renderPaused = false;
      app.renderAt(t, true);
      this.busy = false;
    }
  }
}

function codecOf(f: VideoFormat): VideoCodec {
  switch (f) {
    case "mp4-hevc":
      return "hevc";
    case "webm-vp9":
      return "vp9";
    case "webm-av1":
      return "av1";
    default:
      return "avc";
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
