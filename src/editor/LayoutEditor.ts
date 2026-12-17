import { PointerEventTypes } from "@babylonjs/core/Events/pointerEvents";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder";
import { CreateLines } from "@babylonjs/core/Meshes/Builders/linesBuilder";
import { CreateTorus } from "@babylonjs/core/Meshes/Builders/torusBuilder";
import type { LinesMesh } from "@babylonjs/core/Meshes/linesMesh";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import type { Application } from "../app/Application";
import type { LayoutDef, TrapDef } from "../core/types";
import { trapMatrix } from "../render/WorldView";
import { FOOTPRINT, SpatialHash, findOverlaps, trapsOverlap } from "./LayoutGenerator";

export type EditTool = "select" | "place" | "brush" | "erase" | "line" | "rect" | "circle" | "paint";

export const EDIT_TOOLS: [EditTool, string, string, string][] = [
  ["select", "Select", "select", "Select / move (V). Shift: add, drag empty space: box select"],
  ["place", "Pencil", "pencil", "Place single traps (P). Drag to draw a stroke"],
  ["brush", "Brush", "brush", "Paint an area with traps on a lattice (B)"],
  ["erase", "Eraser", "eraser", "Erase traps under the brush (E)"],
  ["line", "Line", "line", "Drag to lay a line of traps (L)"],
  ["rect", "Rectangle", "rect", "Drag to fill a rectangle (G)"],
  ["circle", "Circle", "circle", "Drag from the center to lay a ring (O)"],
  ["paint", "Attributes", "palette", "Paint ball count / colors / sensitivity / group (A)"],
];

export interface EditorSettings {
  tool: EditTool;
  radius: number;
  spacingX: number;
  spacingZ: number;
  yaw: number;
  /** Line/circle traps follow the stroke direction. */
  align: boolean;
  snap: boolean;
  gridSize: number;
  angleSnap: number;
  balls: number;
  color0: number;
  color1: number;
  sensitivity: number;
  group: number;
  /** Attribute brush: which attributes are applied. */
  paintBalls: boolean;
  paintColors: boolean;
  paintSensitivity: boolean;
  paintGroup: boolean;
  allowOverlap: boolean;
}

export function defaultEditorSettings(): EditorSettings {
  return {
    tool: "select",
    radius: 0.12,
    spacingX: 0.125,
    spacingZ: 0.11,
    yaw: 0,
    align: true,
    snap: false,
    gridSize: 0.025,
    angleSnap: Math.PI / 12,
    balls: 2,
    color0: 0xf4f1ea,
    color1: 0xf4f1ea,
    sensitivity: 1,
    group: 0,
    paintBalls: true,
    paintColors: true,
    paintSensitivity: false,
    paintGroup: false,
    allowOverlap: false,
  };
}

const MAX_UNDO = 120;

/**
 * Interactive layout editor (BUILD mode). Edits `app.project.layout.traps` in place, keeps an
 * undo history of snapshots and renders selection / overlap / ghost footprints as overlays.
 */
export class LayoutEditor {
  settings = defaultEditorSettings();
  selection = new Set<number>();
  overlaps = new Set<number>();
  private undoStack: string[] = [];
  private redoStack: string[] = [];
  private overlay: Mesh;
  private ghosts: Mesh;
  private cursor: Mesh;
  private box: LinesMesh | null = null;
  private drag: {
    start: Vector3;
    last: Vector3;
    mode: "tool" | "move" | "box";
    snapshot: string;
    changed: boolean;
    moved?: { i: number; x: number; z: number }[];
  } | null = null;
  private pending: TrapDef[] = [];
  private listeners: (() => void)[] = [];

  constructor(private app: Application) {
    const scene = app.sm.scene;
    const fp = (name: string, alpha: number) => {
      const m = CreateBox(name, { width: FOOTPRINT.hx * 2, height: 0.0012, depth: FOOTPRINT.hz * 2 }, scene);
      m.bakeTransformIntoVertices(Matrix.Translation(FOOTPRINT.cx, 0.0006, 0));
      const mat = new StandardMaterial(name + "Mat", scene);
      mat.disableLighting = true;
      mat.emissiveColor = Color3.White();
      mat.alpha = alpha;
      mat.zOffset = -2;
      m.material = mat;
      m.isPickable = false;
      m.alwaysSelectAsActiveMesh = true;
      m.isVisible = false;
      return m;
    };
    this.overlay = fp("editOverlay", 0.45);
    this.ghosts = fp("editGhosts", 0.55);
    this.cursor = CreateTorus("editCursor", { diameter: 2, thickness: 0.01, tessellation: 64 }, scene);
    const cm = new StandardMaterial("editCursorMat", scene);
    cm.disableLighting = true;
    cm.emissiveColor = new Color3(1, 0.55, 0.2);
    cm.alpha = 0.8;
    this.cursor.material = cm;
    this.cursor.isPickable = false;
    this.cursor.isVisible = false;

    scene.onPointerObservable.add((pi) => {
      if (!this.active()) return;
      const e = pi.event as PointerEvent;
      if (e.pointerType === "touch") {
        if (app.touch.multi) return;
        if (pi.type === PointerEventTypes.POINTERMOVE && !this.drag) return;
      }
      if (pi.type === PointerEventTypes.POINTERMOVE) this.onMove(e);
      else if (pi.type === PointerEventTypes.POINTERDOWN && e.button === 0) this.onDown(e);
      else if (pi.type === PointerEventTypes.POINTERUP && e.button === 0) {
        this.onUp();
        if (e.pointerType === "touch") this.hideCursor();
      }
    });
    app.touch.onMulti(() => this.abortStroke());
    this.installTouchCamera();
    app.on("mode", () => {
      const build = app.mode === "build";
      // In BUILD mode the left button belongs to the tools: orbit with the middle button, pan with the right.
      const ptr = app.sm.orbit.inputs.attached.pointers as unknown as { buttons: number[] } | undefined;
      if (ptr) ptr.buttons = build ? [1, 2] : [0, 1, 2];
      if (!build) this.hideOverlays();
      else this.refreshOverlay();
    });
    app.on("layout", () => {
      if (app.mode === "build") this.refreshOverlay();
    });
  }

  get layout(): LayoutDef {
    return this.app.project.layout;
  }

  get traps(): TrapDef[] {
    return this.layout.traps;
  }

  onChange(fn: () => void): void {
    this.listeners.push(fn);
  }

  active(): boolean {
    return this.app.mode === "build" && this.app.sm.scene.activeCamera === this.app.sm.orbit;
  }

  // ---------------------------------------------------------------- history

  private snapshot(): string {
    return JSON.stringify(this.traps);
  }

  /** Record the state before a change. */
  checkpoint(snap = this.snapshot()): void {
    this.undoStack.push(snap);
    if (this.undoStack.length > MAX_UNDO) this.undoStack.shift();
    this.redoStack.length = 0;
  }

  undo(): void {
    const s = this.undoStack.pop();
    if (s === undefined) return;
    this.redoStack.push(this.snapshot());
    this.restore(s);
  }

  redo(): void {
    const s = this.redoStack.pop();
    if (s === undefined) return;
    this.undoStack.push(this.snapshot());
    this.restore(s);
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  private restore(s: string): void {
    this.layout.traps = JSON.parse(s) as TrapDef[];
    this.selection.clear();
    this.commit(false);
  }

  /** Remove every trap, keeping the physics, the releases and the look (undoable). */
  clearTraps(): void {
    this.replaceLayout({ ...this.layout, traps: [] });
    this.app.showBlankTable();
  }

  /** Start over with a new experiment. Undo still brings the traps back. */
  async startOver(): Promise<void> {
    if (this.traps.length) this.checkpoint();
    this.cancel();
    this.selection.clear();
    await this.app.newExperiment();
    this.listeners.forEach((f) => f());
  }

  /** Apply a full layout replacement (generator, file) as one undoable step. */
  replaceLayout(layout: LayoutDef): void {
    this.checkpoint();
    this.selection.clear();
    this.app.project.layout = layout;
    this.commit(false);
  }

  /** Propagate an edit to the preview; `history` pushes an undo step first. */
  commit(history = true, snap?: string): void {
    if (history) this.checkpoint(snap);
    this.app.layoutChanged();
    this.listeners.forEach((f) => f());
  }

  clearHistory(): void {
    this.undoStack.length = 0;
    this.redoStack.length = 0;
  }

  // ---------------------------------------------------------------- selection ops

  selectAll(): void {
    this.selection = new Set(this.traps.map((_, i) => i));
    this.refreshOverlay();
    this.listeners.forEach((f) => f());
  }

  deselect(): void {
    this.selection.clear();
    this.refreshOverlay();
    this.listeners.forEach((f) => f());
  }

  deleteSelection(): void {
    if (!this.selection.size) return;
    this.checkpoint();
    this.layout.traps = this.traps.filter((_, i) => !this.selection.has(i));
    this.selection.clear();
    this.commit(false);
  }

  duplicateSelection(): void {
    if (!this.selection.size) return;
    this.checkpoint();
    const off = this.settings.spacingX;
    const start = this.traps.length;
    for (const i of this.selection) {
      const t = this.traps[i]!;
      this.traps.push({ ...t, colors: [...t.colors] as [number, number], x: t.x + off, z: t.z + off * 0.5 });
    }
    this.selection = new Set(Array.from({ length: this.traps.length - start }, (_, k) => start + k));
    this.commit(false);
  }

  /** Rotate each selected trap (local) or the whole selection around its centroid (group). */
  rotateSelection(delta: number, group = false): void {
    if (!this.selection.size) return;
    this.checkpoint();
    const [cx, cz] = this.centroid();
    const c = Math.cos(delta);
    const s = Math.sin(delta);
    for (const i of this.selection) {
      const t = this.traps[i]!;
      if (group) {
        // Babylon RotationY convention: (x, z) → (x c + z s, −x s + z c)
        const dx = t.x - cx;
        const dz = t.z - cz;
        t.x = cx + dx * c + dz * s;
        t.z = cz - dx * s + dz * c;
      }
      t.yaw = wrapAngle(t.yaw + delta);
    }
    this.commit(false);
  }

  mirrorSelection(axis: "x" | "z"): void {
    if (!this.selection.size) return;
    this.checkpoint();
    const [cx, cz] = this.centroid();
    for (const i of this.selection) {
      const t = this.traps[i]!;
      if (axis === "x") {
        t.x = 2 * cx - t.x;
        t.yaw = wrapAngle(Math.PI - t.yaw);
      } else {
        t.z = 2 * cz - t.z;
        t.yaw = wrapAngle(-t.yaw);
      }
    }
    this.commit(false);
  }

  /** Set attributes on the selection (inspector). */
  setOnSelection(fn: (t: TrapDef) => void): void {
    if (!this.selection.size) return;
    this.checkpoint();
    for (const i of this.selection) fn(this.traps[i]!);
    this.commit(false);
  }

  private centroid(): [number, number] {
    let x = 0;
    let z = 0;
    for (const i of this.selection) {
      x += this.traps[i]!.x;
      z += this.traps[i]!.z;
    }
    const n = Math.max(1, this.selection.size);
    return [x / n, z / n];
  }

  /** Remove every trap overlapping an earlier one. */
  removeOverlaps(): number {
    const ov = findOverlaps(this.traps);
    if (!ov.size) return 0;
    this.checkpoint();
    const hash = new SpatialHash(0.12);
    const keep: TrapDef[] = [];
    for (const t of this.traps) {
      if (hash.overlaps(t, keep)) continue;
      hash.insert(t, keep.length);
      keep.push(t);
    }
    const removed = this.traps.length - keep.length;
    this.layout.traps = keep;
    this.selection.clear();
    this.commit(false);
    return removed;
  }

  // ---------------------------------------------------------------- picking

  private ground(e: PointerEvent): Vector3 | null {
    const scene = this.app.sm.scene;
    const rect = this.app.canvas.getBoundingClientRect();
    const ray = scene.createPickingRay(e.clientX - rect.left, e.clientY - rect.top, null, scene.activeCamera);
    if (Math.abs(ray.direction.y) < 1e-6) return null;
    const t = (0.012 - ray.origin.y) / ray.direction.y;
    if (t < 0) return null;
    return ray.origin.add(ray.direction.scale(t));
  }

  private snapP(p: Vector3): Vector3 {
    if (!this.settings.snap) return p;
    const g = this.settings.gridSize;
    return new Vector3(Math.round(p.x / g) * g, p.y, Math.round(p.z / g) * g);
  }

  private snapYaw(y: number): number {
    if (!this.settings.snap || this.settings.angleSnap <= 0) return y;
    return Math.round(y / this.settings.angleSnap) * this.settings.angleSnap;
  }

  /** Index of the trap whose footprint contains the point, or -1. */
  trapAt(x: number, z: number): number {
    let best = -1;
    let bestD = Infinity;
    this.traps.forEach((t, i) => {
      const c = Math.cos(t.yaw);
      const s = Math.sin(t.yaw);
      const dx = x - t.x;
      const dz = z - t.z;
      // world → local (inverse of local +X → (c, −s), +Z → (s, c))
      const lx = dx * c - dz * s - FOOTPRINT.cx;
      const lz = dx * s + dz * c;
      if (Math.abs(lx) <= FOOTPRINT.hx && Math.abs(lz) <= FOOTPRINT.hz) {
        const d = lx * lx + lz * lz;
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      }
    });
    return best;
  }

  private newTrap(x: number, z: number, yaw = this.settings.yaw): TrapDef {
    const s = this.settings;
    return {
      x,
      z,
      yaw: this.snapYaw(yaw),
      balls: s.balls,
      colors: [s.color0, s.color1],
      sensitivity: s.sensitivity,
      group: s.group,
    };
  }

  private fits(t: TrapDef): boolean {
    if (this.settings.allowOverlap) return true;
    for (const o of this.traps) if (trapsOverlap(t, o)) return false;
    return true;
  }

  /** For each candidate: does it fit among existing traps and the previously accepted candidates? */
  private validity(list: TrapDef[]): boolean[] {
    if (this.settings.allowOverlap) return list.map(() => true);
    const all = [...this.traps];
    const hash = new SpatialHash(0.12);
    all.forEach((t, i) => hash.insert(t, i));
    return list.map((t) => {
      if (hash.overlaps(t, all)) return false;
      hash.insert(t, all.length);
      all.push(t);
      return true;
    });
  }

  // ---------------------------------------------------------------- pointer

  private onDown(e: PointerEvent): void {
    const p = this.ground(e);
    if (!p) return;
    const s = this.settings;
    const snap = this.snapshot();
    const sp = this.snapP(p);
    if (s.tool === "select") {
      const hit = this.trapAt(p.x, p.z);
      if (hit >= 0) {
        if (e.shiftKey) {
          if (this.selection.has(hit)) this.selection.delete(hit);
          else this.selection.add(hit);
        } else if (!this.selection.has(hit)) this.selection = new Set([hit]);
        const moved = [...this.selection].map((i) => ({ i, x: this.traps[i]!.x, z: this.traps[i]!.z }));
        this.drag = { start: sp, last: sp, mode: "move", snapshot: snap, changed: false, moved };
      } else {
        if (!e.shiftKey) this.selection.clear();
        this.drag = { start: p, last: p, mode: "box", snapshot: snap, changed: false };
      }
      this.refreshOverlay();
      this.listeners.forEach((f) => f());
      return;
    }
    this.drag = { start: sp, last: sp, mode: "tool", snapshot: snap, changed: false };
    this.applyStroke(sp, sp, true);
  }

  private onMove(e: PointerEvent): void {
    const p = this.ground(e);
    const s = this.settings;
    if (!p) {
      this.cursor.isVisible = false;
      return;
    }
    const brushy = s.tool === "brush" || s.tool === "erase" || s.tool === "paint";
    this.cursor.isVisible = brushy;
    if (brushy) {
      this.cursor.position.set(p.x, 0.003, p.z);
      this.cursor.scaling.setAll(s.radius);
      (this.cursor.material as StandardMaterial).emissiveColor =
        s.tool === "erase" ? new Color3(1, 0.25, 0.3) : s.tool === "paint" ? new Color3(0.3, 0.8, 1) : new Color3(1, 0.55, 0.2);
    }
    const sp = this.snapP(p);
    if (!this.drag) {
      if (s.tool === "place") this.showGhosts([this.newTrap(sp.x, sp.z)]);
      else if (s.tool !== "select") this.showGhosts([]);
      return;
    }
    const d = this.drag;
    if (d.mode === "move") {
      const dx = sp.x - d.start.x;
      const dz = sp.z - d.start.z;
      if (Math.hypot(dx, dz) > 1e-4) d.changed = true;
      for (const m of d.moved!) {
        const t = this.traps[m.i]!;
        t.x = m.x + dx;
        t.z = m.z + dz;
      }
      this.app.layoutChanged();
      return;
    }
    if (d.mode === "box") {
      this.drawBox(d.start, p);
      d.last = p;
      return;
    }
    this.applyStroke(d.last, sp, false);
    d.last = sp;
  }

  private onUp(): void {
    const d = this.drag;
    if (!d) return;
    this.drag = null;
    const s = this.settings;
    if (d.mode === "box") {
      this.box?.dispose();
      this.box = null;
      const x0 = Math.min(d.start.x, d.last.x);
      const x1 = Math.max(d.start.x, d.last.x);
      const z0 = Math.min(d.start.z, d.last.z);
      const z1 = Math.max(d.start.z, d.last.z);
      this.traps.forEach((t, i) => {
        if (t.x >= x0 && t.x <= x1 && t.z >= z0 && t.z <= z1) this.selection.add(i);
      });
      this.refreshOverlay();
      this.listeners.forEach((f) => f());
      return;
    }
    if (d.mode === "move") {
      if (d.changed) this.commit(true, d.snapshot);
      return;
    }
    if (s.tool === "line" || s.tool === "rect" || s.tool === "circle") {
      const ok = this.validity(this.pending);
      const add = this.pending.filter((_, k) => ok[k]);
      this.pending = [];
      this.showGhosts([]);
      if (add.length) {
        this.checkpoint(d.snapshot);
        this.traps.push(...add);
        this.commit(false);
      }
      return;
    }
    if (d.changed) {
      this.checkpoint(d.snapshot);
      this.commit(false);
    }
  }

  /** Continuous tools (pencil, brush, eraser, attributes) and shape previews. */
  private applyStroke(a: Vector3, b: Vector3, first: boolean): void {
    const s = this.settings;
    const d = this.drag!;
    switch (s.tool) {
      case "place": {
        const yaw =
          s.align && !first && Math.hypot(b.x - d.start.x, b.z - d.start.z) > 0.02 ? Math.atan2(-(b.z - a.z), b.x - a.x) : s.yaw;
        const t = this.newTrap(b.x, b.z, yaw);
        if (this.fits(t)) {
          this.traps.push(t);
          d.changed = true;
          this.app.layoutChanged();
        }
        break;
      }
      case "brush": {
        let added = 0;
        const r = s.radius;
        const sx = s.spacingX;
        const sz = s.spacingZ;
        // Lattice anchored to the world origin so overlapping dabs line up.
        for (let gx = Math.ceil((b.x - r) / sx); gx * sx <= b.x + r; gx++)
          for (let gz = Math.ceil((b.z - r) / sz); gz * sz <= b.z + r; gz++) {
            const x = gx * sx;
            const z = gz * sz;
            if ((x - b.x) ** 2 + (z - b.z) ** 2 > r * r) continue;
            const t = this.newTrap(x, z);
            if (this.fits(t)) {
              this.traps.push(t);
              added++;
            }
          }
        if (added) {
          d.changed = true;
          this.app.layoutChanged();
        }
        break;
      }
      case "erase": {
        const r2 = s.radius * s.radius;
        const n = this.traps.length;
        this.layout.traps = this.traps.filter((t) => (t.x - b.x) ** 2 + (t.z - b.z) ** 2 > r2);
        if (this.traps.length !== n) {
          this.selection.clear();
          d.changed = true;
          this.app.layoutChanged();
        }
        break;
      }
      case "paint": {
        const r2 = s.radius * s.radius;
        let n = 0;
        for (const t of this.traps) {
          if ((t.x - b.x) ** 2 + (t.z - b.z) ** 2 > r2) continue;
          if (s.paintBalls) t.balls = s.balls;
          if (s.paintColors) t.colors = [s.color0, s.color1];
          if (s.paintSensitivity) t.sensitivity = s.sensitivity;
          if (s.paintGroup) t.group = s.group;
          n++;
        }
        if (n) {
          d.changed = true;
          this.app.layoutChanged();
        }
        break;
      }
      case "line": {
        const dx = b.x - d.start.x;
        const dz = b.z - d.start.z;
        const len = Math.hypot(dx, dz);
        const n = Math.max(1, Math.floor(len / s.spacingX) + 1);
        const yaw = s.align && len > 0.01 ? Math.atan2(-dz, dx) : s.yaw;
        this.pending = [];
        for (let k = 0; k < n; k++) {
          const f = n === 1 ? 0 : (k * s.spacingX) / len;
          this.pending.push(this.newTrap(d.start.x + dx * f, d.start.z + dz * f, yaw));
        }
        this.showGhosts(this.pending);
        break;
      }
      case "rect": {
        const x0 = Math.min(d.start.x, b.x);
        const x1 = Math.max(d.start.x, b.x);
        const z0 = Math.min(d.start.z, b.z);
        const z1 = Math.max(d.start.z, b.z);
        this.pending = [];
        const nx = Math.floor((x1 - x0) / s.spacingX) + 1;
        const nz = Math.floor((z1 - z0) / s.spacingZ) + 1;
        if (nx * nz <= 20000)
          for (let i = 0; i < nx; i++)
            for (let j = 0; j < nz; j++) this.pending.push(this.newTrap(x0 + i * s.spacingX, z0 + j * s.spacingZ));
        this.showGhosts(this.pending);
        break;
      }
      case "circle": {
        const r = Math.hypot(b.x - d.start.x, b.z - d.start.z);
        this.pending = [];
        if (r < 0.03) {
          this.pending.push(this.newTrap(d.start.x, d.start.z));
        } else {
          const n = Math.max(3, Math.floor((2 * Math.PI * r) / s.spacingX));
          for (let k = 0; k < n; k++) {
            const a = (k / n) * Math.PI * 2;
            const x = d.start.x + Math.cos(a) * r;
            const z = d.start.z + Math.sin(a) * r;
            // Tangent orientation: local +X along the circle direction.
            const yaw = s.align ? Math.atan2(-Math.cos(a), -Math.sin(a)) : s.yaw;
            this.pending.push(this.newTrap(x, z, yaw));
          }
        }
        this.showGhosts(this.pending);
        break;
      }
    }
  }

  // ---------------------------------------------------------------- overlays

  private drawBox(a: Vector3, b: Vector3): void {
    this.box?.dispose();
    const y = 0.004;
    this.box = CreateLines(
      "selBox",
      {
        points: [
          new Vector3(a.x, y, a.z),
          new Vector3(b.x, y, a.z),
          new Vector3(b.x, y, b.z),
          new Vector3(a.x, y, b.z),
          new Vector3(a.x, y, a.z),
        ],
      },
      this.app.sm.scene,
    );
    this.box.color = new Color3(0.35, 0.85, 1);
    this.box.isPickable = false;
  }

  private showGhosts(list: TrapDef[]): void {
    const n = list.length;
    if (!n) {
      this.ghosts.isVisible = false;
      return;
    }
    const m = new Float32Array(n * 16);
    const c = new Float32Array(n * 4);
    const ok = this.validity(list);
    list.forEach((t, i) => {
      trapMatrix(t.x, t.z, t.yaw, m, i * 16);
      c.set(ok[i] ? [1, 0.55, 0.15, 1] : [1, 0.12, 0.15, 1], i * 4);
    });
    this.ghosts.thinInstanceSetBuffer("matrix", m, 16, true);
    this.ghosts.thinInstanceSetBuffer("color", c, 4, true);
    this.ghosts.isVisible = true;
  }

  /** Selection (cyan) and overlap (red) footprints, plus red tint on overlapping trap bases. */
  refreshOverlay(): void {
    if (this.app.mode !== "build") return;
    this.overlaps = findOverlaps(this.traps);
    const ids = new Set<number>([...this.selection, ...this.overlaps]);
    const n = ids.size;
    if (!n) this.overlay.isVisible = false;
    else {
      const m = new Float32Array(n * 16);
      const c = new Float32Array(n * 4);
      let k = 0;
      for (const i of ids) {
        const t = this.traps[i];
        if (!t) continue;
        trapMatrix(t.x, t.z, t.yaw, m, k * 16);
        c.set(this.overlaps.has(i) ? [1, 0.1, 0.12, 1] : [0.3, 0.85, 1, 1], k * 4);
        k++;
      }
      this.overlay.thinInstanceSetBuffer("matrix", m.subarray(0, k * 16), 16, true);
      this.overlay.thinInstanceSetBuffer("color", c.subarray(0, k * 4), 4, true);
      this.overlay.isVisible = k > 0;
    }
    const tc = this.app.world.trapColors;
    if (tc.length === this.traps.length * 4 && this.overlaps.size) {
      for (const i of this.overlaps) tc.set([1.6, 0.25, 0.25, 1], i * 4);
      this.app.world.updateTrapColors();
    }
  }

  private hideOverlays(): void {
    this.overlay.isVisible = false;
    this.ghosts.isVisible = false;
    this.cursor.isVisible = false;
    this.box?.dispose();
    this.box = null;
  }

  private hideCursor(): void {
    this.cursor.isVisible = false;
    this.showGhosts([]);
  }

  /** A second finger landed: undo what the first one had started to draw and leave the camera to move. */
  private abortStroke(): void {
    const d = this.drag;
    this.cancel();
    this.hideCursor();
    if (!d?.changed) return;
    this.layout.traps = JSON.parse(d.snapshot) as TrapDef[];
    this.commit(false);
  }

  /** In BUILD, one finger draws and two fingers pan and zoom, so the camera must ignore single touches. */
  private installTouchCamera(): void {
    const app = this.app;
    const ptr = app.sm.orbit.inputs.attached.pointers as unknown as
      | { buttons: number[]; onTouch: (p: { type?: string } | null, dx: number, dy: number) => void }
      | undefined;
    if (!ptr) return;
    const rotate = ptr.onTouch.bind(ptr);
    ptr.onTouch = (p, dx, dy) => {
      if (app.mode === "build" && p?.type === "touch") return;
      rotate(p, dx, dy);
    };
    // the left button (0) is also how a finger reports itself: let the camera see fingers, not the mouse
    const sync = (e: PointerEvent) => {
      if (app.mode === "build") ptr.buttons = e.pointerType === "touch" ? [0, 1, 2] : [1, 2];
    };
    app.canvas.addEventListener("pointerdown", sync, true);
    app.canvas.addEventListener("pointerup", sync, true);
  }

  cancel(): void {
    this.drag = null;
    this.pending = [];
    this.showGhosts([]);
    this.box?.dispose();
    this.box = null;
  }

  /** Keyboard shortcuts specific to BUILD mode. Returns true when handled. */
  onKey(e: KeyboardEvent): boolean {
    if (this.app.mode !== "build") return false;
    const k = e.key;
    const tools: Record<string, EditTool> = {
      v: "select",
      p: "place",
      b: "brush",
      e: "erase",
      l: "line",
      g: "rect",
      o: "circle",
      a: "paint",
    };
    if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === "a") {
      this.selectAll();
      return true;
    }
    if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === "d") {
      this.duplicateSelection();
      return true;
    }
    if (e.ctrlKey || e.metaKey) return false;
    if (k === "Delete" || k === "Backspace") {
      this.deleteSelection();
      return true;
    }
    if (k === "r" || k === "R") {
      this.rotateSelection((e.shiftKey ? -1 : 1) * (this.settings.angleSnap || Math.PI / 12), e.altKey);
      return true;
    }
    if (k === "m" || k === "M") {
      this.mirrorSelection(e.shiftKey ? "z" : "x");
      return true;
    }
    const t = tools[k.toLowerCase()];
    if (t) {
      this.settings.tool = t;
      this.cancel();
      this.listeners.forEach((f) => f());
      return true;
    }
    return false;
  }
}

export function wrapAngle(a: number): number {
  const t = Math.PI * 2;
  a %= t;
  if (a > Math.PI) a -= t;
  if (a < -Math.PI) a += t;
  return a;
}
