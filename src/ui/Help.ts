import { el, modal } from "./controls";

const KEYS: [string, string][] = [
  ["Space", "Play / pause"],
  ["Shift + Space", "Play in reverse"],
  ["← / →", "Previous / next recorded frame"],
  [".", "Single physics step"],
  ["[ / ]", "Slower / faster playback (0.005× … 4×)"],
  ["Home / End", "Start / live head"],
  ["I / O", "Set in / out markers"],
  ["L", "Toggle loop"],
  ["R / Shift+R", "Reset / restart with identical conditions"],
  ["1 … 5", "BUILD, SIMULATE, ANALYZE, DIRECT, EXPORT"],
  ["C", "Cycle camera type"],
  ["P", "Screenshot"],
  ["F", "Distraction-free fullscreen"],
  ["Enter", "Start the reaction (from its initial configuration)"],
  ["Tab / Shift+Tab", "Toggle left panel / settings panel"],
  ["Ctrl+Z / Ctrl+Shift+Z", "Undo / redo (editor)"],
  ["Ctrl+S", "Save to your presets or to a file"],
  ["Ctrl+O", "Open project"],
  ["M", "Sound on / off (BUILD: mirror selection)"],
  ["V P B E L G O A", "BUILD tools: select, pencil, brush, eraser, line, rectangle, circle, attributes"],
  ["R / Shift+R / Alt+R", "BUILD: rotate selection ±15° / as a group"],
  ["Ctrl+A / Ctrl+D", "BUILD: select all / duplicate"],
  ["Delete", "BUILD: delete selection"],
  ["Middle / right drag", "BUILD: orbit / pan the camera"],
  ["?", "This help"],
];

export function showHelp(): void {
  const keys = el("div", { class: "keys" });
  for (const [k, d] of KEYS)
    keys.append(
      el("div", {}, ...k.split(" ").map((p) => (["/", "+", "…"].includes(p) || p.length > 7 ? p + " " : el("kbd", {}, p)))),
      el("div", {}, d),
    );
  modal(
    el(
      "div",
      {},
      el("h2", {}, "Chain Reaction — help"),
      el(
        "p",
        { class: "note" },
        "Hundreds of mousetraps each hold two table tennis balls. A ball striking a trigger plate releases the spring bar, which launches the trap's balls. Every activation is caused by a simulated collision — nothing is scripted.",
      ),
      el("h3", {}, "Workflow"),
      el(
        "p",
        { class: "note" },
        "BUILD a layout → SIMULATE and drop balls → ANALYZE the statistics → DIRECT a cinematic replay → EXPORT images and video. Everything you see is rendered from the recorded simulation, so replays from any camera are identical.",
      ),
      el("h3", {}, "Keyboard shortcuts"),
      keys,
      el("h3", {}, "Mouse"),
      el(
        "p",
        { class: "note" },
        "Left drag: orbit · Right drag / Ctrl+drag: pan · Wheel: zoom. In SIMULATE with the Drop tool, a click releases a ball; with the Throw tool, drag back like a slingshot.",
      ),
      el("h3", {}, "Touch"),
      el(
        "p",
        { class: "note" },
        "Tap: release a ball · Drag: orbit · Pinch: zoom · Two-finger drag: pan. In BUILD, one finger uses the current tool and two fingers move the camera.",
      ),
    ),
  );
}
