import type { Application } from "../app/Application";
import { COMPACT_QUERY, isCoarsePointer } from "../tools/touch";
import { button, el, fmtBytes } from "./controls";

/** Floating statistics (top-left) and performance monitor (top-right). */
export class Hud {
  private stats: HTMLElement;
  private perf: HTMLElement;
  private pill: HTMLElement;
  private last = 0;
  private lastHint = "";
  private sAct: Text;
  private sReady: Text;
  private sPct: Text;
  private sAir: Text;
  private sGen: Text;
  private sSub: Text;
  private pFps: Text;
  private pFrame: Text;
  private pStep: Text;
  private pSim: Text;
  private pBodies: Text;
  private pBalls: Text;
  private pDraws: Text;
  private pMem: Text;
  private pBackend: Text;
  private buffer: HTMLElement;
  private bufferText: Text;
  private bufferBar: HTMLElement;
  private bufferProgress: HTMLElement;
  private bufferTitle: Text;
  showPerf = !window.matchMedia(COMPACT_QUERY).matches;
  showStats = true;
  hint = "";

  constructor(
    private app: Application,
    host: HTMLElement,
  ) {
    this.sAct = document.createTextNode("0");
    this.sReady = document.createTextNode(" / 0");
    this.sPct = document.createTextNode("0%");
    this.sAir = document.createTextNode("0");
    this.sGen = document.createTextNode("0");
    this.sSub = document.createTextNode("");
    const readySpan = el("span", { style: { fontSize: "12px", color: "#8a909c" } });
    readySpan.append(this.sReady);
    const actBig = el("div", { class: "big" });
    actBig.append(this.sAct, readySpan);
    const pctBig = el("div", { class: "big" });
    pctBig.append(this.sPct);
    const airBig = el("div", { class: "big", style: { color: "#52d0f2" } });
    airBig.append(this.sAir);
    const genBig = el("div", { class: "big", style: { color: "#dfe2e8" } });
    genBig.append(this.sGen);
    const sub = el("div", { class: "hud-sub", style: { marginTop: "6px", color: "#8a909c" } });
    sub.append(this.sSub);
    this.stats = el(
      "div",
      { class: "hud-card" },
      el(
        "div",
        { class: "hud-stats" },
        el("div", {}, el("div", { class: "lbl" }, "Activated"), actBig),
        el("div", {}, el("div", { class: "lbl" }, "Reaction"), pctBig),
        el("div", {}, el("div", { class: "lbl" }, "Airborne"), airBig),
        el("div", {}, el("div", { class: "lbl" }, "Generation"), genBig),
      ),
      sub,
    );

    const row = (label: string): [HTMLElement, HTMLElement, Text] => {
      const txt = document.createTextNode("");
      const b = el("b");
      b.append(txt);
      return [el("span", {}, label), b, txt];
    };
    const rFps = row("FPS");
    const rFrame = row("Frame");
    const rStep = row("Physics step");
    const rSim = row("Sim speed");
    const rBodies = row("Bodies");
    const rBalls = row("Active balls");
    const rDraws = row("Draw calls");
    const rMem = row("Replay mem");
    const rBack = row("Backend");
    this.pFps = rFps[2];
    this.pFrame = rFrame[2];
    this.pStep = rStep[2];
    this.pSim = rSim[2];
    this.pBodies = rBodies[2];
    this.pBalls = rBalls[2];
    this.pDraws = rDraws[2];
    this.pMem = rMem[2];
    this.pBackend = rBack[2];
    this.perf = el(
      "div",
      { class: "hud-card hud-perf" },
      rFps[0],
      rFps[1],
      rFrame[0],
      rFrame[1],
      rStep[0],
      rStep[1],
      rSim[0],
      rSim[1],
      rBodies[0],
      rBodies[1],
      rBalls[0],
      rBalls[1],
      rDraws[0],
      rDraws[1],
      rMem[0],
      rMem[1],
      rBack[0],
      rBack[1],
    );
    this.pill = el("div", { class: "hud-pill" });
    this.bufferText = document.createTextNode("");
    this.bufferBar = el("div");
    this.bufferTitle = document.createTextNode("Precomputing the physics for smooth playback");
    this.bufferProgress = el("div", { class: "progress indeterminate" }, this.bufferBar);
    const bufferInfo = el("div", { class: "buffer-info" });
    bufferInfo.append(this.bufferText);
    this.buffer = el(
      "div",
      { class: "hud-card buffer-card", style: { display: "none" } },
      el(
        "div",
        { class: "buffer-title" },
        el("span", { class: "spinner small" }),
        this.bufferTitle,
      ),
      bufferInfo,
      this.bufferProgress,
      el(
        "div",
        { class: "btn-row" },
        button("Play now", () => app.playNow(), {
          icon: "play",
          cls: "sm",
          tip: "Play what is ready; when it catches up, playback follows the physics at its own (slower) speed",
        }),
        button("Wait paused", () => app.cancelBuffering(), {
          cls: "sm ghost",
          tip: "Stop waiting; the physics keeps computing in the background",
        }),
      ),
    );
    host.append(this.stats, this.perf);
    host.parentElement!.append(this.pill, this.buffer);
    app.frameHooks.add(() => this.update());
  }

  private update(): void {
    const now = performance.now();
    if (now - this.last < 150) return;
    this.last = now;
    const app = this.app;
    const rec = app.recording;
    const statsShow = this.showStats && !!rec && !app.previewMode;
    this.stats.style.display = statsShow ? "" : "none";
    this.perf.style.display = this.showPerf ? "" : "none";
    if (statsShow) {
      const s = app.analytics.hudAt(app.playback.t);
      this.sAct.data = String(s.activated);
      this.sReady.data = ` / ${s.readyTraps}`;
      this.sPct.data = `${s.activationPct.toFixed(0)}%`;
      this.sAir.data = String(s.airborne);
      this.sGen.data = String(s.maxGeneration);
      this.sSub.data = `rate ${s.activationsPerSecond.toFixed(1)}/s · collisions ${s.collisions} · v̄ ${s.avgSpeed.toFixed(2)} m/s`;
    }
    if (this.showPerf) {
      const p = app.sim.perf;
      this.pFps.data = app.fps.toFixed(0);
      this.pFrame.data = `${app.frameMs.toFixed(1)} ms`;
      this.pStep.data = `${p.stepMs.toFixed(2)} ms ×${p.substeps}`;
      this.pSim.data = `${(p.stepsPerSecond / app.project.physics.stepHz).toFixed(2)}×`;
      this.pBodies.data = String(p.bodies);
      this.pBalls.data = String(p.activeBalls);
      this.pDraws.data = String(app.drawCalls);
      this.pMem.data = fmtBytes(rec?.byteSize() ?? 0);
      this.pBackend.data = app.sm.isWebGPU ? "WebGPU" : "WebGL2";
    }
    this.buffer.style.display = app.buffering ? "" : "none";
    if (app.buffering && rec) {
      const head = app.analytics.hudAt(rec.duration);
      const rate = app.simRate();
      const ahead = Math.max(0, rec.duration - app.playback.t);
      this.bufferText.data =
        `${rec.duration.toFixed(1)} s computed (${ahead.toFixed(1)} s ahead) · ` +
        `physics ${rate > 0 ? rate.toFixed(2) + "×" : "…"} real time · ${head.activationPct.toFixed(0)}% of traps fired`;
      // predicted start: smooth playback from there to the end at the chosen speed
      const at = app.startAt;
      const left = at === null ? -1 : Math.max(0, (at - now) / 1000);
      this.bufferTitle.data =
        at === null
          ? "Precomputing the physics · estimating when playback can start…"
          : left < 0.5
            ? "Starting playback…"
            : `Smooth ${fmtSpeed(app.playback.speed)} playback starts in ≈ ${fmtEta(left)}`;
      const determinate = at !== null;
      this.bufferProgress.classList.toggle("indeterminate", !determinate);
      if (determinate) {
        const span = Math.max(1, at - app.bufferSince);
        this.bufferBar.style.width = `${Math.min(100, Math.max(2, ((now - app.bufferSince) / span) * 100)).toFixed(1)}%`;
      } else this.bufferBar.style.width = "";
    }
    const hint = this.hint || this.defaultHint();
    if (hint !== this.lastHint) {
      this.lastHint = hint;
      this.pill.innerHTML = hint;
      this.pill.style.display = hint ? "" : "none";
    }
  }

  private defaultHint(): string {
    const app = this.app;
    if (isCoarsePointer()) {
      if (app.mode === "simulate") return "<b>Tap</b> to drop a ball · <b>drag</b> to orbit · <b>pinch</b> to zoom";
      if (app.mode === "build") return "<b>One finger</b> edits · <b>two fingers</b> pan and zoom";
      return "";
    }
    if (app.mode === "simulate")
      return "<b>Click</b> to drop a ball · <b>drag</b> to orbit · <b>Space</b> play/pause · <b>[ ]</b> speed";
    if (app.mode === "build") return "Edit the layout · physics is rebuilt when you leave BUILD";
    return "";
  }
}

function fmtEta(s: number): string {
  if (s < 60) return `${Math.ceil(s)} s`;
  const m = Math.floor(s / 60);
  const r = Math.round((s - m * 60) / 5) * 5;
  return r ? `${m} min ${r} s` : `${m} min`;
}

function fmtSpeed(v: number): string {
  return `${v >= 1 ? v.toFixed(0) : String(v)}×`;
}
