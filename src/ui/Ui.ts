import type { Application, Mode } from "../app/Application";
import { Launcher } from "../tools/Launcher";
import { button, clear, download, el, installTooltips, modal, pickFile, toast } from "./controls";
import { Hud } from "./Hud";
import { icon } from "./icons";
import { Transport } from "./Transport";
import { buildSimulatePanels } from "./panels/SimulatePanel";
import { showHelp } from "./Help";
import { AudioEngine } from "../audio/AudioEngine";
import { OverlayRenderer } from "../viz/OverlayRenderer";
import { createAutomationApi, projectToJSON } from "../app/AutomationApi";
import { migrateProject } from "../app/Project";
import { showGallery } from "./Gallery";
import { COMPACT_QUERY } from "../tools/touch";
import { defaultLaunch } from "../analytics/ExperimentRunner";

export interface PanelSet {
  left: (host: HTMLElement) => void;
  right: (host: HTMLElement) => void;
}

/** Names of the left and right panels in the compact layout, where they open as a sheet under the scene. */
const SHEETS: Record<Mode, [string, string]> = {
  build: ["Tools", "Inspector"],
  simulate: ["Controls", "Settings"],
  analyze: ["Statistics", "Time series"],
  direct: ["Camera", "Lens & look"],
  export: ["Video", "Still image"],
};

type Sheet = "none" | "left" | "right";

/** Root of the HTML interface: mode switching, panels, HUD, transport and keyboard shortcuts. */
export class Ui {
  left = document.getElementById("left")!;
  right = document.getElementById("right")!;
  appEl = document.getElementById("app")!;
  transport!: Transport;
  hud!: Hud;
  launcher!: Launcher;
  audio!: AudioEngine;
  private muteBtn: HTMLElement | null = null;
  private settingsBtn: HTMLElement | null = null;
  /**
   * Whether the right-hand panel is shown, per mode. In SIMULATE it only holds settings, so it starts
   * hidden; in the other modes it is part of the workflow (inspector, time series, lens, still image).
   */
  private rightOpen: Record<Mode, boolean> = { build: true, simulate: false, analyze: true, direct: true, export: true };
  /** Panel open in the compact layout. */
  private sheet: Sheet = "none";
  private readonly compact = window.matchMedia(COMPACT_QUERY);
  private sheetBar = document.getElementById("sheetbar")!;
  panels: Partial<Record<Mode, PanelSet>> = {};
  /** Extra tools registered by modules (editor, director…). */
  tools: Record<string, any> = {};

  constructor(readonly app: Application) {}

  async init(): Promise<void> {
    const app = this.app;
    installTooltips();
    this.launcher = new Launcher(app);
    this.audio = new AudioEngine(app);
    new OverlayRenderer(app);
    this.transport = new Transport(app, document.getElementById("bottom")!);
    this.hud = new Hud(app, document.getElementById("hud")!);
    this.panels.simulate = buildSimulatePanels(this);
    await this.loadModules();
    this.buildTopBar();
    this.buildSheetBar();
    app.on("mode", () => {
      this.applyRightPanel();
      // SIMULATE is about the scene; the other modes are about their panel
      this.setSheet(app.mode === "simulate" ? "none" : "left");
      this.buildSheetBar();
      this.renderPanels();
    });
    this.applyRightPanel();
    app.on("project", () => this.renderPanels());
    this.installKeys();
    this.tools.saveProject = () => this.saveProject();
    this.tools.openProject = () => void this.openProject();
    (window as any).chainReaction = createAutomationApi(this);
    await app.loadProject(app.project);
    this.renderPanels();
  }

  /** Optional modules are loaded lazily so each mode stays independent. */
  private async loadModules(): Promise<void> {
    const mods = await Promise.allSettled([
      import("./panels/BuildPanel").then((m) => (this.panels.build = m.buildBuildPanels(this))),
      import("./panels/AnalyzePanel").then((m) => (this.panels.analyze = m.buildAnalyzePanels(this))),
      import("./panels/DirectPanel").then((m) => (this.panels.direct = m.buildDirectPanels(this))),
      import("./panels/ExportPanel").then((m) => (this.panels.export = m.buildExportPanels(this))),
    ]);
    for (const m of mods) if (m.status === "rejected") console.error(m.reason);
  }

  private buildTopBar(): void {
    const modes: [Mode, string, string, string][] = [
      ["build", "BUILD", "1", "pencil"],
      ["simulate", "SIMULATE", "2", "ball"],
      ["analyze", "ANALYZE", "3", "chart"],
      ["direct", "DIRECT", "4", "camera"],
      ["export", "EXPORT", "5", "video"],
    ];
    const nav = document.getElementById("modes")!;
    clear(nav);
    for (const [m, label, k, ic] of modes) {
      const b = el(
        "button",
        { class: "mode-btn" + (this.app.mode === m ? " active" : ""), "data-mode": m, "data-tip": `${label} mode (${k})` },
        el("span", { class: "mode-icon", html: icon(ic) }),
        label,
        el("kbd", {}, k),
      );
      b.addEventListener("click", () => this.app.setMode(m));
      nav.append(b);
    }
    this.app.on("mode", () =>
      nav
        .querySelectorAll(".mode-btn")
        .forEach((b) => b.classList.toggle("active", (b as HTMLElement).dataset.mode === this.app.mode)),
    );
    const tr = document.getElementById("topright")!;
    clear(tr);
    this.settingsBtn = button("Settings", () => this.toggleRightPanel(), {
      icon: "grid",
      cls: "ghost wide-only",
      tip: "Show or hide the settings / inspector panel (Shift+Tab)",
    });
    tr.append(
      button("Presets", () => showGallery(this.app), { icon: "sparkle", cls: "presets-btn", tip: "Preset gallery" }),
      this.settingsBtn,
      el("div", { class: "top-sep wide-only" }),
      button("", () => void this.openProject(), { icon: "open", cls: "icon ghost wide-only", tip: "Open project (Ctrl+O)" }),
      button("", () => this.saveProject(), { icon: "save", cls: "icon ghost wide-only", tip: "Save project (Ctrl+S)" }),
      (this.muteBtn = button("", () => this.toggleMute(), { icon: "sound", cls: "icon ghost", tip: "Sound on/off (M)" })),
      button("", () => this.toggleZen(), { icon: "full", cls: "icon ghost wide-only", tip: "Distraction-free fullscreen (F)" }),
      button("", () => showHelp(), { icon: "help", cls: "icon ghost wide-only", tip: "Shortcuts & help (?)" }),
      button("⋯", () => this.showMenu(), { cls: "icon ghost compact-only", tip: "More" }),
    );
    const exitZen = button("", () => this.toggleZen(), { icon: "x", cls: "icon zen-exit", tip: "Show the interface (Esc)" });
    exitZen.setAttribute("aria-label", "Show the interface");
    document.getElementById("viewport")!.append(exitZen);
  }

  /** Compact layout: the project and display commands that do not fit in the top bar. */
  private showMenu(): void {
    let close = () => {};
    const item = (label: string, ic: string, fn: () => void) =>
      button(label, () => (close(), fn()), { icon: ic, cls: "big" });
    close = modal(
      el(
        "div",
        { class: "menu" },
        el("h2", {}, "Chain Reaction"),
        item("Open project", "open", () => void this.openProject()),
        item("Save project", "save", () => this.saveProject()),
        item("Full-screen scene", "full", () => this.toggleZen()),
        item("Help", "help", () => showHelp()),
      ),
    );
  }

  /** Compact layout: buttons under the scene that start the reaction and open the two panels. */
  private buildSheetBar(): void {
    const [left, right] = SHEETS[this.app.mode];
    const tab = (side: Sheet, label: string) => {
      const b = button(label, () => this.setSheet(this.sheet === side ? "none" : side), {
        cls: "sheet-tab" + (this.sheet === side ? " active" : ""),
      });
      b.dataset.side = side;
      return b;
    };
    this.sheetBar.replaceChildren(
      ...(this.app.mode === "simulate"
        ? [button("Start", () => void this.startReaction(), { icon: "play", cls: "primary" })]
        : []),
      tab("left", left),
      tab("right", right),
    );
  }

  private setSheet(sheet: Sheet): void {
    this.sheet = sheet;
    this.appEl.dataset.sheet = sheet;
    this.sheetBar
      .querySelectorAll<HTMLElement>(".sheet-tab")
      .forEach((b) => b.classList.toggle("active", b.dataset.side === sheet));
  }

  /** Show/hide the right panel for the current mode. */
  toggleRightPanel(): void {
    if (this.compact.matches) return this.setSheet(this.sheet === "right" ? "none" : "right");
    this.rightOpen[this.app.mode] = !this.rightOpen[this.app.mode];
    this.applyRightPanel();
  }

  private applyRightPanel(): void {
    const open = this.rightOpen[this.app.mode];
    this.appEl.classList.toggle("no-right", !open);
    this.settingsBtn?.classList.toggle("active", open);
  }

  /**
   * Start the reaction from its initial configuration: the project's scheduled launches, or, when
   * there are none, one ball dropped on the trigger of the trap closest to the table centre.
   */
  async startReaction(): Promise<void> {
    const app = this.app;
    const p = app.project;
    if (!p.layout.traps.length) {
      toast("No traps yet: pick a preset or build a layout first", true);
      return;
    }
    this.setSheet("none");
    await app.rebuild(p.schedule.length ? p.schedule : [defaultLaunch(p.layout)]);
    app.playback.playing = true;
  }

  saveProject(): void {
    const name = (this.app.project.name || "experiment").toLowerCase().replace(/[^a-z0-9]+/g, "-");
    download(new Blob([projectToJSON(this)], { type: "application/json" }), `${name}.chainreaction.json`);
    toast("Project saved");
  }

  async openProject(): Promise<void> {
    const f = await pickFile(".json,application/json");
    if (!f) return;
    try {
      const p = migrateProject(JSON.parse(await f.text()));
      await this.app.loadProject(p);
      toast(`Opened “${p.name}”`);
    } catch (e) {
      toast(`Invalid project: ${(e as Error).message}`, true);
    }
  }

  toggleMute(): void {
    this.audio.settings.enabled = !this.audio.settings.enabled;
    this.syncMuteButton();
    toast(this.audio.settings.enabled ? "Sound on" : "Sound off");
  }

  syncMuteButton(): void {
    if (this.muteBtn) this.muteBtn.innerHTML = icon(this.audio.settings.enabled ? "sound" : "mute");
  }

  toggleZen(): void {
    this.appEl.classList.toggle("zen");
    if (this.appEl.classList.contains("zen")) void document.documentElement.requestFullscreen?.().catch(() => {});
    else if (document.fullscreenElement) void document.exitFullscreen();
  }

  renderPanels(): void {
    const set = this.panels[this.app.mode];
    clear(this.left);
    clear(this.right);
    if (!set) return;
    set.left(this.left);
    set.right(this.right);
  }

  private installKeys(): void {
    const app = this.app;
    const pb = app.playback;
    window.addEventListener("keydown", (e) => {
      const tag = (e.target as HTMLElement).tagName;
      if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;
      if (this.tools.editor?.onKey?.(e)) {
        e.preventDefault();
        return;
      }
      const k = e.key;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && k.toLowerCase() === "z") {
        e.preventDefault();
        this.tools.editor?.[e.shiftKey ? "redo" : "undo"]?.();
        return;
      }
      if (mod && k.toLowerCase() === "y") {
        e.preventDefault();
        this.tools.editor?.redo?.();
        return;
      }
      if (mod && k.toLowerCase() === "o") {
        e.preventDefault();
        void this.openProject();
        return;
      }
      if (mod && k.toLowerCase() === "s") {
        e.preventDefault();
        this.tools.saveProject?.();
        return;
      }
      if (mod) return;
      switch (k) {
        case " ":
          e.preventDefault();
          this.transport.togglePlay(e.shiftKey);
          break;
        case "ArrowRight":
          this.transport.frameStep(1);
          break;
        case "ArrowLeft":
          this.transport.frameStep(-1);
          break;
        case ".":
          this.transport.physicsStep();
          break;
        case "Home":
          this.transport.seek(pb.inPoint);
          break;
        case "End":
          this.transport.seek(app.recording?.duration ?? 0);
          break;
        case "[":
          pb.slower();
          toast(`Playback ${pb.speed}×`);
          break;
        case "]":
          pb.faster();
          toast(`Playback ${pb.speed}×`);
          break;
        case "r":
          void app.reset();
          break;
        case "R":
          void app.restart();
          break;
        case "l":
        case "L":
          pb.loop = !pb.loop;
          toast(pb.loop ? "Loop on" : "Loop off");
          break;
        case "i":
        case "I":
          pb.markIn();
          toast("In marker set");
          break;
        case "o":
        case "O":
          pb.markOut();
          toast("Out marker set");
          break;
        case "1":
          app.setMode("build");
          break;
        case "2":
          app.setMode("simulate");
          break;
        case "3":
          app.setMode("analyze");
          break;
        case "4":
          app.setMode("direct");
          break;
        case "5":
          app.setMode("export");
          break;
        case "m":
        case "M":
          this.toggleMute();
          break;
        case "f":
        case "F":
          this.toggleZen();
          break;
        case "Tab":
          e.preventDefault();
          if (e.shiftKey) this.toggleRightPanel();
          else {
            this.appEl.classList.toggle("no-left");
          }
          break;
        case "Enter":
          if (tag !== "BUTTON") void this.startReaction();
          break;
        case "c":
        case "C":
          this.tools.cameras?.cycle?.();
          break;
        case "p":
        case "P":
          void this.tools.screenshot?.();
          break;
        case "?":
        case "h":
          showHelp();
          break;
        case "Escape":
          if (this.appEl.classList.contains("zen")) this.toggleZen();
          this.tools.editor?.cancel?.();
          break;
        default:
          this.tools.onKey?.(e);
      }
    });
  }

  iconBtn(name: string, tip: string, fn: () => void): HTMLElement {
    const b = el("button", { class: "btn icon ghost", "data-tip": tip, html: icon(name) });
    b.addEventListener("click", fn);
    return b;
  }
}
