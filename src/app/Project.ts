import { defaultEnclosure, defaultPhysics } from "../core/settings";
import { LAYOUT_VERSION, type LaunchDef, type LayoutDef, PROJECT_VERSION, type PhysicsSettings } from "../core/types";
import { defaultGeneratorParams, generateLayout, type GeneratorParams } from "../editor/LayoutGenerator";
import type { PostSettings, QualityId } from "../render/SceneManager";
import { defaultPost } from "../render/SceneManager";
import { defaultViz, type VizSettings } from "../viz/VizSettings";

export interface CameraKey {
  t: number;
  pos: [number, number, number];
  target: [number, number, number];
  fov: number;
  roll: number;
  focus: number;
  aperture: number;
  speed: number;
  curve: "linear" | "ease" | "smooth" | "cut";
}

/** Everything needed to reproduce a session; serialized as versioned JSON. */
export interface Project {
  version: number;
  name: string;
  layout: LayoutDef;
  generator: GeneratorParams;
  physics: PhysicsSettings;
  /** Scheduled releases (timeline launchers). */
  schedule: LaunchDef[];
  environment: string;
  quality: QualityId;
  post: PostSettings;
  viz: VizSettings;
  recordHz: number;
  cameraKeys: CameraKey[];
  directorStyle: string;
  camera?: { alpha: number; beta: number; radius: number; target: [number, number, number] };
}

export function defaultProject(): Project {
  const generator = defaultGeneratorParams();
  return {
    version: PROJECT_VERSION,
    name: "Untitled experiment",
    layout: generateLayout(generator),
    generator,
    physics: defaultPhysics(),
    schedule: [],
    environment: "studio",
    quality: "high",
    post: defaultPost(),
    viz: defaultViz(),
    recordHz: 240,
    cameraKeys: [],
    directorStyle: "documentary",
  };
}

/** Upgrade any older/partial project JSON to the current version. */
export function migrateProject(raw: any): Project {
  const d = defaultProject();
  if (!raw || typeof raw !== "object") throw new Error("Invalid project file");
  if (raw.traps && raw.enclosure) {
    // a bare layout file
    return { ...d, layout: migrateLayout(raw) };
  }
  const p: Project = {
    ...d,
    ...raw,
    version: PROJECT_VERSION,
    layout: migrateLayout(raw.layout ?? d.layout),
    generator: { ...d.generator, ...(raw.generator ?? {}), mask: null },
    physics: { ...d.physics, ...(raw.physics ?? {}) },
    post: { ...d.post, ...(raw.post ?? {}) },
    viz: { ...d.viz, ...(raw.viz ?? {}) },
    schedule: Array.isArray(raw.schedule) ? raw.schedule : [],
    cameraKeys: Array.isArray(raw.cameraKeys) ? raw.cameraKeys : [],
  };
  return p;
}

export function migrateLayout(raw: any): LayoutDef {
  const enc = { ...defaultEnclosure(), ...(raw.enclosure ?? {}) };
  enc.hidden = { ...defaultEnclosure().hidden, ...(raw.enclosure?.hidden ?? {}) };
  return {
    version: LAYOUT_VERSION,
    name: raw.name ?? "Layout",
    seed: raw.seed ?? 1,
    traps: (raw.traps ?? []).map((t: any) => ({
      x: +t.x || 0,
      z: +t.z || 0,
      yaw: +t.yaw || 0,
      balls: t.balls ?? 2,
      colors: t.colors ?? [0xf4f1ea, 0xf4f1ea],
      sensitivity: t.sensitivity ?? 1,
      group: t.group ?? 0,
    })),
    enclosure: enc, // same key order as generated layouts: the simulation cache key depends on it
  };
}
