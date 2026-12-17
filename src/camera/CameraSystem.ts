import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { Application } from "../app/Application";
import type { CameraKey } from "../app/Project";
import { EventType } from "../core/types";
import type { Recording } from "../replay/Recording";

export type CameraMode =
  | "orbit"
  | "top"
  | "front"
  | "side"
  | "iso"
  | "turntable"
  | "follow"
  | "chase"
  | "pov"
  | "trap"
  | "low"
  | "crane"
  | "handheld"
  | "macro"
  | "director"
  | "keyframes";

export const CAMERA_MODES: [CameraMode, string, string][] = [
  ["orbit", "Free orbit", "Mouse-controlled orbit camera"],
  ["top", "Top (ortho)", "Orthographic view from above"],
  ["front", "Front", "Fixed front elevation"],
  ["side", "Side", "Fixed side elevation"],
  ["iso", "Isometric", "High three-quarter view"],
  ["turntable", "Turntable", "Slow automatic orbit around the experiment"],
  ["follow", "Follow action", "Tracks the centroid of recent activations"],
  ["chase", "Ball chase", "Follows the most energetic airborne ball"],
  ["pov", "Ball POV", "Rides along with a flying ball"],
  ["trap", "Trap cam", "Low camera beside the next trap to fire"],
  ["low", "Low angle", "Ground-level dolly along the front"],
  ["crane", "Crane", "Rises from table level to a high wide shot"],
  ["handheld", "Handheld", "Follow-action with handheld shake"],
  ["macro", "Macro", "Tight close-up of the latest activation"],
  ["director", "Auto director", "Automatic shot selection, cuts and speed ramps"],
  ["keyframes", "Keyframes", "Your manual camera timeline"],
];

export interface Shot {
  t0: number;
  t1: number;
  mode: Exclude<CameraMode, "director" | "keyframes" | "orbit" | "top">;
  /** Playback speed multiplier during the shot. */
  speed: number;
  label: string;
  /** Subject (ball or trap index) when relevant. */
  subject?: number;
  seed: number;
}

export interface DirectorStyle {
  id: string;
  label: string;
  minShot: number;
  maxShot: number;
  slowmo: number;
  peakSlowmo: number;
  shake: number;
  modes: Shot["mode"][];
  dof: boolean;
}

export const DIRECTOR_STYLES: DirectorStyle[] = [
  {
    id: "documentary",
    label: "Documentary",
    minShot: 2.2,
    maxShot: 4.5,
    slowmo: 0.35,
    peakSlowmo: 0.6,
    shake: 0.15,
    modes: ["follow", "crane", "low", "iso", "turntable"],
    dof: false,
  },
  {
    id: "action",
    label: "Action",
    minShot: 0.9,
    maxShot: 2,
    slowmo: 0.12,
    peakSlowmo: 0.25,
    shake: 0.6,
    modes: ["handheld", "chase", "low", "trap", "macro", "follow"],
    dof: true,
  },
  {
    id: "science",
    label: "Scientific",
    minShot: 3,
    maxShot: 8,
    slowmo: 1,
    peakSlowmo: 1,
    shake: 0,
    modes: ["iso", "front", "side", "follow"],
    dof: false,
  },
  {
    id: "dreamy",
    label: "Dreamy slow motion",
    minShot: 3,
    maxShot: 6,
    slowmo: 0.1,
    peakSlowmo: 0.2,
    shake: 0.05,
    modes: ["turntable", "crane", "macro", "low"],
    dof: true,
  },
];

interface Pose {
  pos: Vector3;
  target: Vector3;
  fov: number;
}

/**
 * Camera manager: drives the cinematic FreeCamera from the recording at the playhead (so cameras
 * replay deterministically when scrubbing), builds automatic shot lists and plays keyframes.
 */
export class CameraSystem {
  mode: CameraMode = "orbit";
  style: DirectorStyle = DIRECTOR_STYLES[0]!;
  shots: Shot[] = [];
  /** Shake amount for handheld (0..1). */
  shake = 0.35;
  /** Apply the director's speed ramps to playback. */
  speedRamps = true;
  private smoothTarget = new Vector3(0, 0.05, 0);
  private smoothPos = new Vector3(1, 0.5, -1);
  private lastT = -1;
  private chaseBall = -1;
  private analyzedFor: Recording | null = null;
  private analyzedEvents = -1;
  private listeners: (() => void)[] = [];

  constructor(private app: Application) {
    app.cameraHooks.add((t, dt) => this.update(t, dt));
    app.on("rebuild", () => this.invalidate());
  }

  onChange(fn: () => void): void {
    this.listeners.push(fn);
  }

  private changed(): void {
    this.listeners.forEach((f) => f());
  }

  setMode(m: CameraMode): void {
    this.mode = m;
    const sm = this.app.sm;
    if (m === "orbit") sm.scene.activeCamera = sm.orbit;
    else if (m === "top") {
      sm.scene.activeCamera = sm.top;
      const enc = this.app.recording?.header.layout.enclosure ?? this.app.project.layout.enclosure;
      const half = Math.max(enc.width, enc.depth) * 0.6;
      const aspect = sm.engine.getRenderWidth() / Math.max(1, sm.engine.getRenderHeight());
      sm.top.orthoTop = half;
      sm.top.orthoBottom = -half;
      sm.top.orthoLeft = -half * aspect;
      sm.top.orthoRight = half * aspect;
    } else sm.scene.activeCamera = sm.cine;
    if (m === "director") this.ensureShots();
    this.app.playback.speedCurve =
      m === "director" && this.speedRamps ? (t) => this.speedAt(t) : m === "keyframes" ? (t) => keySpeed(this.keys, t) : null;
    this.lastT = -1;
    this.changed();
  }

  cycle(): void {
    const order: CameraMode[] = ["orbit", "director", "follow", "chase", "low", "crane", "macro", "top"];
    const i = order.indexOf(this.mode);
    this.setMode(order[(i + 1) % order.length]!);
  }

  get keys(): CameraKey[] {
    return this.app.project.cameraKeys;
  }

  invalidate(): void {
    this.analyzedFor = null;
    this.shots = [];
    this.chaseBall = -1;
    if (this.mode === "director") this.ensureShots();
  }

  /** (Re)build the shot list when the recording gained new events. */
  ensureShots(force = false): void {
    const rec = this.app.recording;
    if (!rec) return;
    if (!force && rec === this.analyzedFor && rec.events.count === this.analyzedEvents) return;
    this.analyzedFor = rec;
    this.analyzedEvents = rec.events.count;
    this.shots = buildShotList(rec, this.style);
    this.changed();
  }

  speedAt(t: number): number {
    const s = this.shots;
    if (!s.length) return 1;
    let i = s.findIndex((x) => t >= x.t0 && t < x.t1);
    if (i < 0) i = t < s[0]!.t0 ? 0 : s.length - 1;
    const cur = s[i]!;
    // Ease speed changes over 0.15 s of recording time around cuts.
    const blend = 0.15;
    if (i > 0 && t - cur.t0 < blend) {
      const k = (t - cur.t0) / blend;
      return lerp(s[i - 1]!.speed, cur.speed, smooth(k));
    }
    return cur.speed;
  }

  shotAt(t: number): Shot | null {
    return this.shots.find((x) => t >= x.t0 && t < x.t1) ?? this.shots[this.shots.length - 1] ?? null;
  }

  // ------------------------------------------------------------------ keyframes

  /** Capture the current view as a keyframe at the playhead. */
  addKey(): CameraKey {
    const sm = this.app.sm;
    const cam = sm.scene.activeCamera!;
    const target = cam === sm.orbit ? sm.orbit.target.clone() : cam === sm.cine ? sm.cine.getTarget().clone() : this.smoothTarget.clone();
    const pos = cam.globalPosition.clone();
    const key: CameraKey = {
      t: this.app.playback.t,
      pos: [pos.x, pos.y, pos.z],
      target: [target.x, target.y, target.z],
      fov: cam.fov,
      roll: 0,
      focus: Vector3.Distance(pos, target),
      aperture: sm.post.fStop,
      speed: 1,
      curve: "smooth",
    };
    const keys = this.keys;
    const existing = keys.findIndex((k) => Math.abs(k.t - key.t) < 1e-3);
    if (existing >= 0) keys[existing] = key;
    else keys.push(key);
    keys.sort((a, b) => a.t - b.t);
    this.changed();
    return key;
  }

  removeKey(i: number): void {
    this.keys.splice(i, 1);
    this.changed();
  }

  // ------------------------------------------------------------------ per-frame

  private update(t: number, dtWall: number): void {
    const m = this.mode;
    if (m === "orbit" || m === "top") return;
    const rec = this.app.recording;
    if (!rec) return;
    const cam = this.app.sm.cine;
    // Large jumps (seek, scrub, cuts) snap instead of smoothing.
    const jump = this.lastT < 0 || Math.abs(t - this.lastT) > 0.25;
    this.lastT = t;
    let pose: Pose | null = null;
    let shake = 0;
    let shotMode: Shot["mode"] | null = null;
    let seed = 0;
    let local = 0;
    let dur = 1;
    let subject: number | undefined;
    if (m === "keyframes") pose = keyPose(this.keys, t);
    else if (m === "director") {
      this.ensureShots();
      const s = this.shotAt(t);
      if (s) {
        shotMode = s.mode;
        seed = s.seed;
        local = t - s.t0;
        dur = Math.max(0.1, s.t1 - s.t0);
        subject = s.subject;
        shake = s.mode === "handheld" ? Math.max(0.3, this.style.shake) : this.style.shake * 0.3;
        // A new shot is a cut: snap.
        if (local < 0.02) this.lastT = -1;
      }
    } else {
      shotMode = m;
      local = t;
      dur = 8;
      seed = 1;
      shake = m === "handheld" ? this.shake : 0;
    }
    if (!pose && shotMode) pose = this.shotPose(shotMode, t, local, dur, seed, rec, subject);
    if (!pose) return;
    const k = jump || this.lastT < 0 ? 1 : 1 - Math.exp(-dtWall * 6);
    this.smoothPos = Vector3.Lerp(this.smoothPos, pose.pos, k);
    this.smoothTarget = Vector3.Lerp(this.smoothTarget, pose.target, k);
    const p = this.smoothPos.clone();
    if (shake > 0) {
      const s = shake * 0.006;
      const w = performance.now() / 1000;
      p.x += s * (Math.sin(w * 7.1) + 0.5 * Math.sin(w * 13.3));
      p.y += s * (Math.sin(w * 5.3 + 1) + 0.5 * Math.sin(w * 11.7));
      p.z += s * Math.sin(w * 6.1 + 2);
    }
    cam.position.copyFrom(p);
    cam.setTarget(this.smoothTarget);
    cam.fov = pose.fov;
    const sm = this.app.sm;
    if (sm.post.dof && sm.pipeline?.depthOfFieldEnabled)
      sm.pipeline.depthOfField.focusDistance = Vector3.Distance(p, this.smoothTarget) * 1000;
  }

  /** Pose for an automatic camera type at recording time t (local = time since shot start). */
  private shotPose(
    mode: Shot["mode"],
    t: number,
    local: number,
    dur: number,
    seed: number,
    rec: Recording,
    subject?: number,
  ): Pose {
    const enc = rec.header.layout.enclosure;
    const size = Math.max(enc.width, enc.depth);
    const center = new Vector3(0, 0.03, 0);
    const act = this.activity(t, rec);
    const side = seed % 2 ? 1 : -1;
    const u = Math.min(1, local / dur);
    switch (mode) {
      case "front":
        return { pos: new Vector3(0, size * 0.32, -size * 1.05), target: center, fov: 0.75 };
      case "side":
        return { pos: new Vector3(size * 1.05, size * 0.32, 0), target: center, fov: 0.75 };
      case "iso":
        return { pos: new Vector3(-size * 0.75, size * 0.8, -size * 0.75), target: center, fov: 0.7 };
      case "turntable": {
        const a = (seed * 1.7 + t * 0.12) % (Math.PI * 2);
        const r = size * 0.95;
        return { pos: new Vector3(Math.cos(a) * r, size * 0.42, Math.sin(a) * r), target: center, fov: 0.72 };
      }
      case "follow": {
        const a = seed * 2.1 + local * 0.08;
        const r = 0.55 + size * 0.15;
        return { pos: act.add(new Vector3(Math.cos(a) * r, 0.38 + size * 0.06, Math.sin(a) * r)), target: act, fov: 0.75 };
      }
      case "handheld": {
        const a = seed * 2.1;
        return { pos: act.add(new Vector3(Math.cos(a) * 0.42, 0.22, Math.sin(a) * 0.42)), target: act, fov: 0.7 };
      }
      case "chase":
      case "pov": {
        const b = this.pickBall(rec, subject);
        if (b < 0) return { pos: act.add(new Vector3(0.4, 0.3, -0.4)), target: act, fov: 0.75 };
        const f = this.app.frame;
        const bp = new Vector3(f.pos[b * 3]!, f.pos[b * 3 + 1]!, f.pos[b * 3 + 2]!);
        const prev = this.app.recording!.stateAt(Math.max(0, rec.frameAt(t) - 4));
        const pp = new Vector3(prev.pos[b * 3]!, prev.pos[b * 3 + 1]!, prev.pos[b * 3 + 2]!);
        const vel = bp.subtract(pp);
        vel.y = 0;
        if (vel.lengthSquared() < 1e-8) vel.set(1, 0, 0);
        vel.normalize();
        if (mode === "pov")
          return {
            pos: bp.add(new Vector3(0, 0.03, 0)).subtract(vel.scale(0.06)),
            target: bp.add(vel.scale(0.4)).add(new Vector3(0, -0.05, 0)),
            fov: 1.05,
          };
        return { pos: bp.subtract(vel.scale(0.32)).add(new Vector3(0, 0.16, 0)), target: bp, fov: 0.8 };
      }
      case "trap": {
        const tp = this.nextTrap(t, rec, subject);
        const ang = seed * 1.3;
        return {
          pos: tp.add(new Vector3(Math.cos(ang) * 0.2, 0.035, Math.sin(ang) * 0.2)),
          target: tp.add(new Vector3(0, 0.03, 0)),
          fov: 0.85,
        };
      }
      case "low": {
        const x = lerp(-size * 0.45, size * 0.45, side > 0 ? u : 1 - u);
        return {
          pos: new Vector3(x, 0.045, -enc.depth / 2 - 0.08),
          target: new Vector3(x * 0.6 + act.x * 0.4, 0.05, act.z * 0.5),
          fov: 0.9,
        };
      }
      case "crane": {
        const e = smooth(u);
        const a = seed * 0.9 - 2.2;
        const r = lerp(size * 0.35, size * 0.95, e);
        return {
          pos: new Vector3(Math.cos(a) * r, lerp(0.06, size * 0.75, e), Math.sin(a) * r),
          target: Vector3.Lerp(act, center, e),
          fov: 0.75,
        };
      }
      case "macro": {
        const tp = subject !== undefined ? this.trapPos(rec, subject) : this.lastTrap(t, rec);
        const a = seed * 2.3 + local * 0.15;
        return {
          pos: tp.add(new Vector3(Math.cos(a) * 0.17, 0.09, Math.sin(a) * 0.17)),
          target: tp.add(new Vector3(0, 0.025, 0)),
          fov: 0.6,
        };
      }
    }
  }

  /** Centroid of activations around t (recording-derived, deterministic). */
  private activity(t: number, rec: Recording): Vector3 {
    const ev = rec.events;
    const i1 = ev.upperBound(t + 0.15);
    let x = 0;
    let z = 0;
    let w = 0;
    for (let i = i1 - 1; i >= 0 && ev.t[i]! > t - 0.6; i--) {
      if (ev.type[i] !== EventType.ACTIVATION) continue;
      const k = 1 - Math.abs(ev.t[i]! - t) / 0.6;
      x += ev.x[i]! * k;
      z += ev.z[i]! * k;
      w += k;
    }
    if (w > 0) return new Vector3(x / w, 0.03, z / w);
    // fallback: last activation before t, else the launch, else the center
    for (let i = i1 - 1; i >= 0; i--)
      if (ev.type[i] === EventType.ACTIVATION || ev.type[i] === EventType.LAUNCH) return new Vector3(ev.x[i]!, 0.03, ev.z[i]!);
    return new Vector3(0, 0.03, 0);
  }

  private trapPos(rec: Recording, i: number): Vector3 {
    const tr = rec.header.layout.traps[i];
    return tr ? new Vector3(tr.x, 0, tr.z) : Vector3.Zero();
  }

  private lastTrap(t: number, rec: Recording): Vector3 {
    const ev = rec.events;
    for (let i = ev.upperBound(t) - 1; i >= 0; i--) if (ev.type[i] === EventType.ACTIVATION) return this.trapPos(rec, ev.a[i]!);
    return this.nextTrap(t, rec);
  }

  private nextTrap(t: number, rec: Recording, subject?: number): Vector3 {
    if (subject !== undefined) return this.trapPos(rec, subject);
    const ev = rec.events;
    for (let i = ev.upperBound(t); i < ev.count; i++) if (ev.type[i] === EventType.ACTIVATION) return this.trapPos(rec, ev.a[i]!);
    return this.lastTrap(t, rec);
  }

  /** Sticky choice of a fast airborne ball. */
  private pickBall(_rec: Recording, subject?: number): number {
    const f = this.app.frame;
    const n = f.visible.length;
    const ok = (b: number) => b >= 0 && b < n && f.visible[b] && f.pos[b * 3 + 1]! > 0.035;
    if (subject !== undefined && ok(subject)) return subject;
    if (ok(this.chaseBall)) return this.chaseBall;
    let best = -1;
    let bestY = 0.035;
    for (let b = 0; b < n; b++) {
      if (!f.visible[b]) continue;
      const y = f.pos[b * 3 + 1]!;
      if (y > bestY) {
        bestY = y;
        best = b;
      }
    }
    this.chaseBall = best;
    return best;
  }
}

/**
 * Automatic shot list from the recording: establishing shot, the launch, a slow-motion close-up of
 * the first activation, propagation coverage cut on activity, a wide reveal at the peak, aftermath.
 */
export function buildShotList(rec: Recording, style: DirectorStyle): Shot[] {
  const ev = rec.events;
  const acts: { t: number; trap: number }[] = [];
  let launchT = -1;
  let launchBall = -1;
  for (let i = 0; i < ev.count; i++) {
    if (ev.type[i] === EventType.ACTIVATION) acts.push({ t: ev.t[i]!, trap: ev.a[i]! });
    else if (ev.type[i] === EventType.LAUNCH && launchT < 0) {
      launchT = ev.t[i]!;
      launchBall = ev.a[i]!;
    }
  }
  const end = Math.max(rec.duration, 1);
  const shots: Shot[] = [];
  let seed = 1;
  const push = (t0: number, t1: number, mode: Shot["mode"], speed: number, label: string, subject?: number) => {
    if (t1 - t0 < 0.05) return;
    shots.push({ t0, t1, mode, speed, label, subject, seed: seed++ });
  };
  if (!acts.length) {
    push(0, end, style.modes.includes("turntable") ? "turntable" : "iso", 1, "Overview");
    return shots;
  }
  const first = acts[0]!;
  const last = acts[acts.length - 1]!;
  // establishing + launch
  const t0 = Math.max(0, (launchT >= 0 ? launchT : first.t) - 0.05);
  if (t0 > 0.3) push(0, t0, style.modes.includes("turntable") ? "turntable" : "iso", 1, "Establishing");
  if (launchT >= 0 && first.t - launchT > 0.15) push(shots.length ? t0 : 0, first.t - 0.08, "chase", 1, "Launch", launchBall);
  // first activation in slow motion
  const macroEnd = Math.min(last.t + 0.2, first.t + 0.12 + 0.6 * style.slowmo + 0.15);
  push(
    shots.length ? shots[shots.length - 1]!.t1 : 0,
    macroEnd,
    style.modes.includes("macro") || style.slowmo < 0.5 ? "macro" : "follow",
    style.slowmo,
    "First activation",
    first.trap,
  );
  // activation rate → peak time
  let peakT = first.t;
  let peakN = 0;
  for (let i = 0, j = 0; i < acts.length; i++) {
    while (acts[j]!.t < acts[i]!.t - 0.25) j++;
    if (i - j + 1 > peakN) {
      peakN = i - j + 1;
      peakT = acts[i]!.t;
    }
  }
  // propagation coverage, cutting preferably on activations
  let t = shots[shots.length - 1]!.t1;
  let k = 0;
  const pool = style.modes.filter((m) => m !== "turntable" || style.id === "dreamy");
  let peakDone = false;
  while (t < last.t + 0.3) {
    let len = lerp(style.minShot, style.maxShot, hash01(seed * 13.7));
    // Shots are expressed in recording time; slow segments need less recording time.
    let mode = pool[k % pool.length]!;
    if (shots.length && mode === shots[shots.length - 1]!.mode) mode = pool[++k % pool.length]!;
    let speed = 1;
    let label = "Propagation";
    if (!peakDone && t + len >= peakT - 0.1 && peakN >= 4) {
      mode = "crane";
      speed = style.peakSlowmo;
      label = "Peak";
      len = Math.max(len, 1.2);
      peakDone = true;
    } else k++;
    const recLen = Math.max(0.4, len * speed);
    let t1 = Math.min(t + recLen, last.t + 0.3);
    // snap the cut to the nearest activation within 0.2 s
    const near = acts.find((a) => Math.abs(a.t - t1) < 0.2);
    if (near && near.t > t + 0.3) t1 = near.t;
    push(t, t1, mode, speed, label);
    t = t1;
  }
  push(t, Math.max(end, t + 2), style.id === "science" ? "iso" : "turntable", 1, "Aftermath");
  return shots;
}

function keyPose(keys: CameraKey[], t: number): Pose | null {
  if (!keys.length) return null;
  if (t <= keys[0]!.t || keys.length === 1) return poseOf(keys[0]!);
  const lastK = keys[keys.length - 1]!;
  if (t >= lastK.t) return poseOf(lastK);
  let i = 0;
  while (keys[i + 1]!.t < t) i++;
  const a = keys[i]!;
  const b = keys[i + 1]!;
  let u = (t - a.t) / Math.max(1e-6, b.t - a.t);
  if (a.curve === "cut") u = 0;
  else if (a.curve === "ease" || a.curve === "smooth") u = smooth(u);
  const p0 = keys[Math.max(0, i - 1)]!;
  const p3 = keys[Math.min(keys.length - 1, i + 2)]!;
  const cr = (f: (k: CameraKey) => [number, number, number]) => {
    if (a.curve !== "smooth") return Vector3.Lerp(Vector3.FromArray(f(a)), Vector3.FromArray(f(b)), u);
    return Vector3.CatmullRom(
      Vector3.FromArray(f(p0)),
      Vector3.FromArray(f(a)),
      Vector3.FromArray(f(b)),
      Vector3.FromArray(f(p3)),
      u,
    );
  };
  return { pos: cr((k) => k.pos), target: cr((k) => k.target), fov: lerp(a.fov, b.fov, u) };
}

function keySpeed(keys: CameraKey[], t: number): number {
  if (!keys.length) return 1;
  let s = keys[0]!.speed;
  for (const k of keys) if (k.t <= t) s = k.speed;
  return s;
}

function poseOf(k: CameraKey): Pose {
  return { pos: Vector3.FromArray(k.pos), target: Vector3.FromArray(k.target), fov: k.fov };
}

function lerp(a: number, b: number, u: number): number {
  return a + (b - a) * u;
}

function smooth(u: number): number {
  u = Math.max(0, Math.min(1, u));
  return u * u * (3 - 2 * u);
}

function hash01(x: number): number {
  const s = Math.sin(x * 127.1) * 43758.5453;
  return s - Math.floor(s);
}
