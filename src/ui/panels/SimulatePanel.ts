import { FLOOR_MATERIALS, PHYSICS_PRESETS, REALISTIC_RANGES, defaultPhysics, unrealisticKeys } from "../../core/settings";
import type { PhysicsSettings } from "../../core/types";
import { ENVIRONMENTS } from "../../render/Environments";
import { QUALITY, type QualityId } from "../../render/SceneManager";
import type { PatternKind } from "../../tools/Launcher";
import { isCoarsePointer } from "../../tools/touch";
import {
  button,
  chips,
  colorInput,
  el,
  fmtBytes,
  fmtTime,
  panelTitle,
  row,
  section,
  select,
  slider,
  toast,
  toggle,
} from "../controls";
import { icon } from "../icons";
import type { PanelSet, Ui } from "../Ui";
import { vizSections } from "./VizPanel";
import { presetCards } from "../Gallery";

export function buildSimulatePanels(ui: Ui): PanelSet {
  return {
    left: (host) => {
      host.append(
        startSection(ui),
        section("Presets", [presetCards(ui.app, () => ui.saveProject(), undefined, true)], { key: "sim.presets" }),
        ...launcherSections(ui),
      );
    },
    right: (host) => {
      host.append(
        panelTitle("Settings"),
        ...physicsSections(ui),
        ...sceneSections(ui),
        ...vizSections(ui, true),
        audioSection(ui),
      );
    },
  };
}

/** What a click in the scene does: drop, throw, release a pattern of balls, or nothing (camera only). */
function launcherToolGrid(ui: Ui): HTMLElement {
  const L = ui.launcher;
  const s = L.settings;
  const tools: [string, string, string, string][] = [
    ["drop", "drop", "Drop", "Click: drop a ball at that spot"],
    ["throw", "throw", "Throw", "Drag back like a slingshot and release to throw a ball"],
    ["pattern", "rain", "Rain", "Click: release several balls around that spot (see Multiple release)"],
    ["none", "eye", "Look", "Clicks only move the camera"],
  ];
  const grid = el("div", { class: "tool-grid" });
  for (const [id, ic, label, tip] of tools) {
    const t = el("div", {
      class: "tool" + (s.tool === id ? " active" : ""),
      html: icon(ic) + label,
      "data-tip": tip,
    });
    t.addEventListener("click", () => {
      s.tool = id as never;
      grid.querySelectorAll(".tool").forEach((x) => x.classList.remove("active"));
      t.classList.add("active");
      L.hide();
    });
    grid.append(t);
  }
  return grid;
}

export function launcherSections(ui: Ui): HTMLElement[] {
  const L = ui.launcher;
  const s = L.settings;
  const patterns: [PatternKind, string][] = [
    ["simultaneous", "Simultaneous"],
    ["sequential", "Sequential"],
    ["random", "Random"],
    ["circular", "Circular"],
    ["line", "Line"],
    ["rain", "Rain"],
  ];
  const sched = el("div", { class: "list" });
  const renderSchedule = () => {
    sched.replaceChildren();
    const list = ui.app.project.schedule;
    if (!list.length)
      sched.append(
        el(
          "div",
          { class: "note" },
          "No scheduled releases. Enable “Add to timeline” and click in the scene, or use the buttons below.",
        ),
      );
    list.forEach((l, i) => {
      const item = el(
        "div",
        { class: "list-item" },
        el("span", {
          style: { width: "10px", height: "10px", borderRadius: "50%", background: "#" + l.color.toString(16).padStart(6, "0") },
        }),
        el("span", {}, `L${l.launcher} · ${l.pos.map((v) => v.toFixed(2)).join(", ")}`),
        el("span", { class: "meta" }, fmtTime(l.t)),
      );
      const del = el("span", { html: icon("x"), style: { width: "14px", cursor: "pointer", color: "#8a909c" } });
      del.addEventListener("click", (e) => {
        e.stopPropagation();
        list.splice(i, 1);
        ui.app.layoutDirty = true;
        renderSchedule();
      });
      item.append(del);
      item.addEventListener("click", () => ui.transport.seek(l.t));
      sched.append(item);
    });
  };
  renderSchedule();
  ui.app.on("schedule", () => {
    ui.app.layoutDirty = true;
    renderSchedule();
  });

  return [
    section(
      "Launcher settings",
      [
        slider("Release height", s, "height", {
          min: 0.05,
          max: 1.2,
          step: 0.005,
          unit: "m",
          digits: 3,
          tip: "Height of the released ball center",
        }),
        colorInput("Ball color", s, "color"),
        slider("Launcher id", s, "launcherId", {
          min: 0,
          max: 7,
          step: 1,
          digits: 0,
          tip: "Independent launchers can be distinguished in the analysis and visualizations",
        }),
        slider("Spin", s, "spin", {
          min: -200,
          max: 200,
          step: 1,
          unit: "rad/s",
          digits: 0,
          tip: "Initial spin about the vertical axis (Magnus effect)",
        }),
        toggle(
          "Add to timeline",
          s,
          "schedule",
          undefined,
          "Clicks add scheduled releases at the playhead time instead of firing now",
        ),
        slider("Throw strength", s, "throwGain", { min: 1, max: 20, step: 0.1, digits: 1 }),
        slider("Throw loft", s, "loft", { min: 0, max: 1.5, step: 0.01, unit: "rad" }),
        el(
          "div",
          { class: "note" },
          "Throw: drag back from the release point like a slingshot. The dashed line predicts the path with gravity and air drag until the first contact.",
        ),
      ],
      { collapsed: true },
    ),
    section(
      "Multiple release",
      [
        chips(patterns, s.pattern, (v) => (s.pattern = v as PatternKind)),
        slider("Balls", s, "count", { min: 1, max: 300, step: 1, digits: 0 }),
        slider("Interval", s, "interval", { min: 0, max: 2, step: 0.01, unit: "s" }),
        slider("Radius", s, "radius", { min: 0.02, max: 1, step: 0.01, unit: "m" }),
        slider("Duration", s, "duration", { min: 0.1, max: 20, step: 0.1, unit: "s", digits: 1 }),
        slider("Seed", s, "seed", { min: 1, max: 9999, step: 1, digits: 0 }),
        el(
          "div",
          { class: "btn-row" },
          button("Release at center", () => L.fire(L.pattern(centerAt(ui, s.height))), { icon: "rain", cls: "sm" }),
        ),
      ],
      { collapsed: true },
    ),
    section(
      "Scheduled releases",
      [
        sched,
        el(
          "div",
          { class: "btn-row" },
          button(
            "Add drop @ playhead",
            () => {
              ui.app.project.schedule.push({
                t: ui.app.playback.t,
                pos: [0, s.height, 0],
                vel: [0, 0, 0],
                spin: [0, s.spin, 0],
                color: s.color,
                launcher: s.launcherId,
              });
              ui.app.project.schedule.sort((a, b) => a.t - b.t);
              ui.app.emit("schedule");
            },
            { cls: "sm", icon: "plus" },
          ),
          button(
            "Clear",
            () => {
              ui.app.project.schedule.length = 0;
              ui.app.emit("schedule");
            },
            { cls: "sm", icon: "trash" },
          ),
        ),
        el(
          "div",
          { class: "btn-row" },
          button("Apply & restart", () => void ui.app.reset(), { cls: "sm primary", icon: "reset" }),
        ),
      ],
      { collapsed: true },
    ),
  ];
}

/** The main actions: start / replay / reset the reaction, and pick how a click in the scene releases a ball. */
function startSection(ui: Ui): HTMLElement {
  const app = ui.app;
  return el(
    "div",
    { class: "start" },
    button("Start reaction", () => void ui.startReaction(), {
      icon: "play",
      cls: "primary big",
      tip: "Start from the initial configuration: the preset's launch, or a ball dropped on the central trap (Enter)",
    }),
    el(
      "div",
      { class: "btn-row" },
      button("Replay", () => void app.restart(), {
        icon: "restart",
        cls: "sm",
        tip: "Run again with identical initial conditions, including your own launches (Shift+R)",
      }),
      button("Reset", () => void app.reset(), { icon: "reset", cls: "sm", tip: "Back to the initial configuration (R)" }),
    ),
    el("div", { class: "start-label" }, isCoarsePointer() ? "Tap the scene to" : "Click in the scene to"),
    launcherToolGrid(ui),
  );
}

function centerAt(_ui: Ui, h: number) {
  return { x: 0, y: h, z: 0 } as never;
}

export function physicsSections(ui: Ui): HTMLElement[] {
  const app = ui.app;
  const p = app.project.physics;
  const changed = () => {
    app.layoutDirty = true;
    banner.update();
  };
  const w = (k: keyof PhysicsSettings) => () => {
    const r = REALISTIC_RANGES[k];
    const v = p[k] as number;
    return !!r && (v < r[0] - 1e-9 || v > r[1] + 1e-9);
  };
  const banner = Object.assign(el("div", { class: "note" }), {
    update() {
      const bad = unrealisticKeys(p);
      banner.className = "note" + (bad.length ? " warn" : "");
      banner.textContent = bad.length
        ? `⚑ Experimental: ${bad.join(", ")} outside realistic values.`
        : "✓ All parameters within realistic values for a 40 mm / 2.7 g ball.";
    },
  });
  banner.update();
  const presetSel = el("select") as HTMLSelectElement;
  presetSel.append(el("option", { value: "" }, "Apply preset…"));
  for (const [k, v] of Object.entries(PHYSICS_PRESETS)) presetSel.append(el("option", { value: k }, v.label));
  presetSel.addEventListener("change", () => {
    const preset = PHYSICS_PRESETS[presetSel.value];
    if (!preset) return;
    const keep = p.stepHz;
    Object.assign(p, defaultPhysics(), preset.patch, { stepHz: keep });
    app.layoutDirty = true;
    toast(`Physics preset: ${preset.label} — press Reset to apply`);
    ui.renderPanels();
  });
  const S = (label: string, key: keyof PhysicsSettings, o: Parameters<typeof slider>[3]) =>
    slider(label, p, key, { ...o, onChange: changed, warn: w(key) });
  const applyRow = () =>
    el(
      "div",
      { class: "btn-row" },
      button("Apply (reset)", () => void app.reset(), { cls: "sm primary", icon: "reset" }),
      button(
        "Realistic defaults",
        () => {
          Object.assign(p, defaultPhysics());
          app.layoutDirty = true;
          ui.renderPanels();
        },
        { cls: "sm" },
      ),
    );
  return [
    section(
      "Physics",
      [
        banner,
        row("Preset", presetSel),
        S("Gravity", "gravity", { min: 0.5, max: 30, step: 0.01, unit: "m/s²" }),
        S("Restitution", "ballRestitution", { min: 0, max: 1, step: 0.01 }),
        S("Spring power", "actuatorIntensity", {
          min: 0.2,
          max: 3,
          step: 0.01,
          tip: "Virtual actuator intensity (1 = realistic snap ≈ 20 ms)",
        }),
        S("Sensitivity", "sensitivity", {
          min: 0.02,
          max: 3,
          step: 0.01,
          unit: "m/s",
          tip: "Minimum normal impact speed on the trigger plate that releases the trap",
        }),
        S("Trap mass", "trapMass", {
          min: 0.01,
          max: 0.2,
          step: 0.001,
          scale: 1000,
          unit: "g",
          digits: 0,
          tip: "Whole trap (base, spring, bar). The bar's recoil makes a firing trap jump; balls push the bases",
        }),
        toggle(
          "Traps fixed to table",
          p,
          "trapsAnchored",
          changed,
          "Bases glued to the table: they neither recoil nor get pushed",
        ),
        applyRow(),
      ],
      { collapsed: true },
    ),
    section(
      "More physics",
      [
        S("Ball mass", "ballMass", { min: 0.0005, max: 0.05, step: 0.0001, scale: 1000, unit: "g", digits: 1, log: true }),
        S("Ball diameter", "ballRadius", { min: 0.012, max: 0.03, step: 0.0005, scale: 2000, unit: "mm", digits: 1 }),
        S("Friction", "ballFriction", { min: 0, max: 1.5, step: 0.01 }),
        S("Air drag Cd", "airDrag", { min: 0, max: 2, step: 0.01 }),
        toggle("Magnus effect", p, "magnus", changed),
        S("Angular damp.", "angularDamping", { min: 0, max: 3, step: 0.01 }),
        S("Linear damp.", "linearDamping", { min: 0, max: 1, step: 0.005, digits: 3 }),
        toggle("Base hits trigger", p, "baseTriggers", changed, "A hard hit anywhere on the wooden base also releases the trap"),
        S("Wall restit.", "wallRestitution", { min: 0, max: 1, step: 0.01 }),
        select(
          "Floor",
          p,
          "floorMaterial",
          Object.entries(FLOOR_MATERIALS).map(([k, v]) => [k, v.label] as [string, string]),
          changed,
        ),
        applyRow(),
      ],
      { collapsed: true },
    ),
    section(
      "Physics quality",
      [
        select(
          "Step rate",
          p,
          "stepHz",
          [
            ["120", "120 Hz (fast)"],
            ["240", "240 Hz (default)"],
            ["480", "480 Hz (precise)"],
            ["960", "960 Hz (offline)"],
          ],
          () => changed(),
        ),
        select(
          "Record rate",
          app.project,
          "recordHz",
          [
            ["60", "60 Hz"],
            ["120", "120 Hz"],
            ["240", "240 Hz (slow motion)"],
            ["480", "480 Hz (ultra slow)"],
          ],
          () => (app.layoutDirty = true),
        ),
        toggle(
          "Precompute",
          app,
          "simulateAhead",
          undefined,
          "Compute the whole reaction in the background; playback waits for the physics instead of crawling when it is slower than real time",
        ),
        cacheRow(ui),
        el(
          "div",
          { class: "note" },
          "Bars launching balls are always sub-stepped at 960 Hz. Playback speed never changes the physics: it only maps wall time to simulation time. Finished runs are cached in this browser and replayed without recomputing (cleared automatically when the physics code changes).",
        ),
      ],
      { collapsed: true },
    ),
  ];
}

/** Size of the cache of finished simulations, with a button to clear it. */
function cacheRow(ui: Ui): HTMLElement {
  const info = el("span", { class: "note" }, "…");
  const refresh = () =>
    void ui.app.cache.usage().then((u) => (info.textContent = u.entries ? `${u.entries} runs · ${fmtBytes(u.bytes)}` : "empty"));
  refresh();
  return row(
    "Cache",
    el(
      "div",
      { class: "ctl" },
      info,
      button(
        "Clear",
        () =>
          void ui.app.cache.clear().then(() => {
            refresh();
            toast("Physics cache cleared");
          }),
        { cls: "sm ghost", icon: "trash" },
      ),
    ),
    "Finished simulations stored in this browser",
  );
}

export function sceneSections(ui: Ui): HTMLElement[] {
  const app = ui.app;
  const pr = app.project;
  const post = app.sm.post;
  const ap = () => app.sm.applyPost();
  return [
    section(
      "Scene & rendering",
      [
        select(
          "Environment",
          pr,
          "environment",
          ENVIRONMENTS.map((e) => [e.id, e.label] as [string, string]),
          (v) => void app.sm.setEnvironment(v),
        ),
        select(
          "Quality",
          pr,
          "quality",
          Object.entries(QUALITY).map(([k, v]) => [k, v.label] as [string, string]),
          (v) => {
            app.sm.applyQuality(v as QualityId);
            if (app.recording) app.attachRecording(app.recording);
          },
        ),
        slider("Exposure", post, "exposure", { min: 0.2, max: 3, step: 0.01, onInput: ap }),
        slider("Contrast", post, "contrast", { min: 0.5, max: 2, step: 0.01, onInput: ap }),
        slider("White balance", post, "whiteBalance", { min: -1, max: 1, step: 0.01, onInput: ap, tip: "Cool ← → warm" }),
        slider("Bloom", post, "bloom", { min: 0, max: 1.5, step: 0.01, onInput: ap }),
        toggle("Depth of field", post, "dof", ap),
        slider("Aperture f/", post, "fStop", { min: 0.7, max: 22, step: 0.1, onInput: ap, digits: 1 }),
        slider("Focus dist.", post, "focusDistance", { min: 0.05, max: 5, step: 0.01, unit: "m", onInput: ap }),
        toggle("Motion blur", post, "motionBlur", ap),
        toggle("Film grain", post, "grain", ap),
        toggle("Vignette", post, "vignette", ap),
      ],
      { collapsed: true },
    ),
    section(
      "Enclosure",
      [
        slider("Wall opacity", pr.layout.enclosure, "opacity", {
          min: 0,
          max: 0.6,
          step: 0.01,
          onInput: () => app.enclosure.applyVisibility(pr.layout.enclosure),
        }),
        ...(["north", "south", "west", "east", "top"] as const).map((k) =>
          toggle(
            `Hide ${k}`,
            pr.layout.enclosure.hidden,
            k,
            () => app.enclosure.applyVisibility(pr.layout.enclosure),
            "Hidden walls keep their physical collisions",
          ),
        ),
        toggle("Wall physics", pr.layout.enclosure, "wallPhysics", () => (app.layoutDirty = true)),
        toggle("Ceiling", pr.layout.enclosure, "ceiling", () => app.layoutChanged()),
        toggle("Frame", pr.layout.enclosure, "frame", () => app.enclosure.build(pr.layout.enclosure)),
      ],
      { collapsed: true },
    ),
  ];
}

export function audioSection(ui: Ui): HTMLElement {
  const audio = ui.audio;
  const a = audio.settings;
  return section(
    "Audio",
    [
      toggle("Sound", a, "enabled", () => ui.syncMuteButton()),
      slider("Master", a, "master", { min: 0, max: 1, step: 0.01, onInput: (v) => audio.setMaster(v) }),
      slider("Trap snaps", a, "traps", { min: 0, max: 1.5, step: 0.01 }),
      slider("Ball impacts", a, "impacts", { min: 0, max: 1.5, step: 0.01 }),
      toggle("Slow-motion pitch", a, "slowmoPitch"),
      slider("Max voices / frame", a, "maxVoicesPerFrame", { min: 2, max: 64, step: 1, digits: 0 }),
      el(
        "div",
        { class: "note" },
        "All sounds are synthesized procedurally and triggered by recorded collisions. Exported videos use these levels.",
      ),
    ],
    { collapsed: true },
  );
}
