import {
  ASPECTS,
  ExportManager,
  FPS,
  RESOLUTIONS,
  VIDEO_FORMATS,
  defaultExportSettings,
  outputSize,
  type ExportSettings,
} from "../../export/ExportManager";
import { button, download, el, fmtTime, panelTitle, section, select, slider, toast, toggle } from "../controls";
import type { PanelSet, Ui } from "../Ui";

export function buildExportPanels(ui: Ui): PanelSet {
  const app = ui.app;
  const exporter = new ExportManager(app, ui.audio);
  const s: ExportSettings = defaultExportSettings();
  ui.tools.exporter = exporter;
  ui.tools.exportSettings = s;
  ui.tools.screenshot = async () => {
    try {
      const blob = await exporter.screenshot({ ...s, transparent: false }, app.canvas.width, app.canvas.height);
      download(blob, `chain-reaction-${Date.now()}.png`);
      toast("Screenshot saved");
    } catch (e) {
      toast(`Screenshot failed: ${(e as Error).message}`, true);
    }
  };

  let renderInfo: (() => void) | null = null;

  const left = (host: HTMLElement) => {
    const info = el("div", { class: "kv" });
    const support = el("div", { class: "note" });
    const progress = el("div", { class: "progress" }, el("div"));
    const status = el("div", { class: "note" });
    const update = () => {
      const [w, h] = outputSize(s);
      const times = app.recording ? exporter.frameTimes(s) : [];
      const [t0, t1] = app.recording ? exporter.range(s) : [0, 0];
      info.replaceChildren(
        el("span", {}, "Output"),
        el("span", {}, `${w} × ${h}`),
        el("span", {}, "Range"),
        el("span", {}, `${fmtTime(t0)} → ${fmtTime(t1)}`),
        el("span", {}, "Frames"),
        el("span", {}, String(times.length)),
        el("span", {}, "Video length"),
        el("span", {}, `${(times.length / s.fps).toFixed(2)} s`),
      );
      void Promise.all([ExportManager.supported(s.format, w, h), ExportManager.audioCodec(s.format)]).then(([ok, audio]) => {
        const sound = !s.sound ? "No sound." : audio ? `Sound: ${audio === "aac" ? "AAC" : "Opus"}.` : "This browser cannot encode the sound: the video will be silent.";
        support.textContent = ok
          ? s.format === "png-zip"
            ? "Lossless PNG frames in a ZIP archive (large, no sound)."
            : `Hardware/software encoder available (WebCodecs). ${sound}`
          : "This browser cannot encode this format at this size: pick another format or the PNG sequence.";
        support.className = ok ? "note" : "note warn";
      });
    };
    renderInfo = update;
    const setProgress = (k: number, msg: string) => {
      (progress.firstChild as HTMLElement).style.width = `${Math.round(k * 100)}%`;
      status.textContent = msg;
    };
    const runBtn = button(
      "Export video",
      async () => {
        if (exporter.busy) return;
        runBtn.classList.add("disabled");
        const t0 = performance.now();
        try {
          const { blob, name } = await exporter.exportVideo(s, (p) =>
            setProgress(p.frames ? p.frame / p.frames : 0, `${p.phase} ${p.frames ? `${p.frame} / ${p.frames}` : ""}`),
          );
          download(blob, name);
          setProgress(1, `Done in ${((performance.now() - t0) / 1000).toFixed(1)} s · ${(blob.size / 1e6).toFixed(1)} MB`);
          toast("Video exported");
        } catch (e) {
          setProgress(0, (e as Error).message);
          toast((e as Error).message, true);
        } finally {
          runBtn.classList.remove("disabled");
        }
      },
      { icon: "film", cls: "primary" },
    );
    host.append(
      panelTitle("Export"),
      section("Render", [
        info,
        support,
        el(
          "div",
          { class: "row-btns" },
          runBtn,
          button("Cancel", () => exporter.cancel(), { icon: "x" }),
        ),
        progress,
        status,
      ]),
      section(
        "Format",
        [
          select(
            "Aspect ratio",
            s,
            "aspect",
            ASPECTS.map((a) => [a[0], a[0]] as [string, string]),
            update,
          ),
          select(
            "Resolution",
            { r: String(s.resolution) },
            "r",
            RESOLUTIONS.map((r) => [String(r[1]), r[0]] as [string, string]),
            (v) => {
              s.resolution = +v;
              update();
            },
          ),
          select(
            "Frame rate",
            { f: String(s.fps) },
            "f",
            FPS.map((f) => [String(f), `${f} fps`] as [string, string]),
            (v) => {
              s.fps = +v;
              update();
            },
          ),
          select("Container", s, "format", VIDEO_FORMATS, update),
          select(
            "Quality",
            s,
            "quality",
            [
              ["medium", "Medium"],
              ["high", "High"],
              ["very-high", "Very high"],
            ],
            update,
          ),
        ],
        { collapsed: true },
      ),
      section(
        "Timing",
        [
          slider("Time scale", s, "speed", {
            min: 0.02,
            max: 4,
            step: 0.01,
            log: true,
            unit: "×",
            onInput: update,
            tip: "Recording seconds per video second: 0.1× gives 10× slow motion",
          }),
          toggle("Use In/Out markers", s, "useInOut", update),
          toggle("Sound", s, "sound", update, "Adds the sounds of the traps and balls, with the levels set in SIMULATE › Audio"),
          el(
            "div",
            { class: "note" },
            "The active camera (e.g. Auto director or Keyframes) and its speed ramps are used as they play in DIRECT.",
          ),
        ],
        { collapsed: true },
      ),
    );
    update();
  };

  const right = (host: HTMLElement) => {
    host.append(
      panelTitle("Still image"),
      section("Screenshot", [
        slider("Supersampling", s, "supersample", { min: 1, max: 4, step: 1, digits: 0, unit: "×" }),
        toggle("Transparent background", s, "transparent", undefined, "Hides the room and table; PNG keeps the alpha channel"),
        el(
          "div",
          { class: "row-btns" },
          button(
            "Save PNG (export size)",
            async () => {
              try {
                download(await exporter.screenshot(s), `chain-reaction-${outputSize(s).join("x")}.png`);
                toast("Image saved");
              } catch (e) {
                toast(`Failed: ${(e as Error).message}`, true);
              }
            },
            { icon: "image", cls: "primary" },
          ),
          button("Quick shot (P)", () => void ui.tools.screenshot(), { icon: "camera" }),
        ),
        el(
          "div",
          { class: "note" },
          "Images and videos are rendered offline from the recording at the exact playhead time, so they never stutter.",
        ),
      ]),
    );
  };

  app.on("chunk", () => {
    if (app.mode === "export") renderInfo?.();
  });
  // The range shown follows the In/Out markers.
  let shownRange = "";
  app.frameHooks.add(() => {
    if (app.mode !== "export") return;
    const range = `${app.playback.inPoint}|${app.playback.outPoint}`;
    if (range === shownRange) return;
    shownRange = range;
    renderInfo?.();
  });
  return { left, right };
}
