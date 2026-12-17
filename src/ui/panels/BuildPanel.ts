import { LAYOUT_VERSION, type LayoutDef } from "../../core/types";
import { migrateLayout } from "../../app/Project";
import { EDIT_TOOLS, LayoutEditor } from "../../editor/LayoutEditor";
import {
  GENERATORS,
  GENERATOR_LABELS,
  type GeneratorKind,
  type GeneratorParams,
  fitEnclosure,
  generateLayout,
} from "../../editor/LayoutGenerator";
import {
  button,
  colorInput,
  download,
  el,
  modal,
  panelTitle,
  pickFile,
  row,
  section,
  select,
  slider,
  textInput,
  toast,
  toggle,
} from "../controls";
import { icon } from "../icons";
import { isCoarsePointer } from "../../tools/touch";
import { imageMask, textMask } from "../../editor/masks";
import type { PanelSet, Ui } from "../Ui";

const DEG = 180 / Math.PI;

/** Which generator parameters are meaningful for each generator. */
const USES: Record<GeneratorKind, string[]> = {
  grid: ["rows", "cols", "spacing"],
  hex: ["rows", "cols", "spacing"],
  rings: ["count", "spacing", "param"],
  spiral: ["count", "spacing"],
  fibonacci: ["count", "spacing"],
  spokes: ["count", "spacing", "param"],
  checkerboard: ["rows", "cols", "spacing"],
  random: ["count", "area"],
  poisson: ["count", "area"],
  clusters: ["count", "area", "param"],
  corridors: ["rows", "cols", "spacing", "param"],
  maze: ["rows", "cols", "spacing"],
  islands: ["count", "area", "param"],
  wave: ["rows", "cols", "spacing", "param"],
  gradient: ["rows", "cols", "spacing"],
  text: ["text", "spacing", "area"],
  image: ["image", "spacing", "area"],
};

const PARAM_LABEL: Partial<Record<GeneratorKind, string>> = {
  rings: "Rings",
  spokes: "Spokes",
  clusters: "Clusters",
  corridors: "Corridor width",
  islands: "Islands",
  wave: "Amplitude",
};

export function buildBuildPanels(ui: Ui): PanelSet {
  const app = ui.app;
  const editor = new LayoutEditor(app);
  ui.tools.editor = editor;
  let rerenderRight: (() => void) | null = null;
  let rerenderTools: (() => void) | null = null;
  editor.onChange(() => {
    rerenderRight?.();
    rerenderTools?.();
  });
  app.on("layout", () => rerenderRight?.());

  const gen = (): GeneratorParams => app.project.generator;
  const regenerate = (append = false) => {
    const p = gen();
    if ((p.kind === "image" || p.kind === "text") && !p.mask && p.kind === "image") {
      toast("Load an image or SVG mask first", true);
      return;
    }
    if (p.kind === "text") p.mask = textMask(p.text);
    const layout = generateLayout(p);
    if (append) {
      const cur = app.project.layout;
      const merged: LayoutDef = { ...cur, traps: [...cur.traps, ...layout.traps] };
      editor.replaceLayout(merged);
    } else {
      layout.enclosure = { ...app.project.layout.enclosure, autoFit: true };
      fitEnclosure(layout);
      editor.replaceLayout(layout);
      app.frameCamera();
    }
    toast(`${layout.traps.length} traps generated`);
  };

  const startFromScratch = () => {
    const startOver = async () => {
      await editor.startOver();
      toast("Empty table: draw traps or use a generator");
    };
    if (!app.project.layout.traps.length) return void startOver();
    const close = modal(
      el(
        "div",
        { class: "dialog" },
        el("h2", {}, "Start from scratch?"),
        el(
          "p",
          { class: "note" },
          "Reset everything removes the traps, the scheduled releases and the camera shots, and puts the physics, the enclosure and the look back to their defaults. Clear traps only empties the table. Your saved presets are not affected.",
        ),
        el(
          "div",
          { class: "dialog-btns" },
          button("Save first…", () => (close(), ui.saveProject()), { icon: "save", cls: "ghost" }),
          button("Clear traps only", () => {
            close();
            editor.clearTraps();
          }),
          button("Reset everything", () => (close(), void startOver()), { icon: "reset", cls: "primary" }),
        ),
      ),
    );
  };

  // ------------------------------------------------------------------ left: tools + generators
  const left = (host: HTMLElement) => {
    const s = editor.settings;
    const toolHost = el("div");
    const renderTools = () => {
      toolHost.replaceChildren();
      const grid = el("div", { class: "tool-grid" });
      for (const [id, label, ic, tip] of EDIT_TOOLS) {
        const b = el(
          "button",
          { class: "tool" + (s.tool === id ? " active" : ""), "data-tip": tip, html: icon(ic) },
          el("span", {}, label),
        );
        b.addEventListener("click", () => {
          s.tool = id;
          editor.cancel();
          renderTools();
        });
        grid.append(b);
      }
      const opts: (HTMLElement | null)[] = [];
      if (s.tool === "brush" || s.tool === "erase" || s.tool === "paint")
        opts.push(slider("Brush radius", s, "radius", { min: 0.03, max: 0.6, step: 0.005, unit: "m" }));
      if (s.tool === "brush" || s.tool === "line" || s.tool === "rect" || s.tool === "circle") {
        opts.push(slider("Spacing X", s, "spacingX", { min: 0.1, max: 0.4, step: 0.005, unit: "m" }));
        if (s.tool !== "line" && s.tool !== "circle")
          opts.push(slider("Spacing Z", s, "spacingZ", { min: 0.05, max: 0.4, step: 0.005, unit: "m" }));
      }
      if (s.tool !== "select" && s.tool !== "erase" && s.tool !== "paint") {
        const yawObj = { deg: s.yaw * DEG };
        opts.push(
          slider("Orientation", yawObj, "deg", {
            min: -180,
            max: 180,
            step: 1,
            unit: "°",
            digits: 0,
            onInput: (v) => (s.yaw = v / DEG),
          }),
        );
        if (s.tool !== "brush" && s.tool !== "rect") opts.push(toggle("Follow stroke", s, "align"));
      }
      if (s.tool === "paint")
        opts.push(
          el("div", { class: "note" }, "Paints the attributes of the “New traps” section on traps under the brush."),
          toggle("Ball count", s, "paintBalls"),
          toggle("Colors", s, "paintColors"),
          toggle("Sensitivity", s, "paintSensitivity"),
          toggle("Group", s, "paintGroup"),
        );
      if (s.tool === "select")
        opts.push(
          el(
            "div",
            { class: "note" },
            isCoarsePointer()
              ? "Tap a trap to select it, drag empty space to box-select, drag a selected trap to move. Rotate, duplicate and delete are in the Inspector."
              : "Click a trap to select, Shift to add, drag empty space to box-select, drag a selected trap to move. R / Shift+R rotate, Alt+R rotate as a group, M / Shift+M mirror, Ctrl+D duplicate, Del delete.",
          ),
        );
      toolHost.append(
        section("Tool", [grid, ...opts]),
        el(
          "div",
          { class: "row-btns tool-actions" },
          button("Undo", () => editor.undo(), { icon: "undo", tip: "Ctrl+Z", cls: editor.canUndo ? "" : "disabled" }),
          button("Redo", () => editor.redo(), {
            icon: "redo",
            tip: "Ctrl+Shift+Z / Ctrl+Y",
            cls: editor.canRedo ? "" : "disabled",
          }),
          button("Top view", () => topView(), { icon: "grid", tip: "Look straight down" }),
        ),
        el(
          "div",
          { class: "row-btns tool-actions" },
          button("Start from scratch", () => startFromScratch(), { icon: "reset", tip: "Empty the table and begin a new experiment" }),
          button("Save", () => ui.saveProject(), { icon: "save", tip: "Save to my presets or to a file (Ctrl+S)" }),
        ),
      );
    };
    rerenderTools = renderTools;
    renderTools();

    const topView = () => {
      const c = app.sm.orbit;
      c.alpha = -Math.PI / 2;
      c.beta = 0.0001;
      const enc = app.project.layout.enclosure;
      c.radius = Math.max(enc.width, enc.depth) * 1.25;
    };

    const placeSec = section(
      "New traps",
      [
        slider("Balls per trap", s, "balls", { min: 0, max: 2, step: 1, digits: 0 }),
        colorInput("Ball 1 color", s, "color0"),
        colorInput("Ball 2 color", s, "color1"),
        slider("Sensitivity ×", s, "sensitivity", {
          min: 0.25,
          max: 4,
          step: 0.05,
          tip: "Multiplies the trigger threshold (higher = harder to trigger)",
        }),
        slider("Group", s, "group", { min: 0, max: 7, step: 1, digits: 0 }),
        toggle("Snap to grid", s, "snap"),
        slider("Grid", s, "gridSize", { min: 0.005, max: 0.1, step: 0.005, unit: "m" }),
        toggle(
          "Allow overlaps",
          s,
          "allowOverlap",
          undefined,
          "Overlapping traps are shown in red and are physically unreliable",
        ),
      ],
      { collapsed: true },
    );

    // generators
    const genBody = el("div", { style: { display: "flex", flexDirection: "column", gap: "7px" } });
    const renderGen = () => {
      const p = gen();
      const u = USES[p.kind];
      replaceKids(genBody, 
        select(
          "Pattern",
          p,
          "kind",
          GENERATORS.map((g) => [g, GENERATOR_LABELS[g]] as [string, string]),
          () => renderGen(),
        ),
        u.includes("rows") ? slider("Rows", p, "rows", { min: 1, max: 80, step: 1, digits: 0 }) : null,
        u.includes("cols") ? slider("Columns", p, "cols", { min: 1, max: 80, step: 1, digits: 0 }) : null,
        u.includes("count") ? slider("Traps", p, "count", { min: 1, max: 5000, step: 1, digits: 0, log: true }) : null,
        u.includes("spacing") ? slider("Spacing X", p, "spacingX", { min: 0.1, max: 0.5, step: 0.005, unit: "m" }) : null,
        u.includes("spacing") ? slider("Spacing Z", p, "spacingZ", { min: 0.05, max: 0.5, step: 0.005, unit: "m" }) : null,
        u.includes("area") ? slider("Area width", p, "areaW", { min: 0.2, max: 8, step: 0.05, unit: "m" }) : null,
        u.includes("area") ? slider("Area depth", p, "areaD", { min: 0.2, max: 8, step: 0.05, unit: "m" }) : null,
        u.includes("param")
          ? slider(PARAM_LABEL[p.kind] ?? "Parameter", p, "param", { min: 1, max: 24, step: 1, digits: 0 })
          : null,
        u.includes("text") ? textInput("Text", p, "text") : null,
        u.includes("image")
          ? row(
              "Mask",
              button(p.mask ? `${p.mask.width}×${p.mask.height} loaded` : "Load image / SVG…", async () => {
                const f = await pickFile("image/*,.svg");
                if (!f) return;
                try {
                  p.mask = await imageMask(f);
                  toast(`Mask ${p.mask.width}×${p.mask.height} loaded (dark pixels = traps)`);
                  renderGen();
                } catch (e) {
                  toast(`Could not read image: ${(e as Error).message}`, true);
                }
              }),
            )
          : null,
        select("Orientation", p, "yawMode", [
          ["fixed", "Fixed"],
          ["random", "Random"],
          ["alternate", "Alternating"],
          ["radial", "Radial (outward)"],
          ["inward", "Inward"],
          ["tangent", "Tangent"],
          ["flow", "Flow field"],
        ]),
        slider("Base angle", p, "yawBase", {
          min: -Math.PI,
          max: Math.PI,
          step: Math.PI / 180,
          scale: DEG,
          unit: "°",
          digits: 0,
        }),
        slider("Angle jitter", p, "yawJitter", { min: 0, max: Math.PI, step: Math.PI / 180, scale: DEG, unit: "°", digits: 0 }),
        slider("Position jitter", p, "posJitter", { min: 0, max: 0.05, step: 0.001, scale: 1000, unit: "mm", digits: 0 }),
        slider("Balls per trap", p, "balls", { min: 0, max: 2, step: 1, digits: 0 }),
        colorInput("Main color", p, "color0"),
        colorInput("Alt. color", p, "color1"),
        slider("Alt. color share", p, "colorMix", { min: 0, max: 1, step: 0.01 }),
        slider("Seed", p, "seed", { min: 1, max: 9999, step: 1, digits: 0 }),
        el(
          "div",
          { class: "row-btns" },
          button("Generate", () => regenerate(false), { icon: "wand", cls: "primary", tip: "Replace the layout (undoable)" }),
          button("Append", () => regenerate(true), { icon: "plus", tip: "Add to the current layout" }),
        ),
      );
    };
    renderGen();

    host.append(
      panelTitle("Build"),
      toolHost,
      placeSec,
      section("Generators", [genBody]),
      section(
        "Layout file",
        [
          el(
            "div",
            { class: "row-btns" },
            button("Save", () => saveLayout(app.project.layout), { icon: "save", tip: "Download the layout as JSON" }),
            button(
              "Load",
              async () => {
                const f = await pickFile(".json,application/json");
                if (!f) return;
                try {
                  const l = migrateLayout(JSON.parse(await f.text()));
                  editor.replaceLayout(l);
                  app.frameCamera();
                  toast(`Loaded “${l.name}” (${l.traps.length} traps)`);
                } catch (e) {
                  toast(`Invalid layout file: ${(e as Error).message}`, true);
                }
              },
              { icon: "open" },
            ),
          ),
          textInput("Name", app.project.layout, "name"),
        ],
        { collapsed: true },
      ),
    );
  };

  // ------------------------------------------------------------------ right: inspector
  const right = (host: HTMLElement) => {
    const body = el("div");
    const render = () => {
      if (app.mode !== "build") return;
      const L = app.project.layout;
      const nTraps = L.traps.length;
      const nBalls = L.traps.reduce((s, t) => s + Math.max(0, Math.min(2, t.balls)), 0);
      const sel = [...editor.selection].filter((i) => i < nTraps);
      const enc = L.enclosure;
      const stats = el(
        "div",
        { class: "kv" },
        el("span", {}, "Traps"),
        el("b", {}, String(nTraps)),
        el("span", {}, "Balls"),
        el("b", {}, String(nBalls)),
        el("span", {}, "Overlaps"),
        el("b", { style: { color: editor.overlaps.size ? "var(--red)" : "" } }, String(editor.overlaps.size)),
        el("span", {}, "Enclosure"),
        el("b", {}, `${enc.width.toFixed(2)} × ${enc.depth.toFixed(2)} × ${enc.height.toFixed(2)} m`),
        el("span", {}, "Physics bodies"),
        el("b", {}, String(nTraps * 3 + nBalls + 48)),
      );
      const items: (HTMLElement | null)[] = [stats];
      if (nTraps > 2500)
        items.push(
          el("div", { class: "note warn" }, "Very large layout: expect slower-than-realtime simulation (replay stays smooth)."),
        );
      if (editor.overlaps.size)
        items.push(
          button(`Remove ${editor.overlaps.size} overlapping`, () => toast(`${editor.removeOverlaps()} traps removed`), {
            icon: "trash",
            cls: "danger",
          }),
        );
      body.replaceChildren(section("Layout", items));

      if (sel.length) {
        const first = L.traps[sel[0]!]!;
        const proxy = {
          deg: first.yaw * DEG,
          balls: first.balls,
          c0: first.colors[0],
          c1: first.colors[1],
          sensitivity: first.sensitivity,
          group: first.group,
        };
        body.append(
          section(`Selection (${sel.length})`, [
            slider("Orientation", proxy, "deg", {
              min: -180,
              max: 180,
              step: 1,
              unit: "°",
              digits: 0,
              onChange: (v) => editor.setOnSelection((t) => (t.yaw = v / DEG)),
            }),
            slider("Balls", proxy, "balls", {
              min: 0,
              max: 2,
              step: 1,
              digits: 0,
              onChange: (v) => editor.setOnSelection((t) => (t.balls = v)),
            }),
            colorInput("Ball 1 color", proxy, "c0", (v) => editor.setOnSelection((t) => (t.colors = [v, t.colors[1]]))),
            colorInput("Ball 2 color", proxy, "c1", (v) => editor.setOnSelection((t) => (t.colors = [t.colors[0], v]))),
            slider("Sensitivity ×", proxy, "sensitivity", {
              min: 0.25,
              max: 4,
              step: 0.05,
              onChange: (v) => editor.setOnSelection((t) => (t.sensitivity = v)),
            }),
            slider("Group", proxy, "group", {
              min: 0,
              max: 7,
              step: 1,
              digits: 0,
              onChange: (v) => editor.setOnSelection((t) => (t.group = v)),
            }),
            el(
              "div",
              { class: "row-btns" },
              button("", () => editor.rotateSelection(-Math.PI / 12), {
                icon: "rotate",
                cls: "icon",
                tip: "Rotate −15° (Shift+R)",
              }),
              button("", () => editor.rotateSelection(Math.PI / 12), { icon: "rotate", cls: "icon", tip: "Rotate +15° (R)" }),
              button("", () => editor.rotateSelection(Math.PI / 2, true), {
                icon: "orient",
                cls: "icon",
                tip: "Rotate the group 90° (Alt+R)",
              }),
              button("", () => editor.mirrorSelection("x"), { icon: "mirror", cls: "icon", tip: "Mirror left/right (M)" }),
              button("", () => editor.mirrorSelection("z"), { icon: "mirror", cls: "icon", tip: "Mirror front/back (Shift+M)" }),
              button("", () => editor.duplicateSelection(), { icon: "duplicate", cls: "icon", tip: "Duplicate (Ctrl+D)" }),
              button("", () => editor.deleteSelection(), { icon: "trash", cls: "icon danger", tip: "Delete (Del)" }),
            ),
            el(
              "div",
              { class: "row-btns" },
              button("Select all", () => editor.selectAll()),
              button("Deselect", () => editor.deselect()),
            ),
          ]),
        );
      } else
        body.append(
          el("div", { class: "note", style: { padding: "8px 14px 0" } }, isCoarsePointer() ? "Nothing selected. Use the Select tool." : "Nothing selected. Use the Select tool (V) or Ctrl+A."),
        );

      body.append(
        section(
          "Enclosure",
          [
            toggle("Fit to layout", enc, "autoFit", () => app.layoutChanged()),
            slider("Width", enc, "width", {
              min: 0.3,
              max: 20,
              step: 0.01,
              unit: "m",
              onChange: () => ((enc.autoFit = false), app.layoutChanged()),
            }),
            slider("Depth", enc, "depth", {
              min: 0.3,
              max: 20,
              step: 0.01,
              unit: "m",
              onChange: () => ((enc.autoFit = false), app.layoutChanged()),
            }),
            slider("Height", enc, "height", { min: 0.2, max: 3, step: 0.01, unit: "m", onChange: () => app.layoutChanged() }),
            slider("Wall thickness", enc, "wallThickness", {
              min: 0.002,
              max: 0.02,
              step: 0.001,
              scale: 1000,
              unit: "mm",
              digits: 0,
              onChange: () => app.layoutChanged(),
            }),
            toggle("Ceiling", enc, "ceiling", () => app.layoutChanged()),
            toggle("Wall physics", enc, "wallPhysics", () => app.layoutChanged()),
          ],
          { collapsed: true },
        ),
        el(
          "div",
          { class: "row-btns", style: { padding: "10px 14px" } },
          button("Test in SIMULATE", () => app.setMode("simulate"), {
            icon: "play",
            cls: "primary",
            tip: "Rebuild physics with this layout (2)",
          }),
        ),
      );
    };
    rerenderRight = render;
    render();
    host.append(panelTitle("Inspector"), body);
  };

  return { left, right };
}

function saveLayout(layout: LayoutDef): void {
  const data = { ...layout, version: LAYOUT_VERSION };
  download(new Blob([JSON.stringify(data, null, 1)], { type: "application/json" }), `${slug(layout.name)}.layout.json`);
}

function slug(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "layout"
  );
}

function replaceKids(host: HTMLElement, ...kids: (Node | null)[]): void {
  host.replaceChildren(...kids.filter((k): k is Node => !!k));
}
