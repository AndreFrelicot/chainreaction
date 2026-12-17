import { CAMERA_MODES, CameraSystem, DIRECTOR_STYLES, type CameraMode } from "../../camera/CameraSystem";
import { button, el, fmtTime, panelTitle, section, select, slider, toggle } from "../controls";
import type { PanelSet, Ui } from "../Ui";

const SHOT_COLORS: Record<string, string> = {
  Establishing: "#338ced",
  Launch: "#00a888",
  "First activation": "#e76624",
  Propagation: "#5b6170",
  Peak: "#e76624",
  Aftermath: "#338ced",
  Overview: "#338ced",
};

export function buildDirectPanels(ui: Ui): PanelSet {
  const app = ui.app;
  const cams = new CameraSystem(app);
  ui.tools.cameras = cams;
  const styleSel = { id: app.project.directorStyle || "documentary" };
  cams.style = DIRECTOR_STYLES.find((s) => s.id === styleSel.id) ?? DIRECTOR_STYLES[0]!;

  // Timeline overlays: director shots as ranges, keyframes as markers.
  ui.transport.extraRanges = () =>
    cams.mode === "director"
      ? cams.shots.map((s) => ({ t0: s.t0, t1: s.t1, color: SHOT_COLORS[s.label] ?? "#5b6170", label: s.label }))
      : [];
  ui.transport.extraMarkers = () =>
    cams.mode === "keyframes" ? cams.keys.map((k) => ({ t: k.t, color: "#ffd166", label: "key", lane: 1 })) : [];

  let rerender: (() => void) | null = null;
  cams.onChange(() => rerender?.());

  const left = (host: HTMLElement) => {
    const body = el("div");
    const render = () => {
      const grid = el("div", { class: "cam-grid" });
      for (const [id, label, tip] of CAMERA_MODES) {
        const b = el("button", { class: "chip" + (cams.mode === id ? " active" : ""), "data-tip": tip }, label);
        b.addEventListener("click", () => cams.setMode(id as CameraMode));
        grid.append(b);
      }
      body.replaceChildren(
        section("Camera", [
          grid,
          el(
            "div",
            { class: "note" },
            "C cycles cameras. Automatic cameras are driven by the recording, so they replay identically when you scrub.",
          ),
          slider("Handheld shake", cams, "shake", { min: 0, max: 1, step: 0.01 }),
        ]),
        section("Auto director", [
          select(
            "Style",
            styleSel,
            "id",
            DIRECTOR_STYLES.map((s) => [s.id, s.label] as [string, string]),
            (v) => {
              cams.style = DIRECTOR_STYLES.find((s) => s.id === v)!;
              app.project.directorStyle = v;
              if (cams.style.dof && !app.sm.post.dof) {
                app.sm.post.dof = true;
                app.sm.applyPost();
              }
              cams.ensureShots(true);
            },
          ),
          toggle("Speed ramps", cams, "speedRamps", () => cams.setMode(cams.mode)),
          el(
            "div",
            { class: "row-btns" },
            button(
              "Direct",
              () => {
                cams.setMode("director");
                cams.ensureShots(true);
                app.playback.t = 0;
                app.playback.playing = true;
              },
              { icon: "film", cls: "primary", tip: "Analyze the recording and play it with automatic shots" },
            ),
            button("Re-plan", () => cams.ensureShots(true), { icon: "wand" }),
          ),
          shotList(),
        ]),
        section(
          "Keyframes",
          [
            el(
              "div",
              { class: "note" },
              "Frame a view with the free orbit camera, move the playhead, then add a keyframe. Select the Keyframes camera to play the path.",
            ),
            el(
              "div",
              { class: "row-btns" },
              button("Add at playhead", () => cams.addKey(), { icon: "plus", cls: "primary" }),
              button(
                "Play path",
                () => {
                  cams.setMode("keyframes");
                  app.playback.t = cams.keys[0]?.t ?? 0;
                  app.playback.playing = true;
                },
                { icon: "play" },
              ),
              button(
                "Clear",
                () => {
                  app.project.cameraKeys.length = 0;
                  rerender?.();
                },
                { icon: "trash", cls: "danger" },
              ),
            ),
            keyList(),
          ],
          { collapsed: true },
        ),
      );
    };
    const shotList = () => {
      if (!cams.shots.length) return el("div", { class: "note" }, "No shot list yet: run a reaction, then press Direct.");
      const list = el("div", { class: "list" });
      for (const s of cams.shots) {
        const item = el(
          "div",
          { class: "list-item" },
          el("span", { class: "dot", style: { background: SHOT_COLORS[s.label] ?? "#5b6170" } }),
          el("span", {}, `${fmtTime(s.t0)}  ${s.label}`),
          el("em", {}, `${s.mode}${s.speed !== 1 ? ` · ${s.speed}×` : ""}`),
        );
        item.addEventListener("click", () => {
          app.playback.t = s.t0;
        });
        list.append(item);
      }
      return list;
    };
    const keyList = () => {
      const keys = app.project.cameraKeys;
      if (!keys.length) return el("div", { class: "note" }, "No keyframes.");
      const list = el("div", { class: "list" });
      keys.forEach((k, i) => {
        const curve = el("select", {}) as HTMLSelectElement;
        for (const c of ["smooth", "ease", "linear", "cut"])
          curve.append(el("option", { value: c, selected: k.curve === c ? true : undefined }, c));
        curve.addEventListener("change", () => (k.curve = curve.value as typeof k.curve));
        const speed = el("select", {}) as HTMLSelectElement;
        for (const v of [0.05, 0.1, 0.25, 0.5, 1, 2])
          speed.append(el("option", { value: String(v), selected: k.speed === v ? true : undefined }, `${v}×`));
        speed.addEventListener("change", () => (k.speed = +speed.value));
        const go = el("span", { style: { cursor: "pointer" } }, fmtTime(k.t));
        go.addEventListener("click", () => (app.playback.t = k.t));
        list.append(
          el(
            "div",
            { class: "list-item" },
            go,
            curve,
            speed,
            button("", () => cams.removeKey(i), { icon: "x", cls: "icon ghost", tip: "Delete keyframe" }),
          ),
        );
      });
      return list;
    };
    rerender = render;
    render();
    host.append(panelTitle("Direct"), body);
  };

  const right = (host: HTMLElement) => {
    const post = app.sm.post;
    const ap = () => app.sm.applyPost();
    const cine = app.sm.cine;
    const lens = { fov: cine.fov };
    host.append(
      panelTitle("Lens & look"),
      section(
        "Lens",
        [
          slider("Field of view", lens, "fov", {
            min: 0.2,
            max: 1.6,
            step: 0.01,
            scale: 180 / Math.PI,
            unit: "°",
            digits: 0,
            onInput: (v) => {
              app.sm.orbit.fov = v;
            },
            tip: "Free orbit camera (automatic cameras pick their own lens)",
          }),
          toggle("Depth of field", post, "dof", ap),
          slider("Aperture f/", post, "fStop", { min: 0.7, max: 22, step: 0.1, digits: 1, onInput: ap }),
          el("div", { class: "note" }, "Automatic cameras focus on their subject when depth of field is on."),
          toggle("Motion blur", post, "motionBlur", ap),
          slider("Bloom", post, "bloom", { min: 0, max: 1.5, step: 0.01, onInput: ap }),
          toggle("Vignette", post, "vignette", ap),
          toggle("Film grain", post, "grain", ap),
        ],
        { collapsed: true },
      ),
    );
  };

  return { left, right };
}
