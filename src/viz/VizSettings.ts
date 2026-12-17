export type ColorMode = "original" | "generation" | "collision" | "infection" | "territory" | "thermal" | "rainbow" | "selective";

export type CollisionRule =
  "random" | "exchange" | "blend" | "additive" | "subtractive" | "inherit" | "propagate" | "heatmap" | "energy";
export type ThermalMetric = "speed" | "energy" | "frequency" | "recency";
export type Ramp = "inferno" | "viridis" | "plasma" | "turbo" | "ice" | "fire";

export interface VizSettings {
  colorMode: ColorMode;
  collisionRule: CollisionRule;
  /** Which collisions recolor: ball-ball, ball-trap, ball-floor/wall. */
  affectBallBall: boolean;
  affectBallTrap: boolean;
  affectEnv: boolean;
  /** 0 = permanent; otherwise color fades back after this many seconds. */
  colorDecay: number;
  generationColors: string[];
  infectionProbability: number;
  recoveryTime: number;
  incubation: number;
  infectionStrains: number;
  immunity: boolean;
  mutation: number;
  territoryColors: string[];
  thermalMetric: ThermalMetric;
  ramp: Ramp;
  rampMax: number;
  ballLook: "plastic" | "neon" | "metal" | "glass" | "uv" | "mono";
  trapLook: "normal" | "xray" | "wireframe" | "dark";
  trails: boolean;
  trailDuration: number;
  trailWidth: number;
  trailOpacity: number;
  trailEmission: number;
  trailColorMode: "ball" | "velocity" | "generation" | "fixed";
  trailColor: number;
  longExposure: boolean;
  longExposureAdditive: boolean;
  ghosts: boolean;
  ghostSpacing: number;
  ghostCount: number;
  causalNetwork: boolean;
  highlightLongestChain: boolean;
  motionVectors: boolean;
  heatmap: boolean;
  wireframePhysics: boolean;
  monochrome: boolean;
  enclosureXray: boolean;
}

export function defaultViz(): VizSettings {
  return {
    colorMode: "original",
    collisionRule: "random",
    affectBallBall: true,
    affectBallTrap: false,
    affectEnv: false,
    colorDecay: 0,
    generationColors: ["#ffffff", "#5ee7ff", "#3a7bff", "#8f5bff", "#e14bff", "#ff3b5c", "#ff8a3d", "#ffd23f"],
    infectionProbability: 0.8,
    recoveryTime: 0,
    incubation: 0,
    infectionStrains: 1,
    immunity: false,
    mutation: 0,
    territoryColors: ["#ff3b5c", "#3a7bff", "#ffd23f", "#2ee59d"],
    thermalMetric: "speed",
    ramp: "inferno",
    rampMax: 4,
    ballLook: "plastic",
    trapLook: "normal",
    trails: false,
    trailDuration: 0.6,
    trailWidth: 0.006,
    trailOpacity: 0.85,
    trailEmission: 2,
    trailColorMode: "ball",
    trailColor: 0xff8a3d,
    longExposure: false,
    longExposureAdditive: true,
    ghosts: false,
    ghostSpacing: 0.02,
    ghostCount: 8,
    causalNetwork: false,
    highlightLongestChain: true,
    motionVectors: false,
    heatmap: false,
    wireframePhysics: false,
    monochrome: false,
    enclosureXray: false,
  };
}
