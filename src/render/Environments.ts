import type { FloorMaterialId } from "../core/types";

/** Analytic area light in the environment map (used for IBL reflections). */
export interface EnvLight {
  az: number; // azimuth (deg), 0 = +X
  el: number; // elevation (deg)
  w: number; // angular half-width (deg)
  h: number; // angular half-height (deg)
  color: [number, number, number];
  intensity: number;
}

export interface EnvironmentDef {
  id: string;
  label: string;
  /** Environment map: zenith / horizon / ground radiance. */
  sky: [number, number, number];
  horizon: [number, number, number];
  ground: [number, number, number];
  lights: EnvLight[];
  /** Visible background. */
  clear: [number, number, number];
  backdrop: "cyclorama" | "room" | "none" | "floor";
  backdropColor: [number, number, number];
  backdropRoughness: number;
  table: {
    kind: "laminate" | "concrete" | "plain" | "metal" | "felt";
    color: [number, number, number];
    roughness: number;
    metallic: number;
    size: number;
  };
  key: { dir: [number, number, number]; color: [number, number, number]; intensity: number };
  fill: { color: [number, number, number]; ground: [number, number, number]; intensity: number };
  rim?: { pos: [number, number, number]; color: [number, number, number]; intensity: number };
  exposure: number;
  contrast: number;
  envIntensity: number;
  fog?: { color: [number, number, number]; density: number };
  neonTubes?: boolean;
  suggestedFloor?: FloorMaterialId;
}

export const ENVIRONMENTS: EnvironmentDef[] = [
  {
    id: "studio",
    label: "Dark photographic studio",
    sky: [0.02, 0.02, 0.025],
    horizon: [0.05, 0.05, 0.055],
    ground: [0.01, 0.01, 0.01],
    lights: [
      { az: 35, el: 55, w: 28, h: 18, color: [1, 0.96, 0.9], intensity: 14 },
      { az: 200, el: 30, w: 14, h: 30, color: [0.75, 0.85, 1], intensity: 6 },
      { az: 110, el: 10, w: 60, h: 6, color: [1, 1, 1], intensity: 1.5 },
    ],
    clear: [0.035, 0.035, 0.04],
    backdrop: "cyclorama",
    backdropColor: [0.06, 0.06, 0.065],
    backdropRoughness: 0.9,
    table: { kind: "laminate", color: [92, 70, 52], roughness: 0.45, metallic: 0, size: 4 },
    key: { dir: [-0.45, -1, 0.35], color: [1, 0.95, 0.88], intensity: 3.2 },
    fill: { color: [0.55, 0.6, 0.75], ground: [0.1, 0.08, 0.06], intensity: 0.25 },
    rim: { pos: [1.2, 0.9, -1.4], color: [0.7, 0.8, 1], intensity: 2.5 },
    exposure: 0.95,
    contrast: 1.15,
    envIntensity: 0.9,
  },
  {
    id: "lab",
    label: "Bright science laboratory",
    sky: [0.9, 0.92, 0.95],
    horizon: [0.75, 0.78, 0.8],
    ground: [0.35, 0.36, 0.37],
    lights: [
      { az: 0, el: 80, w: 40, h: 12, color: [1, 1, 1], intensity: 6 },
      { az: 90, el: 80, w: 40, h: 12, color: [1, 1, 1], intensity: 6 },
      { az: 30, el: 15, w: 35, h: 15, color: [0.9, 0.95, 1], intensity: 3 },
    ],
    clear: [0.82, 0.84, 0.86],
    backdrop: "room",
    backdropColor: [0.86, 0.87, 0.88],
    backdropRoughness: 0.7,
    // dark phenolic-resin bench: stands out from the white room and frames the white balls
    table: { kind: "plain", color: [58, 62, 66], roughness: 0.4, metallic: 0, size: 3.2 },
    key: { dir: [-0.2, -1, 0.15], color: [1, 1, 1], intensity: 2.6 },
    fill: { color: [0.95, 0.97, 1], ground: [0.35, 0.35, 0.35], intensity: 0.8 },
    exposure: 1.0,
    contrast: 1.05,
    envIntensity: 1.0,
  },
  {
    id: "cyclorama",
    label: "Minimalist white cyclorama",
    sky: [1, 1, 1],
    horizon: [0.95, 0.95, 0.95],
    ground: [0.8, 0.8, 0.8],
    lights: [
      { az: 45, el: 50, w: 45, h: 30, color: [1, 1, 1], intensity: 4 },
      { az: 225, el: 50, w: 45, h: 30, color: [1, 1, 1], intensity: 3 },
    ],
    clear: [0.97, 0.97, 0.97],
    backdrop: "cyclorama",
    backdropColor: [0.95, 0.95, 0.95],
    backdropRoughness: 1,
    // a touch greyer than the sweep so the table edge still reads
    table: { kind: "plain", color: [218, 217, 212], roughness: 0.6, metallic: 0, size: 5 },
    key: { dir: [-0.3, -1, 0.25], color: [1, 1, 1], intensity: 2.2 },
    fill: { color: [1, 1, 1], ground: [0.7, 0.7, 0.7], intensity: 1.0 },
    exposure: 1.0,
    contrast: 1.0,
    envIntensity: 1.0,
  },
  {
    id: "infinity",
    label: "Black infinity",
    sky: [0, 0, 0],
    horizon: [0.003, 0.003, 0.003],
    ground: [0, 0, 0],
    lights: [
      { az: 0, el: 88, w: 20, h: 20, color: [1, 1, 1], intensity: 18 },
      { az: 160, el: 20, w: 10, h: 25, color: [0.8, 0.9, 1], intensity: 4 },
    ],
    clear: [0, 0, 0],
    backdrop: "floor",
    backdropColor: [0.004, 0.004, 0.004],
    backdropRoughness: 0.35,
    table: { kind: "plain", color: [8, 8, 9], roughness: 0.3, metallic: 0, size: 3 },
    key: { dir: [-0.05, -1, 0.08], color: [1, 0.97, 0.92], intensity: 4.5 },
    fill: { color: [0.05, 0.05, 0.06], ground: [0, 0, 0], intensity: 0.05 },
    rim: { pos: [-1.0, 0.6, 1.2], color: [0.7, 0.8, 1], intensity: 2 },
    exposure: 1.2,
    contrast: 1.25,
    envIntensity: 0.7,
    fog: { color: [0, 0, 0], density: 0.25 },
  },
  {
    id: "industrial",
    label: "Industrial exhibition table",
    sky: [0.08, 0.075, 0.07],
    horizon: [0.2, 0.17, 0.13],
    ground: [0.05, 0.05, 0.05],
    lights: [
      { az: 20, el: 70, w: 8, h: 8, color: [1, 0.8, 0.55], intensity: 30 },
      { az: 140, el: 65, w: 8, h: 8, color: [1, 0.8, 0.55], intensity: 30 },
      { az: 260, el: 65, w: 8, h: 8, color: [1, 0.8, 0.55], intensity: 30 },
      { az: 90, el: 5, w: 90, h: 4, color: [0.6, 0.7, 0.85], intensity: 1.2 },
    ],
    clear: [0.06, 0.055, 0.05],
    backdrop: "room",
    backdropColor: [0.16, 0.15, 0.14],
    backdropRoughness: 0.85,
    table: { kind: "metal", color: [120, 122, 126], roughness: 0.38, metallic: 0.85, size: 3.4 },
    key: { dir: [0.3, -1, -0.2], color: [1, 0.85, 0.65], intensity: 3.0 },
    fill: { color: [0.5, 0.55, 0.65], ground: [0.12, 0.1, 0.08], intensity: 0.35 },
    rim: { pos: [-1.5, 1.0, -1.0], color: [0.6, 0.75, 1], intensity: 1.6 },
    exposure: 1.05,
    contrast: 1.15,
    envIntensity: 1.0,
  },
  {
    id: "neon",
    label: "Neon experimental laboratory",
    sky: [0.01, 0.005, 0.02],
    horizon: [0.03, 0.01, 0.05],
    ground: [0.005, 0.005, 0.01],
    lights: [
      { az: 0, el: 25, w: 50, h: 2.5, color: [1, 0.1, 0.8], intensity: 25 },
      { az: 180, el: 25, w: 50, h: 2.5, color: [0.1, 0.8, 1], intensity: 25 },
      { az: 90, el: 60, w: 30, h: 2, color: [0.5, 0.2, 1], intensity: 15 },
    ],
    clear: [0.012, 0.006, 0.02],
    backdrop: "room",
    backdropColor: [0.02, 0.015, 0.03],
    backdropRoughness: 0.4,
    table: { kind: "plain", color: [14, 12, 20], roughness: 0.18, metallic: 0.2, size: 3.4 },
    key: { dir: [-0.2, -1, 0.3], color: [0.75, 0.5, 1], intensity: 1.4 },
    fill: { color: [0.2, 0.1, 0.35], ground: [0.02, 0.02, 0.05], intensity: 0.3 },
    rim: { pos: [1.6, 0.6, 0], color: [1, 0.2, 0.8], intensity: 3 },
    exposure: 1.1,
    contrast: 1.2,
    envIntensity: 1.2,
    neonTubes: true,
  },
];

export function getEnvironment(id: string): EnvironmentDef {
  return ENVIRONMENTS.find((e) => e.id === id) ?? ENVIRONMENTS[0]!;
}

/** Analytic environment radiance in a direction (y up). */
export function envRadiance(env: EnvironmentDef, x: number, y: number, z: number, out: number[]): void {
  const el = Math.asin(Math.max(-1, Math.min(1, y))) * (180 / Math.PI);
  const az = Math.atan2(z, x) * (180 / Math.PI);
  let r: number, g: number, b: number;
  if (y >= 0) {
    const t = Math.pow(Math.min(1, y * 1.6), 0.6);
    r = env.horizon[0] + (env.sky[0] - env.horizon[0]) * t;
    g = env.horizon[1] + (env.sky[1] - env.horizon[1]) * t;
    b = env.horizon[2] + (env.sky[2] - env.horizon[2]) * t;
  } else {
    const t = Math.min(1, -y * 4);
    r = env.horizon[0] + (env.ground[0] - env.horizon[0]) * t;
    g = env.horizon[1] + (env.ground[1] - env.horizon[1]) * t;
    b = env.horizon[2] + (env.ground[2] - env.horizon[2]) * t;
  }
  for (const l of env.lights) {
    let daz = Math.abs(az - l.az);
    if (daz > 180) daz = 360 - daz;
    const dEl = Math.abs(el - l.el);
    const azScale = Math.max(0.15, Math.cos((l.el * Math.PI) / 180));
    const ex = daz * azScale - l.w * azScale;
    const ey = dEl - l.h;
    // soft-edged rectangle
    const fx = ex <= 0 ? 1 : Math.max(0, 1 - ex / 3);
    const fy = ey <= 0 ? 1 : Math.max(0, 1 - ey / 3);
    const f = fx * fy;
    if (f > 0) {
      r += l.color[0] * l.intensity * f;
      g += l.color[1] * l.intensity * f;
      b += l.color[2] * l.intensity * f;
    }
  }
  out[0] = r;
  out[1] = g;
  out[2] = b;
}
