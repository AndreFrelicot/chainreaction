import { PointerEventTypes } from "@babylonjs/core/Events/pointerEvents";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { CreateDashedLines } from "@babylonjs/core/Meshes/Builders/linesBuilder";
import { CreateSphere } from "@babylonjs/core/Meshes/Builders/sphereBuilder";
import { CreateTorus } from "@babylonjs/core/Meshes/Builders/torusBuilder";
import type { LinesMesh } from "@babylonjs/core/Meshes/linesMesh";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import type { Application } from "../app/Application";
import { Rng } from "../core/rng";
import type { LaunchDef, LayoutDef } from "../core/types";
import { trapsOverlap } from "../editor/LayoutGenerator";

export type LaunchTool = "drop" | "throw" | "pattern" | "none";
export type PatternKind = "simultaneous" | "sequential" | "random" | "circular" | "rain" | "line";

export interface LauncherSettings {
  tool: LaunchTool;
  height: number;
  color: number;
  launcherId: number;
  /** Throw: speed per meter of drag. */
  throwGain: number;
  loft: number;
  spin: number;
  pattern: PatternKind;
  count: number;
  interval: number;
  radius: number;
  duration: number;
  seed: number;
  /** Add launches to the project's schedule (timeline) instead of firing them now. */
  schedule: boolean;
}

export function defaultLauncher(): LauncherSettings {
  return {
    tool: "drop",
    height: 0.35,
    color: 0xff7a1a,
    launcherId: 0,
    throwGain: 6,
    loft: 0.6,
    spin: 0,
    pattern: "rain",
    count: 20,
    interval: 0.15,
    radius: 0.25,
    duration: 3,
    seed: 1,
    schedule: false,
  };
}

/**
 * Interactive ball launcher: click-to-drop with a ghost preview, drag-to-throw with a trajectory
 * preview (gravity + quadratic drag until the first predicted contact) and multi-ball patterns.
 */
export class Launcher {
  settings = defaultLauncher();
  private ghost: Mesh;
  private ring: Mesh;
  private stem: LinesMesh | null = null;
  private traj: LinesMesh | null = null;
  private down: { x: number; y: number; ground: Vector3 } | null = null;
  private dragging = false;
  enabled = true;

  constructor(private app: Application) {
    const scene = app.sm.scene;
    const gm = new StandardMaterial("ghostMat", scene);
    gm.diffuseColor = new Color3(1, 0.55, 0.2);
    gm.emissiveColor = new Color3(0.6, 0.3, 0.1);
    gm.alpha = 0.45;
    this.ghost = CreateSphere("ghost", { diameter: 0.04, segments: 16 }, scene);
    this.ghost.material = gm;
    this.ghost.isPickable = false;
    this.ghost.isVisible = false;
    const rm = new StandardMaterial("ringMat", scene);
    rm.emissiveColor = new Color3(1, 0.55, 0.2);
    rm.disableLighting = true;
    rm.alpha = 0.7;
    this.ring = CreateTorus("ring", { diameter: 0.05, thickness: 0.002, tessellation: 40 }, scene);
    this.ring.material = rm;
    this.ring.isPickable = false;
    this.ring.isVisible = false;

    app.touch.onMulti(() => this.abort());
    scene.onPointerObservable.add((pi) => {
      const e = pi.event as PointerEvent;
      const touch = e.pointerType === "touch";
      if (!this.active() || (touch && app.touch.multi)) {
        this.hide();
        return;
      }
      // a finger has no hover: show the aim only while it pulls a throw
      if (touch && pi.type === PointerEventTypes.POINTERMOVE && this.settings.tool !== "throw") return;
      switch (pi.type) {
        case PointerEventTypes.POINTERMOVE:
          this.onMove(e);
          break;
        case PointerEventTypes.POINTERDOWN:
          if (e.button === 0) this.onDown(e);
          break;
        case PointerEventTypes.POINTERUP:
          if (e.button === 0) this.onUp(e);
          if (touch) this.hide();
          break;
      }
    });
  }

  active(): boolean {
    return (
      this.enabled &&
      this.app.mode === "simulate" &&
      this.settings.tool !== "none" &&
      this.app.sm.scene.activeCamera === this.app.sm.orbit
    );
  }

  /** Ray from the camera through the cursor intersected with a horizontal plane. */
  groundPoint(clientX: number, clientY: number, y = 0.0): Vector3 | null {
    const scene = this.app.sm.scene;
    const rect = this.app.canvas.getBoundingClientRect();
    const ray = scene.createPickingRay(clientX - rect.left, clientY - rect.top, Matrix.Identity(), scene.activeCamera);
    if (Math.abs(ray.direction.y) < 1e-6) return null;
    const t = (y - ray.origin.y) / ray.direction.y;
    if (t < 0) return null;
    const p = ray.origin.add(ray.direction.scale(t));
    const enc = this.app.project.layout.enclosure;
    const R = this.app.project.physics.ballRadius;
    p.x = Math.max(-enc.width / 2 + R, Math.min(enc.width / 2 - R, p.x));
    p.z = Math.max(-enc.depth / 2 + R, Math.min(enc.depth / 2 - R, p.z));
    return p;
  }

  private releaseHeight(): number {
    const enc = this.app.project.layout.enclosure;
    const R = this.app.project.physics.ballRadius;
    return Math.min(this.settings.height, (enc.ceiling ? enc.height : 3) - R - 0.005);
  }

  private onMove(e: PointerEvent): void {
    const g = this.groundPoint(e.clientX, e.clientY, 0.04);
    if (!g) return this.hide();
    const h = this.releaseHeight();
    const s = this.settings;
    const R = this.app.project.physics.ballRadius;
    this.ghost.scaling.setAll(R / 0.02);
    if (this.down && s.tool === "throw") {
      const dx = this.down.x - e.clientX;
      const dy = this.down.y - e.clientY;
      if (!this.dragging && Math.hypot(dx, dy) > 6) {
        this.dragging = true;
        this.app.sm.orbit.detachControl();
      }
      if (this.dragging) {
        const v = this.throwVelocity(this.down.ground, g);
        const p0 = new Vector3(this.down.ground.x, h, this.down.ground.z);
        this.ghost.position.copyFrom(p0);
        this.drawTrajectory(p0, v);
      }
      return;
    }
    this.ghost.position.set(g.x, h, g.z);
    this.ghost.isVisible = true;
    this.ring.position.set(g.x, 0.001, g.z);
    this.ring.isVisible = true;
    this.stem?.dispose();
    this.stem = CreateDashedLines(
      "stem",
      { points: [new Vector3(g.x, h, g.z), new Vector3(g.x, 0.002, g.z)], dashNb: 30, dashSize: 2, gapSize: 2 },
      this.app.sm.scene,
    );
    this.stem.color = new Color3(1, 0.6, 0.3);
    this.stem.isPickable = false;
    if (s.tool === "pattern") this.ring.scaling.setAll(Math.max(1, (s.radius * 2) / 0.05));
    else this.ring.scaling.setAll(1);
    if (s.tool === "drop") this.drawTrajectory(new Vector3(g.x, h, g.z), new Vector3(0, 0, 0));
  }

  private throwVelocity(origin: Vector3, cursor: Vector3): Vector3 {
    // Slingshot: pull back from the origin, the ball flies the opposite way.
    const d = origin.subtract(cursor);
    d.y = 0;
    const len = d.length();
    const s = this.settings;
    const speed = Math.min(12, len * s.throwGain * 2);
    if (len < 1e-4) return new Vector3(0, 0, 0);
    d.scaleInPlace(1 / len);
    return new Vector3(d.x * speed * Math.cos(s.loft), speed * Math.sin(s.loft), d.z * speed * Math.cos(s.loft));
  }

  /** Drop the gesture in progress (a second finger landed: it is a camera move). */
  private abort(): void {
    this.down = null;
    if (this.dragging) {
      this.dragging = false;
      this.app.sm.orbit.attachControl(this.app.canvas, true);
    }
    this.hide();
  }

  private onDown(e: PointerEvent): void {
    const g = this.groundPoint(e.clientX, e.clientY, 0.04);
    if (!g) return;
    this.down = { x: e.clientX, y: e.clientY, ground: g };
    this.dragging = false;
  }

  private onUp(e: PointerEvent): void {
    const d = this.down;
    this.down = null;
    const s = this.settings;
    if (this.dragging) {
      this.dragging = false;
      this.app.sm.orbit.attachControl(this.app.canvas, true);
      const g = this.groundPoint(e.clientX, e.clientY, 0.04);
      if (d && g) {
        const v = this.throwVelocity(d.ground, g);
        this.fire([this.def(new Vector3(d.ground.x, this.releaseHeight(), d.ground.z), v)]);
      }
      this.traj?.dispose();
      this.traj = null;
      return;
    }
    if (!d || Math.hypot(e.clientX - d.x, e.clientY - d.y) > (e.pointerType === "touch" ? 12 : 5)) return;
    const h = this.releaseHeight();
    if (s.tool === "drop" || s.tool === "throw") this.fire([this.def(new Vector3(d.ground.x, h, d.ground.z), Vector3.Zero())]);
    else if (s.tool === "pattern") this.fire(this.pattern(new Vector3(d.ground.x, h, d.ground.z)));
  }

  private def(p: Vector3, v: Vector3, dt = 0): LaunchDef {
    const s = this.settings;
    return { t: dt, pos: [p.x, p.y, p.z], vel: [v.x, v.y, v.z], spin: [0, s.spin, 0], color: s.color, launcher: s.launcherId };
  }

  /** Generate a multi-ball release pattern around a center (times relative to now). */
  pattern(c: Vector3): LaunchDef[] {
    const s = this.settings;
    const rng = new Rng(s.seed + Math.floor(c.x * 1000) * 31 + Math.floor(c.z * 1000));
    const out: LaunchDef[] = [];
    const enc = this.app.project.layout.enclosure;
    const R = this.app.project.physics.ballRadius;
    const clampX = (x: number) => Math.max(-enc.width / 2 + R, Math.min(enc.width / 2 - R, x));
    const clampZ = (z: number) => Math.max(-enc.depth / 2 + R, Math.min(enc.depth / 2 - R, z));
    const n = Math.max(1, Math.round(s.count));
    for (let i = 0; i < n; i++) {
      let x = c.x,
        z = c.z,
        t = 0;
      const y = c.y;
      switch (s.pattern) {
        case "simultaneous": {
          const side = Math.ceil(Math.sqrt(n));
          x += ((i % side) - (side - 1) / 2) * R * 2.4;
          z += (Math.floor(i / side) - (side - 1) / 2) * R * 2.4;
          break;
        }
        case "sequential":
          t = i * s.interval;
          break;
        case "random": {
          const a = rng.next() * Math.PI * 2;
          const r = Math.sqrt(rng.next()) * s.radius;
          x += Math.cos(a) * r;
          z += Math.sin(a) * r;
          t = rng.next() * s.duration;
          break;
        }
        case "circular": {
          const a = (i / n) * Math.PI * 2;
          x += Math.cos(a) * s.radius;
          z += Math.sin(a) * s.radius;
          t = i * s.interval;
          break;
        }
        case "line":
          x += (i / Math.max(1, n - 1) - 0.5) * s.radius * 2;
          t = i * s.interval;
          break;
        case "rain":
          x = rng.range(-enc.width / 2, enc.width / 2);
          z = rng.range(-enc.depth / 2, enc.depth / 2);
          t = rng.next() * s.duration;
          break;
      }
      out.push({
        t,
        pos: [clampX(x), y + (s.pattern === "simultaneous" ? 0 : 0), clampZ(z)],
        vel: [0, 0, 0],
        spin: [0, s.spin, 0],
        color: s.color,
        launcher: s.launcherId,
      });
    }
    return out;
  }

  /** Fire launches now (times relative to the current head) or append them to the schedule. */
  fire(list: LaunchDef[]): void {
    const app = this.app;
    if (this.settings.schedule) {
      const base = app.playback.t;
      for (const l of list) app.project.schedule.push({ ...l, t: +(base + l.t).toFixed(4) });
      app.project.schedule.sort((a, b) => a.t - b.t);
      app.emit("schedule");
      return;
    }
    if (app.layoutDirty || !app.recording) {
      void app.rebuild().then(() => this.fire(list));
      return;
    }
    const head = Math.max(app.playback.t, app.sim.simTime);
    if (list.length === 1 && list[0]!.t === 0) app.launch({ ...list[0]!, t: undefined } as never);
    else for (const l of list) app.launch({ ...l, t: head + l.t });
  }

  /** Predicted path with gravity and quadratic drag, until the first contact with a trap, the floor or a wall. */
  predict(p0: Vector3, v0: Vector3, layout: LayoutDef = this.app.project.layout): Vector3[] {
    const ph = this.app.project.physics;
    const R = ph.ballRadius;
    const k = (0.5 * ph.airDensity * ph.airDrag * Math.PI * R * R) / ph.ballMass;
    const dt = 1 / 480;
    const p = p0.clone();
    const v = v0.clone();
    const pts = [p.clone()];
    const enc = layout.enclosure;
    for (let i = 0; i < 480 * 4; i++) {
      const sp = v.length();
      v.x -= k * sp * v.x * dt;
      v.y -= (ph.gravity + k * sp * v.y) * dt;
      v.z -= k * sp * v.z * dt;
      p.addInPlace(v.scale(dt));
      if (i % 8 === 0) pts.push(p.clone());
      if (p.y < R) break;
      if (Math.abs(p.x) > enc.width / 2 - R || Math.abs(p.z) > enc.depth / 2 - R || (enc.ceiling && p.y > enc.height - R)) break;
      if (p.y < 0.065 && layout.traps.length) {
        const probe = { x: p.x, z: p.z, yaw: 0 };
        let hit = false;
        for (const t of layout.traps) {
          if (Math.abs(t.x - p.x) > 0.09 || Math.abs(t.z - p.z) > 0.09) continue;
          if (trapsOverlap({ x: t.x, z: t.z, yaw: t.yaw }, { ...probe, yaw: t.yaw }, -0.03)) {
            hit = true;
            break;
          }
        }
        if (hit) break;
      }
    }
    pts.push(p.clone());
    return pts;
  }

  private drawTrajectory(p0: Vector3, v: Vector3): void {
    const pts = this.predict(p0, v);
    this.traj?.dispose();
    this.traj = CreateDashedLines(
      "traj",
      { points: pts, dashNb: Math.min(200, pts.length * 2), dashSize: 3, gapSize: 2 },
      this.app.sm.scene,
    );
    this.traj.color = new Color3(1, 0.75, 0.35);
    this.traj.isPickable = false;
    const end = pts[pts.length - 1]!;
    this.ring.position.set(end.x, Math.max(0.001, end.y - this.app.project.physics.ballRadius), end.z);
    this.ring.isVisible = true;
    this.ghost.isVisible = true;
  }

  hide(): void {
    this.ghost.isVisible = false;
    this.ring.isVisible = false;
    this.stem?.dispose();
    this.stem = null;
    this.traj?.dispose();
    this.traj = null;
  }
}
