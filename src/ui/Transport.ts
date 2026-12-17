import type { Application } from "../app/Application";
import { EventType } from "../core/types";
import { SPEEDS } from "../replay/Playback";
import { button, el, fmtTime, toast } from "./controls";

export interface TimelineMarker {
  t: number;
  color: string;
  label?: string;
  lane?: number;
}

/**
 * Bottom transport bar (play/pause/reverse/step/speed/loop) and the timeline canvas with
 * recorded range, physics head, launch markers, the reaction's progress (cumulative share of
 * traps fired, plus an activation-rate heat strip), in/out points and extra lanes (camera
 * keys, director shots). Hovering shows the values at that time.
 */
export class Transport {
  private canvas: HTMLCanvasElement;
  private timecode: HTMLElement;
  private status: HTMLElement;
  private statusText: HTMLElement;
  private playBtn: HTMLButtonElement;
  private revBtn: HTMLButtonElement;
  private loopBtn: HTMLButtonElement;
  private speedSel: HTMLSelectElement;
  private dragging = false;
  /** Visible range of the timeline. */
  viewEnd = 5;
  /** Recording the user zoomed the timeline on (the view then stops auto-fitting its duration). */
  private zoomedOn: unknown = null;
  extraMarkers: () => TimelineMarker[] = () => [];
  extraRanges: () => { t0: number; t1: number; color: string; label: string }[] = () => [];
  private actCache: ActivationStats = { rec: null, n: -1, times: new Float64Array(0), rate: new Float32Array(0), peak: 0, peakT: 0 };
  /** Offscreen copy of the progress graph (redrawn only when its inputs change). */
  private graph: { canvas: HTMLCanvasElement | null; key: string } = { canvas: null, key: "" };
  private statsText: HTMLElement;
  private hoverTip: HTMLElement | null = null;
  private lastStats = "";
  private launchCache: { rec: unknown; n: number; times: number[] } = { rec: null, n: 0, times: [] };
  private ctx2d: CanvasRenderingContext2D | null = null;
  private cssW = 0;
  private cssH = 0;
  private lastDrawKey = "";
  private lastDrawMs = 0;
  private lastTimeText = "";
  private lastPlayIcon = -1;
  private lastRevActive = false;
  private lastSpeedVal = -1;
  private lastStatusCls = "";
  private lastStatusText = "";

  constructor(
    private app: Application,
    host: HTMLElement,
  ) {
    const pb = app.playback;
    this.timecode = el("div", { class: "timecode" }, "0:00.000");
    this.status = el("div", { class: "status-dot" });
    this.statusText = el("span", { class: "note tl-status" }, "");
    this.statsText = el("span", {
      class: "note tl-stats",
      "data-tip": "Timeline: the orange curve is the share of traps fired so far; the strip under it is the activation rate (brighter = faster). Hover the timeline for values.",
    });
    this.playBtn = button("", () => this.togglePlay(false), { icon: "play", cls: "icon primary t-play", tip: "Play / pause (Space)" });
    this.revBtn = button("", () => this.togglePlay(true), { icon: "reverse", cls: "icon t-extra", tip: "Play in reverse (Shift+Space)" });
    this.loopBtn = button(
      "",
      () => {
        pb.loop = !pb.loop;
        this.loopBtn.classList.toggle("active", pb.loop);
      },
      { icon: "loop", cls: "icon t-extra", tip: "Loop between in/out markers (L)" },
    );
    this.speedSel = el("select", {
      class: "speed-select",
      "data-tip": "Playback speed ([ / ]). Never changes the physics.",
    }) as HTMLSelectElement;
    for (const s of SPEEDS) this.speedSel.append(el("option", { value: String(s) }, s + "×"));
    this.speedSel.value = "1";
    this.speedSel.addEventListener("change", () => (pb.speed = +this.speedSel.value));
    this.speedSel.addEventListener("keydown", (e) => e.stopPropagation());

    // Rarely used controls (single physics step, in/out markers) stay behind a "more" toggle.
    const adv = el(
      "span",
      { class: "transport-adv" },
      button("Step", () => this.physicsStep(), {
        icon: "physics",
        cls: "sm ghost",
        tip: "Advance the simulation by exactly one physics step (.)",
      }),
      button("In", () => pb.markIn(), { cls: "sm ghost", tip: "Set in marker (I)" }),
      button("Out", () => pb.markOut(), { cls: "sm ghost", tip: "Set out marker (O)" }),
      button(
        "Clear",
        () => {
          pb.inPoint = 0;
          pb.outPoint = Number.POSITIVE_INFINITY;
        },
        { cls: "sm ghost", tip: "Clear in/out markers" },
      ),
    );
    const more = button("⋯", () => more.classList.toggle("active", bar.classList.toggle("show-adv")), {
      cls: "sm ghost",
      tip: "More controls: single physics step, in/out markers",
    });
    const bar = el(
      "div",
      { class: "transport" },
      button("", () => app.reset(), { icon: "reset", cls: "icon ghost", tip: "Reset to initial configuration (R)" }),
      button("", () => app.restart(), {
        icon: "restart",
        cls: "icon ghost t-extra",
        tip: "Restart with identical initial conditions, including your launches (Shift+R)",
      }),
      el("div", { class: "sep" }),
      button("", () => this.seek(pb.inPoint), { icon: "start", cls: "icon ghost t-extra", tip: "Go to start (Home)" }),
      button("", () => this.frameStep(-1), { icon: "stepb", cls: "icon ghost t-extra", tip: "Previous recorded frame (←)" }),
      this.revBtn,
      this.playBtn,
      button("", () => this.frameStep(1), { icon: "stepf", cls: "icon ghost t-extra", tip: "Next recorded frame (→)" }),
      button("", () => this.seek(app.recording?.duration ?? 0), { icon: "end", cls: "icon ghost t-extra", tip: "Go to live head (End)" }),
      el("div", { class: "sep" }),
      this.timecode,
      this.speedSel,
      this.loopBtn,
      more,
      adv,
      el("div", { style: { flex: "1" } }),
      this.statsText,
      this.status,
      this.statusText,
    );
    this.canvas = el("canvas", { id: "timeline" }) as HTMLCanvasElement;
    host.append(bar, el("div", { class: "timeline-wrap" }, this.canvas));
    this.ctx2d = this.canvas.getContext("2d");
    const syncSize = () => {
      const w = this.canvas.clientWidth;
      const h = this.canvas.clientHeight;
      if (w > 0 && h > 0 && (w !== this.cssW || h !== this.cssH)) {
        this.cssW = w;
        this.cssH = h;
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        this.canvas.width = Math.round(w * dpr);
        this.canvas.height = Math.round(h * dpr);
        this.lastDrawKey = "";
      }
    };
    if (typeof ResizeObserver !== "undefined") {
      new ResizeObserver(syncSize).observe(this.canvas);
    }
    requestAnimationFrame(syncSize);
    this.canvas.addEventListener("pointerdown", (e) => {
      this.dragging = true;
      this.canvas.setPointerCapture(e.pointerId);
      this.scrubTo(e);
    });
    this.canvas.addEventListener("pointermove", (e) => {
      if (this.dragging) this.scrubTo(e);
      this.hover(e);
    });
    const release = () => (this.dragging = false);
    this.canvas.addEventListener("pointerup", release);
    this.canvas.addEventListener("pointercancel", release);
    this.canvas.addEventListener("pointerleave", () => this.hideHover());
    this.canvas.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        this.viewEnd = Math.max(0.5, this.viewEnd * (e.deltaY > 0 ? 1.15 : 0.87));
        this.zoomedOn = this.app.recording;
      },
      { passive: false },
    );
    app.frameHooks.add(() => this.update());
  }

  togglePlay(reverse: boolean): void {
    const pb = this.app.playback;
    if (this.app.previewMode) {
      this.app.setMode("simulate");
      return;
    }
    if (this.app.buffering) {
      // waiting for the physics: Space / pause cancels the wait
      this.app.cancelBuffering();
      return;
    }
    if (pb.playing && pb.reverse === reverse) pb.playing = false;
    else {
      pb.reverse = reverse;
      pb.playing = true;
      const rec = this.app.recording;
      if (!reverse && rec && rec.complete && pb.t >= rec.duration - 1e-6) pb.t = pb.inPoint;
    }
  }

  seek(t: number): void {
    const rec = this.app.recording;
    if (!rec) return;
    this.app.cancelBuffering();
    this.app.playback.t = Math.max(0, Math.min(rec.duration, t));
    this.app.renderAt(this.app.playback.t, true);
  }

  frameStep(dir: number): void {
    const rec = this.app.recording;
    if (!rec) return;
    this.app.playback.playing = false;
    const f = rec.frameAt(this.app.playback.t + (dir > 0 ? 1e-7 : -1e-7));
    const target =
      dir > 0 ? Math.min(rec.frames - 1, f + 1) : Math.max(0, f - (Math.abs(rec.timeOf(f) - this.app.playback.t) < 1e-7 ? 1 : 0));
    if (dir > 0 && f >= rec.frames - 1 && !rec.complete) {
      this.physicsStep();
      return;
    }
    this.seek(rec.timeOf(target));
  }

  physicsStep(): void {
    const app = this.app;
    app.playback.playing = false;
    if (app.sim.done || app.replayOnly) {
      toast(app.sim.cached ? "This run was loaded from the cache: it is complete" : "The simulation is complete");
      return;
    }
    app.sim.step(1);
    const prev = app.recording?.duration ?? 0;
    const wait = () => {
      if ((app.recording?.duration ?? 0) > prev) this.seek(app.recording!.duration);
      else setTimeout(wait, 10);
    };
    wait();
  }

  private scrubTo(e: PointerEvent): void {
    const r = this.canvas.getBoundingClientRect();
    const u = (e.clientX - r.left - 8) / (r.width - 16);
    this.app.playback.playing = false;
    this.seek(u * this.viewEnd);
  }

  private update(): void {
    const app = this.app;
    const pb = app.playback;
    const rec = app.recording;
    const dur = rec?.duration ?? 0;
    const timeText = `${fmtTime(pb.t)} / ${fmtTime(dur)}`;
    if (timeText !== this.lastTimeText) {
      this.lastTimeText = timeText;
      this.timecode.innerHTML = `${fmtTime(pb.t)} <small>/ ${fmtTime(dur)}</small>`;
    }
    const playIcon = pb.playing && !pb.reverse ? 1 : 0;
    if (playIcon !== this.lastPlayIcon) {
      this.lastPlayIcon = playIcon;
      this.playBtn.innerHTML = playIcon
        ? '<svg viewBox="0 0 24 24"><rect x="6" y="5" width="4" height="14" rx="1" fill="currentColor"/><rect x="14" y="5" width="4" height="14" rx="1" fill="currentColor"/></svg>'
        : '<svg viewBox="0 0 24 24"><path d="M7 5l12 7-12 7z" fill="currentColor"/></svg>';
    }
    const revActive = pb.playing && pb.reverse;
    if (revActive !== this.lastRevActive) {
      this.lastRevActive = revActive;
      this.revBtn.classList.toggle("active", revActive);
    }
    if (pb.speed !== this.lastSpeedVal) {
      this.lastSpeedVal = pb.speed;
      if (+this.speedSel.value !== pb.speed) this.speedSel.value = String(pb.speed);
    }
    const live = rec && !rec.complete && !app.sim.done && pb.t >= dur - 0.05;
    let st = "";
    let cls = "status-dot";
    if (app.previewMode) st = "LAYOUT PREVIEW";
    else if (app.buffering) {
      cls += " wait";
      st = app.startAt === null ? "PRECOMPUTING PHYSICS" : `PLAYBACK IN ≈ ${Math.max(0, Math.ceil((app.startAt - performance.now()) / 1000))} s`;
    } else if (pb.physicsLimited) {
      cls += " wait";
      st = `PHYSICS ${(app.sim.perf.stepsPerSecond / (app.project.physics.stepHz || 240)).toFixed(2)}× REALTIME`;
    } else if (live) {
      cls += " live";
      st = "LIVE SIMULATION";
    } else if (rec) {
      cls += " replay";
      st = app.sim.cached ? "REPLAY · from cache" : rec.complete ? "REPLAY · simulation complete" : "REPLAY · precomputing";
    }
    if (cls !== this.lastStatusCls) {
      this.lastStatusCls = cls;
      this.status.className = cls;
    }
    if (st !== this.lastStatusText) {
      this.lastStatusText = st;
      this.statusText.textContent = st;
    }
    this.draw();
  }

  private launchTimes(): number[] {
    const rec = this.app.recording!;
    const ev = rec.events;
    if (this.launchCache.rec !== rec) {
      this.launchCache = { rec, n: 0, times: [] };
    }
    if (this.launchCache.n < ev.count) {
      for (let i = this.launchCache.n; i < ev.count; i++) {
        if (ev.type[i] === EventType.LAUNCH) this.launchCache.times.push(ev.t[i]!);
      }
      this.launchCache.n = ev.count;
    }
    return this.launchCache.times;
  }

  /** Sorted activation times and a smoothed activation rate (per second), cached per event count. */
  private activationStats(): ActivationStats {
    const rec = this.app.recording!;
    const ev = rec.events;
    const c = this.actCache;
    if (c.rec === rec && c.n === ev.count) return c;
    const list: number[] = [];
    for (let i = 0; i < ev.count; i++) if (ev.type[i] === EventType.ACTIVATION) list.push(ev.t[i]!);
    const times = Float64Array.from(list).sort();
    const n = Math.max(1, Math.ceil((rec.duration + 1) / RATE_DT));
    const bins = new Float32Array(n);
    for (const t of times) bins[Math.min(n - 1, Math.floor(t / RATE_DT))]!++;
    // Gaussian smoothing (σ = 60 ms) → activations per second
    const sig = 0.06 / RATE_DT;
    const r = Math.ceil(sig * 3);
    const ker: number[] = [];
    let ks = 0;
    for (let j = -r; j <= r; j++) ks += ker[j + r] = Math.exp(-(j * j) / (2 * sig * sig));
    const rate = new Float32Array(n);
    let peak = 0;
    let peakT = 0;
    for (let i = 0; i < n; i++) {
      let v = 0;
      for (let j = -r; j <= r; j++) {
        const k = i + j;
        if (k >= 0 && k < n) v += bins[k]! * ker[j + r]!;
      }
      v /= ks * RATE_DT;
      rate[i] = v;
      if (v > peak) {
        peak = v;
        peakT = (i + 0.5) * RATE_DT;
      }
    }
    this.actCache = { rec, n: ev.count, times, rate, peak, peakT };
    return this.actCache;
  }

  private hover(e: PointerEvent): void {
    const rec = this.app.recording;
    if (!rec) return this.hideHover();
    const r = this.canvas.getBoundingClientRect();
    const t = ((e.clientX - r.left - 8) / (r.width - 16)) * this.viewEnd;
    if (t < 0 || t > rec.duration) return this.hideHover();
    const st = this.activationStats();
    const total = Math.max(1, rec.header.nTraps);
    const fired = upperBound(st.times, t);
    const rate = st.rate[Math.min(st.rate.length - 1, Math.floor(t / RATE_DT))] ?? 0;
    if (!this.hoverTip) {
      this.hoverTip = el("div", { class: "tip" });
      document.body.append(this.hoverTip);
    }
    const tip = this.hoverTip;
    tip.innerHTML =
      `<b>${t.toFixed(2)} s</b><br>${fired} / ${total} traps fired (${Math.round((fired / total) * 100)}%)` +
      `<br>${Math.round(rate)} activations/s`;
    const tw = tip.offsetWidth;
    tip.style.left = `${Math.min(window.innerWidth - tw - 8, e.clientX + 12)}px`;
    tip.style.top = `${r.top - tip.offsetHeight - 6}px`;
  }

  private hideHover(): void {
    this.hoverTip?.remove();
    this.hoverTip = null;
  }

  /** Cumulative "traps fired" area + activation-rate heat strip, rendered offscreen. */
  private progressGraph(w: number, h: number, dpr: number, X: (t: number) => number, dur: number): HTMLCanvasElement {
    const rec = this.app.recording!;
    const st = this.activationStats();
    const total = Math.max(1, rec.header.nTraps);
    const key = `${st.n}|${w}x${h}@${dpr}|${this.viewEnd.toFixed(3)}|${Math.round(dur * 30)}`;
    let c = this.graph.canvas;
    if (c && this.graph.key === key) return c;
    if (!c) c = this.graph.canvas = document.createElement("canvas");
    this.graph.key = key;
    c.width = Math.round(w * dpr);
    c.height = Math.round(h * dpr);
    const g = c.getContext("2d")!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const L = X(0);
    const x1 = X(dur);
    const top = 16;
    const bot = h - 9;
    const pxPerS = X(1) - L;
    // cumulative share of traps fired (0 → 100 %), with a faint 100 % guide
    g.fillStyle = "rgba(255,255,255,0.06)";
    g.fillRect(L, top, x1 - L, 1);
    g.beginPath();
    g.moveTo(L, bot);
    let k = 0;
    const dx = 1 / dpr;
    for (let x = L; x <= x1 + dx; x += dx) {
      const t = (x - L) / pxPerS;
      while (k < st.times.length && st.times[k]! <= t) k++;
      g.lineTo(x, bot - (k / total) * (bot - top));
    }
    g.lineTo(x1, bot);
    g.closePath();
    g.fillStyle = "rgba(255,138,61,0.1)";
    g.fill();
    g.beginPath();
    k = 0;
    for (let x = L; x <= x1 + dx; x += dx) {
      const t = (x - L) / pxPerS;
      while (k < st.times.length && st.times[k]! <= t) k++;
      const y = bot - (k / total) * (bot - top);
      if (x === L) g.moveTo(x, y);
      else g.lineTo(x, y);
    }
    g.strokeStyle = "#ff8a3d";
    g.lineWidth = 1.5;
    g.stroke();
    // activation-rate heat strip under the curve
    if (st.peak > 0) {
      for (let x = Math.floor(L); x < x1; x++) {
        const t = (x + 0.5 - L) / pxPerS;
        const v = (st.rate[Math.min(st.rate.length - 1, Math.floor(t / RATE_DT))] ?? 0) / st.peak;
        if (v < 0.01) continue;
        g.fillStyle = `rgba(255,${Math.round(138 + 90 * v)},${Math.round(61 + 120 * v)},${(0.15 + 0.85 * Math.sqrt(v)).toFixed(3)})`;
        g.fillRect(x, h - 7, 1, 6);
      }
    }
    return c;
  }

  private draw(): void {
    const g = this.ctx2d;
    if (!g) return;
    const c = this.canvas;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (!this.cssW || !this.cssH) {
      this.cssW = c.clientWidth;
      this.cssH = c.clientHeight;
      if (!this.cssW || !this.cssH) return;
      c.width = Math.round(this.cssW * dpr);
      c.height = Math.round(this.cssH * dpr);
    }
    const w = this.cssW;
    const h = this.cssH;
    const app = this.app;
    const rec = app.recording;
    const pb = app.playback;
    const dur = rec?.duration ?? 0;
    // fit the recorded duration, unless the user zoomed in on this recording (then only follow the playhead)
    const fitDur = this.zoomedOn !== rec && dur > this.viewEnd;
    if (pb.t > this.viewEnd * 0.95 || fitDur) this.viewEnd = Math.max(this.viewEnd, Math.max(pb.t, fitDur ? dur : 0) * 1.15);
    const ranges = this.extraRanges();
    const markers = this.extraMarkers();
    const key = `${Math.round(pb.t * 120)}|${Math.round(dur * 60)}|${this.viewEnd.toFixed(2)}|${pb.inPoint}|${pb.outPoint}|${rec?.events.count ?? -1}|${w}x${h}|${ranges.length}|${markers.length}`;
    if (key === this.lastDrawKey) return;
    const now = performance.now();
    // Throttle 2D timeline redraws to ~30 Hz during continuous playback (immediate when paused/scrubbing).
    if (pb.playing && !this.dragging && now - this.lastDrawMs < 32) return;
    this.lastDrawKey = key;
    this.lastDrawMs = now;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const L = 8;
    const W = w - 16;
    const X = (t: number) => L + (t / this.viewEnd) * W;
    // background lanes
    g.fillStyle = "#0d0e11";
    g.fillRect(L, 0, W, h);
    // ticks
    g.fillStyle = "#5d636e";
    g.font = "10px ui-monospace, monospace";
    const step = niceStep(this.viewEnd / Math.max(2, Math.min(10, Math.floor(W / 48))));
    for (let t = 0; t <= this.viewEnd; t += step) {
      const x = X(t);
      g.fillRect(x, 0, 1, 5);
      g.fillText(t.toFixed(step < 1 ? 1 : 0) + "s", x + 3, 10);
    }
    if (!rec) return;
    // recorded range
    g.fillStyle = "rgba(82,208,242,0.08)";
    g.fillRect(L, 14, X(dur) - L, h - 14);
    // reaction progress (cached offscreen) + summary in the transport bar
    g.drawImage(this.progressGraph(w, h, dpr, X, dur), 0, 0, w, h);
    {
      const st = this.activationStats();
      const total = Math.max(1, rec.header.nTraps);
      const fired = st.times.length;
      const txt = fired
        ? `${fired}/${total} traps fired · peak ${Math.round(st.peak)}/s at ${st.peakT.toFixed(2)} s`
        : `0/${total} traps fired`;
      if (txt !== this.lastStats) this.statsText.textContent = this.lastStats = txt;
    }
    // event markers: launches (incrementally cached)
    const launches = this.launchTimes();
    if (launches.length) {
      g.fillStyle = "#52d0f2";
      for (let i = 0; i < launches.length; i++) g.fillRect(X(launches[i]!) - 1, 14, 2, 8);
    }
    // in/out
    if (pb.inPoint > 0 || Number.isFinite(pb.outPoint)) {
      g.fillStyle = "rgba(255,209,102,0.12)";
      const x0 = X(pb.inPoint);
      const x1 = Number.isFinite(pb.outPoint) ? X(pb.outPoint) : X(dur);
      g.fillRect(x0, 14, x1 - x0, h - 14);
      g.fillStyle = "#ffd166";
      g.fillRect(x0, 14, 2, h - 14);
      if (Number.isFinite(pb.outPoint)) g.fillRect(x1 - 2, 14, 2, h - 14);
    }
    for (const r of ranges) {
      g.fillStyle = r.color;
      g.fillRect(X(r.t0), h - 12, Math.max(2, X(r.t1) - X(r.t0) - 1), 10);
      g.fillStyle = "#0b0c0f";
      g.font = "9px system-ui";
      if (X(r.t1) - X(r.t0) > 40) g.fillText(r.label, X(r.t0) + 3, h - 4);
    }
    for (const m of markers) {
      g.fillStyle = m.color;
      const x = X(m.t);
      const y = 26 + (m.lane ?? 0) * 10;
      g.beginPath();
      g.moveTo(x, y - 4);
      g.lineTo(x + 4, y);
      g.lineTo(x, y + 4);
      g.lineTo(x - 4, y);
      g.fill();
    }
    // sim head
    g.fillStyle = "rgba(82,208,242,0.7)";
    g.fillRect(X(dur) - 1, 14, 2, h - 14);
    // playhead
    const px = X(pb.t);
    g.fillStyle = "#ff8a3d";
    g.fillRect(px - 1, 0, 2, h);
    g.beginPath();
    g.moveTo(px - 5, 0);
    g.lineTo(px + 5, 0);
    g.lineTo(px, 6);
    g.fill();
  }
}

const RATE_DT = 0.02;

interface ActivationStats {
  rec: unknown;
  n: number;
  /** Activation times, ascending. */
  times: Float64Array;
  /** Smoothed activation rate (per second), RATE_DT bins. */
  rate: Float32Array;
  peak: number;
  peakT: number;
}

/** Number of entries ≤ t in an ascending array. */
function upperBound(a: Float64Array, t: number): number {
  let lo = 0;
  let hi = a.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (a[m]! <= t) lo = m + 1;
    else hi = m;
  }
  return lo;
}

function niceStep(x: number): number {
  const p = Math.pow(10, Math.floor(Math.log10(x)));
  const m = x / p;
  return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p;
}
