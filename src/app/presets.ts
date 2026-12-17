import { defaultLaunch } from "../analytics/ExperimentRunner";
import { PHYSICS_PRESETS } from "../core/settings";
import type { LaunchDef } from "../core/types";
import { fitEnclosure, generateLayout, type GeneratorParams } from "../editor/LayoutGenerator";
import { textMask } from "../editor/masks";
import { defaultProject, type Project } from "./Project";

export interface Preset {
  id: string;
  title: string;
  description: string;
  /** Accent used by the gallery card. */
  tint: string;
  build: () => Project;
}

const WHITE = 0xf4f1ea;
const ORANGE = 0xff7a1a;

function make(
  name: string,
  gen: Partial<GeneratorParams>,
  opts: {
    physics?: string;
    environment?: string;
    viz?: Partial<Project["viz"]>;
    launches?: (p: Project) => LaunchDef[];
    director?: string;
  } = {},
): Project {
  const p = defaultProject();
  p.name = name;
  p.generator = { ...p.generator, ...gen };
  if (p.generator.kind === "text") p.generator.mask = textMask(p.generator.text);
  p.layout = generateLayout(p.generator, name);
  fitEnclosure(p.layout);
  if (opts.physics) p.physics = { ...p.physics, ...PHYSICS_PRESETS[opts.physics]!.patch };
  if (opts.environment) p.environment = opts.environment;
  if (opts.viz) p.viz = { ...p.viz, ...opts.viz };
  if (opts.director) p.directorStyle = opts.director;
  p.schedule = opts.launches ? opts.launches(p) : [defaultLaunch(p.layout)];
  return p;
}

/** Drop a ball on the trigger of the trap closest to (x, z). */
function dropNear(p: Project, x: number, z: number, t: number, color = ORANGE, launcher = 0): LaunchDef {
  let best = p.layout.traps[0]!;
  let bd = Infinity;
  for (const tr of p.layout.traps) {
    const d = (tr.x - x) ** 2 + (tr.z - z) ** 2;
    if (d < bd) {
      bd = d;
      best = tr;
    }
  }
  const lx = 0.026;
  return {
    t,
    pos: [best.x + lx * Math.cos(best.yaw), 0.3, best.z - lx * Math.sin(best.yaw)],
    vel: [0, 0, 0],
    spin: [0, 0, 0],
    color,
    launcher,
  };
}

export const PRESETS: Preset[] = [
  {
    id: "classic",
    title: "Classic 10 × 10",
    description: "The textbook demonstration: 100 traps, 200 balls, one ball dropped in the middle.",
    tint: "#338ced",
    build: () => make("Classic 10 × 10", { kind: "grid", rows: 10, cols: 10 }),
  },
  {
    id: "big",
    title: "Big grid (900 traps)",
    description: "30 × 30 traps: watch the wave front sweep the table.",
    tint: "#338ced",
    build: () => make("Big grid", { kind: "grid", rows: 30, cols: 30 }, { director: "documentary" }),
  },
  {
    id: "hex",
    title: "Dense hexagon",
    description: "Staggered rows pack traps tightly: a fast, violent cascade.",
    tint: "#e76624",
    build: () => make("Dense hexagon", { kind: "hex", rows: 14, cols: 14, spacingX: 0.12, spacingZ: 0.1 }),
  },
  {
    id: "sunflower",
    title: "Sunflower",
    description: "Fibonacci phyllotaxis, traps facing outwards.",
    tint: "#00a888",
    build: () => make("Sunflower", { kind: "fibonacci", count: 260, yawMode: "radial" }, { viz: { colorMode: "generation" } }),
  },
  {
    id: "rings",
    title: "Concentric rings",
    description: "Rings with gaps: does the reaction jump from one ring to the next?",
    tint: "#00a888",
    build: () => make("Concentric rings", { kind: "rings", count: 300, param: 6, yawMode: "tangent" }),
  },
  {
    id: "spiral",
    title: "Archimedean spiral",
    description: "A single long path of traps winding outwards.",
    tint: "#00a888",
    build: () => make("Spiral", { kind: "spiral", count: 220, yawMode: "tangent" }),
  },
  {
    id: "spokes",
    title: "Star burst",
    description: "Spokes radiating from a hub, triggered at the center.",
    tint: "#e76624",
    build: () =>
      make("Star burst", { kind: "spokes", count: 240, param: 10, yawMode: "radial" }, { viz: { colorMode: "rainbow" } }),
  },
  {
    id: "checker",
    title: "Checkerboard",
    description: "Alternating orange and white balls on a checkerboard.",
    tint: "#e76624",
    build: () => make("Checkerboard", { kind: "checkerboard", rows: 16, cols: 16, color0: WHITE, color1: ORANGE, colorMix: 0.5 }),
  },
  {
    id: "random",
    title: "Random scatter",
    description: "Uniformly random positions and orientations.",
    tint: "#338ced",
    build: () => make("Random scatter", { kind: "random", count: 260, areaW: 2, areaD: 2, yawMode: "random" }),
  },
  {
    id: "poisson",
    title: "Poisson disk",
    description: "Random but evenly spaced: the most natural-looking field.",
    tint: "#338ced",
    build: () => make("Poisson disk", { kind: "poisson", count: 320, areaW: 2.2, areaD: 2.2, yawMode: "random" }),
  },
  {
    id: "islands",
    title: "Islands",
    description: "Separate groups: only a lucky ball crosses the water.",
    tint: "#00a888",
    build: () =>
      make("Islands", { kind: "islands", count: 300, areaW: 2.4, areaD: 2.4, param: 6 }, { viz: { colorMode: "territory" } }),
  },
  {
    id: "corridors",
    title: "Corridors",
    description: "Lanes separated by empty space: propagation channelled along rows.",
    tint: "#338ced",
    build: () => make("Corridors", { kind: "corridors", rows: 16, cols: 22, param: 2 }),
  },
  {
    id: "maze",
    title: "Maze",
    description: "Traps arranged as a labyrinth.",
    tint: "#e76624",
    build: () => make("Maze", { kind: "maze", rows: 15, cols: 15 }),
  },
  {
    id: "wave",
    title: "Wave field",
    description: "Rows displaced by a sine wave.",
    tint: "#00a888",
    build: () => make("Wave field", { kind: "wave", rows: 14, cols: 18, param: 4, yawMode: "flow" }),
  },
  {
    id: "gradient",
    title: "Criticality gradient",
    description: "Density fades from left to right: watch the reaction cross from supercritical to subcritical.",
    tint: "#e76624",
    build: () =>
      make(
        "Criticality gradient",
        { kind: "gradient", rows: 14, cols: 26 },
        { viz: { colorMode: "generation" }, launches: (p) => [dropNear(p, -2, 0, 0.05)] },
      ),
  },
  {
    id: "text",
    title: "Written in traps",
    description: "The word CHAIN, set in mousetraps.",
    tint: "#338ced",
    build: () => make("CHAIN", { kind: "text", text: "CHAIN", spacingX: 0.12, spacingZ: 0.11, areaW: 4, areaD: 1.2 }),
  },
  {
    id: "moon",
    title: "On the Moon",
    description: "1.62 m/s² gravity: balls fly six times higher and the reaction slows down.",
    tint: "#9c9c9c",
    build: () => {
      const p = make("On the Moon", { kind: "grid", rows: 10, cols: 10 }, { physics: "moon", environment: "infinity" });
      p.layout.enclosure.height = 1.4;
      p.layout.enclosure.autoFit = false;
      return p;
    },
  },
  {
    id: "neon",
    title: "Neon rave",
    description: "Super-bouncy balls, neon room, rainbow propagation (experimental physics).",
    tint: "#e24d8b",
    build: () =>
      make(
        "Neon rave",
        { kind: "hex", rows: 12, cols: 12 },
        { physics: "bouncy", environment: "neon", viz: { colorMode: "rainbow", ballLook: "neon" } },
      ),
  },
  {
    id: "subcritical",
    title: "Subcritical",
    description: "Traps spaced 22 cm apart: the reaction usually fizzles out after a few generations.",
    tint: "#9c9c9c",
    build: () =>
      make(
        "Subcritical",
        { kind: "grid", rows: 10, cols: 10, spacingX: 0.22, spacingZ: 0.2 },
        { viz: { colorMode: "generation" }, director: "science" },
      ),
  },
  {
    id: "epidemic",
    title: "Two-strain epidemic",
    description: "Two balls from opposite corners carry competing infections.",
    tint: "#eb6263",
    build: () =>
      make(
        "Two-strain epidemic",
        { kind: "grid", rows: 16, cols: 16 },
        {
          viz: { colorMode: "infection", infectionStrains: 2 },
          launches: (p) => [dropNear(p, -1, -1, 0.05, 0xff3b5c, 0), dropNear(p, 1, 1, 0.05, 0x3a7bff, 1)],
        },
      ),
  },
];
