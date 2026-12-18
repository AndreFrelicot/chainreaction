import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine";
import { Matrix, Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import "@babylonjs/core/Meshes/thinInstanceMesh";
import "@babylonjs/core/Physics/joinedPhysicsEngineComponent";
import { PhysicsRaycastResult } from "@babylonjs/core/Physics/physicsRaycastResult";
import { HavokPlugin } from "@babylonjs/core/Physics/v2/Plugins/havokPlugin";
import { PhysicsMotionType } from "@babylonjs/core/Physics/v2/IPhysicsEnginePlugin";
import { PhysicsBody } from "@babylonjs/core/Physics/v2/physicsBody";
import type { PhysicsEngine as PhysicsEngineV2 } from "@babylonjs/core/Physics/v2/physicsEngine";
import { PhysicsMaterialCombineMode } from "@babylonjs/core/Physics/v2/physicsMaterial";
import {
  type PhysicsShape,
  PhysicsShapeBox,
  PhysicsShapeContainer,
  PhysicsShapeSphere,
} from "@babylonjs/core/Physics/v2/physicsShape";
import { Scene } from "@babylonjs/core/scene";
import { Rng } from "../core/rng";
import { FLOOR_MATERIALS, TRAP_METAL, TRAP_WOOD } from "../core/settings";
import { TRAP, ballSeatHeight, finalBarAngle, restingBallLocal, slotForBall } from "../core/trapSpec";
import { EventType, type LaunchDef, type LayoutDef, type PhysicsSettings, TrapPart, TrapState } from "../core/types";
import { EventLog } from "./EventLog";
import { TrapBodies } from "./TrapBodies";

/** Instance of the Havok WASM module. */
export type HavokModule = any;

/** Collision filter groups. */
export const Group = { BALL: 1, BASE: 2, TRIGGER: 4, BAR: 8, ENV: 16 } as const;

/** Ball modes. */
export const BallMode = { PARKED: 0, RESTING: 1, FREE: 2 } as const;

const LAUNCHER_SOURCE = -2;
const PARK_Y = -20;
const MIN_LOGGED_IMPACT = 0.03;
/** Minimum relative impact speed (m/s) for a free ball to "disturb" a resting one and pass its lineage. */
const DISTURB_MIN_SPEED = 0.05;
/** Physics rate used while bars launch balls. */
const FINE_STEP_HZ = 960;
/** Cell size of the grid indexing frozen (cradled & floor-settled) balls. */
const FROZEN_CELL = 0.1;
const FROZEN_INV_CELL = 1 / FROZEN_CELL;
/** Cell size of the static spatial grid indexing traps. */
const TRAP_CELL = 0.16;
const TRAP_INV_CELL = 1 / TRAP_CELL;
/** Cell size and hash table size for the per-step awake-ball spatial hash (zero allocations). */
const AWAKE_CELL = 0.12;
const AWAKE_INV_CELL = 1 / AWAKE_CELL;
const AWAKE_HASH_SIZE = 4096;
const AWAKE_HASH_MASK = AWAKE_HASH_SIZE - 1;
/** Outer radius of a cocked trap (pivot to outer cup sphere edge) in XZ. */
const COCKED_TRAP_RADIUS = Math.hypot(TRAP.cupDist + TRAP.cupRingRadius + TRAP.cupSphereRadius, TRAP.cupZ + TRAP.cupRingRadius + TRAP.cupSphereRadius);
/** Extra clearance (m) when deciding that something may touch a frozen ball during the next step. */
const WAKE_MARGIN = 0.012;
const FINE_PHASE_ANGLE = 1.0;
/** Minimum awake balls before using local 960 Hz launch substepping instead of stepping the whole world 4×. */
const LOCAL_SUBSTEP_MIN_AWAKE = 48;
/** Consecutive still steps (at 240 Hz, 60 = 0.25 s) before a free ball settled on the floor is frozen. */
const FLOOR_FREEZE_STILL = 60;
/** Spring angular acceleration at intensity 1 (rad/s²). */
export const ACTUATOR_ALPHA = 9000;
/**
 * The bail (bar + two cups) as a rigid part moving relative to the base: mass (kg), distance of its
 * centre of mass from the pivot (m) and moment of inertia about the pivot (kg·m²). 2.2 mm steel wire
 * (2 × 44 mm sides + 40 mm end ≈ 2.8 g) and two cups (≈ 0.6 g each).
 */
export const BAR_MASS = 0.004;
export const BAR_CM = 0.0306;
export const BAR_INERTIA = 4.4e-6;
/** Height of a trap's centre of mass above the bottom of the base (spring and catch sit on the wood). */
const TRAP_COM_Y = 0.0065;
/** Horizontal bounding radius of a trap base (half diagonal). */
const BASE_RADIUS = Math.hypot(TRAP.baseLength / 2, TRAP.baseWidth / 2);
/** Consecutive still steps (240 Hz) before a trap base that was moving is frozen again. */
const BASE_FREEZE_STILL = 8;
/** A base is at rest below these speeds (m/s, rad/s). */
const BASE_REST_V = 0.003;
const BASE_REST_W = 0.05;
/** Normal impulse (N·s) a ball must give a resting base to set it moving (≈ 2.7 g ball at 0.1 m/s). */
const BASE_WAKE_IMPULSE = 3e-4;
/** Rate of the base rigid-body solver (Hz) for bases in motion; slow bases use one substep per step. */
const BASE_SOLVER_HZ = 960;
/** Below these speeds (m/s, rad/s) a base is slow: sliding to rest or barely nudged. */
const BASE_SLOW_V = 0.05;
const BASE_SLOW_W = 1;

export type SimEventListener = (sim: Simulation, eventIndex: number) => void;

interface PendingContact {
  ball: number;
  kind: number; // 0 ball, 1 base (classified into base/trigger on processing), 3 bar, 4 floor, 5 wall
  other: number;
  speed: number;
  /** Pre-impact speeds of the ball and (for ball-ball contacts) of the other ball. */
  sa: number;
  so: number;
  x: number;
  y: number;
  z: number;
}

/**
 * Physical simulation of the chain reaction experiment, independent from rendering.
 * Owns its own (never rendered) Babylon scene and Havok world. Bodies are thin-instanced
 * proxies: one instanced body per object family (balls, trap bases, bars).
 *
 * Every trap activation is caused by a simulated collision between a ball and the trigger plate
 * whose normal impact speed exceeds the sensitivity threshold. A trap base (wood + trigger plate)
 * is a rigid body (integrated by TrapBodies, seen by Havok as a kinematic body): balls push it, it
 * slides and tips on the table. The bar is an ANIMATED (kinematic) body moving relative to its base
 * with a spring-like angular acceleration profile; every change of the bar's momentum, and every push
 * it gives to the balls it carries, is applied back to the base as an equal and opposite impulse
 * (Newton's third law), so a firing trap recoils and hops. Balls are launched by real contact with the moving bar and its cups.
 */
export class Simulation {
  readonly hk: HavokModule;
  readonly engine: AbstractEngine;
  scene!: Scene;
  plugin!: HavokPlugin;

  layout!: LayoutDef;
  settings!: PhysicsSettings;
  launches: LaunchDef[] = [];
  private nextLaunch = 0;

  dt = 1 / 240;
  time = 0;
  stepIndex = 0;
  /** Wall time spent in the last step (ms). */
  lastStepMs = 0;
  /** Substeps used by the last step. */
  substeps = 1;
  barFinalAngle = finalBarAngle();

  // ---- traps (structure of arrays)
  nTraps = 0;
  /** Current base pose: origin at the bottom centre of the base, and orientation (x, y, z, w). */
  trapPos = new Float32Array(0);
  trapQuat = new Float32Array(0);
  /** Base velocity estimated from the last pose change (m/s). */
  trapVel = new Float32Array(0);
  /** Horizontal summary of the pose, used by proximity tests. */
  trapX = new Float32Array(0);
  trapZ = new Float32Array(0);
  trapYaw = new Float32Array(0);
  trapState = new Uint8Array(0);
  trapAngle = new Float32Array(0);
  trapOmega = new Float32Array(0);
  trapTimer = new Float32Array(0);
  trapCause = new Int32Array(0);
  trapSource = new Int32Array(0);
  trapGen = new Int16Array(0);
  trapSens = new Float32Array(0);
  /** Per-trap spring strength (manufacturing variation, seeded). */
  trapStrength = new Float32Array(0);
  trapGroup = new Uint8Array(0);
  trapActivatedAt = new Float64Array(0);
  trapBallStart = new Int32Array(0);
  trapBallCount = new Uint8Array(0);
  activeTraps: number[] = [];
  activatedCount = 0;
  readyCount = 0;

  // ---- balls
  nBalls = 0;
  nTrapBalls = 0;
  poolStart = 0;
  private poolNext = 0;
  ballPos = new Float32Array(0);
  ballPrev = new Float32Array(0);
  ballPrev2 = new Float32Array(0);
  ballQuat = new Float32Array(0);
  ballPrevQuat = new Float32Array(0);
  ballVel = new Float32Array(0);
  private ballLastH = new Float32Array(0);
  ballMode = new Uint8Array(0);
  ballHome = new Int32Array(0);
  ballGen = new Int16Array(0);
  /** Initial resting position of trap balls (world), used to decide which balls a firing trap launches. */
  ballSeat = new Float32Array(0);
  /**
   * Balls resting in their cradles are frozen in Havok (ALWAYS_INACTIVE). Havok merges nearby sleeping
   * bodies into one simulation island, so on dense layouts one wake-up would re-activate every ball of
   * the table. Instead, a frozen ball is switched back to normal simulation just before anything can
   * reach it (see wakeNearby), so contacts are always resolved between two dynamic bodies.
   */
  private frozen = new Uint8Array(0);
  private frozenCells: (number[] | undefined)[] = [];
  private fGridX0 = 0;
  private fGridZ0 = 0;
  private fGridW = 1;
  private fGridH = 1;
  private frozenCellIdx = new Int32Array(0);
  /** Cradled balls unfrozen as a precaution; refrozen if nothing actually moved them. */
  private thawed: number[] = [];
  private thawedAt = new Float32Array(0);
  frozenCount = 0;
  /** Highest center height of a frozen ball (quick rejection of high-flying balls). */
  private ballSeatY = 0;
  ballSource = new Int32Array(0);
  ballColor = new Uint32Array(0);
  ballLauncher = new Int16Array(0);
  ballCollisions = new Uint32Array(0);
  ballStill = new Uint16Array(0);

  // ---- stats
  totalCollisions = 0;
  ballBallCollisions = 0;
  maxGeneration = 0;
  lastActivationTime = -1;
  firstActivationTime = -1;
  uncausedActivations = 0;

  readonly events = new EventLog(8192);
  readonly listeners = new Set<SimEventListener>();

  // ---- movable trap bases
  /** Bases can move (false when traps are anchored to the table). */
  private movable = true;
  /** Rigid-body state of the bases. */
  readonly bodies = new TrapBodies();
  /** Base at rest: static in Havok and not integrated (woken by contact or by its own firing). */
  private baseFrozen = new Uint8Array(0);
  private baseStill = new Uint16Array(0);
  /** Traps whose base is not frozen (may be moving). */
  private liveTraps: number[] = [];
  private liveSlot = new Int32Array(0);
  /** Bar body is currently kinematic (follows its base or swings). */
  private barKinematic = new Uint8Array(0);
  /** Flat cell index of the trap grid each trap is registered in. */
  private trapCellKey = new Int32Array(0);
  /** Ball velocities before the current Havok step (impulses the balls received from the bases). */
  private prevVel = new Float32Array(0);
  /** Ball already accounted for this step as a rider of its trap's cups. */
  private riderMark = new Uint8Array(0);
  /**
   * Causal lineage of a base's motion (generation and source trap, as for balls): set when the trap
   * fires, or when a ball with a lineage (or another moving base) sets it moving. A ball resting in
   * its cups that the moving base throws off takes this lineage.
   */
  trapMotionGen = new Int16Array(0);
  /** Base spin about the hinge when the bar was last advanced (rad/s). */
  private trapSpin = new Float32Array(0);
  trapMotionSource = new Int32Array(0);
  private moveList: number[] = [];
  private fastList: number[] = [];
  private slowList: number[] = [];
  private moveMark = new Uint8Array(0);
  private pairList: number[] = [];

  // ---- physics proxies
  private floorBody: PhysicsBody | null = null;
  private wallBodies: PhysicsBody[] = [];
  private ballPD: any[] = [];
  private basePD: any[] = [];
  private barPD: any[] = [];
  private ballOffsets = new Int32Array(0);
  private ballInWorld = new Uint8Array(0);
  private barSimple = new Uint8Array(0);
  private ballShapeId: any = null;
  private baseShapeId: any = null;
  private barShapeId: any = null;
  private settledBaseShape: PhysicsShape | null = null;
  private settledBaseShapeId: any = null;
  private settledBarShape: PhysicsShape | null = null;
  private settledBarShapeId: any = null;
  private ballSeatLocalY = 0;
  private world: any = null;
  private worldAddr = 0;
  private startedEventVal = 0;
  private bodyLookup = new Map<number, number>();
  private heapBuf: ArrayBufferLike | null = null;
  private heapF32 = new Float32Array(0);
  private heapI32 = new Int32Array(0);
  private trapCells: (number[] | undefined)[] = [];
  private tGridX0 = 0;
  private tGridZ0 = 0;
  private tGridW = 1;
  private tGridH = 1;
  private pending: PendingContact[] = [];
  private pendingCount = 0;
  private zeroVelTraps: number[] = [];

  // Compact list of currently non-parked, non-frozen balls (maintained incrementally)
  private awakeBalls: number[] = [];
  private awakeSlot = new Int32Array(0);

  // Zero-allocation stamped linked-list spatial hash for awake balls
  private awakeHead = new Int32Array(AWAKE_HASH_SIZE);
  private awakeHeadStamp = new Int32Array(AWAKE_HASH_SIZE);
  private awakeNext = new Int32Array(0);
  private awakeGridStamp = 0;

  // Secondary tiny Havok world for local 960 Hz launch substepping
  private launchWorld: any = null;
  private launchWorldAddr = 0;
  private lwEnvBodies: any[] = [];
  private lwBallPool: any[] = [];
  private lwBasePool: any[] = [];
  private lwBarPool: any[] = [];
  private lwBaseSimple = new Uint8Array(0);
  private lwBarSimple = new Uint8Array(0);
  private lwLookup = new Map<number, number>();
  private localBallMark = new Uint8Array(0);
  private localTrapMark = new Uint8Array(0);
  private fineTraps: number[] = [];
  private localTraps: number[] = [];
  private localBalls: number[] = [];
  private lwBallOffsets: number[] = [];
  private lwBarMap = new Map<number, any>();
  /** Local traps whose base moves during the current local substeps, and their launch-world bodies. */
  private lwLiveTraps: number[] = [];
  private lwLiveBases: any[] = [];

  // temporaries (avoid per-step allocations)
  private readonly tmpV = new Vector3();
  private readonly tmpQ = new Quaternion();
  private readonly tmpM = new Matrix();
  private readonly tmpArr3A: [number, number, number] = [0, 0, 0];
  private readonly tmpArr3B: [number, number, number] = [0, 0, 0];
  private readonly tmpArr3C: [number, number, number] = [0, 0, 0];
  private readonly tmpLocal = [0, 0, 0];
  private readonly tmpQ4: [number, number, number, number] = [0, 0, 0, 1];
  private readonly tmpQT: [[number, number, number], [number, number, number, number]];
  private readonly zero3: [number, number, number] = [0, 0, 0];
  private readonly identQ4: [number, number, number, number] = [0, 0, 0, 1];
  private readonly tmpZeroQT: [[number, number, number], [number, number, number, number]];

  constructor(hk: HavokModule, engine: AbstractEngine) {
    this.hk = hk;
    this.engine = engine;
    this.tmpQT = [this.tmpArr3A, this.tmpQ4];
    this.tmpZeroQT = [this.zero3, this.identQ4];
  }

  // ------------------------------------------------------------------ build

  build(layout: LayoutDef, settings: PhysicsSettings, launches: LaunchDef[] = []): void {
    this.disposeWorld();
    this.layout = layout;
    this.settings = { ...settings };
    this.launches = [...launches].sort((a, b) => a.t - b.t);
    this.nextLaunch = 0;
    this.dt = 1 / settings.stepHz;
    this.substeps = 1;
    this.time = 0;
    this.stepIndex = 0;
    this.events.clear();
    this.totalCollisions = 0;
    this.ballBallCollisions = 0;
    this.maxGeneration = 0;
    this.lastActivationTime = -1;
    this.firstActivationTime = -1;
    this.uncausedActivations = 0;
    this.activeTraps = [];
    this.zeroVelTraps = [];

    this.scene = new Scene(this.engine, { virtual: true } as never);
    this.scene.skipFrustumClipping = true;
    this.plugin = new HavokPlugin(true, this.hk);
    this.scene.enablePhysics(new Vector3(0, -settings.gravity, 0), this.plugin);
    this.plugin.setVelocityLimits(80, 3000);
    this.world = (this.plugin as any).world;
    this.worldAddr = Number(this.world);
    this.startedEventVal = this.hk.EventType.COLLISION_STARTED.value;
    this.bodyLookup.clear();
    this.heapBuf = null;

    this.ballSeat = new Float32Array(0);
    this.buildEnvironment();
    this.buildTraps();
    this.buildBalls();
    this.freezeRestingBalls();
  }

  private refreshHeap(): void {
    const buf = this.hk.HEAPU8.buffer;
    if (this.heapBuf !== buf) {
      this.heapBuf = buf;
      this.heapF32 = new Float32Array(buf);
      this.heapI32 = new Int32Array(buf);
    }
  }

  private addAwake(b: number): void {
    if (this.awakeSlot[b]! >= 0) return;
    this.awakeSlot[b] = this.awakeBalls.length;
    this.awakeBalls.push(b);
  }

  private removeAwake(b: number): void {
    const slot = this.awakeSlot[b]!;
    if (slot < 0) return;
    const last = this.awakeBalls.pop()!;
    if (last !== b) {
      this.awakeBalls[slot] = last;
      this.awakeSlot[last] = slot;
    }
    this.awakeSlot[b] = -1;
  }

  private material(friction: number, restitution: number) {
    return {
      friction,
      restitution,
      frictionCombine: PhysicsMaterialCombineMode.GEOMETRIC_MEAN,
      restitutionCombine: PhysicsMaterialCombineMode.GEOMETRIC_MEAN,
    };
  }

  private filter(shape: PhysicsShape, membership: number, collide: number): void {
    shape.filterMembershipMask = membership;
    shape.filterCollideMask = collide;
  }

  private staticBox(name: string, center: Vector3, size: Vector3, friction: number, restitution: number): PhysicsBody {
    const node = new TransformNode(name, this.scene);
    const body = new PhysicsBody(node, PhysicsMotionType.STATIC, false, this.scene);
    const shape = new PhysicsShapeBox(center, Quaternion.Identity(), size, this.scene);
    shape.material = this.material(friction, restitution);
    this.filter(shape, Group.ENV, Group.BALL);
    body.shape = shape;
    body.disablePreStep = true;
    body.disableSync = true;
    return body;
  }

  private buildEnvironment(): void {
    const enc = this.layout.enclosure;
    const fm = FLOOR_MATERIALS[this.settings.floorMaterial];
    const big = Math.max(enc.width, enc.depth) + 3;
    this.floorBody = this.staticBox("floor", new Vector3(0, -0.05, 0), new Vector3(big, 0.1, big), fm.friction, fm.restitution);
    this.bodyLookup.set(Number((this.floorBody as any)._pluginData.hpBodyId[0]) | 0, 4 << 20);
    this.wallBodies = [];
    if (enc.wallPhysics) {
      const t = Math.max(0.02, enc.wallThickness * 4); // thicker physics walls against tunneling
      const hw = enc.width / 2;
      const hd = enc.depth / 2;
      const h = enc.height;
      const r = this.settings.wallRestitution;
      const f = 0.3;
      this.wallBodies.push(
        this.staticBox("north", new Vector3(0, h / 2, -hd - t / 2), new Vector3(enc.width + 2 * t, h, t), f, r),
      );
      this.wallBodies.push(
        this.staticBox("south", new Vector3(0, h / 2, hd + t / 2), new Vector3(enc.width + 2 * t, h, t), f, r),
      );
      this.wallBodies.push(this.staticBox("west", new Vector3(-hw - t / 2, h / 2, 0), new Vector3(t, h, enc.depth), f, r));
      this.wallBodies.push(this.staticBox("east", new Vector3(hw + t / 2, h / 2, 0), new Vector3(t, h, enc.depth), f, r));
      if (enc.ceiling) {
        this.wallBodies.push(
          this.staticBox("top", new Vector3(0, h + t / 2, 0), new Vector3(enc.width + 2 * t, t, enc.depth + 2 * t), f, r),
        );
      }
      for (let wi = 0; wi < this.wallBodies.length; wi++) {
        this.bodyLookup.set(Number((this.wallBodies[wi] as any)._pluginData.hpBodyId[0]) | 0, (5 << 20) | wi);
      }
    }
    // the same surfaces for the trap bases' own solver
    const planes = [{ nx: 0, ny: 1, nz: 0, d: 0, friction: fm.friction }];
    if (enc.wallPhysics) {
      const hw = enc.width / 2;
      const hd = enc.depth / 2;
      planes.push(
        { nx: 1, ny: 0, nz: 0, d: -hw, friction: 0.3 },
        { nx: -1, ny: 0, nz: 0, d: -hw, friction: 0.3 },
        { nx: 0, ny: 0, nz: 1, d: -hd, friction: 0.3 },
        { nx: 0, ny: 0, nz: -1, d: -hd, friction: 0.3 },
      );
      if (enc.ceiling) planes.push({ nx: 0, ny: -1, nz: 0, d: -enc.height, friction: 0.3 });
    }
    this.bodies.planes = planes;
    this.bodies.gravity = this.settings.gravity;
  }

  /** Local trap-frame point to world, using the current base pose. */
  trapLocalToWorld(i: number, lx: number, ly: number, lz: number, out: Float32Array | number[], o = 0): void {
    const q = this.trapQuat;
    const i4 = i * 4;
    rotate(q[i4]!, q[i4 + 1]!, q[i4 + 2]!, q[i4 + 3]!, lx, ly, lz, out, o);
    out[o] = out[o]! + this.trapPos[i * 3]!;
    out[o + 1] = out[o + 1]! + this.trapPos[i * 3 + 1]!;
    out[o + 2] = out[o + 2]! + this.trapPos[i * 3 + 2]!;
  }

  /** World point to the trap's local frame. */
  private worldToTrapLocal(i: number, x: number, y: number, z: number, out: number[] | Float32Array): void {
    const q = this.trapQuat;
    const i4 = i * 4;
    rotate(-q[i4]!, -q[i4 + 1]!, -q[i4 + 2]!, q[i4 + 3]!, x - this.trapPos[i * 3]!, y - this.trapPos[i * 3 + 1]!, z - this.trapPos[i * 3 + 2]!, out, 0);
  }

  /**
   * Bar pose (pivot position and orientation) for a base pose and a bar angle θ.
   * Orientation = base ⊗ rotation about the local Z axis by −θ (θ = 0: bar cocked along −X).
   */
  private barPose(
    px: number,
    py: number,
    pz: number,
    qx: number,
    qy: number,
    qz: number,
    qw: number,
    theta: number,
    outPos: [number, number, number],
    outQ: [number, number, number, number],
  ): void {
    rotate(qx, qy, qz, qw, TRAP.pivotX, TRAP.pivotY, 0, outPos, 0);
    outPos[0] += px;
    outPos[1] += py;
    outPos[2] += pz;
    const hz = -Math.sin(theta / 2);
    const hw = Math.cos(theta / 2);
    // Hamilton product q ⊗ (0, 0, hz, hw)
    outQ[0] = qx * hw + qy * hz;
    outQ[1] = qy * hw - qx * hz;
    outQ[2] = qz * hw + qw * hz;
    outQ[3] = qw * hw - qz * hz;
  }

  /** Bar pose of trap i at angle θ from its current base pose. */
  private barQTransform(i: number, theta: number, outPos: [number, number, number], outQ: [number, number, number, number]): void {
    const p = this.trapPos;
    const q = this.trapQuat;
    const i3 = i * 3;
    const i4 = i * 4;
    this.barPose(p[i3]!, p[i3 + 1]!, p[i3 + 2]!, q[i4]!, q[i4 + 1]!, q[i4 + 2]!, q[i4 + 3]!, theta, outPos, outQ);
  }

  /** Store a new base pose for trap i and refresh everything derived from it. */
  private setTrapPose(i: number, x: number, y: number, z: number, qx: number, qy: number, qz: number, qw: number): void {
    const i3 = i * 3;
    const i4 = i * 4;
    this.trapPos[i3] = x;
    this.trapPos[i3 + 1] = y;
    this.trapPos[i3 + 2] = z;
    this.trapQuat[i4] = qx;
    this.trapQuat[i4 + 1] = qy;
    this.trapQuat[i4 + 2] = qz;
    this.trapQuat[i4 + 3] = qw;
    this.trapX[i] = x;
    this.trapZ[i] = z;
    // local +X axis in world: yaw of its horizontal projection
    const ax = 1 - 2 * (qy * qy + qz * qz);
    const az = 2 * (qx * qz - qy * qw);
    this.trapYaw[i] = Math.atan2(-az, ax);
    // seats of the trap's balls follow the base (no longer needed once settled)
    const count = this.trapBallCount[i]!;
    if (count && this.ballSeat.length && this.trapState[i] !== TrapState.SETTLED) {
      const lx = TRAP.pivotX - TRAP.cupDist;
      const ly = this.ballSeatLocalY;
      const start = this.trapBallStart[i]!;
      for (let k = 0; k < count; k++) {
        const b = start + k;
        const lz = slotForBall(count, k) === 0 ? -TRAP.cupZ : TRAP.cupZ;
        this.trapLocalToWorld(i, lx, ly, lz, this.ballSeat, b * 3);
      }
    }
    let tcx = Math.floor(x * TRAP_INV_CELL) - this.tGridX0;
    if (tcx < 0) tcx = 0;
    else if (tcx >= this.tGridW) tcx = this.tGridW - 1;
    let tcz = Math.floor(z * TRAP_INV_CELL) - this.tGridZ0;
    if (tcz < 0) tcz = 0;
    else if (tcz >= this.tGridH) tcz = this.tGridH - 1;
    const key = tcz * this.tGridW + tcx;
    const oldKey = this.trapCellKey[i]!;
    if (key !== oldKey) {
      if (oldKey >= 0) {
        const old = this.trapCells[oldKey];
        if (old) {
          const k = old.indexOf(i);
          if (k >= 0) {
            const last = old.pop()!;
            if (k < old.length) old[k] = last;
          }
        }
      }
      let list = this.trapCells[key];
      if (!list) this.trapCells[key] = list = [];
      list.push(i);
      this.trapCellKey[i] = key;
    }
  }

  private buildTraps(): void {
    const traps = this.layout.traps;
    const n = traps.length;
    const s = this.settings;
    this.nTraps = n;
    this.movable = !s.trapsAnchored;
    this.trapPos = new Float32Array(n * 3);
    this.trapQuat = new Float32Array(n * 4);
    this.trapVel = new Float32Array(n * 3);
    this.trapX = new Float32Array(n);
    this.trapZ = new Float32Array(n);
    this.trapYaw = new Float32Array(n);
    this.ballSeatLocalY = TRAP.pivotY + TRAP.cupHeight + ballSeatHeight(s.ballRadius);
    this.trapState = new Uint8Array(n);
    this.trapAngle = new Float32Array(n);
    this.trapOmega = new Float32Array(n);
    this.trapTimer = new Float32Array(n);
    this.trapCause = new Int32Array(n).fill(-1);
    this.trapSource = new Int32Array(n).fill(-1);
    this.trapGen = new Int16Array(n).fill(-1);
    this.trapSens = new Float32Array(n);
    this.trapStrength = new Float32Array(n);
    const srng = new Rng(this.layout.seed * 7919 + 17);
    this.trapGroup = new Uint8Array(n);
    this.trapActivatedAt = new Float64Array(n).fill(-1);
    this.trapBallStart = new Int32Array(n);
    this.trapBallCount = new Uint8Array(n);
    this.barSimple = new Uint8Array(n);
    this.localTrapMark = new Uint8Array(n);
    this.baseFrozen = new Uint8Array(n);
    this.baseStill = new Uint16Array(n);
    this.liveTraps = [];
    this.liveSlot = new Int32Array(n).fill(-1);
    this.barKinematic = new Uint8Array(n);
    this.trapMotionGen = new Int16Array(n).fill(-1);
    this.trapSpin = new Float32Array(n);
    this.moveMark = new Uint8Array(n);
    this.trapMotionSource = new Int32Array(n).fill(-1);
    this.trapCellKey = new Int32Array(n).fill(-1);
    const enc = this.layout.enclosure;
    let minX = -enc.width / 2 - 1.6;
    let maxX = enc.width / 2 + 1.6;
    let minZ = -enc.depth / 2 - 1.6;
    let maxZ = enc.depth / 2 + 1.6;
    for (let i = 0; i < n; i++) {
      const t = traps[i]!;
      if (t.x < minX) minX = t.x;
      if (t.x > maxX) maxX = t.x;
      if (t.z < minZ) minZ = t.z;
      if (t.z > maxZ) maxZ = t.z;
    }
    this.tGridX0 = Math.floor(minX * TRAP_INV_CELL) - 1;
    this.tGridZ0 = Math.floor(minZ * TRAP_INV_CELL) - 1;
    this.tGridW = Math.max(1, Math.floor(maxX * TRAP_INV_CELL) - this.tGridX0 + 2);
    this.tGridH = Math.max(1, Math.floor(maxZ * TRAP_INV_CELL) - this.tGridZ0 + 2);
    this.trapCells = new Array(this.tGridW * this.tGridH);
    this.activatedCount = 0;
    this.readyCount = 0;
    for (let i = 0; i < n; i++) {
      const t = traps[i]!;
      this.trapSens[i] = t.sensitivity;
      this.trapStrength[i] = Math.max(0.85, Math.min(1.15, srng.normal(1, 0.04)));
      this.trapGroup[i] = t.group;
      this.trapBallCount[i] = Math.max(0, Math.min(2, t.balls | 0));
      const ready = this.trapBallCount[i]! > 0;
      this.trapState[i] = ready ? TrapState.READY : TrapState.DISABLED;
      if (ready) this.readyCount++;
      this.setTrapPose(i, t.x, 0, t.z, 0, Math.sin(t.yaw / 2), 0, Math.cos(t.yaw / 2));
    }
    this.basePD = [];
    this.barPD = [];
    if (n === 0) return;

    const baseMats = new Float32Array(n * 16);
    const barMats = new Float32Array(n * 16);
    const m = this.tmpM;
    for (let i = 0; i < n; i++) {
      Matrix.RotationYToRef(this.trapYaw[i]!, m);
      m.setTranslationFromFloats(this.trapX[i]!, 0, this.trapZ[i]!);
      m.copyToArray(baseMats, i * 16);
      this.barQTransform(i, 0, this.tmpArr3A, this.tmpQ4);
      this.tmpQ.set(this.tmpQ4[0], this.tmpQ4[1], this.tmpQ4[2], this.tmpQ4[3]);
      this.tmpV.set(this.tmpArr3A[0], this.tmpArr3A[1], this.tmpArr3A[2]);
      Matrix.ComposeToRef(Vector3.OneReadOnly, this.tmpQ, this.tmpV, m);
      m.copyToArray(barMats, i * 16);
    }

    // Trap bases: the wooden block and the trigger plate on top of it form one rigid body.
    // Contacts on the plate are told apart from contacts on the wood by their position.
    // Havok sees it as static (at rest) or kinematic (moving): its motion comes from TrapBodies.
    const baseMesh = new Mesh("baseProxy", this.scene);
    baseMesh.thinInstanceSetBuffer("matrix", baseMats, 16, true);
    const baseBody = new PhysicsBody(baseMesh, PhysicsMotionType.ANIMATED, false, this.scene);
    const baseShape = new PhysicsShapeContainer(this.scene);
    const woodShape = new PhysicsShapeBox(
      new Vector3(0, TRAP.baseHeight / 2, 0),
      Quaternion.Identity(),
      new Vector3(TRAP.baseLength, TRAP.baseHeight, TRAP.baseWidth),
      this.scene,
    );
    woodShape.material = this.material(TRAP_WOOD.friction, TRAP_WOOD.restitution);
    this.filter(woodShape, Group.BASE, Group.BALL);
    baseShape.addChild(woodShape);
    const tl = TRAP.triggerX1 - TRAP.triggerX0;
    const trigShape = new PhysicsShapeBox(
      new Vector3((TRAP.triggerX0 + TRAP.triggerX1) / 2, TRAP.baseHeight + TRAP.triggerThickness / 2, 0),
      Quaternion.Identity(),
      new Vector3(tl, TRAP.triggerThickness, TRAP.triggerHalfZ * 2),
      this.scene,
    );
    trigShape.material = this.material(TRAP_METAL.friction, TRAP_METAL.restitution);
    this.filter(trigShape, Group.TRIGGER, Group.BALL);
    baseShape.addChild(trigShape);
    baseBody.shape = baseShape;
    baseBody.disablePreStep = true;
    baseBody.disableSync = true;
    // Rigid trap (bar cocked): box inertia about the centre of mass, wood block plus the hardware on it.
    const M = s.trapMass;
    const L = TRAP.baseLength;
    const H = TRAP.baseHeight + 0.003;
    const W = TRAP.baseWidth;
    this.bodies.reset(n, M, [(M * (H * H + W * W)) / 12, (M * (L * L + W * W)) / 12, (M * (L * L + H * H)) / 12], TRAP_COM_Y);
    this.bodies.barAngle = this.trapAngle;

    // Moving bars (kinematic). Shape: two side wires, end wire and two 3-sphere cradles.
    const barMesh = new Mesh("barProxy", this.scene);
    barMesh.thinInstanceSetBuffer("matrix", barMats, 16, true);
    const barBody = new PhysicsBody(barMesh, PhysicsMotionType.ANIMATED, false, this.scene);
    const container = new PhysicsShapeContainer(this.scene);
    const w = TRAP.wireRadius * 2;
    const metal = this.material(TRAP_METAL.friction, TRAP_METAL.restitution);
    const addChild = (shape: PhysicsShape) => {
      shape.material = metal;
      this.filter(shape, Group.BAR, Group.BALL);
      container.addChild(shape);
    };
    for (const zs of [-1, 1]) {
      addChild(
        new PhysicsShapeBox(
          new Vector3(-TRAP.barLength / 2, 0, (zs * TRAP.barWidth) / 2),
          Quaternion.Identity(),
          new Vector3(TRAP.barLength, w, w),
          this.scene,
        ),
      );
      for (let k = 0; k < 3; k++) {
        // One sphere on the outer side of the bar axis, two inner ones: symmetric about the bar.
        const a = Math.PI + (k * 2 * Math.PI) / 3;
        addChild(
          new PhysicsShapeSphere(
            new Vector3(
              -TRAP.cupDist + Math.cos(a) * TRAP.cupRingRadius,
              TRAP.cupHeight,
              zs * TRAP.cupZ + Math.sin(a) * TRAP.cupRingRadius,
            ),
            TRAP.cupSphereRadius,
            this.scene,
          ),
        );
      }
    }
    addChild(
      new PhysicsShapeBox(
        new Vector3(-TRAP.barLength, 0, 0),
        Quaternion.Identity(),
        new Vector3(w, w, TRAP.barWidth + w),
        this.scene,
      ),
    );
    container.material = metal;
    barBody.shape = container;
    barBody.disablePreStep = true;
    barBody.disableSync = true;
    // Lightweight single-box shape swapped onto SETTLED bars (9-child compound → 1 box).
    const simpleBar = new PhysicsShapeBox(
      new Vector3(-TRAP.barLength / 2, TRAP.cupHeight * 0.5, 0),
      Quaternion.Identity(),
      new Vector3(TRAP.barLength, TRAP.cupHeight + TRAP.cupSphereRadius, TRAP.barWidth + 0.016),
      this.scene,
    );
    simpleBar.material = metal;
    this.filter(simpleBar, Group.BAR, Group.BALL);
    // Lightweight single-box wood shape swapped onto SETTLED bases (2-child container → 1 box;
    // inactive trigger plate is no longer needed and is covered by the flipped bar).
    const simpleBase = new PhysicsShapeBox(
      new Vector3(0, TRAP.baseHeight / 2, 0),
      Quaternion.Identity(),
      new Vector3(TRAP.baseLength, TRAP.baseHeight, TRAP.baseWidth),
      this.scene,
    );
    simpleBase.material = this.material(TRAP_WOOD.friction, TRAP_WOOD.restitution);
    this.filter(simpleBase, Group.BASE, Group.BALL);
    this.settledBaseShape = simpleBase;
    this.settledBaseShapeId = (simpleBase as any)._pluginData;
    this.settledBarShape = simpleBar;
    this.settledBarShapeId = (simpleBar as any)._pluginData;
    this.baseShapeId = (baseShape as any)._pluginData;
    this.barShapeId = (container as any)._pluginData;

    this.basePD = (baseBody as any)._pluginDataInstances;
    this.barPD = (barBody as any)._pluginDataInstances;
    const hk = this.hk;
    // Idle bars and resting bases are static (cheaper for the solver); kinematic only while moving.
    const staticType = hk.MotionType.STATIC;
    for (let i = 0; i < n; i++) {
      const baseId = this.basePD[i].hpBodyId;
      hk.HP_Body_SetMotionType(baseId, staticType);
      hk.HP_Body_SetMotionType(this.barPD[i].hpBodyId, staticType);
      this.bodyLookup.set(Number(baseId[0]) | 0, (1 << 20) | i);
      this.bodyLookup.set(Number(this.barPD[i].hpBodyId[0]) | 0, (3 << 20) | i);
      this.baseFrozen[i] = 1;
    }
  }

  private buildBalls(): void {
    const s = this.settings;
    let nTrapBalls = 0;
    for (let i = 0; i < this.nTraps; i++) {
      this.trapBallStart[i] = nTrapBalls;
      nTrapBalls += this.trapBallCount[i]!;
    }
    const pool = Math.max(48, Math.min(4096, this.launches.length + 48));
    const n = nTrapBalls + pool;
    this.nBalls = n;
    this.nTrapBalls = nTrapBalls;
    this.poolStart = nTrapBalls;
    this.poolNext = 0;
    this.ballPos = new Float32Array(n * 3);
    this.ballQuat = new Float32Array(n * 4);
    this.ballMode = new Uint8Array(n);
    this.ballHome = new Int32Array(n).fill(-1);
    this.ballGen = new Int16Array(n).fill(-1);
    this.ballSource = new Int32Array(n).fill(-1);
    this.ballColor = new Uint32Array(n);
    this.ballLauncher = new Int16Array(n).fill(-1);
    this.ballCollisions = new Uint32Array(n);
    this.ballStill = new Uint16Array(n);
    this.ballVel = new Float32Array(n * 3);
    this.ballLastH = new Float32Array(n).fill(this.dt);
    this.ballSeat = new Float32Array(n * 3);
    this.prevVel = new Float32Array(n * 3);
    this.riderMark = new Uint8Array(n);

    const rng = new Rng(this.layout.seed ^ 0x5bd1e995);
    const tmp = [0, 0, 0];
    for (let i = 0; i < this.nTraps; i++) {
      const def = this.layout.traps[i]!;
      for (let k = 0; k < this.trapBallCount[i]!; k++) {
        const b = this.trapBallStart[i]! + k;
        const local = restingBallLocal(slotForBall(this.trapBallCount[i]!, k), s.ballRadius);
        this.trapLocalToWorld(i, local[0], local[1], local[2], tmp);
        this.ballPos.set(tmp, b * 3);
        this.ballSeat.set(tmp, b * 3);
        randomQuat(rng, this.ballQuat, b * 4);
        this.ballMode[b] = BallMode.RESTING;
        this.ballHome[b] = i;
        this.ballColor[b] = def.colors[k] ?? 0xf4f1ea;
      }
    }
    for (let p = 0; p < pool; p++) {
      const b = nTrapBalls + p;
      this.parkPosition(p, tmp);
      this.ballPos.set(tmp, b * 3);
      this.ballQuat[b * 4 + 3] = 1;
      this.ballMode[b] = BallMode.PARKED;
      this.ballColor[b] = 0xff7a1a;
    }
    this.ballPrev = this.ballPos.slice();
    this.ballPrev2 = this.ballPos.slice();
    this.ballPrevQuat = this.ballQuat.slice();

    const mats = new Float32Array(n * 16);
    const q = this.tmpQ;
    const m = this.tmpM;
    for (let b = 0; b < n; b++) {
      q.set(this.ballQuat[b * 4]!, this.ballQuat[b * 4 + 1]!, this.ballQuat[b * 4 + 2]!, this.ballQuat[b * 4 + 3]!);
      this.tmpV.set(this.ballPos[b * 3]!, this.ballPos[b * 3 + 1]!, this.ballPos[b * 3 + 2]!);
      Matrix.ComposeToRef(Vector3.OneReadOnly, q, this.tmpV, m);
      m.copyToArray(mats, b * 16);
    }
    const mesh = new Mesh("ballProxy", this.scene);
    mesh.thinInstanceSetBuffer("matrix", mats, 16, false);
    const body = new PhysicsBody(mesh, PhysicsMotionType.DYNAMIC, false, this.scene);
    body.startAsleep = true;
    const shape = new PhysicsShapeSphere(Vector3.Zero(), s.ballRadius, this.scene);
    shape.material = this.material(s.ballFriction, s.ballRestitution);
    this.filter(shape, Group.BALL, Group.BALL | Group.BASE | Group.TRIGGER | Group.BAR | Group.ENV);
    body.shape = shape;
    // Thin hollow sphere: I = 2/3 m r²
    const I = (2 / 3) * s.ballMass * s.ballRadius * s.ballRadius;
    for (let b = 0; b < n; b++) {
      body.setMassProperties(
        {
          mass: s.ballMass,
          inertia: new Vector3(I, I, I),
          centerOfMass: Vector3.Zero(),
        },
        b,
      );
    }
    body.setLinearDamping(s.linearDamping);
    body.setAngularDamping(s.angularDamping);
    body.disablePreStep = true;
    body.disableSync = true;
    this.ballPD = (body as any)._pluginDataInstances;
    this.ballShapeId = (shape as any)._pluginData;
    this.ballOffsets = new Int32Array(n);
    this.ballInWorld = new Uint8Array(n);
    this.awakeSlot = new Int32Array(n).fill(-1);
    this.awakeBalls = [];
    this.awakeNext = new Int32Array(n);
    this.localBallMark = new Uint8Array(n);
    const startedMask = this.hk.EventType.COLLISION_STARTED.value;
    for (let b = 0; b < n; b++) {
      const id = this.ballPD[b].hpBodyId;
      this.hk.HP_Body_SetEventMask(id, startedMask);
      this.bodyLookup.set(Number(id[0]) | 0, b);
      if (b >= nTrapBalls) {
        this.hk.HP_Body_SetGravityFactor(id, 0);
        // Remove parked pool balls from the Havok world until spawned.
        this.hk.HP_World_RemoveBody(this.world, id);
        this.ballInWorld[b] = 0;
      } else {
        this.ballInWorld[b] = 1;
        this.ballOffsets[b] = this.ballPD[b].worldTransformOffset;
        this.addAwake(b);
      }
    }
  }

  private parkPosition(p: number, out: number[] | Float32Array): void {
    out[0] = (p % 64) * 0.1;
    out[1] = PARK_Y - Math.floor(p / 64) * 0.1;
    out[2] = 50;
  }

  // ------------------------------------------------------------------ launches

  /** Schedule a ball release. Launches scheduled in the past are released at the next step. */
  scheduleLaunch(l: LaunchDef): void {
    const t = Math.max(l.t, this.time);
    const def = { ...l, t };
    let i = this.launches.length;
    while (i > this.nextLaunch && this.launches[i - 1]!.t > t) i--;
    this.launches.splice(i, 0, def);
  }

  private spawn(l: LaunchDef): number {
    const pool = this.nBalls - this.poolStart;
    if (pool <= 0) return -1;
    const b = this.poolStart + (this.poolNext++ % pool);
    const id = this.ballPD[b].hpBodyId;
    const hk = this.hk;
    if (this.frozen[b]) {
      this.frozen[b] = 0;
      this.frozenCount--;
    }
    const q = this.ballQuat;
    q[b * 4] = 0;
    q[b * 4 + 1] = 0;
    q[b * 4 + 2] = 0;
    q[b * 4 + 3] = 1;
    hk.HP_Body_SetQTransform(id, [l.pos, this.identQ4]);
    hk.HP_Body_SetLinearVelocity(id, l.vel);
    hk.HP_Body_SetAngularVelocity(id, l.spin);
    hk.HP_Body_SetGravityFactor(id, 1);
    if (!this.ballInWorld[b]) {
      hk.HP_World_AddBody(this.world, id, false);
      this.ballInWorld[b] = 1;
      this.ballOffsets[b] = hk.HP_Body_GetWorldTransformOffset(id)[1];
      this.ballPD[b].worldTransformOffset = this.ballOffsets[b];
    }
    if (hk.HP_Body_SetActivationControl) hk.HP_Body_SetActivationControl(id, hk.ActivationControl.SIMULATION_CONTROLLED);
    if (hk.HP_Body_SetActivationState) hk.HP_Body_SetActivationState(id, hk.ActivationState.ACTIVE);
    // Seed position history so the velocity estimate equals the launch velocity.
    this.ballLastH[b] = this.dt;
    for (let k = 0; k < 3; k++) {
      this.ballPos[b * 3 + k] = l.pos[k]!;
      this.ballPrev[b * 3 + k] = l.pos[k]! - l.vel[k]! * this.dt;
      this.ballPrev2[b * 3 + k] = l.pos[k]! - 2 * l.vel[k]! * this.dt;
      this.ballVel[b * 3 + k] = l.vel[k]!;
    }
    this.ballMode[b] = BallMode.FREE;
    this.ballGen[b] = 0;
    this.ballSource[b] = LAUNCHER_SOURCE;
    this.ballLauncher[b] = l.launcher;
    this.ballColor[b] = l.color;
    this.ballCollisions[b] = 0;
    this.ballStill[b] = 0;
    this.addAwake(b);
    this.emit(EventType.LAUNCH, b, l.launcher, l.color, l.pos[0], l.pos[1], l.pos[2], Math.hypot(l.vel[0], l.vel[1], l.vel[2]), 0);
    return b;
  }

  private park(b: number): void {
    const id = this.ballPD[b].hpBodyId;
    const p = this.tmpArr3A;
    this.parkPosition(Math.max(0, b - this.poolStart), p);
    this.tmpQ4[0] = 0;
    this.tmpQ4[1] = 0;
    this.tmpQ4[2] = 0;
    this.tmpQ4[3] = 1;
    this.hk.HP_Body_SetQTransform(id, this.tmpQT);
    this.hk.HP_Body_SetLinearVelocity(id, this.zero3);
    this.hk.HP_Body_SetAngularVelocity(id, this.zero3);
    this.hk.HP_Body_SetGravityFactor(id, 0);
    if (this.ballInWorld[b]) {
      this.hk.HP_World_RemoveBody(this.world, id);
      this.ballInWorld[b] = 0;
    }
    if (this.frozen[b]) {
      this.frozen[b] = 0;
      this.frozenCount--;
    }
    this.removeAwake(b);
    this.ballMode[b] = BallMode.PARKED;
  }

  // ------------------------------------------------------------------ stepping

  step(): void {
    const t0 = performance.now();
    const dt = this.dt;

    while (this.nextLaunch < this.launches.length && this.launches[this.nextLaunch]!.t <= this.time + 1e-9) {
      this.spawn(this.launches[this.nextLaunch++]!);
    }

    // Stop bars that reached their stop in the previous step and simplify settled trap colliders.
    if (this.zeroVelTraps.length) this.flushZeroVelTraps();

    // Advance ACTIVATED catch-release timers at 240 Hz before deciding fine substepping:
    // while waiting out triggerDelay the bar does not move, so no 960 Hz substeps are needed yet.
    this.advanceActivatedTimers(dt);

    if (this.frozenCount) this.wakeNearby(dt);

    // Smooth aerodynamic forces (drag + Magnus) applied once per 240 Hz step.
    this.applyAerodynamics(dt);

    // Collect traps whose bar is currently in the fast launch phase.
    this.fineTraps.length = 0;
    for (let r = 0; r < this.activeTraps.length; r++) {
      const i = this.activeTraps[r]!;
      if (this.trapState[i] === TrapState.MOVING && this.trapAngle[i]! < FINE_PHASE_ANGLE) {
        this.fineTraps.push(i);
      }
    }

    const fineSub = Math.max(1, Math.round(FINE_STEP_HZ / this.settings.stepHz));
    if (!this.fineTraps.length || fineSub <= 1) {
      // Standard 240 Hz step (no launching bars).
      this.driveTraps(dt, null);
      this.stepMainWorld(dt, null, null);
      this.time += dt;
      this.substeps = 1;
    } else if (this.awakeBalls.length <= LOCAL_SUBSTEP_MIN_AWAKE) {
      // Small / early scene: stepping the full world at 960 Hz is already fast.
      this.stepFullWorldFine(dt, fineSub);
    } else if (!this.stepWithLocalSubsteps(dt, fineSub)) {
      // Fallback when >45% of awake balls are coupled to launching traps.
      this.stepFullWorldFine(dt, fineSub);
    }

    this.stepIndex++;
    if (this.liveTraps.length) this.freezeRestingBases();
    if (this.stepIndex % 8 === 0) {
      if (this.thawed.length) this.refreeze();
      this.freezeSettledFloorBalls();
    }
    this.lastStepMs = performance.now() - t0;
  }

  /** Whole world at 960 Hz (small scenes, or launches coupled to too many balls). */
  private stepFullWorldFine(dt: number, sub: number): void {
    const h = dt / sub;
    for (let k = 0; k < sub; k++) {
      if (this.zeroVelTraps.length) this.flushZeroVelTraps();
      this.driveTraps(h, null);
      this.stepMainWorld(h, null, null);
      this.time += h;
    }
    this.substeps = sub;
  }

  private flushZeroVelTraps(): void {
    const hk = this.hk;
    for (let k = 0; k < this.zeroVelTraps.length; k++) {
      const i = this.zeroVelTraps[k]!;
      const barId = this.barPD[i].hpBodyId;
      // A bar on a base that may still move keeps following it (kinematic); otherwise it becomes static.
      if (!this.movable || this.baseFrozen[i]) this.setBarStatic(i);
      // Settled traps can never fire again: replace 9-child compound bar with a 1-box slab
      // and 2-child base+trigger container with a 1-box wood block.
      if (!this.barSimple[i]) {
        if (this.settledBarShapeId) hk.HP_Body_SetShape(barId, this.settledBarShapeId);
        if (this.settledBaseShapeId) hk.HP_Body_SetShape(this.basePD[i].hpBodyId, this.settledBaseShapeId);
        this.barSimple[i] = 1;
      }
    }
    this.zeroVelTraps.length = 0;
  }

  private advanceActivatedTimers(dt: number): void {
    if (!this.activeTraps.length) return;
    for (let r = 0; r < this.activeTraps.length; r++) {
      const i = this.activeTraps[r]!;
      if (this.trapState[i] !== TrapState.ACTIVATED) continue;
      this.trapTimer[i]! -= dt;
      if (this.trapTimer[i]! <= 0) {
        this.trapState[i] = TrapState.MOVING;
        // the spring kicks the base
        this.unfreezeBase(i);
        this.setBarKinematic(i);
        this.fire(i);
      }
    }
  }

  /** Step main Havok world by `h`, read collisions, sync awake balls and bases, process contacts. */
  private stepMainWorld(h: number, skipBalls: Uint8Array | null, skipTraps: Uint8Array | null): void {
    const hk = this.hk;
    this.pendingCount = 0;
    const awake = this.awakeBalls;
    this.snapshotVelocities(awake, awake.length);
    hk.HP_World_SetIdealStepTime(this.world, h);
    hk.HP_World_Step(this.world, h);
    this.readCollisions(this.world, this.worldAddr, this.bodyLookup, skipBalls);
    this.syncBalls(h, skipBalls);
    if (this.liveTraps.length) {
      const list = this.moveList;
      list.length = 0;
      for (let k = 0; k < this.liveTraps.length; k++) if (!(skipTraps && skipTraps[this.liveTraps[k]!])) list.push(this.liveTraps[k]!);
      this.baseBallReactions(list, list.length, awake, awake.length, skipBalls, h);
    }
    this.processContacts();
  }

  /** Insert balls into the zero-allocation XZ spatial hash; returns max speed among inserted balls. */
  private buildAwakeGrid(balls: readonly number[], count: number, skip: Uint8Array | null, maxY = Infinity): number {
    const stamp = ++this.awakeGridStamp;
    const head = this.awakeHead;
    const hStamp = this.awakeHeadStamp;
    const next = this.awakeNext;
    const pos = this.ballPos;
    const vel = this.ballVel;
    let maxSp2 = 0;
    for (let k = 0; k < count; k++) {
      const b = balls[k]!;
      if (skip && skip[b]) continue;
      const b3 = b * 3;
      if (pos[b3 + 1]! > maxY) continue;
      const vx = vel[b3]!,
        vy = vel[b3 + 1]!,
        vz = vel[b3 + 2]!;
      const sp2 = vx * vx + vy * vy + vz * vz;
      if (sp2 > maxSp2) maxSp2 = sp2;
      const cx = Math.floor(pos[b3]! * AWAKE_INV_CELL);
      const cz = Math.floor(pos[b3 + 2]! * AWAKE_INV_CELL);
      const h = (Math.imul(cx, 73856093) ^ Math.imul(cz, 19349663)) & AWAKE_HASH_MASK;
      next[b] = hStamp[h] === stamp ? head[h]! : -1;
      hStamp[h] = stamp;
      head[h] = b;
    }
    return Math.sqrt(maxSp2);
  }

  /**
   * Local 960 Hz launch substepping: isolates traps in their fast launch phase together with
   * the connected component of balls that can interact with them during `dt`, runs those in a
   * tiny secondary Havok world at 960 Hz (4 substeps), while stepping the rest of the world
   * once at 240 Hz. Returns false if the local set is too large (caller falls back to full 960 Hz).
   */
  private stepWithLocalSubsteps(dt: number, sub: number): boolean {
    const hk = this.hk;
    const R = this.settings.ballRadius;
    const pos = this.ballPos;
    const vel = this.ballVel;
    const awake = this.awakeBalls;
    const nAwake = awake.length;
    const localMark = this.localBallMark;
    const localBalls = this.localBalls;
    localBalls.length = 0;

    // Build zero-allocation XZ spatial hash of awake balls once for steps 1, 2 and 3b.
    const maxAwakeSp = this.buildAwakeGrid(awake, nAwake, null);
    const gridStamp = this.awakeGridStamp;
    const head = this.awakeHead;
    const hStamp = this.awakeHeadStamp;
    const next = this.awakeNext;

    // 1. Seed localBalls with every awake ball whose swept path during dt comes near a fineTrap bar.
    const barSeedR = TRAP.cupDist + 2 * R + 0.018;
    const seedQueryR = barSeedR + maxAwakeSp * dt * 1.05;
    const maxSeedY = TRAP.pivotY + TRAP.cupDist + R + 0.015;
    for (let f = 0; f < this.fineTraps.length; f++) {
      const ti = this.fineTraps[f]!;
      const tx = this.trapX[ti]!;
      const tz = this.trapZ[ti]!;
      const c0x = Math.floor((tx - seedQueryR) * AWAKE_INV_CELL);
      const c1x = Math.floor((tx + seedQueryR) * AWAKE_INV_CELL);
      const c0z = Math.floor((tz - seedQueryR) * AWAKE_INV_CELL);
      const c1z = Math.floor((tz + seedQueryR) * AWAKE_INV_CELL);
      for (let cx = c0x; cx <= c1x; cx++) {
        const hx = Math.imul(cx, 73856093);
        for (let cz = c0z; cz <= c1z; cz++) {
          const slot = (hx ^ Math.imul(cz, 19349663)) & AWAKE_HASH_MASK;
          if (hStamp[slot] !== gridStamp) continue;
          for (let b = head[slot]!; b >= 0; b = next[b]!) {
            if (localMark[b]) continue;
            const b3 = b * 3;
            const vx = vel[b3]!;
            const vy = vel[b3 + 1]!;
            const vz = vel[b3 + 2]!;
            const px = pos[b3]! + vx * dt * 0.5;
            const py = pos[b3 + 1]! + vy * dt * 0.5;
            const pz = pos[b3 + 2]! + vz * dt * 0.5;
            const travel = Math.sqrt(vx * vx + vy * vy + vz * vz) * dt * 0.55;
            const rr = barSeedR + travel;
            if (py - rr > maxSeedY) continue;
            const dx = px - tx;
            const dy = py - TRAP.pivotY;
            const dz = pz - tz;
            if (dx * dx + dy * dy + dz * dz <= rr * rr) {
              localMark[b] = 1;
              localBalls.push(b);
            }
          }
        }
      }
    }

    // If no awake ball is near any launching bar, a single 240 Hz step suffices.
    if (!localBalls.length) {
      this.driveTraps(dt, null);
      this.stepMainWorld(dt, null, null);
      this.time += dt;
      this.substeps = 1;
      return true;
    }

    // 2. Expand connected component using relative swept speed so zero contacts cross the boundary.
    const maxLocal = Math.floor(nAwake * 0.45);
    const baseSep = 2 * R + 0.004;
    const bfsRange = 0.11; // sqrt(0.012) = 0.10954 m
    let headIdx = 0;
    while (headIdx < localBalls.length) {
      const a = localBalls[headIdx++]!;
      const a3 = a * 3;
      const ax = pos[a3]!;
      const ay = pos[a3 + 1]!;
      const az = pos[a3 + 2]!;
      const avx = vel[a3]!;
      const avy = vel[a3 + 1]!;
      const avz = vel[a3 + 2]!;
      const c0x = Math.floor((ax - bfsRange) * AWAKE_INV_CELL);
      const c1x = Math.floor((ax + bfsRange) * AWAKE_INV_CELL);
      const c0z = Math.floor((az - bfsRange) * AWAKE_INV_CELL);
      const c1z = Math.floor((az + bfsRange) * AWAKE_INV_CELL);
      for (let cx = c0x; cx <= c1x; cx++) {
        const hx = Math.imul(cx, 73856093);
        for (let cz = c0z; cz <= c1z; cz++) {
          const slot = (hx ^ Math.imul(cz, 19349663)) & AWAKE_HASH_MASK;
          if (hStamp[slot] !== gridStamp) continue;
          for (let b = head[slot]!; b >= 0; b = next[b]!) {
            if (localMark[b]) continue;
            const b3 = b * 3;
            const dx = pos[b3]! - ax;
            const dy = pos[b3 + 1]! - ay;
            const dz = pos[b3 + 2]! - az;
            const d2 = dx * dx + dy * dy + dz * dz;
            if (d2 > 0.012) continue; // > 11 cm: impossible to collide in 4.2 ms
            const rvx = vel[b3]! - avx;
            const rvy = vel[b3 + 1]! - avy;
            const rvz = vel[b3 + 2]! - avz;
            const relSp = Math.sqrt(rvx * rvx + rvy * rvy + rvz * rvz);
            const r = baseSep + relSp * dt;
            if (d2 <= r * r) {
              localMark[b] = 1;
              localBalls.push(b);
              if (localBalls.length > maxLocal) {
                for (let j = 0; j < localBalls.length; j++) localMark[localBalls[j]!] = 0;
                localBalls.length = 0;
                return false;
              }
            }
          }
        }
      }
    }

    // 3. Collect traps close enough to be touched by a fineTrap or localBall during dt.
    const localTrapMark = this.localTrapMark;
    const localTraps = this.localTraps;
    localTraps.length = 0;
    const addTrapsNear = (x: number, z: number, r: number) => {
      const x0 = this.tGridX0;
      const z0 = this.tGridZ0;
      const w = this.tGridW;
      const h = this.tGridH;
      let c0x = Math.floor((x - r) * TRAP_INV_CELL) - x0;
      let c1x = Math.floor((x + r) * TRAP_INV_CELL) - x0;
      let c0z = Math.floor((z - r) * TRAP_INV_CELL) - z0;
      let c1z = Math.floor((z + r) * TRAP_INV_CELL) - z0;
      if (c0x < 0) c0x = 0;
      if (c1x >= w) c1x = w - 1;
      if (c0z < 0) c0z = 0;
      if (c1z >= h) c1z = h - 1;
      const r2 = r * r;
      const cells = this.trapCells;
      for (let cz = c0z; cz <= c1z; cz++) {
        const row = cz * w;
        for (let cx = c0x; cx <= c1x; cx++) {
          const list = cells[row + cx];
          if (!list || !list.length) continue;
          for (let j = 0; j < list.length; j++) {
            const ti = list[j]!;
            if (localTrapMark[ti]) continue;
            const dx = this.trapX[ti]! - x;
            const dz = this.trapZ[ti]! - z;
            if (dx * dx + dz * dz <= r2) {
              localTrapMark[ti] = 1;
              localTraps.push(ti);
            }
          }
        }
      }
    };
    for (let f = 0; f < this.fineTraps.length; f++) {
      const ti = this.fineTraps[f]!;
      if (!localTrapMark[ti]) {
        localTrapMark[ti] = 1;
        localTraps.push(ti);
      }
    }
    for (let j = 0; j < localBalls.length; j++) {
      const b = localBalls[j]!;
      const b3 = b * 3;
      if (pos[b3 + 1]! > 0.14) continue;
      addTrapsNear(pos[b3]!, pos[b3 + 2]!, 0.095);
    }

    // 3b. A moving local base is held in the main world during its step: any awake ball that can
    //     reach it must be stepped together with it in the launch world.
    if (this.movable) {
      const nLocalTraps = localTraps.length;
      for (let j = 0; j < nLocalTraps; j++) {
        const ti = localTraps[j]!;
        if (this.baseFrozen[ti]) continue;
        const t3 = ti * 3;
        const tvx = this.trapVel[t3]!,
          tvy = this.trapVel[t3 + 1]!,
          tvz = this.trapVel[t3 + 2]!;
        const tv = Math.sqrt(tvx * tvx + tvy * tvy + tvz * tvz);
        const tx = this.trapX[ti]!;
        const ty = this.trapPos[t3 + 1]!;
        const tz = this.trapZ[ti]!;
        const qR = BASE_RADIUS + R + (maxAwakeSp + tv) * dt + 0.006;
        const c0x = Math.floor((tx - qR) * AWAKE_INV_CELL);
        const c1x = Math.floor((tx + qR) * AWAKE_INV_CELL);
        const c0z = Math.floor((tz - qR) * AWAKE_INV_CELL);
        const c1z = Math.floor((tz + qR) * AWAKE_INV_CELL);
        for (let cx = c0x; cx <= c1x; cx++) {
          const hx = Math.imul(cx, 73856093);
          for (let cz = c0z; cz <= c1z; cz++) {
            const slot = (hx ^ Math.imul(cz, 19349663)) & AWAKE_HASH_MASK;
            if (hStamp[slot] !== gridStamp) continue;
            for (let b = head[slot]!; b >= 0; b = next[b]!) {
              if (localMark[b]) continue;
              const b3 = b * 3;
              if (pos[b3 + 1]! - R > ty + 0.08) continue;
              const bvx = vel[b3]!,
                bvy = vel[b3 + 1]!,
                bvz = vel[b3 + 2]!;
              const bv = Math.sqrt(bvx * bvx + bvy * bvy + bvz * bvz);
              const reach = BASE_RADIUS + R + (bv + tv) * dt + 0.006;
              const dx = pos[b3]! - tx;
              const dz = pos[b3 + 2]! - tz;
              if (dx * dx + dz * dz > reach * reach) continue;
              localMark[b] = 1;
              localBalls.push(b);
              if (localBalls.length > maxLocal) {
                for (let q = 0; q < localBalls.length; q++) localMark[localBalls[q]!] = 0;
                localBalls.length = 0;
                for (let q = 0; q < localTraps.length; q++) localTrapMark[localTraps[q]!] = 0;
                localTraps.length = 0;
                return false;
              }
            }
          }
        }
      }
    }

    // 4. Populate launchWorld with localTraps and localBalls.
    this.ensureLaunchWorld(localBalls.length, localTraps.length);
    const lw = this.launchWorld;
    const lwLookup = this.lwLookup;
    lwLookup.clear();
    // Register static environment bodies in lwLookup
    lwLookup.set(Number(this.lwEnvBodies[0][0]) | 0, 4 << 20);
    for (let wi = 1; wi < this.lwEnvBodies.length; wi++) {
      lwLookup.set(Number(this.lwEnvBodies[wi][0]) | 0, (5 << 20) | (wi - 1));
    }

    const lwBarMap = this.lwBarMap;
    lwBarMap.clear();
    const lwLive = this.lwLiveTraps;
    const lwLiveBase = this.lwLiveBases;
    lwLive.length = 0;
    lwLiveBase.length = 0;
    const staticType = hk.MotionType.STATIC;
    const animType = hk.MotionType.KINEMATIC;
    const inactiveCtrl = hk.ActivationControl.ALWAYS_INACTIVE;
    const simCtrl = hk.ActivationControl.SIMULATION_CONTROLLED;
    const activeState = hk.ActivationState.ACTIVE;
    const lwBaseSimple = this.lwBaseSimple;
    const lwBarSimple = this.lwBarSimple;
    for (let j = 0; j < localTraps.length; j++) {
      const ti = localTraps[j]!;
      const moving = this.trapState[ti] === TrapState.MOVING;
      const live = !this.baseFrozen[ti];
      const simple = this.barSimple[ti]!;
      const baseId = this.lwBasePool[j];
      if (lwBaseSimple[j] !== simple) {
        hk.HP_Body_SetShape(baseId, simple ? this.settledBaseShapeId : this.baseShapeId);
        lwBaseSimple[j] = simple;
      }
      hk.HP_Body_SetMotionType(baseId, live ? animType : staticType);
      const i3 = ti * 3;
      const i4 = ti * 4;
      this.tmpArr3A[0] = this.trapPos[i3]!;
      this.tmpArr3A[1] = this.trapPos[i3 + 1]!;
      this.tmpArr3A[2] = this.trapPos[i3 + 2]!;
      this.tmpQ4[0] = this.trapQuat[i4]!;
      this.tmpQ4[1] = this.trapQuat[i4 + 1]!;
      this.tmpQ4[2] = this.trapQuat[i4 + 2]!;
      this.tmpQ4[3] = this.trapQuat[i4 + 3]!;
      hk.HP_Body_SetQTransform(baseId, this.tmpQT);
      if (live) {
        hk.HP_Body_SetLinearVelocity(baseId, this.zero3);
        hk.HP_Body_SetAngularVelocity(baseId, this.zero3);
      }
      hk.HP_World_AddBody(lw, baseId, false);
      lwLookup.set(Number(baseId[0]) | 0, (1 << 20) | ti);
      if (live) {
        lwLive.push(ti);
        lwLiveBase.push(baseId);
      }

      const kin = moving || (live && this.barKinematic[ti] === 1);
      const barId = this.lwBarPool[j];
      if (lwBarSimple[j] !== simple) {
        hk.HP_Body_SetShape(barId, simple ? this.settledBarShapeId : this.barShapeId);
        lwBarSimple[j] = simple;
      }
      hk.HP_Body_SetMotionType(barId, kin ? animType : staticType);
      this.barQTransform(ti, this.trapAngle[ti]!, this.tmpArr3A, this.tmpQ4);
      hk.HP_Body_SetQTransform(barId, this.tmpQT);
      if (kin) {
        hk.HP_Body_SetLinearVelocity(barId, this.zero3);
        hk.HP_Body_SetAngularVelocity(barId, this.zero3);
      }
      hk.HP_World_AddBody(lw, barId, false);
      lwLookup.set(Number(barId[0]) | 0, (3 << 20) | ti);
      if (kin) lwBarMap.set(ti, barId);
    }

    const lwOffsets = this.lwBallOffsets;
    lwOffsets.length = localBalls.length;
    for (let j = 0; j < localBalls.length; j++) {
      const b = localBalls[j]!;
      const mainId = this.ballPD[b].hpBodyId;
      const lwId = this.lwBallPool[j];
      const qt = hk.HP_Body_GetQTransform(mainId)[1];
      const lv = hk.HP_Body_GetLinearVelocity(mainId)[1];
      const av = hk.HP_Body_GetAngularVelocity(mainId)[1];
      hk.HP_Body_SetQTransform(lwId, qt);
      hk.HP_Body_SetLinearVelocity(lwId, lv);
      hk.HP_Body_SetAngularVelocity(lwId, av);
      hk.HP_World_AddBody(lw, lwId, false);
      hk.HP_Body_SetActivationState(lwId, activeState);
      lwOffsets[j] = hk.HP_Body_GetWorldTransformOffset(lwId)[1];
      lwLookup.set(Number(lwId[0]) | 0, b);
      // Freeze local balls in mainWorld while mainWorld takes its single 240 Hz step.
      hk.HP_Body_SetActivationControl(mainId, inactiveCtrl);
    }

    // 5. Step launchWorld `sub` times at 960 Hz: every swinging local bar, moving local bases and local balls.
    const h = dt / sub;
    const tStart = this.time;
    const enc = this.layout.enclosure;
    const limX = enc.width / 2 + 1.5;
    const limZ = enc.depth / 2 + 1.5;

    for (let sIdx = 0; sIdx < sub; sIdx++) {
      // Swing local bars (their reaction is queued on their base), then move the local bases.
      for (let j = 0; j < localTraps.length; j++) {
        const ti = localTraps[j]!;
        if (this.trapState[ti] !== TrapState.MOVING) continue;
        if (this.advanceBar(ti, h)) this.settle(ti);
        if (this.baseFrozen[ti]) {
          const lwBar = lwBarMap.get(ti);
          if (lwBar) {
            this.barQTransform(ti, this.trapAngle[ti]!, this.tmpArr3A, this.tmpQ4);
            hk.HP_Body_SetTargetQTransform(lwBar, this.tmpQT);
          }
        }
      }
      if (lwLive.length) {
        this.moveBases(lwLive, h, null);
        for (let k = 0; k < lwLive.length; k++) {
          const ti = lwLive[k]!;
          this.placeTrap(ti, lwLiveBase[k], lwBarMap.get(ti) ?? null);
        }
      }
      this.snapshotVelocities(localBalls, localBalls.length);

      this.pendingCount = 0;
      hk.HP_World_SetIdealStepTime(lw, h);
      hk.HP_World_Step(lw, h);
      this.readCollisions(lw, this.launchWorldAddr, lwLookup, null);
      this.time = tStart + (sIdx + 1) * h;

      // Sync localBalls from launchWorld body buffer
      const lwBufAddr = hk.HP_World_GetBodyBuffer(lw)[1];
      this.refreshHeap();
      const heap = this.heapF32;
      const inv = 1 / h;
      const prev = this.ballPrev;
      const quat = this.ballQuat;
      const lastH = this.ballLastH;
      for (let j = 0; j < localBalls.length; j++) {
        const b = localBalls[j]!;
        const b3 = b * 3;
        const px0 = pos[b3]!;
        const py0 = pos[b3 + 1]!;
        const pz0 = pos[b3 + 2]!;
        prev[b3] = px0;
        prev[b3 + 1] = py0;
        prev[b3 + 2] = pz0;
        const base = (lwBufAddr + lwOffsets[j]!) >> 2;
        const x = heap[base + 12]!;
        const y = heap[base + 13]!;
        const z = heap[base + 14]!;
        pos[b3] = x;
        pos[b3 + 1] = y;
        pos[b3 + 2] = z;
        const vx = (x - px0) * inv;
        const vy = (y - py0) * inv;
        const vz = (z - pz0) * inv;
        vel[b3] = vx;
        vel[b3 + 1] = vy;
        vel[b3 + 2] = vz;
        lastH[b] = h;
        matToQuat(heap, base, quat, b * 4);
        if (this.ballMode[b] === BallMode.FREE) {
          const sp2 = vx * vx + vy * vy + vz * vz;
          if (sp2 < 4e-6) {
            if (this.ballStill[b]! < 65535) this.ballStill[b]!++;
          } else this.ballStill[b] = 0;
          if (y < -0.5 || Math.abs(x) > limX || Math.abs(z) > limZ) {
            if (b >= this.poolStart) this.park(b);
            else {
              this.ballMode[b] = BallMode.PARKED;
              this.removeAwake(b);
            }
          }
        }
      }
      // Moving local bases: the push of the balls they carry or touch.
      if (lwLive.length) this.baseBallReactions(lwLive, lwLive.length, localBalls, localBalls.length, null, h);
      this.processContacts();
    }

    // Compact activeTraps if any local bar settled
    let w = 0;
    for (let r = 0; r < this.activeTraps.length; r++) {
      const ti = this.activeTraps[r]!;
      if (this.trapState[ti] !== TrapState.SETTLED) this.activeTraps[w++] = ti;
    }
    this.activeTraps.length = w;

    // 6. Step mainWorld ONCE at 240 Hz for everything that is not local.
    //    Local bars and bases were moved by the launch world: put the main-world copies there.
    for (let j = 0; j < localTraps.length; j++) {
      const ti = localTraps[j]!;
      if (!lwBarMap.has(ti)) continue;
      const barId = this.barPD[ti].hpBodyId;
      this.barQTransform(ti, this.trapAngle[ti]!, this.tmpArr3A, this.tmpQ4);
      hk.HP_Body_SetQTransform(barId, this.tmpQT);
      hk.HP_Body_SetLinearVelocity(barId, this.zero3);
      hk.HP_Body_SetAngularVelocity(barId, this.zero3);
      if (this.trapState[ti] === TrapState.MOVING) this.setBarKinematic(ti);
    }
    for (let k = 0; k < lwLive.length; k++) {
      // held at its new pose in the main world during its single step
      const ti = lwLive[k]!;
      if (this.baseFrozen[ti]) continue;
      const mainBase = this.basePD[ti].hpBodyId;
      const i3 = ti * 3;
      const i4 = ti * 4;
      this.tmpArr3A[0] = this.trapPos[i3]!;
      this.tmpArr3A[1] = this.trapPos[i3 + 1]!;
      this.tmpArr3A[2] = this.trapPos[i3 + 2]!;
      this.tmpQ4[0] = this.trapQuat[i4]!;
      this.tmpQ4[1] = this.trapQuat[i4 + 1]!;
      this.tmpQ4[2] = this.trapQuat[i4 + 2]!;
      this.tmpQ4[3] = this.trapQuat[i4 + 3]!;
      hk.HP_Body_SetQTransform(mainBase, this.tmpQT);
      hk.HP_Body_SetLinearVelocity(mainBase, this.zero3);
      hk.HP_Body_SetAngularVelocity(mainBase, this.zero3);
    }
    this.driveTraps(dt, localTrapMark);
    this.stepMainWorld(dt, localMark, localTrapMark);

    // 7. Copy localBalls final state back into mainWorld & clean up launchWorld.
    for (let j = 0; j < localBalls.length; j++) {
      const b = localBalls[j]!;
      const lwId = this.lwBallPool[j];
      const mainId = this.ballPD[b].hpBodyId;
      if (this.ballMode[b] !== BallMode.PARKED) {
        const qt = hk.HP_Body_GetQTransform(lwId)[1];
        const lv = hk.HP_Body_GetLinearVelocity(lwId)[1];
        const av = hk.HP_Body_GetAngularVelocity(lwId)[1];
        hk.HP_Body_SetQTransform(mainId, qt);
        hk.HP_Body_SetLinearVelocity(mainId, lv);
        hk.HP_Body_SetAngularVelocity(mainId, av);
        hk.HP_Body_SetActivationControl(mainId, simCtrl);
        hk.HP_Body_SetActivationState(mainId, activeState);
      }
      hk.HP_World_RemoveBody(lw, lwId);
      localMark[b] = 0;
    }
    for (let j = 0; j < localTraps.length; j++) {
      hk.HP_World_RemoveBody(lw, this.lwBasePool[j]);
      hk.HP_World_RemoveBody(lw, this.lwBarPool[j]);
      localTrapMark[localTraps[j]!] = 0;
    }
    this.substeps = sub;
    return true;
  }

  private ensureLaunchWorld(needBalls: number, needTraps: number): void {
    const hk = this.hk;
    const s = this.settings;
    if (!this.launchWorld) {
      this.launchWorld = hk.HP_World_Create()[1];
      this.launchWorldAddr = Number(this.launchWorld);
      hk.HP_World_SetGravity(this.launchWorld, [0, -s.gravity, 0]);
      hk.HP_World_SetSpeedLimit(this.launchWorld, 80, 3000);
      const staticType = hk.MotionType.STATIC;
      const addEnv = (body: PhysicsBody) => {
        const b = hk.HP_Body_Create()[1];
        const shapeId = (body.shape as any)._pluginData;
        hk.HP_Body_SetShape(b, shapeId);
        hk.HP_Body_SetMotionType(b, staticType);
        hk.HP_Body_SetQTransform(b, this.tmpZeroQT);
        hk.HP_World_AddBody(this.launchWorld, b, false);
        this.lwEnvBodies.push(b);
      };
      if (this.floorBody) addEnv(this.floorBody);
      for (const wb of this.wallBodies) addEnv(wb);
    }
    const dynType = hk.MotionType.DYNAMIC;
    const staticType = hk.MotionType.STATIC;
    const I = (2 / 3) * s.ballMass * s.ballRadius * s.ballRadius;
    const massProps: [[number, number, number], number, [number, number, number], [number, number, number, number]] = [
      [0, 0, 0],
      s.ballMass,
      [I, I, I],
      [0, 0, 0, 1],
    ];
    while (this.lwBallPool.length < needBalls) {
      const b = hk.HP_Body_Create()[1];
      hk.HP_Body_SetShape(b, this.ballShapeId);
      hk.HP_Body_SetMotionType(b, dynType);
      hk.HP_Body_SetMassProperties(b, massProps);
      hk.HP_Body_SetLinearDamping(b, s.linearDamping);
      hk.HP_Body_SetAngularDamping(b, s.angularDamping);
      hk.HP_Body_SetEventMask(b, this.startedEventVal);
      this.lwBallPool.push(b);
    }
    if (this.lwBasePool.length < needTraps) {
      while (this.lwBasePool.length < needTraps) {
        const base = hk.HP_Body_Create()[1];
        hk.HP_Body_SetShape(base, this.baseShapeId);
        hk.HP_Body_SetMotionType(base, staticType);
        this.lwBasePool.push(base);

        const bar = hk.HP_Body_Create()[1];
        hk.HP_Body_SetShape(bar, this.barShapeId);
        hk.HP_Body_SetMotionType(bar, staticType);
        this.lwBarPool.push(bar);
      }
      const oldBase = this.lwBaseSimple;
      const oldBar = this.lwBarSimple;
      this.lwBaseSimple = new Uint8Array(this.lwBasePool.length);
      this.lwBarSimple = new Uint8Array(this.lwBarPool.length);
      this.lwBaseSimple.set(oldBase);
      this.lwBarSimple.set(oldBar);
    }
  }

  /** Run until `t` (sim seconds). */
  runUntil(t: number): void {
    while (this.time < t - 1e-9) this.step();
  }

  /**
   * Before a world step of length h: advance swinging bars (their reaction is queued on their
   * bases), move the live bases, and give Havok the new base and bar poses as kinematic targets.
   * Traps marked in `skip` are handled elsewhere (launch world).
   */
  private driveTraps(h: number, skip: Uint8Array | null): void {
    if (this.activeTraps.length) {
      let w = 0;
      for (let r = 0; r < this.activeTraps.length; r++) {
        const i = this.activeTraps[r]!;
        if (this.trapState[i] === TrapState.MOVING && !(skip && skip[i])) {
          if (this.advanceBar(i, h)) this.settle(i);
          if (this.baseFrozen[i]) {
            // anchored trap: the bar turns on a fixed base
            this.barQTransform(i, this.trapAngle[i]!, this.tmpArr3A, this.tmpQ4);
            this.hk.HP_Body_SetTargetQTransform(this.barPD[i].hpBodyId, this.tmpQT);
          }
        }
        if (this.trapState[i] !== TrapState.SETTLED) this.activeTraps[w++] = i;
      }
      this.activeTraps.length = w;
    }
    const list = this.moveList;
    list.length = 0;
    const live = this.liveTraps;
    for (let k = 0; k < live.length; k++) if (!(skip && skip[live[k]!])) list.push(live[k]!);
    if (!list.length) return;
    this.moveBases(list, h, skip);
    for (let k = 0; k < list.length; k++) {
      const i = list[k]!;
      this.placeTrap(i, this.basePD[i].hpBodyId, this.barKinematic[i] ? this.barPD[i].hpBodyId : null);
    }
  }

  /** Give Havok the current pose of trap i's base and bar as kinematic targets for the coming step. */
  private placeTrap(i: number, baseId: any, barId: any): void {
    const hk = this.hk;
    const i3 = i * 3;
    const i4 = i * 4;
    const p = this.tmpArr3A;
    const q = this.tmpQ4;
    p[0] = this.trapPos[i3]!;
    p[1] = this.trapPos[i3 + 1]!;
    p[2] = this.trapPos[i3 + 2]!;
    q[0] = this.trapQuat[i4]!;
    q[1] = this.trapQuat[i4 + 1]!;
    q[2] = this.trapQuat[i4 + 2]!;
    q[3] = this.trapQuat[i4 + 3]!;
    hk.HP_Body_SetTargetQTransform(baseId, this.tmpQT);
    if (barId) {
      this.barQTransform(i, this.trapAngle[i]!, p, q);
      hk.HP_Body_SetTargetQTransform(barId, this.tmpQT);
    }
  }

  /**
   * Integrate the bases in `list` over h with their queued impulses, against the table, the walls
   * and the neighbouring bases (a resting neighbour that gets pushed is woken), then update the
   * poses and the rest detection.
   */
  private moveBases(list: number[], h: number, skip: Uint8Array | null): void {
    const tb = this.bodies;
    const v = tb.v;
    const w = tb.w;
    // Bases in flight, swinging or just hit get fine substeps; slow ones one substep per step.
    const fast = this.fastList;
    const slow = this.slowList;
    fast.length = 0;
    slow.length = 0;
    const nsub = Math.max(1, Math.round(h * BASE_SOLVER_HZ));
    const kick = tb.mass * BASE_SLOW_V;
    for (let k = 0; k < list.length; k++) {
      const i = list[k]!;
      const i3 = i * 3;
      const st = this.trapState[i];
      const isFast =
        nsub > 1 &&
        (st === TrapState.MOVING ||
          v[i3]! * v[i3]! + v[i3 + 1]! * v[i3 + 1]! + v[i3 + 2]! * v[i3 + 2]! > BASE_SLOW_V * BASE_SLOW_V ||
          w[i3]! * w[i3]! + w[i3 + 1]! * w[i3 + 1]! + w[i3 + 2]! * w[i3 + 2]! > BASE_SLOW_W * BASE_SLOW_W ||
          Math.abs(tb.imp[i3]!) + Math.abs(tb.imp[i3 + 1]!) + Math.abs(tb.imp[i3 + 2]!) > kick);
      (isFast ? fast : slow).push(i);
    }
    if (fast.length) this.integrateBases(fast, h, nsub, skip);
    if (slow.length) this.integrateBases(slow, h, 1, skip);
    // Balls resting in the cups stay frozen and are carried while their base moves gently; a
    // jolt, a swing or a big push releases them to Havok (they may then be thrown off).
    for (let k = 0; k < fast.length; k++) this.releaseCupBalls(fast[k]!);
    for (let k = 0; k < slow.length; k++) {
      const i = slow[k]!;
      if (this.trapState[i] === TrapState.ACTIVATED) this.releaseCupBalls(i);
      else this.carryCupBalls(i);
    }
  }

  /** Let Havok simulate the balls resting in trap i's cups. */
  private releaseCupBalls(i: number): void {
    for (let k = 0; k < this.trapBallCount[i]!; k++) {
      const b = this.trapBallStart[i]! + k;
      // only balls still in the cups: a ball thrown off earlier and settled elsewhere is not affected
      if (this.ballMode[b] === BallMode.RESTING) this.unfreeze(b);
    }
  }

  /** Move the frozen balls resting in trap i's cups with their seats. */
  private carryCupBalls(i: number): void {
    const hk = this.hk;
    const pos = this.ballPos;
    const seat = this.ballSeat;
    for (let k = 0; k < this.trapBallCount[i]!; k++) {
      const b = this.trapBallStart[i]! + k;
      // A ball that left its cup (frozen on the floor or on another base) no longer follows this
      // base: carrying it would teleport it to the cup seat, possibly under the table.
      if (!this.frozen[b] || this.ballMode[b] !== BallMode.RESTING) continue;
      const b3 = b * 3;
      pos[b3] = seat[b3]!;
      pos[b3 + 1] = seat[b3 + 1]!;
      pos[b3 + 2] = seat[b3 + 2]!;
      this.tmpArr3A[0] = pos[b3]!;
      this.tmpArr3A[1] = pos[b3 + 1]!;
      this.tmpArr3A[2] = pos[b3 + 2]!;
      const q = this.ballQuat;
      this.tmpQ4[0] = q[b * 4]!;
      this.tmpQ4[1] = q[b * 4 + 1]!;
      this.tmpQ4[2] = q[b * 4 + 2]!;
      this.tmpQ4[3] = q[b * 4 + 3]!;
      hk.HP_Body_SetQTransform(this.ballPD[b].hpBodyId, this.tmpQT);
      this.ballSeatY = Math.max(this.ballSeatY, pos[b3 + 1]!);
      let fcx = Math.floor(pos[b3]! * FROZEN_INV_CELL) - this.fGridX0;
      if (fcx < 0) fcx = 0;
      else if (fcx >= this.fGridW) fcx = this.fGridW - 1;
      let fcz = Math.floor(pos[b3 + 2]! * FROZEN_INV_CELL) - this.fGridZ0;
      if (fcz < 0) fcz = 0;
      else if (fcz >= this.fGridH) fcz = this.fGridH - 1;
      const key = fcz * this.fGridW + fcx;
      const oldKey = this.frozenCellIdx[b]!;
      if (key !== oldKey) {
        if (oldKey >= 0) {
          const old = this.frozenCells[oldKey];
          if (old) {
            const at = old.indexOf(b);
            if (at >= 0) {
              const last = old.pop()!;
              if (at < old.length) old[at] = last;
            }
          }
        }
        let list = this.frozenCells[key];
        if (!list) this.frozenCells[key] = list = [];
        list.push(b);
        this.frozenCellIdx[b] = key;
      }
    }
  }

  /**
   * Integrate the bases in `list` over h with their queued impulses, against the table, the walls
   * and the neighbouring bases (bases outside the list are fixed obstacles; a resting neighbour that
   * gets hit is woken), then update the poses and the rest detection.
   */
  private integrateBases(list: number[], h: number, nsub: number, skip: Uint8Array | null): void {
    const tb = this.bodies;
    // neighbouring bases that may be touched during the step
    const pairs = this.pairList;
    pairs.length = 0;
    const v = tb.v;
    for (let k = 0; k < list.length; k++) this.moveMark[list[k]!] = 1;
    const tx0 = this.tGridX0;
    const tz0 = this.tGridZ0;
    const tw = this.tGridW;
    const th = this.tGridH;
    const tCells = this.trapCells;
    for (let k = 0; k < list.length; k++) {
      const i = list[k]!;
      const i3 = i * 3;
      const vx = v[i3]!,
        vy = v[i3 + 1]!,
        vz = v[i3 + 2]!;
      const reach = 2 * BASE_RADIUS + Math.sqrt(vx * vx + vy * vy + vz * vz) * h * 2 + 0.01;
      const reach2 = reach * reach;
      const x = this.trapX[i]!;
      const z = this.trapZ[i]!;
      const yi = this.trapPos[i3 + 1]!;
      let c0x = Math.floor((x - reach) * TRAP_INV_CELL) - tx0;
      let c1x = Math.floor((x + reach) * TRAP_INV_CELL) - tx0;
      let c0z = Math.floor((z - reach) * TRAP_INV_CELL) - tz0;
      let c1z = Math.floor((z + reach) * TRAP_INV_CELL) - tz0;
      if (c0x < 0) c0x = 0;
      if (c1x >= tw) c1x = tw - 1;
      if (c0z < 0) c0z = 0;
      if (c1z >= th) c1z = th - 1;
      for (let cz = c0z; cz <= c1z; cz++) {
        const row = cz * tw;
        for (let cx = c0x; cx <= c1x; cx++) {
          const cell = tCells[row + cx];
          if (!cell || !cell.length) continue;
          for (let n = 0; n < cell.length; n++) {
            const j = cell[n]!;
            if (j === i || (skip && skip[j])) continue;
            // a pair of bases moved together is listed once
            if (this.moveMark[j] && j < i) continue;
            const dx = this.trapX[j]! - x;
            const dz = this.trapZ[j]! - z;
            if (dx * dx + dz * dz > reach2) continue;
            if (Math.abs(this.trapPos[j * 3 + 1]! - yi) > 0.12) continue;
            pairs.push(i, j);
          }
        }
      }
    }
    for (let k = 0; k < list.length; k++) this.moveMark[list[k]!] = 0;
    tb.step(list, list.length, h, nsub, this.trapPos, this.trapQuat, pairs, pairs.length >> 1);
    const p = this.trapPos;
    const q = this.trapQuat;
    const w = tb.w;
    for (let k = 0; k < list.length; k++) {
      const i = list[k]!;
      const i3 = i * 3;
      const i4 = i * 4;
      this.setTrapPose(i, p[i3]!, p[i3 + 1]!, p[i3 + 2]!, q[i4]!, q[i4 + 1]!, q[i4 + 2]!, q[i4 + 3]!);
      this.trapVel[i3] = v[i3]!;
      this.trapVel[i3 + 1] = v[i3 + 1]!;
      this.trapVel[i3 + 2] = v[i3 + 2]!;
      const still =
        v[i3]! * v[i3]! + v[i3 + 1]! * v[i3 + 1]! + v[i3 + 2]! * v[i3 + 2]! < BASE_REST_V * BASE_REST_V &&
        w[i3]! * w[i3]! + w[i3 + 1]! * w[i3 + 1]! + w[i3 + 2]! * w[i3 + 2]! < BASE_REST_W * BASE_REST_W;
      if (!still) this.baseStill[i] = 0;
      else if (this.baseStill[i]! < 65535) this.baseStill[i]!++;
    }
    // resting bases hit by a moving one start moving, with the lineage of that motion
    const woken = tb.woken;
    for (let k = 0; k < woken.length; k++) {
      const j = woken[k]!;
      const by = tb.wokenBy[k]!;
      if (this.trapMotionGen[j]! < 0 && this.trapMotionGen[by]! >= 0) {
        this.trapMotionGen[j] = this.trapMotionGen[by]!;
        this.trapMotionSource[j] = this.trapMotionSource[by]!;
      }
      this.unfreezeBase(j);
    }
  }

  /**
   * Integrate trap i's spring-driven bar over h. With a movable base, the change of the bar's
   * momentum (relative to the base) is queued on the base as the opposite impulse: the snap
   * kicks the base one way while the bar accelerates, and the other way when the bar slams into
   * its stop. Returns true when the bar reached its stop.
   */
  private advanceBar(i: number, h: number): boolean {
    const alpha0 = ACTUATOR_ALPHA * this.settings.actuatorIntensity;
    const thEnd = this.barFinalAngle;
    // Torsion spring: torque decreasing with unwinding angle, plus light friction.
    const th = this.trapAngle[i]!;
    const om0 = this.trapOmega[i]!;
    const alpha = alpha0 * this.trapStrength[i]! * (1 - 0.4 * (th / Math.PI)) - 2 * om0;
    // The spring sets the bar's rate in an inertial frame; relative to a base that turns about the
    // hinge axis, the bar turns that much faster or slower.
    const spin = this.baseHingeSpin(i);
    let om = om0 - this.trapSpin[i]! + alpha * h + spin;
    this.trapSpin[i] = spin;
    let nth = th + om * h;
    let done = false;
    if (nth >= thEnd) {
      nth = thEnd;
      om = 0;
      done = true;
    }
    if (!this.baseFrozen[i]) this.barReaction(i, th, om0, nth, om);
    this.trapOmega[i] = om;
    this.trapAngle[i] = nth;
    return done;
  }

  /** Angular velocity of trap i's base about its hinge axis, counted in the bar's direction of swing (−z local). */
  private baseHingeSpin(i: number): number {
    if (this.baseFrozen[i]) return 0;
    const q = this.trapQuat;
    const i4 = i * 4;
    const a = this.tmpArr3C;
    rotate(q[i4]!, q[i4 + 1]!, q[i4 + 2]!, q[i4 + 3]!, 0, 0, -1, a, 0);
    const w = this.bodies.w;
    return w[i * 3]! * a[0] + w[i * 3 + 1]! * a[1] + w[i * 3 + 2]! * a[2];
  }

  /** Impulse on the base opposite to the change of the bar's momentum (θ0, ω0) → (θ1, ω1). */
  private barReaction(i: number, th0: number, om0: number, th1: number, om1: number): void {
    const md = BAR_MASS * BAR_CM;
    // bar momentum in the base frame: m·d·ω·(sin θ, cos θ, 0); angular momentum about the pivot: −I·ω ẑ
    const dpx = md * (om1 * Math.sin(th1) - om0 * Math.sin(th0));
    const dpy = md * (om1 * Math.cos(th1) - om0 * Math.cos(th0));
    const dlz = -BAR_INERTIA * (om1 - om0);
    const q = this.trapQuat;
    const i4 = i * 4;
    const qx = q[i4]!,
      qy = q[i4 + 1]!,
      qz = q[i4 + 2]!,
      qw = q[i4 + 3]!;
    const imp = this.tmpArr3A;
    const ang = this.tmpArr3B;
    const at = this.tmpArr3C;
    rotate(qx, qy, qz, qw, -dpx, -dpy, 0, imp, 0);
    rotate(qx, qy, qz, qw, 0, 0, -dlz, ang, 0);
    this.trapLocalToWorld(i, TRAP.pivotX, TRAP.pivotY, 0, at);
    // −ΔP applied at the pivot (no moment about the pivot) plus the couple −ΔL_pivot.
    this.bodies.addImpulse(i, this.trapPos, this.trapQuat, at[0], at[1], at[2], imp[0], imp[1], imp[2]);
    this.bodies.addAngularImpulse(i, ang[0], ang[1], ang[2]);
  }

  /** Bar reached its stop. */
  private settle(i: number): void {
    this.trapState[i] = TrapState.SETTLED;
    this.zeroVelTraps.push(i);
    if (this.movable) {
      // The bail now lies on the other side of the pivot: the trap's centre of mass moved forward.
      const th = this.barFinalAngle;
      const k = BAR_MASS / this.settings.trapMass;
      const c = this.bodies.com;
      c[i * 3] = k * (-BAR_CM * Math.cos(th) + BAR_CM);
      c[i * 3 + 1] = TRAP_COM_Y + k * BAR_CM * Math.sin(th);
    }
    this.trapLocalToWorld(i, TRAP.barLength * 0.8, TRAP.baseHeight, 0, this.tmpArr3B);
    this.emit(EventType.TRAP_SETTLED, i, -1, -1, this.tmpArr3B[0], this.tmpArr3B[1], this.tmpArr3B[2], 1, this.trapGen[i]!);
  }

  private setBarKinematic(i: number): void {
    if (this.barKinematic[i]) return;
    this.hk.HP_Body_SetMotionType(this.barPD[i].hpBodyId, this.hk.MotionType.KINEMATIC);
    this.barKinematic[i] = 1;
  }

  /** Put the bar exactly on its base at its current angle and make it static. */
  private setBarStatic(i: number): void {
    const hk = this.hk;
    const barId = this.barPD[i].hpBodyId;
    this.barQTransform(i, this.trapAngle[i]!, this.tmpArr3A, this.tmpQ4);
    hk.HP_Body_SetQTransform(barId, this.tmpQT);
    hk.HP_Body_SetLinearVelocity(barId, this.zero3);
    hk.HP_Body_SetAngularVelocity(barId, this.zero3);
    hk.HP_Body_SetMotionType(barId, hk.MotionType.STATIC);
    this.barKinematic[i] = 0;
  }

  // ------------------------------------------------------------------ movable trap bases

  private addLive(i: number): void {
    if (this.liveSlot[i]! >= 0) return;
    this.liveSlot[i] = this.liveTraps.length;
    this.liveTraps.push(i);
  }

  private removeLive(i: number): void {
    const slot = this.liveSlot[i]!;
    if (slot < 0) return;
    const last = this.liveTraps.pop()!;
    if (last !== i) {
      this.liveTraps[slot] = last;
      this.liveSlot[last] = slot;
    }
    this.liveSlot[i] = -1;
  }

  /**
   * Set trap i's base moving: kinematic in Havok, integrated by TrapBodies. Its bar follows it; the
   * balls in its cups are carried, or released if the base moves briskly (see moveBases).
   */
  private unfreezeBase(i: number): void {
    if (!this.movable || !this.baseFrozen[i]) return;
    const hk = this.hk;
    this.baseFrozen[i] = 0;
    hk.HP_Body_SetMotionType(this.basePD[i].hpBodyId, hk.MotionType.KINEMATIC);
    this.addLive(i);
    this.baseStill[i] = 0;
    this.setBarKinematic(i);
  }

  /** A base that came to rest becomes static again at its exact pose; so does its bar. */
  private freezeBase(i: number): void {
    const hk = this.hk;
    const id = this.basePD[i].hpBodyId;
    const i3 = i * 3;
    const i4 = i * 4;
    const p = this.tmpArr3A;
    const q = this.tmpQ4;
    p[0] = this.trapPos[i3]!;
    p[1] = this.trapPos[i3 + 1]!;
    p[2] = this.trapPos[i3 + 2]!;
    q[0] = this.trapQuat[i4]!;
    q[1] = this.trapQuat[i4 + 1]!;
    q[2] = this.trapQuat[i4 + 2]!;
    q[3] = this.trapQuat[i4 + 3]!;
    hk.HP_Body_SetQTransform(id, this.tmpQT);
    hk.HP_Body_SetLinearVelocity(id, this.zero3);
    hk.HP_Body_SetAngularVelocity(id, this.zero3);
    hk.HP_Body_SetMotionType(id, hk.MotionType.STATIC);
    this.baseFrozen[i] = 1;
    this.removeLive(i);
    this.bodies.clearMotion(i);
    this.trapVel[i3] = 0;
    this.trapVel[i3 + 1] = 0;
    this.trapVel[i3 + 2] = 0;
    if (this.barKinematic[i] && this.trapState[i] !== TrapState.MOVING) this.setBarStatic(i);
  }

  /** Freeze live bases that stayed at rest long enough (and are not firing). */
  private freezeRestingBases(): void {
    const live = this.liveTraps;
    for (let k = live.length - 1; k >= 0; k--) {
      const i = live[k]!;
      const st = this.trapState[i];
      if (this.baseStill[i]! < BASE_FREEZE_STILL || st === TrapState.MOVING) continue;
      if (this.zeroVelTraps.length && this.zeroVelTraps.includes(i)) continue;
      this.freezeBase(i);
    }
  }

  /** Remember the ball velocities before a Havok step. */
  private snapshotVelocities(balls: readonly number[], count: number): void {
    const v = this.ballVel;
    const pv = this.prevVel;
    for (let k = 0; k < count; k++) {
      const b3 = balls[k]! * 3;
      pv[b3] = v[b3]!;
      pv[b3 + 1] = v[b3 + 1]!;
      pv[b3 + 2] = v[b3 + 2]!;
    }
  }

  /**
   * After a Havok step: the pushes the moving bases in `traps` gave to the balls come back on them
   * (Newton's third law). A ball's impulse over the step is m·(Δv + g·h); for the balls in the
   * trap's cups it all comes from the cup; for the other balls touching the block only its
   * component along the contact normal is counted (the rest comes from the table, other balls...).
   */
  private baseBallReactions(traps: readonly number[], nTraps: number, balls: readonly number[], nBalls: number, skipBalls: Uint8Array | null, h: number): void {
    let maxTrapY = -Infinity;
    for (let t = 0; t < nTraps; t++) {
      const i = traps[t]!;
      this.riderReactions(i, h);
      const y = this.trapPos[i * 3 + 1]!;
      if (y > maxTrapY) maxTrapY = y;
    }
    const R = this.settings.ballRadius;
    const m = this.settings.ballMass;
    const gh = this.settings.gravity * h;
    const pos = this.ballPos;
    const v = this.ballVel;
    const pv = this.prevVel;
    const reach = BASE_RADIUS + R + 0.004;
    const reach2 = reach * reach;
    const maxBallY = maxTrapY + reach;
    const l = this.tmpLocal;
    const n = this.tmpArr3B;
    const at = this.tmpArr3C;
    const range = R + 0.0025;
    const mode = this.ballMode;
    const riderMark = this.riderMark;

    // Insert only low, eligible balls into the zero-allocation spatial hash, then query per live trap.
    const stamp = ++this.awakeGridStamp;
    const head = this.awakeHead;
    const hStamp = this.awakeHeadStamp;
    const next = this.awakeNext;
    let nLow = 0;
    for (let k = 0; k < nBalls; k++) {
      const b = balls[k]!;
      if ((skipBalls && skipBalls[b]) || riderMark[b] || mode[b] === BallMode.PARKED) continue;
      const b3 = b * 3;
      if (pos[b3 + 1]! > maxBallY) continue;
      const cx = Math.floor(pos[b3]! * AWAKE_INV_CELL);
      const cz = Math.floor(pos[b3 + 2]! * AWAKE_INV_CELL);
      const slot = (Math.imul(cx, 73856093) ^ Math.imul(cz, 19349663)) & AWAKE_HASH_MASK;
      next[b] = hStamp[slot] === stamp ? head[slot]! : -1;
      hStamp[slot] = stamp;
      head[slot] = b;
      nLow++;
    }
    if (nLow > 0) {
      for (let t = 0; t < nTraps; t++) {
        const i = traps[t]!;
        const tx = this.trapX[i]!;
        const ty = this.trapPos[i * 3 + 1]!;
        const tz = this.trapZ[i]!;
        const c0x = Math.floor((tx - reach) * AWAKE_INV_CELL);
        const c1x = Math.floor((tx + reach) * AWAKE_INV_CELL);
        const c0z = Math.floor((tz - reach) * AWAKE_INV_CELL);
        const c1z = Math.floor((tz + reach) * AWAKE_INV_CELL);
        for (let cx = c0x; cx <= c1x; cx++) {
          const hx = Math.imul(cx, 73856093);
          for (let cz = c0z; cz <= c1z; cz++) {
            const slot = (hx ^ Math.imul(cz, 19349663)) & AWAKE_HASH_MASK;
            if (hStamp[slot] !== stamp) continue;
            for (let b = head[slot]!; b >= 0; b = next[b]!) {
              const b3 = b * 3;
              const bx = pos[b3]!;
              const by = pos[b3 + 1]!;
              const bz = pos[b3 + 2]!;
              const dx = bx - tx;
              const dz = bz - tz;
              if (dx * dx + dz * dz > reach2 || Math.abs(by - ty) > reach) continue;
              if (!this.ballBaseContact(i, bx, by, bz, range, l, n, at)) continue;
              const jn = m * ((v[b3]! - pv[b3]!) * n[0] + (v[b3 + 1]! - pv[b3 + 1]! + gh) * n[1] + (v[b3 + 2]! - pv[b3 + 2]!) * n[2]);
              if (jn <= 0) continue;
              this.bodies.addImpulse(i, this.trapPos, this.trapQuat, at[0], at[1], at[2], -jn * n[0], -jn * n[1], -jn * n[2]);
              if (jn > BASE_WAKE_IMPULSE) this.takeMotionLineage(i, b);
            }
          }
        }
      }
    }
    for (let t = 0; t < nTraps; t++) {
      const i = traps[t]!;
      for (let k = 0; k < this.trapBallCount[i]!; k++) riderMark[this.trapBallStart[i]! + k] = 0;
    }
  }

  /**
   * Is the ball at (x, y, z) within `range` of trap i's block (wood or trigger plate)? Gives the
   * contact normal (world, from the block to the ball) and the closest point of the block (world).
   */
  private ballBaseContact(i: number, x: number, y: number, z: number, range: number, l: number[], n: number[] | Float32Array, at: number[] | Float32Array): boolean {
    this.worldToTrapLocal(i, x, y, z, l);
    const hl = TRAP.baseLength / 2;
    const hw = TRAP.baseWidth / 2;
    const top = l[0]! >= TRAP.triggerX0 && l[0]! <= TRAP.triggerX1 && Math.abs(l[2]!) <= TRAP.triggerHalfZ ? TRAP.baseHeight + TRAP.triggerThickness : TRAP.baseHeight;
    const cx = Math.max(-hl, Math.min(hl, l[0]!));
    const cy = Math.max(0, Math.min(top, l[1]!));
    const cz = Math.max(-hw, Math.min(hw, l[2]!));
    const ex = l[0]! - cx;
    const ey = l[1]! - cy;
    const ez = l[2]! - cz;
    const d = Math.sqrt(ex * ex + ey * ey + ez * ez);
    if (d > range || d < 1e-6) return false;
    const q = this.trapQuat;
    const i4 = i * 4;
    rotate(q[i4]!, q[i4 + 1]!, q[i4 + 2]!, q[i4 + 3]!, ex / d, ey / d, ez / d, n, 0);
    this.trapLocalToWorld(i, cx, cy, cz, at);
    return true;
  }

  /**
   * The balls in trap i's cups push the cups (and so the base) as the bar carries them. A ball that
   * left its cup on a moving base takes the lineage of the base's motion.
   */
  private riderReactions(i: number, h: number): void {
    const count = this.trapBallCount[i]!;
    if (!count || !this.barKinematic[i]) return;
    const R = this.settings.ballRadius;
    const m = this.settings.ballMass;
    const gh = this.settings.gravity * h;
    const seatH = TRAP.cupHeight + ballSeatHeight(R);
    const pos = this.ballPos;
    const v = this.ballVel;
    const pv = this.prevVel;
    const bp = this.tmpArr3A;
    const bq = this.tmpQ4;
    this.barQTransform(i, this.trapAngle[i]!, bp, bq);
    const seat = this.tmpArr3B;
    const at = this.tmpArr3C;
    for (let k = 0; k < count; k++) {
      const b = this.trapBallStart[i]! + k;
      if (this.ballMode[b] === BallMode.PARKED) continue;
      const zs = slotForBall(count, k) === 0 ? -TRAP.cupZ : TRAP.cupZ;
      rotate(bq[0], bq[1], bq[2], bq[3], -TRAP.cupDist, seatH, zs, seat, 0);
      const b3 = b * 3;
      const ex = pos[b3]! - bp[0] - seat[0]!;
      const ey = pos[b3 + 1]! - bp[1] - seat[1]!;
      const ez = pos[b3 + 2]! - bp[2] - seat[2]!;
      if (ex * ex + ey * ey + ez * ez > 0.006 * 0.006) {
        // thrown off its cup by the base's motion
        if (this.ballMode[b] === BallMode.RESTING && !this.frozen[b]) this.adoptHomeMotion(b, pos[b3]!, pos[b3 + 1]!, pos[b3 + 2]!);
        continue;
      }
      this.riderMark[b] = 1;
      let jx = 0;
      let jy = m * gh;
      let jz = 0;
      if (!this.frozen[b]) {
        jx = m * (v[b3]! - pv[b3]!);
        jy = m * (v[b3 + 1]! - pv[b3 + 1]! + gh);
        jz = m * (v[b3 + 2]! - pv[b3 + 2]!);
      }
      // applied at the cup, just below the ball
      rotate(bq[0], bq[1], bq[2], bq[3], -TRAP.cupDist, TRAP.cupHeight, zs, at, 0);
      this.bodies.addImpulse(i, this.trapPos, this.trapQuat, at[0] + bp[0], at[1] + bp[1], at[2] + bp[2], -jx, -jy, -jz);
    }
  }

  /** A moving ball pushed trap i's base: the base's motion is caused by that ball (if not already caused). */
  private takeMotionLineage(i: number, b: number): void {
    if (this.trapMotionGen[i]! >= 0 || this.ballGen[b]! < 0) return;
    this.trapMotionGen[i] = this.ballGen[b]!;
    this.trapMotionSource[i] = this.ballSource[b]!;
  }

  /** A ball resting in its cups was moved by its base's motion: it takes that motion's lineage. */
  private adoptHomeMotion(b: number, x: number, y: number, z: number): void {
    const home = this.ballHome[b]!;
    if (home >= 0) this.adoptTrapMotion(b, home, x, y, z);
  }

  /** A resting ball was moved by trap i (its base or bar): it takes the lineage of that trap's motion. */
  private adoptTrapMotion(b: number, i: number, x: number, y: number, z: number): void {
    if (this.trapMotionGen[i]! < 0) return;
    this.ballMode[b] = BallMode.FREE;
    this.ballGen[b] = this.trapMotionGen[i]!;
    this.ballSource[b] = this.trapMotionSource[i]!;
    this.emit(EventType.BALL_DISTURB, b, -1, this.ballSource[b]!, x, y, z, this.speed(b), this.ballGen[b]!);
  }

  /**
   * A ball hit trap i (its block, or its bar while the bar is held still): the trap gets the
   * opposite of the impulse the ball received along the contact normal. A resting trap starts
   * moving only if that push is strong enough. Contacts with the block of a moving base are counted
   * in baseBallReactions instead.
   */
  private ballPushesTrap(i: number, b: number, c: PendingContact): void {
    const b3 = b * 3;
    let nx = this.ballPos[b3]! - c.x;
    let ny = this.ballPos[b3 + 1]! - c.y;
    let nz = this.ballPos[b3 + 2]! - c.z;
    const l = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (l < 1e-6) return;
    nx /= l;
    ny /= l;
    nz /= l;
    const v = this.ballVel;
    const pv = this.prevVel;
    const h = this.ballLastH[b]!;
    const m = this.settings.ballMass;
    const jn = m * ((v[b3]! - pv[b3]!) * nx + (v[b3 + 1]! - pv[b3 + 1]! + this.settings.gravity * h) * ny + (v[b3 + 2]! - pv[b3 + 2]!) * nz);
    if (jn <= 0) return;
    if (this.baseFrozen[i]) {
      if (jn < BASE_WAKE_IMPULSE) return;
      this.unfreezeBase(i);
    }
    if (jn >= BASE_WAKE_IMPULSE) this.takeMotionLineage(i, b);
    this.bodies.addImpulse(i, this.trapPos, this.trapQuat, c.x, c.y, c.z, -jn * nx, -jn * ny, -jn * nz);
  }


  private fire(i: number): void {
    this.trapSpin[i] = this.baseHingeSpin(i);
    const start = this.trapBallStart[i]!;
    const count = this.trapBallCount[i]!;
    const p = [0, 0, 0];
    this.trapLocalToWorld(i, TRAP.pivotX, TRAP.pivotY, 0, p);
    this.emit(EventType.TRAP_FIRE, i, this.trapCause[i]!, this.trapSource[i]!, p[0]!, p[1]!, p[2]!, 1, this.trapGen[i]!);
    for (let k = 0; k < count; k++) {
      const b = start + k;
      // A ball still sitting in its cup is launched by this trap, even if it was nudged before:
      // the trap launch is then its dominant cause, so it takes the trap's lineage.
      const dx = this.ballPos[b * 3]! - this.ballSeat[b * 3]!;
      const dy = this.ballPos[b * 3 + 1]! - this.ballSeat[b * 3 + 1]!;
      const dz = this.ballPos[b * 3 + 2]! - this.ballSeat[b * 3 + 2]!;
      const inCup = dx * dx + dy * dy + dz * dz < (0.6 * this.settings.ballRadius) ** 2;
      if (this.ballMode[b] === BallMode.RESTING || inCup) {
        this.ballMode[b] = BallMode.FREE;
        this.ballGen[b] = this.trapGen[i]!;
        this.ballSource[b] = i;
        this.emit(
          EventType.BALL_RELEASE,
          b,
          i,
          -1,
          this.ballPos[b * 3]!,
          this.ballPos[b * 3 + 1]!,
          this.ballPos[b * 3 + 2]!,
          0,
          this.trapGen[i]!,
        );
      }
    }
  }

  private applyAerodynamics(dt: number): void {
    const s = this.settings;
    const area = Math.PI * s.ballRadius * s.ballRadius;
    const kd = 0.5 * s.airDensity * s.airDrag * area;
    const km = s.magnus ? 0.25 * s.airDensity * area * s.ballRadius * s.magnusCoeff : 0;
    if (kd <= 0 && km <= 0) return;
    const hk = this.hk;
    const pd = this.ballPD;
    const v = this.ballVel;
    const pos = this.ballPos;
    const mode = this.ballMode;
    const awake = this.awakeBalls;
    const imp = this.tmpArr3A;
    const loc = this.tmpArr3B;
    for (let k = 0; k < awake.length; k++) {
      const b = awake[k]!;
      if (mode[b] !== BallMode.FREE) continue;
      const b3 = b * 3;
      const vx = v[b3]!;
      const vy = v[b3 + 1]!;
      const vz = v[b3 + 2]!;
      const sp2 = vx * vx + vy * vy + vz * vz;
      if (sp2 < 0.16) continue; // sp < 0.4
      const sp = Math.sqrt(sp2);
      let fx = -kd * sp * vx;
      let fy = -kd * sp * vy;
      let fz = -kd * sp * vz;
      const id = pd[b].hpBodyId;
      if (km > 0) {
        const av = hk.HP_Body_GetAngularVelocity(id)[1];
        const wx = av[0]!;
        const wy = av[1]!;
        const wz = av[2]!;
        fx += km * (wy * vz - wz * vy);
        fy += km * (wz * vx - wx * vz);
        fz += km * (wx * vy - wy * vx);
      }
      // Clamp so drag can never reverse the velocity within one step.
      const maxImp = s.ballMass * sp * 0.5;
      let ix = fx * dt;
      let iy = fy * dt;
      let iz = fz * dt;
      const im2 = ix * ix + iy * iy + iz * iz;
      if (im2 > maxImp * maxImp) {
        const f = maxImp / Math.sqrt(im2);
        ix *= f;
        iy *= f;
        iz *= f;
      }
      imp[0] = ix;
      imp[1] = iy;
      imp[2] = iz;
      loc[0] = pos[b3]!;
      loc[1] = pos[b3 + 1]!;
      loc[2] = pos[b3 + 2]!;
      hk.HP_Body_ApplyImpulse(id, loc, imp);
    }
  }

  /** Read awake ball transforms directly from the Havok body buffer (skips frozen & parked balls). */
  private syncBalls(dt: number, skipMask: Uint8Array | null): void {
    const awake = this.awakeBalls;
    if (!awake.length) return;
    const bufAddr = this.hk.HP_World_GetBodyBuffer(this.world)[1];
    this.refreshHeap();
    const heap = this.heapF32;
    const pos = this.ballPos;
    const prev = this.ballPrev;
    const quat = this.ballQuat;
    const vel = this.ballVel;
    const offsets = this.ballOffsets;
    const lastH = this.ballLastH;
    const inv = 1 / dt;
    const enc = this.layout.enclosure;
    const limX = enc.width / 2 + 1.5;
    const limZ = enc.depth / 2 + 1.5;
    for (let k = awake.length - 1; k >= 0; k--) {
      const b = awake[k]!;
      if (skipMask && skipMask[b]) continue;
      const b3 = b * 3;
      const px0 = pos[b3]!;
      const py0 = pos[b3 + 1]!;
      const pz0 = pos[b3 + 2]!;
      prev[b3] = px0;
      prev[b3 + 1] = py0;
      prev[b3 + 2] = pz0;
      const base = (bufAddr + offsets[b]!) >> 2;
      const x = heap[base + 12]!;
      const y = heap[base + 13]!;
      const z = heap[base + 14]!;
      pos[b3] = x;
      pos[b3 + 1] = y;
      pos[b3 + 2] = z;
      const vx = (x - px0) * inv;
      const vy = (y - py0) * inv;
      const vz = (z - pz0) * inv;
      vel[b3] = vx;
      vel[b3 + 1] = vy;
      vel[b3 + 2] = vz;
      lastH[b] = dt;
      matToQuat(heap, base, quat, b * 4);
      if (this.ballMode[b] === BallMode.FREE) {
        const sp2 = vx * vx + vy * vy + vz * vz;
        if (sp2 < 4e-6) {
          if (this.ballStill[b]! < 65535) this.ballStill[b]!++;
        } else this.ballStill[b] = 0;
        if (y < -0.5 || Math.abs(x) > limX || Math.abs(z) > limZ) {
          if (b >= this.poolStart) this.park(b);
          else {
            this.ballMode[b] = BallMode.PARKED;
            this.removeAwake(b);
          }
        }
      }
    }
  }

  // ------------------------------------------------------------------ collisions

  /** Zero-allocation reader for Havok's native collision event linked list. */
  private readCollisions(world: any, worldAddr: number, lookup: Map<number, number>, skipBalls: Uint8Array | null): void {
    const hk = this.hk;
    let addr = hk.HP_World_GetCollisionEvents(world)[1];
    if (!addr) return;
    this.refreshHeap();
    const i32 = this.heapI32;
    const f32 = this.heapF32;
    const startedVal = this.startedEventVal;
    const lastH = this.ballLastH;
    const pa = this.ballPos;
    const pp = this.ballPrev;
    while (addr) {
      const o = addr >> 2;
      if (i32[o] === startedVal) {
        const va = lookup.get(i32[o + 2]!);
        const vb = lookup.get(i32[o + 18]!);
        if (va !== undefined && vb !== undefined) {
          let ka = va >>> 20;
          let ai = va & 0xfffff;
          let ko = vb >>> 20;
          let oi = vb & 0xfffff;
          if (ka !== 0) {
            if (ko !== 0) {
              addr = hk.HP_World_GetNextCollisionEvent(worldAddr, addr);
              continue;
            }
            const tk = ka;
            ka = ko;
            ko = tk;
            const ti = ai;
            ai = oi;
            oi = ti;
          }
          if (!skipBalls || !skipBalls[ai]) {
            const nx = f32[o + 13]!;
            const ny = f32[o + 14]!;
            const nz = f32[o + 15]!;
            const ai3 = ai * 3;
            const invA = 1 / lastH[ai]!;
            let vx = (pa[ai3]! - pp[ai3]!) * invA;
            let vy = (pa[ai3 + 1]! - pp[ai3 + 1]!) * invA;
            let vz = (pa[ai3 + 2]! - pp[ai3 + 2]!) * invA;
            const sa = Math.sqrt(vx * vx + vy * vy + vz * vz);
            let so = 0;
            if (ko === 0) {
              const oi3 = oi * 3;
              const invO = 1 / lastH[oi]!;
              const ox = (pa[oi3]! - pp[oi3]!) * invO;
              const oy = (pa[oi3 + 1]! - pp[oi3 + 1]!) * invO;
              const oz = (pa[oi3 + 2]! - pp[oi3 + 2]!) * invO;
              so = Math.sqrt(ox * ox + oy * oy + oz * oz);
              vx -= ox;
              vy -= oy;
              vz -= oz;
            } else if (ko === 1) {
              // impact speed relative to the (possibly moving) trap base
              const t3 = oi * 3;
              vx -= this.trapVel[t3]!;
              vy -= this.trapVel[t3 + 1]!;
              vz -= this.trapVel[t3 + 2]!;
            }
            const speed = Math.abs(vx * nx + vy * ny + vz * nz);
            if (this.pendingCount >= this.pending.length) {
              this.pending.push({ ball: 0, kind: 0, other: 0, speed: 0, sa: 0, so: 0, x: 0, y: 0, z: 0 });
            }
            const pc = this.pending[this.pendingCount++]!;
            pc.ball = ai;
            pc.kind = ko;
            pc.other = oi;
            pc.speed = speed;
            pc.sa = sa;
            pc.so = so;
            pc.x = f32[o + 10]!;
            pc.y = f32[o + 11]!;
            pc.z = f32[o + 12]!;
          }
        }
      }
      addr = hk.HP_World_GetNextCollisionEvent(worldAddr, addr);
    }
  }

  private processContacts(): void {
    const s = this.settings;
    for (let k = 0; k < this.pendingCount; k++) {
      const c = this.pending[k]!;
      const b = c.ball;
      if (this.ballMode[b] === BallMode.PARKED) continue;
      this.totalCollisions++;
      this.ballCollisions[b]!++;
      switch (c.kind) {
        case 0: {
          const o = c.other;
          this.ballBallCollisions++;
          this.ballCollisions[o]!++;
          // Causality: the slower ball of a significant impact takes the lineage of the faster one
          // (its motion now comes from that impact).
          if (c.sa >= c.so) this.disturb(o, b, c.so, c.sa, c);
          else this.disturb(b, o, c.sa, c.so, c);
          if (c.speed >= MIN_LOGGED_IMPACT) this.emit(EventType.BALL_BALL, b, o, -1, c.x, c.y, c.z, c.speed, this.ballGen[b]!);
          break;
        }
        case 1:
        case 3: {
          const trap = c.other;
          const part = c.kind === 3 ? TrapPart.BAR : this.onTriggerPlate(trap, c.x, c.y, c.z) ? TrapPart.TRIGGER : TrapPart.BASE;
          if (c.speed >= MIN_LOGGED_IMPACT || part === TrapPart.TRIGGER) {
            this.emit(EventType.BALL_TRAP, b, trap, part, c.x, c.y, c.z, c.speed, this.ballGen[b]!);
          }
          if (part === TrapPart.BAR) this.struckByBar(b, trap, c);
          if (this.movable) {
            const st = this.trapState[trap];
            if (part !== TrapPart.BAR ? this.baseFrozen[trap] : st !== TrapState.MOVING && this.ballHome[b] !== trap) {
              this.ballPushesTrap(trap, b, c);
            }
          }
          const thr = s.sensitivity * this.trapSens[trap]!;
          if (part === TrapPart.TRIGGER && c.speed >= thr) this.activate(trap, b, c.speed);
          else if (part === TrapPart.BASE && s.baseTriggers && c.speed >= thr * 2.5) this.activate(trap, b, c.speed);
          break;
        }
        case 4:
          if (c.speed >= MIN_LOGGED_IMPACT) this.emit(EventType.BALL_FLOOR, b, -1, -1, c.x, c.y, c.z, c.speed, this.ballGen[b]!);
          break;
        default:
          if (c.speed >= MIN_LOGGED_IMPACT)
            this.emit(EventType.BALL_WALL, b, c.other, -1, c.x, c.y, c.z, c.speed, this.ballGen[b]!);
      }
      // A ball still resting in its cups that touched anything but its own bar was moved either by
      // the moving trap it touched (a neighbour's bar or base) or by its own base.
      if (this.ballMode[b] === BallMode.RESTING && !(c.kind === 3 && c.other === this.ballHome[b])) {
        if ((c.kind === 1 || c.kind === 3) && c.other !== this.ballHome[b]) this.adoptTrapMotion(b, c.other, c.x, c.y, c.z);
        if (this.ballMode[b] === BallMode.RESTING) this.adoptHomeMotion(b, c.x, c.y, c.z);
      }
    }
    this.pendingCount = 0;
  }

  /** Is a contact point (world) on the trigger plate of trap i (top face or its edges)? */
  private onTriggerPlate(i: number, x: number, y: number, z: number): boolean {
    const l = this.tmpLocal;
    this.worldToTrapLocal(i, x, y, z, l);
    const tol = 0.002;
    return (
      l[1]! > TRAP.baseHeight - 0.0008 &&
      l[0]! > TRAP.triggerX0 - tol &&
      l[0]! < TRAP.triggerX1 + tol &&
      Math.abs(l[2]!) < TRAP.triggerHalfZ + tol
    );
  }

  private disturb(target: number, hitter: number, targetSpeed: number, hitterSpeed: number, c: PendingContact): void {
    if (this.ballMode[hitter] !== BallMode.FREE || this.ballGen[hitter]! < 0) return;
    // Gentle contacts (balls settling against each other) do not transfer lineage.
    if (c.speed < DISTURB_MIN_SPEED) return;
    const mode = this.ballMode[target];
    if (mode !== BallMode.RESTING && !(mode === BallMode.FREE && targetSpeed < 0.5 * hitterSpeed)) return;
    if (mode === BallMode.FREE && this.ballGen[target] === this.ballGen[hitter] && this.ballSource[target] === this.ballSource[hitter]) return;
    this.ballMode[target] = BallMode.FREE;
    this.ballGen[target] = this.ballGen[hitter]!;
    this.ballSource[target] = this.ballSource[hitter]!;
    this.emit(EventType.BALL_DISTURB, target, hitter, this.ballSource[hitter]!, c.x, c.y, c.z, c.speed, this.ballGen[target]!);
  }

  // ------------------------------------------------------------------ frozen resting balls

  private freezeRestingBalls(): void {
    const hk = this.hk;
    this.frozen = new Uint8Array(this.nBalls);
    this.frozenCellIdx = new Int32Array(this.nBalls).fill(-1);
    this.thawedAt = new Float32Array(this.nBalls);
    this.thawed = [];
    const enc = this.layout.enclosure;
    this.fGridX0 = Math.floor((-enc.width / 2 - 1.6) * FROZEN_INV_CELL) - 1;
    this.fGridZ0 = Math.floor((-enc.depth / 2 - 1.6) * FROZEN_INV_CELL) - 1;
    this.fGridW = Math.max(1, Math.floor((enc.width / 2 + 1.6) * FROZEN_INV_CELL) - this.fGridX0 + 2);
    this.fGridH = Math.max(1, Math.floor((enc.depth / 2 + 1.6) * FROZEN_INV_CELL) - this.fGridZ0 + 2);
    this.frozenCells = new Array(this.fGridW * this.fGridH);
    this.frozenCount = 0;
    this.ballSeatY = 0;
    if (!hk.HP_Body_SetActivationControl || !hk.ActivationControl) return;
    for (let b = 0; b < this.nTrapBalls; b++) {
      if (this.ballMode[b] !== BallMode.RESTING) continue;
      this.freeze(b);
    }
  }

  private freeze(b: number): void {
    const hk = this.hk;
    const id = this.ballPD[b].hpBodyId;
    hk.HP_Body_SetLinearVelocity(id, this.zero3);
    hk.HP_Body_SetAngularVelocity(id, this.zero3);
    hk.HP_Body_SetActivationControl(id, hk.ActivationControl.ALWAYS_INACTIVE);
    this.frozen[b] = 1;
    this.frozenCount++;
    this.removeAwake(b);
    this.ballVel[b * 3] = 0;
    this.ballVel[b * 3 + 1] = 0;
    this.ballVel[b * 3 + 2] = 0;
    this.ballSeatY = Math.max(this.ballSeatY, this.ballPos[b * 3 + 1]!);
    let fcx = Math.floor(this.ballPos[b * 3]! * FROZEN_INV_CELL) - this.fGridX0;
    if (fcx < 0) fcx = 0;
    else if (fcx >= this.fGridW) fcx = this.fGridW - 1;
    let fcz = Math.floor(this.ballPos[b * 3 + 2]! * FROZEN_INV_CELL) - this.fGridZ0;
    if (fcz < 0) fcz = 0;
    else if (fcz >= this.fGridH) fcz = this.fGridH - 1;
    const key = fcz * this.fGridW + fcx;
    const prevKey = this.frozenCellIdx[b]!;
    if (prevKey !== key) {
      if (prevKey >= 0) {
        const old = this.frozenCells[prevKey];
        if (old) {
          const at = old.indexOf(b);
          if (at >= 0) {
            const last = old.pop()!;
            if (at < old.length) old[at] = last;
          }
        }
      }
      let list = this.frozenCells[key];
      if (!list) this.frozenCells[key] = list = [];
      list.push(b);
      this.frozenCellIdx[b] = key;
    }
  }

  /** Freeze FREE balls that have come to rest on the floor/bases (woken by proximity in wakeNearby). */
  private freezeSettledFloorBalls(): void {
    if (!this.hk.HP_Body_SetActivationControl || !this.hk.ActivationControl) return;
    const awake = this.awakeBalls;
    const pos = this.ballPos;
    const R = this.settings.ballRadius;
    for (let k = awake.length - 1; k >= 0; k--) {
      const b = awake[k]!;
      if (this.ballMode[b] !== BallMode.FREE || this.ballStill[b]! < FLOOR_FREEZE_STILL) continue;
      // Don't freeze if near an active swinging trap
      const bx = pos[b * 3]!;
      const bz = pos[b * 3 + 2]!;
      let nearActive = false;
      for (let r = 0; r < this.activeTraps.length; r++) {
        const ti = this.activeTraps[r]!;
        const dx = bx - this.trapX[ti]!;
        const dz = bz - this.trapZ[ti]!;
        const lim = TRAP.cupDist + 2 * R + 0.05;
        if (dx * dx + dz * dz < lim * lim) {
          nearActive = true;
          break;
        }
      }
      if (!nearActive) this.freeze(b);
    }
  }

  /** Refreeze precautionary wake-ups that left the ball untouched on its seat. */
  private refreeze(): void {
    let w = 0;
    const seat = this.ballSeat;
    for (let i = 0; i < this.thawed.length; i++) {
      const b = this.thawed[i]!;
      if (this.frozen[b] || this.ballMode[b] !== BallMode.RESTING) continue;
      // a ball riding on a base that may still move stays simulated
      const home = this.ballHome[b]!;
      if (home >= 0 && !this.baseFrozen[home] && this.movable) {
        this.thawed[w++] = b;
        continue;
      }
      const dx = this.ballPos[b * 3]! - seat[b * 3]!;
      const dy = this.ballPos[b * 3 + 1]! - seat[b * 3 + 1]!;
      const dz = this.ballPos[b * 3 + 2]! - seat[b * 3 + 2]!;
      const still = this.speed(b) < 0.005 && dx * dx + dy * dy + dz * dz < 4e-6;
      if (still && this.time - this.thawedAt[b]! > 0.04) this.freeze(b);
      else this.thawed[w++] = b;
    }
    this.thawed.length = w;
  }

  /** Return a frozen ball to normal simulation (idempotent). */
  private unfreeze(b: number): void {
    if (!this.frozen[b]) return;
    this.frozen[b] = 0;
    this.frozenCount--;
    this.addAwake(b);
    const hk = this.hk;
    const id = this.ballPD[b].hpBodyId;
    hk.HP_Body_SetActivationControl(id, hk.ActivationControl.SIMULATION_CONTROLLED);
    hk.HP_Body_SetActivationState(id, hk.ActivationState.ACTIVE);
    this.thawedAt[b] = this.time;
    if (this.ballMode[b] === BallMode.RESTING) this.thawed.push(b);
    else this.ballStill[b] = 0;
  }

  /** Unfreeze every frozen ball within `r` of (x, z) (and below height y + r). */
  private wakeAround(x: number, y: number, z: number, r: number, skipHome = -1): void {
    if (y - r > this.ballSeatY) return;
    const x0 = this.fGridX0;
    const z0 = this.fGridZ0;
    const w = this.fGridW;
    const h = this.fGridH;
    let c0x = Math.floor((x - r) * FROZEN_INV_CELL) - x0;
    let c1x = Math.floor((x + r) * FROZEN_INV_CELL) - x0;
    let c0z = Math.floor((z - r) * FROZEN_INV_CELL) - z0;
    let c1z = Math.floor((z + r) * FROZEN_INV_CELL) - z0;
    if (c0x < 0) c0x = 0;
    if (c1x >= w) c1x = w - 1;
    if (c0z < 0) c0z = 0;
    if (c1z >= h) c1z = h - 1;
    const r2 = r * r;
    const pos = this.ballPos;
    const cells = this.frozenCells;
    const frozen = this.frozen;
    const cellIdx = this.frozenCellIdx;
    for (let cz = c0z; cz <= c1z; cz++) {
      const row = cz * w;
      for (let cx = c0x; cx <= c1x; cx++) {
        const cellKey = row + cx;
        const list = cells[cellKey];
        if (!list || !list.length) continue;
        for (let i = list.length - 1; i >= 0; i--) {
          const b = list[i]!;
          if (!frozen[b]) {
            if (cellIdx[b] === cellKey) cellIdx[b] = -1;
            const last = list.pop()!;
            if (i < list.length) list[i] = last;
            continue;
          }
          if (skipHome >= 0 && this.ballHome[b] === skipHome && this.ballMode[b] === BallMode.RESTING) continue;
          const b3 = b * 3;
          const dx = pos[b3]! - x;
          const dy = pos[b3 + 1]! - y;
          const dz = pos[b3 + 2]! - z;
          if (dx * dx + dy * dy + dz * dz <= r2) {
            this.unfreeze(b);
            cellIdx[b] = -1;
            const last = list.pop()!;
            if (i < list.length) list[i] = last;
          }
        }
      }
    }
  }

  /** Before a step: unfreeze cradled/settled balls that a moving ball or a swinging bar could reach during it. */
  private wakeNearby(dt: number): void {
    const R = this.settings.ballRadius;
    const awake = this.awakeBalls;
    const pos = this.ballPos;
    const vel = this.ballVel;
    const mode = this.ballMode;
    // Snapshot length so balls woken during this loop don't trigger redundant sweeps.
    const nAwake = awake.length;
    for (let k = 0; k < nAwake; k++) {
      const b = awake[k]!;
      if (mode[b] !== BallMode.FREE) continue;
      const b3 = b * 3;
      const vx = vel[b3]!;
      const vy = vel[b3 + 1]!;
      const vz = vel[b3 + 2]!;
      const sp2 = vx * vx + vy * vy + vz * vz;
      // a ball at rest next to frozen ones does not disturb them (else they wake each other forever)
      if (sp2 < 4e-6) continue;
      const reach = Math.sqrt(sp2) * dt * 2 + 2 * R + WAKE_MARGIN;
      // sweep: test the middle of the step's path with a radius covering both ends
      const cx = pos[b3]! + vx * dt * 0.5;
      const cy = pos[b3 + 1]! + vy * dt * 0.5;
      const cz = pos[b3 + 2]! + vz * dt * 0.5;
      this.wakeAround(cx, cy, cz, reach);
    }
    // a moving base can reach the cradled balls of its neighbours
    const live = this.liveTraps;
    const tbv = this.bodies.v;
    const tbw = this.bodies.w;
    const slowV2 = BASE_SLOW_V * BASE_SLOW_V;
    const slowW2 = BASE_SLOW_W * BASE_SLOW_W;
    for (let k = 0; k < live.length; k++) {
      const i = live[k]!;
      const st = this.trapState[i];
      if (this.baseStill[i]! > 0 && st !== TrapState.MOVING) continue;
      const i3 = i * 3;
      const vx = this.trapVel[i3]!,
        vy = this.trapVel[i3 + 1]!,
        vz = this.trapVel[i3 + 2]!;
      const travel = Math.sqrt(vx * vx + vy * vy + vz * vz) * dt * 2;
      const y = this.trapPos[i3 + 1]! + 0.01;
      // Settled bases+bars fit within BASE_RADIUS; cocked traps extend out to the cups.
      const baseR = st === TrapState.SETTLED ? BASE_RADIUS : COCKED_TRAP_RADIUS;
      // Slow non-firing traps carry their own frozen cup balls (moveBases -> carryCupBalls).
      const carryOwn =
        st === TrapState.READY &&
        tbv[i3]! * tbv[i3]! + tbv[i3 + 1]! * tbv[i3 + 1]! + tbv[i3 + 2]! * tbv[i3 + 2]! <= slowV2 &&
        tbw[i3]! * tbw[i3]! + tbw[i3 + 1]! * tbw[i3 + 1]! + tbw[i3 + 2]! * tbw[i3 + 2]! <= slowW2;
      this.wakeAround(this.trapX[i]!, y, this.trapZ[i]!, baseR + R + travel + WAKE_MARGIN, carryOwn ? i : -1);
    }
    for (let r = 0; r < this.activeTraps.length; r++) {
      const i = this.activeTraps[r]!;
      // a swinging bar (pivot to cup tip ≈ 6 cm) can reach balls around its trap
      this.wakeAround(this.trapX[i]!, TRAP.pivotY, this.trapZ[i]!, TRAP.cupDist + 2 * R + 0.03);
    }
  }

  /** A ball hit by a swinging bar is thrown by that trap: it takes the trap's lineage. */
  private struckByBar(b: number, trap: number, c: PendingContact): void {
    const st = this.trapState[trap];
    if (st !== TrapState.ACTIVATED && st !== TrapState.MOVING) return;
    const g = this.trapGen[trap]!;
    if (g < 0 || (this.ballGen[b] === g && this.ballSource[b] === trap)) return;
    this.ballMode[b] = BallMode.FREE;
    this.ballGen[b] = g;
    this.ballSource[b] = trap;
    this.emit(EventType.BALL_DISTURB, b, -1, trap, c.x, c.y, c.z, c.speed, g);
  }

  private activate(trap: number, ball: number, speed: number): void {
    if (this.trapState[trap] !== TrapState.READY) return;
    let gen = this.ballGen[ball]!;
    let source = this.ballSource[ball]!;
    if (gen < 0) {
      // Should never happen: every moving ball carries a lineage. Counted by the tests.
      this.uncausedActivations++;
      gen = 0;
      source = -1;
    }
    const g = gen + 1;
    this.trapState[trap] = TrapState.ACTIVATED;
    this.trapTimer[trap] = this.settings.triggerDelay;
    for (let k = 0; k < this.trapBallCount[trap]!; k++) this.unfreeze(this.trapBallStart[trap]! + k);
    this.trapCause[trap] = ball;
    this.trapSource[trap] = source === LAUNCHER_SOURCE ? -1 : source;
    this.trapGen[trap] = g;
    if (this.trapMotionGen[trap]! < 0) {
      this.trapMotionGen[trap] = g;
      this.trapMotionSource[trap] = trap;
    }
    this.trapActivatedAt[trap] = this.time;
    this.activatedCount++;
    this.readyCount--;
    if (g > this.maxGeneration) this.maxGeneration = g;
    if (this.firstActivationTime < 0) this.firstActivationTime = this.time;
    this.lastActivationTime = this.time;
    this.activeTraps.push(trap);
    const p = [0, 0, 0];
    this.trapLocalToWorld(trap, (TRAP.triggerX0 + TRAP.triggerX1) / 2, TRAP.baseHeight, 0, p);
    this.emit(EventType.ACTIVATION, trap, ball, this.trapSource[trap]!, p[0]!, p[1]!, p[2]!, speed, g);
  }

  private emit(type: number, a: number, b: number, c: number, x: number, y: number, z: number, v: number, g: number): void {
    const i = this.events.push(type as never, this.time, a, b, c, x, y, z, v, g);
    for (const l of this.listeners) l(this, i);
  }

  // ------------------------------------------------------------------ queries

  /** Balls in free flight (not resting, not parked) with noticeable speed and off the floor. */
  countAirborne(): number {
    let n = 0;
    const r = this.settings.ballRadius;
    for (let b = 0; b < this.nBalls; b++) {
      if (this.ballMode[b] !== BallMode.FREE) continue;
      const y = this.ballPos[b * 3 + 1]!;
      if (y > r + 0.03 && this.speed(b) > 0.15) n++;
    }
    return n;
  }

  speed(b: number): number {
    const v = this.ballVel;
    const b3 = b * 3;
    const vx = v[b3]!,
      vy = v[b3 + 1]!,
      vz = v[b3 + 2]!;
    return Math.sqrt(vx * vx + vy * vy + vz * vz);
  }

  /** True once nothing moves anymore (no active actuators and every free ball is still). */
  isSettled(): boolean {
    if (this.activeTraps.length || this.zeroVelTraps.length) return false;
    if (this.nextLaunch < this.launches.length) return false;
    if (this.liveTraps.length) return false;
    for (let b = 0; b < this.nBalls; b++) {
      if (this.ballMode[b] === BallMode.FREE && !this.frozen[b] && this.ballStill[b]! < 60) return false;
    }
    return true;
  }

  pendingLaunches(): number {
    return this.launches.length - this.nextLaunch;
  }

  /** Ray cast against static geometry and bars (used by the launcher trajectory preview). */
  raycast(from: Vector3, to: Vector3): { hit: boolean; point: Vector3; normal: Vector3 } {
    const res = new PhysicsRaycastResult();
    (this.scene.getPhysicsEngine() as PhysicsEngineV2).raycastToRef(from, to, res, {
      collideWith: Group.BASE | Group.TRIGGER | Group.BAR | Group.ENV,
    } as never);
    return {
      hit: res.hasHit,
      point: res.hitPointWorld.clone(),
      normal: res.hitNormalWorld.clone(),
    };
  }

  numBodies(): number {
    return this.plugin ? this.plugin.numBodies : 0;
  }

  disposeWorld(): void {
    this.disposeLaunchWorld();
    if (this.settledBaseShape) {
      this.settledBaseShape.dispose();
      this.settledBaseShape = null;
      this.settledBaseShapeId = null;
    }
    if (this.settledBarShape) {
      this.settledBarShape.dispose();
      this.settledBarShape = null;
      this.settledBarShapeId = null;
    }
    if (this.scene) {
      this.scene.dispose();
    }
    this.floorBody = null;
    this.wallBodies = [];
    this.ballPD = [];
    this.basePD = [];
    this.barPD = [];
    this.liveTraps = [];
    this.world = null;
    this.bodyLookup.clear();
    this.heapBuf = null;
    this.awakeBalls = [];
  }

  private disposeLaunchWorld(): void {
    if (!this.launchWorld) return;
    const hk = this.hk;
    for (const b of this.lwEnvBodies) {
      hk.HP_World_RemoveBody(this.launchWorld, b);
      hk.HP_Body_Release(b);
    }
    for (const b of this.lwBallPool) hk.HP_Body_Release(b);
    for (const b of this.lwBasePool) hk.HP_Body_Release(b);
    for (const b of this.lwBarPool) hk.HP_Body_Release(b);
    hk.HP_World_Release(this.launchWorld);
    this.launchWorld = null;
    this.launchWorldAddr = 0;
    this.lwEnvBodies = [];
    this.lwBallPool = [];
    this.lwBasePool = [];
    this.lwBarPool = [];
    this.lwBaseSimple = new Uint8Array(0);
    this.lwBarSimple = new Uint8Array(0);
    this.lwLookup.clear();
    this.lwBarMap.clear();
  }

  dispose(): void {
    this.disposeWorld();
    this.listeners.clear();
  }
}

/** Babylon-convention rotation matrix (row-major basis rows) at heap[o..] → quaternion. */
function matToQuat(m: Float32Array, o: number, out: Float32Array, oo: number): void {
  const m11 = m[o]!,
    m12 = m[o + 4]!,
    m13 = m[o + 8]!;
  const m21 = m[o + 1]!,
    m22 = m[o + 5]!,
    m23 = m[o + 9]!;
  const m31 = m[o + 2]!,
    m32 = m[o + 6]!,
    m33 = m[o + 10]!;
  const trace = m11 + m22 + m33;
  let x: number, y: number, z: number, w: number;
  if (trace > 0) {
    const s = 0.5 / Math.sqrt(trace + 1.0);
    w = 0.25 / s;
    x = (m32 - m23) * s;
    y = (m13 - m31) * s;
    z = (m21 - m12) * s;
  } else if (m11 > m22 && m11 > m33) {
    const s = 2.0 * Math.sqrt(1.0 + m11 - m22 - m33);
    w = (m32 - m23) / s;
    x = 0.25 * s;
    y = (m12 + m21) / s;
    z = (m13 + m31) / s;
  } else if (m22 > m33) {
    const s = 2.0 * Math.sqrt(1.0 + m22 - m11 - m33);
    w = (m13 - m31) / s;
    x = (m12 + m21) / s;
    y = 0.25 * s;
    z = (m23 + m32) / s;
  } else {
    const s = 2.0 * Math.sqrt(1.0 + m33 - m11 - m22);
    w = (m21 - m12) / s;
    x = (m13 + m31) / s;
    y = (m23 + m32) / s;
    z = 0.25 * s;
  }
  out[oo] = x;
  out[oo + 1] = y;
  out[oo + 2] = z;
  out[oo + 3] = w;
}

function randomQuat(rng: Rng, out: Float32Array, o: number): void {
  const u1 = rng.next();
  const u2 = rng.next() * Math.PI * 2;
  const u3 = rng.next() * Math.PI * 2;
  const a = Math.sqrt(1 - u1);
  const b = Math.sqrt(u1);
  out[o] = a * Math.sin(u2);
  out[o + 1] = a * Math.cos(u2);
  out[o + 2] = b * Math.sin(u3);
  out[o + 3] = b * Math.cos(u3);
}

/** Rotate vector v by unit quaternion q (Hamilton convention, matches Babylon/Havok) into out[o..o+2]. */
function rotate(
  qx: number,
  qy: number,
  qz: number,
  qw: number,
  vx: number,
  vy: number,
  vz: number,
  out: Float32Array | number[],
  o: number,
): void {
  // t = 2 q.xyz × v ; v' = v + w t + q.xyz × t
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  out[o] = vx + qw * tx + (qy * tz - qz * ty);
  out[o + 1] = vy + qw * ty + (qz * tx - qx * tz);
  out[o + 2] = vz + qw * tz + (qx * ty - qy * tx);
}
