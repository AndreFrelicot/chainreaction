import { projectToJSON } from "../app/AutomationApi";
import { handReleases, sameName } from "../app/userPresets";
import { button, download, el, modal, toast, toggle } from "./controls";
import type { Ui } from "./Ui";

/** Save the experiment: in the browser, as one of the user's presets, or as a project file. */
export function showSaveDialog(ui: Ui): void {
  const app = ui.app;
  const released = app.layoutDirty || app.replayOnly ? [] : handReleases(app.sim.launches, app.project.schedule);
  const opts = { balls: true };
  const name = el("input", {
    class: "txt",
    type: "text",
    maxlength: 60,
    "aria-label": "Name",
    value: app.project.name || "My experiment",
  });
  const title = () => name.value.trim() || "My experiment";
  const json = () => {
    const p = JSON.parse(projectToJSON(ui));
    p.name = title();
    if (opts.balls) p.schedule = [...p.schedule, ...released];
    return JSON.stringify(p, null, 1);
  };
  const exists = () => app.userPresets.list.some((p) => sameName(p.name, title()));

  const save = async () => {
    try {
      const replaced = exists();
      const p = await app.userPresets.save(title(), json());
      app.project.name = p.name;
      close();
      toast(replaced ? `Preset “${p.name}” replaced` : `“${p.name}” added to your presets`);
    } catch (e) {
      toast(`This browser could not store the preset (${(e as Error).message}). Download the file instead.`, true, 6000);
    }
  };
  const toFile = () => {
    const slug = title().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "experiment";
    download(new Blob([json()], { type: "application/json" }), `${slug}.chainreaction.json`);
    app.project.name = title();
    close();
    toast("Project file downloaded");
  };

  const saveBtn = button("Save to my presets", () => void save(), { icon: "sparkle", cls: "primary" });
  const label = saveBtn.querySelector("span")!;
  const sync = () => (label.textContent = exists() ? "Replace my preset" : "Save to my presets");
  name.addEventListener("input", sync);
  name.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter") void save();
  });
  sync();

  const n = released.length;
  const close = modal(
    el(
      "div",
      { class: "dialog" },
      el("h2", {}, "Save this experiment"),
      name,
      n ? toggle(`Include the ${n === 1 ? "ball" : `${n} balls`} released in this run`, opts, "balls") : null,
      el(
        "p",
        { class: "note" },
        "Your presets stay in this browser and appear in the preset list. Download a file to back up the experiment or open it on another device.",
      ),
      el("div", { class: "dialog-btns" }, button("Download file", toFile, { icon: "download" }), saveBtn),
    ),
  );
  name.focus();
  name.select();
}
