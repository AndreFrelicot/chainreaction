import { PRESETS, type Preset } from "../app/presets";
import { toPreset, type UserPreset } from "../app/userPresets";
import type { Application } from "../app/Application";
import { button, el, modal, toast } from "./controls";
import { icon } from "./icons";

/** Load a preset and start its reaction right away. */
export async function loadPreset(app: Application, p: Preset): Promise<void> {
  try {
    const proj = p.build();
    await app.loadProject(proj, true);
    app.setMode("simulate"); // also closes the panel sheet of the compact layout
    toast(`Preset “${p.title}” — ${proj.layout.traps.length} traps`);
  } catch (e) {
    toast(`Could not load preset: ${(e as Error).message}`, true);
  }
}

function presetCard(app: Application, p: Preset, onPick: () => void, compact: boolean): HTMLElement {
  const card = el(
    "button",
    { class: "card", "data-tip": compact ? p.description : undefined },
    el("div", { class: "card-bar", style: { background: p.tint } }),
    el("div", { class: "card-title" }, p.title),
    el("div", { class: "card-desc" }, p.description),
  );
  card.addEventListener("click", () => {
    onPick();
    void loadPreset(app, p);
  });
  return card;
}

function confirmDelete(app: Application, u: UserPreset): void {
  const close = modal(
    el(
      "div",
      {},
      el("h2", {}, `Delete “${u.name}”?`),
      el("p", { class: "note" }, "This preset is stored in this browser only. Deleting it cannot be undone."),
      el(
        "div",
        { class: "dialog-btns" },
        button("Cancel", () => close()),
        button(
          "Delete preset",
          () => {
            close();
            app.userPresets.remove(u.id).then(
              () => toast("Preset deleted"),
              (e: Error) => toast(`Could not delete the preset: ${e.message}`, true),
            );
          },
          { icon: "trash", cls: "danger" },
        ),
      ),
    ),
  );
}

/** The presets saved in this browser, followed by a tile that saves the current experiment. */
function userCards(app: Application, onPick: () => void, onSave: () => void, compact: boolean): HTMLElement {
  const grid = el("div", { class: (compact ? "preset-list" : "gallery") + " user-presets" });
  const render = () => {
    grid.replaceChildren(
      ...app.userPresets.list.map((u) => {
        const del = button("", () => confirmDelete(app, u), { icon: "x", cls: "icon ghost card-del", tip: "Delete this preset" });
        del.setAttribute("aria-label", `Delete preset ${u.name}`);
        return el("div", { class: "card-wrap" }, presetCard(app, toPreset(u), onPick, compact), del);
      }),
    );
    const add = el(
      "button",
      { class: "card card-add", "data-tip": "Keep the current experiment in this browser" },
      el("span", { html: icon("plus") }),
      el("span", {}, "Save current"),
    );
    add.addEventListener("click", () => {
      onPick();
      onSave();
    });
    grid.append(add);
  };
  render();
  const off = app.on("presets", () => (grid.isConnected ? render() : off()));
  return grid;
}

/** Clickable cards: the user's presets, then the built-in ones (used by the gallery and the SIMULATE panel). */
export function presetCards(
  app: Application,
  onSave: () => void,
  onPick: () => void = () => {},
  compact = false,
): HTMLElement {
  return el(
    "div",
    { class: "preset-groups" },
    el("div", { class: "preset-label" }, "Your presets"),
    userCards(app, onPick, onSave, compact),
    el("div", { class: "preset-label" }, "Ready-made"),
    el("div", { class: compact ? "preset-list" : "gallery" }, ...PRESETS.map((p) => presetCard(app, p, onPick, compact))),
  );
}

/** Preset gallery: one card per preset; loading starts the reaction immediately. */
export function showGallery(app: Application, onSave: () => void): void {
  let close: () => void = () => {};
  const cards = presetCards(app, onSave, () => close());
  close = modal(
    el(
      "div",
      {},
      el("h2", {}, "Presets"),
      el(
        "div",
        { class: "note", style: { marginBottom: "12px" } },
        "Each preset loads a layout, physics, look and an initial launch, then starts.",
      ),
      cards,
    ),
  );
}
