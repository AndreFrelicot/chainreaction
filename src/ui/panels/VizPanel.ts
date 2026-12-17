import { RAMP_NAMES } from "../../viz/colors";
import type { ColorMode } from "../../viz/VizSettings";
import { el, section, select, slider, toggle } from "../controls";
import type { Ui } from "../Ui";

export const COLOR_MODES: [ColorMode, string][] = [
  ["original", "Original colors"],
  ["generation", "Reaction generations"],
  ["collision", "Collision coloring"],
  ["infection", "Infection"],
  ["territory", "Territory"],
  ["thermal", "Thermal"],
  ["rainbow", "Rainbow propagation"],
  ["selective", "Selective color"],
];

/** Visualization controls (independent from physics: they only re-derive colors/overlays). */
export function vizSections(ui: Ui, collapsed = false): HTMLElement[] {
  const app = ui.app;
  const v = app.project.viz;
  const r = () => app.refreshViz();
  const modeBody = el("div", { style: { display: "flex", flexDirection: "column", gap: "7px" } });
  const renderMode = () => {
    modeBody.replaceChildren();
    switch (v.colorMode) {
      case "collision":
        modeBody.append(
          select(
            "Rule",
            v,
            "collisionRule",
            [
              ["random", "Random new color"],
              ["exchange", "Color exchange"],
              ["blend", "Blending"],
              ["additive", "Additive mixing"],
              ["subtractive", "Subtractive mixing"],
              ["inherit", "Inheritance"],
              ["propagate", "Propagation"],
              ["heatmap", "Collision-count heatmap"],
              ["energy", "Impact energy"],
            ],
            r,
          ),
          toggle("Ball ↔ ball", v, "affectBallBall", r),
          toggle("Ball ↔ trap", v, "affectBallTrap", r),
          toggle("Floor & walls", v, "affectEnv", r),
          slider("Fade back", v, "colorDecay", {
            min: 0,
            max: 5,
            step: 0.05,
            unit: "s",
            onChange: r,
            tip: "0 = permanent color change",
          }),
        );
        break;
      case "generation":
        modeBody.append(
          el(
            "div",
            { class: "note" },
            "Colors follow the actual causal ancestry: generation n+1 traps were struck by balls launched by generation n.",
          ),
          ...v.generationColors.map((_, i) =>
            el(
              "div",
              { class: "row" },
              el("label", {}, i === v.generationColors.length - 1 ? `Gen ${i}+` : `Gen ${i}`),
              colorBox(v.generationColors, i, r),
            ),
          ),
        );
        break;
      case "infection":
        modeBody.append(
          slider("Probability", v, "infectionProbability", { min: 0, max: 1, step: 0.01, onChange: r }),
          slider("Incubation", v, "incubation", { min: 0, max: 3, step: 0.05, unit: "s", onChange: r }),
          slider("Recovery", v, "recoveryTime", {
            min: 0,
            max: 10,
            step: 0.1,
            unit: "s",
            onChange: r,
            tip: "0 = never recovers",
          }),
          toggle("Immunity", v, "immunity", r),
          slider("Strains", v, "infectionStrains", {
            min: 1,
            max: 4,
            step: 1,
            digits: 0,
            onChange: r,
            tip: "Launchers 0..n-1 carry competing strains",
          }),
          slider("Mutation", v, "mutation", { min: 0, max: 1, step: 0.01, onChange: r }),
        );
        break;
      case "territory": {
        const shares = el("div", { class: "kv" });
        const upd = () => {
          shares.replaceChildren();
          app.viz
            .territoryShares()
            .forEach((s, i) =>
              shares.append(
                el("span", { style: { color: v.territoryColors[i] } }, `● Team ${i + 1}`),
                el("span", {}, (s * 100).toFixed(1) + "%"),
              ),
            );
        };
        upd();
        const iv = setInterval(() => (document.body.contains(shares) ? upd() : clearInterval(iv)), 400);
        modeBody.append(
          ...v.territoryColors.map((_, i) =>
            el("div", { class: "row" }, el("label", {}, `Team ${i + 1}`), colorBox(v.territoryColors, i, r)),
          ),
          shares,
        );
        break;
      }
      case "thermal":
        modeBody.append(
          select(
            "Metric",
            v,
            "thermalMetric",
            [
              ["speed", "Speed"],
              ["energy", "Kinetic energy"],
              ["frequency", "Collision frequency"],
              ["recency", "Time since last collision"],
            ],
            r,
          ),
          select("Ramp", v, "ramp", RAMP_NAMES, r),
          slider("Scale max", v, "rampMax", { min: 0.2, max: 10, step: 0.1, onChange: r }),
        );
        break;
    }
  };
  renderMode();
  return [
    section(
      "Visualization",
      [
        select("Color mode", v, "colorMode", COLOR_MODES, () => {
          renderMode();
          r();
        }),
        modeBody,
        select(
          "Ball look",
          v,
          "ballLook",
          [
            ["plastic", "Table tennis plastic"],
            ["neon", "Neon (emissive)"],
            ["metal", "Metallic"],
            ["glass", "Glass-like"],
            ["uv", "Fluorescent UV"],
            ["mono", "Matte"],
          ],
          r,
        ),
        select(
          "Trap look",
          v,
          "trapLook",
          [
            ["normal", "Wood & steel"],
            ["dark", "Dark"],
            ["xray", "X-ray"],
            ["wireframe", "Wireframe"],
          ],
          r,
        ),
        toggle("Monochrome", v, "monochrome", r),
        toggle("X-ray enclosure", v, "enclosureXray", r),
      ],
      { collapsed },
    ),
    section(
      "Trails & overlays",
      [
        toggle("Light trails", v, "trails", r),
        slider("Trail length", v, "trailDuration", { min: 0.05, max: 3, step: 0.05, unit: "s", onChange: r }),
        slider("Trail opacity", v, "trailOpacity", { min: 0.05, max: 1, step: 0.01, onChange: r }),
        slider("Emission", v, "trailEmission", { min: 0, max: 8, step: 0.1, onChange: r }),
        select(
          "Trail color",
          v,
          "trailColorMode",
          [
            ["ball", "Ball color"],
            ["velocity", "Velocity"],
            ["generation", "Generation"],
            ["fixed", "Fixed"],
          ],
          r,
        ),
        toggle("Long exposure", v, "longExposure", r),
        toggle("Additive", v, "longExposureAdditive", r),
        toggle("Ghosts", v, "ghosts", r),
        slider("Ghost spacing", v, "ghostSpacing", { min: 0.005, max: 0.2, step: 0.005, unit: "s", onChange: r }),
        slider("Ghost count", v, "ghostCount", { min: 2, max: 30, step: 1, digits: 0, onChange: r }),
        toggle("Causal network", v, "causalNetwork", r),
        toggle("Longest chain", v, "highlightLongestChain", r),
      ],
      { collapsed: true },
    ),
  ];
}

function colorBox(arr: string[], i: number, onChange: () => void): HTMLElement {
  const c = el("input", { type: "color", value: arr[i] }) as HTMLInputElement;
  c.addEventListener("input", () => {
    arr[i] = c.value;
    onChange();
  });
  return c;
}
