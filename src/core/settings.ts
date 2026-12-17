import type { EnclosureDef, FloorMaterialId, PhysicsSettings } from "./types";

/** Realistic default: a standard 40 mm / 2.7 g table tennis ball and a wooden mousetrap. */
export function defaultPhysics(): PhysicsSettings {
  return {
    gravity: 9.81,
    ballMass: 0.0027,
    ballRadius: 0.02,
    ballRestitution: 0.9,
    ballFriction: 0.35,
    airDrag: 0.5,
    airDensity: 1.2,
    magnus: true,
    magnusCoeff: 1,
    linearDamping: 0.01,
    angularDamping: 0.35,
    actuatorIntensity: 1,
    sensitivity: 0.35,
    triggerDelay: 0.004,
    baseTriggers: false,
    trapMass: 0.03,
    trapsAnchored: false,
    wallRestitution: 0.8,
    floorMaterial: "laminate",
    stepHz: 240,
  };
}

export const FLOOR_MATERIALS: Record<FloorMaterialId, { friction: number; restitution: number; label: string }> = {
  laminate: { friction: 0.3, restitution: 0.85, label: "Laminate table" },
  wood: { friction: 0.4, restitution: 0.72, label: "Varnished wood" },
  felt: { friction: 0.8, restitution: 0.3, label: "Felt" },
  acrylic: { friction: 0.25, restitution: 0.85, label: "Acrylic" },
  rubber: { friction: 0.95, restitution: 0.55, label: "Rubber mat" },
};

/** Wooden trap base restitution against the ball (soft pine). */
export const TRAP_WOOD = { friction: 0.45, restitution: 0.7 };
export const TRAP_METAL = { friction: 0.25, restitution: 0.75 };

/** Ranges considered physically realistic; outside of them the UI flags the setting. */
export const REALISTIC_RANGES: Partial<Record<keyof PhysicsSettings, [number, number]>> = {
  gravity: [9.7, 9.9],
  ballMass: [0.0025, 0.003],
  ballRadius: [0.019, 0.0205],
  ballRestitution: [0.82, 0.94],
  ballFriction: [0.2, 0.5],
  airDrag: [0.4, 0.6],
  airDensity: [1.1, 1.3],
  angularDamping: [0.05, 0.6],
  linearDamping: [0, 0.05],
  actuatorIntensity: [0.8, 1.2],
  sensitivity: [0.15, 0.6],
  wallRestitution: [0.6, 0.9],
  trapMass: [0.022, 0.045],
};

export function unrealisticKeys(p: PhysicsSettings): string[] {
  const out: string[] = [];
  for (const [k, range] of Object.entries(REALISTIC_RANGES)) {
    const v = p[k as keyof PhysicsSettings] as number;
    if (range && (v < range[0] - 1e-9 || v > range[1] + 1e-9)) out.push(k);
  }
  return out;
}

export const PHYSICS_PRESETS: Record<string, { label: string; patch: Partial<PhysicsSettings> }> = {
  realistic: { label: "Realistic", patch: {} },
  moon: { label: "Moon gravity", patch: { gravity: 1.62 } },
  mars: { label: "Mars gravity", patch: { gravity: 3.71 } },
  bouncy: {
    label: "Super bouncy",
    patch: {
      ballRestitution: 0.98,
      wallRestitution: 0.95,
      floorMaterial: "acrylic",
    },
  },
  dead: {
    label: "Dead balls",
    patch: { ballRestitution: 0.4, floorMaterial: "felt" },
  },
  hair: {
    label: "Hair trigger",
    patch: { sensitivity: 0.05, baseTriggers: true },
  },
  powerful: { label: "Powerful springs", patch: { actuatorIntensity: 1.8 } },
  weak: { label: "Weak springs", patch: { actuatorIntensity: 0.6 } },
  vacuum: { label: "Vacuum (no air)", patch: { airDrag: 0, magnus: false } },
  heavy: { label: "Heavy balls", patch: { ballMass: 0.01 } },
};

export const QUALITY_STEP_HZ = [120, 240, 480, 960] as const;

export function defaultEnclosure(): EnclosureDef {
  return {
    width: 1.4,
    depth: 1.4,
    height: 0.7,
    wallThickness: 0.006,
    ceiling: true,
    wallPhysics: true,
    hidden: {
      north: false,
      south: false,
      west: false,
      east: false,
      top: false,
    },
    opacity: 0.12,
    frame: true,
    autoFit: true,
  };
}
