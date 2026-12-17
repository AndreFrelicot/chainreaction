/**
 * Shared data model. Everything here is plain serializable data (no Babylon objects),
 * so it can be saved to JSON, sent through the automation API and used headless.
 * Units: meters, kilograms, seconds, radians.
 */

export const LAYOUT_VERSION = 1;
export const PROJECT_VERSION = 1;

export type FloorMaterialId = "laminate" | "wood" | "felt" | "acrylic" | "rubber";

export interface TrapDef {
  x: number;
  z: number;
  /** Rotation around the vertical axis. 0 = balls launched toward +X. */
  yaw: number;
  /** Number of balls resting on the trap (0, 1 or 2). 0 = trap disabled. */
  balls: number;
  /** Ball colors as 0xRRGGBB, one per ball slot. */
  colors: [number, number];
  /** Activation sensitivity multiplier (1 = default, 2 = needs twice the impact speed). */
  sensitivity: number;
  /** Simulation group, used for analysis and painting. */
  group: number;
}

export interface EnclosureDef {
  width: number; // X
  depth: number; // Z
  height: number; // Y
  wallThickness: number;
  ceiling: boolean;
  /** Physical collision with walls (independent from visibility). */
  wallPhysics: boolean;
  /** Visibility per wall: north(-Z), south(+Z), west(-X), east(+X), top. */
  hidden: {
    north: boolean;
    south: boolean;
    west: boolean;
    east: boolean;
    top: boolean;
  };
  opacity: number;
  frame: boolean;
  /** Fit width/depth automatically around the layout. */
  autoFit: boolean;
}

export interface LayoutDef {
  version: number;
  name: string;
  seed: number;
  traps: TrapDef[];
  enclosure: EnclosureDef;
}

export interface PhysicsSettings {
  gravity: number;
  ballMass: number;
  ballRadius: number;
  ballRestitution: number;
  ballFriction: number;
  /** Aerodynamic drag coefficient Cd (sphere ≈ 0.47–0.5). */
  airDrag: number;
  airDensity: number;
  magnus: boolean;
  /** Magnus lift coefficient multiplier. */
  magnusCoeff: number;
  linearDamping: number;
  angularDamping: number;
  /** Bar actuator strength. 1 = realistic snap. */
  actuatorIntensity: number;
  /** Minimum normal impact speed on the trigger plate (m/s). */
  sensitivity: number;
  /** Latency between trigger contact and bar release (s). */
  triggerDelay: number;
  /** A hard hit on the wooden base also releases the trap (vibration sensitivity). */
  baseTriggers: boolean;
  /** Mass of a complete trap: wooden base, spring, catch and bar (kg). */
  trapMass: number;
  /** Traps glued to the table: bases never move (no recoil, not pushed by balls). */
  trapsAnchored: boolean;
  wallRestitution: number;
  floorMaterial: FloorMaterialId;
  /** Physics steps per simulated second. */
  stepHz: number;
}

export interface LaunchDef {
  /** Simulation time of release (s). */
  t: number;
  pos: [number, number, number];
  vel: [number, number, number];
  spin: [number, number, number];
  color: number;
  launcher: number;
}

export const TrapState = {
  DISABLED: 0,
  READY: 1,
  ACTIVATED: 2,
  MOVING: 3,
  SETTLED: 4,
} as const;
export type TrapStateId = (typeof TrapState)[keyof typeof TrapState];
export const TRAP_STATE_NAMES = ["DISABLED", "READY", "ACTIVATED", "MOVING", "SETTLED"];

export const EventType = {
  LAUNCH: 0,
  BALL_BALL: 1,
  BALL_TRAP: 2,
  BALL_FLOOR: 3,
  BALL_WALL: 4,
  ACTIVATION: 5,
  TRAP_FIRE: 6,
  TRAP_SETTLED: 7,
  BALL_RELEASE: 8,
  BALL_DISTURB: 9,
} as const;
export type EventTypeId = (typeof EventType)[keyof typeof EventType];
export const EVENT_NAMES = [
  "launch",
  "ball-ball",
  "ball-trap",
  "ball-floor",
  "ball-wall",
  "activation",
  "trap-fire",
  "trap-settled",
  "ball-release",
  "ball-disturb",
];

/** Part of a trap that was hit (BALL_TRAP event, field c). */
export const TrapPart = { BASE: 0, TRIGGER: 1, BAR: 2 } as const;
