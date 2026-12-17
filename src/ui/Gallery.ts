import { PRESETS, type Preset } from "../app/presets";
import type { Application } from "../app/Application";
import { el, modal, toast } from "./controls";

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

/** One clickable card per preset (used by the gallery and by the Start panel). */
export function presetCards(app: Application, onPick: () => void = () => {}, compact = false): HTMLElement {
  const grid = el("div", { class: compact ? "preset-list" : "gallery" });
  for (const p of PRESETS) {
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
    grid.append(card);
  }
  return grid;
}

/** Preset gallery: one card per preset; loading starts the reaction immediately. */
export function showGallery(app: Application): void {
  let close: () => void = () => {};
  const grid = presetCards(app, () => close());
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
      grid,
    ),
  );
}
