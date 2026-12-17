import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { EnclosureDef } from "../core/types";
import type { SceneManager } from "./SceneManager";

/**
 * Transparent acrylic enclosure: panels with visible thickness, Fresnel reflections from the IBL,
 * bright polished edges and an optional aluminum frame. Visibility is independent from physics.
 */
export class EnclosureView {
  root: TransformNode | null = null;
  private acrylic: PBRMaterial;
  private edge: PBRMaterial;
  private alu: PBRMaterial;
  panels: Record<string, Mesh[]> = {};
  xray = false;
  /** Frame meshes registered as shadow casters (unregistered on rebuild). */
  private casters: Mesh[] = [];
  private lastFadeMask = -1;

  constructor(private sm: SceneManager) {
    const scene = sm.scene;
    const a = new PBRMaterial("acrylic", scene);
    a.albedoColor = new Color3(0.96, 0.98, 1);
    a.metallic = 0;
    a.roughness = 0.04;
    a.indexOfRefraction = 1.49;
    a.alpha = 0.07;
    a.useRadianceOverAlpha = true;
    a.useSpecularOverAlpha = true;
    a.transparencyMode = PBRMaterial.MATERIAL_ALPHABLEND;
    a.backFaceCulling = false;
    a.environmentIntensity = 0.55;
    this.acrylic = a;

    const e = new PBRMaterial("acrylicEdge", scene);
    e.albedoColor = new Color3(0.75, 0.92, 0.95);
    e.metallic = 0;
    e.roughness = 0.08;
    e.alpha = 0.55;
    e.emissiveColor = new Color3(0.05, 0.09, 0.1);
    e.transparencyMode = PBRMaterial.MATERIAL_ALPHABLEND;
    e.useRadianceOverAlpha = true;
    e.useSpecularOverAlpha = true;
    this.edge = e;

    const al = new PBRMaterial("aluminum", scene);
    al.albedoColor = new Color3(0.78, 0.79, 0.8);
    al.metallic = 1;
    al.roughness = 0.38;
    this.alu = al;
  }

  build(enc: EnclosureDef): void {
    this.releaseCasters();
    this.root?.dispose(false, false);
    const scene = this.sm.scene;
    const root = new TransformNode("enclosure", scene);
    this.root = root;
    this.panels = {};
    this.lastFadeMask = -1;
    const t = enc.wallThickness;
    const W = enc.width;
    const D = enc.depth;
    const H = enc.height;
    this.acrylic.alpha = enc.opacity;
    const panel = (name: string, w: number, h: number, d: number, x: number, y: number, z: number) => {
      const list: Mesh[] = [];
      const p = CreateBox(name, { width: w, height: h, depth: d }, scene);
      p.position.set(x, y, z);
      p.material = this.acrylic;
      p.parent = root;
      p.isPickable = false;
      p.freezeWorldMatrix();
      list.push(p);
      // polished edges (visible thickness) — merged into 1 draw call per panel
      const e = 0.0016;
      const strips: [number, number, number, number, number, number][] =
        d <= t + 1e-6
          ? [
              [w, e, d + 0.0004, 0, h / 2 - e / 2, 0],
              [w, e, d + 0.0004, 0, -h / 2 + e / 2, 0],
              [e, h, d + 0.0004, w / 2 - e / 2, 0, 0],
              [e, h, d + 0.0004, -w / 2 + e / 2, 0, 0],
            ]
          : w <= t + 1e-6
            ? [
                [w + 0.0004, e, d, 0, h / 2 - e / 2, 0],
                [w + 0.0004, e, d, 0, -h / 2 + e / 2, 0],
                [w + 0.0004, h, e, 0, 0, d / 2 - e / 2],
                [w + 0.0004, h, e, 0, 0, -d / 2 + e / 2],
              ]
            : [
                [w, h + 0.0004, e, 0, 0, d / 2 - e / 2],
                [w, h + 0.0004, e, 0, 0, -d / 2 + e / 2],
                [e, h + 0.0004, d, w / 2 - e / 2, 0, 0],
                [e, h + 0.0004, d, -w / 2 + e / 2, 0, 0],
              ];
      const edgeParts: Mesh[] = [];
      for (const [sw, sh, sd, ox, oy, oz] of strips) {
        const s = CreateBox(name + "Edge", { width: sw, height: sh, depth: sd }, scene);
        s.position.set(x + ox, y + oy, z + oz);
        edgeParts.push(s);
      }
      const mergedEdges = Mesh.MergeMeshes(edgeParts, true, true);
      if (mergedEdges) {
        mergedEdges.name = name + "Edges";
        mergedEdges.material = this.edge;
        mergedEdges.parent = root;
        mergedEdges.isPickable = false;
        mergedEdges.freezeWorldMatrix();
        list.push(mergedEdges);
      }
      this.panels[name] = list;
    };
    panel("north", W + 2 * t, H, t, 0, H / 2, -D / 2 - t / 2);
    panel("south", W + 2 * t, H, t, 0, H / 2, D / 2 + t / 2);
    panel("west", t, H, D, -W / 2 - t / 2, H / 2, 0);
    panel("east", t, H, D, W / 2 + t / 2, H / 2, 0);
    if (enc.ceiling) panel("top", W + 2 * t, t, D + 2 * t, 0, H + t / 2, 0);
    if (enc.frame) {
      const f = 0.012;
      const frameParts: Mesh[] = [];
      const add = (w: number, h: number, d: number, x: number, y: number, z: number) => {
        const b = CreateBox("framePart", { width: w, height: h, depth: d }, scene);
        b.position.set(x, y, z);
        frameParts.push(b);
      };
      const ox = W / 2 + t;
      const oz = D / 2 + t;
      for (const sx of [-1, 1])
        for (const sz of [-1, 1]) add(f, H + t, f, sx * (ox + f / 2 - t / 2), (H + t) / 2, sz * (oz + f / 2 - t / 2));
      for (const y of [f / 2, H + t - f / 2]) {
        if (y > f && !enc.ceiling) continue;
        for (const sz of [-1, 1]) add(W + 2 * t + 2 * f, f, f, 0, y, sz * (oz + f / 2 - t / 2));
        for (const sx of [-1, 1]) add(f, f, D + 2 * t, sx * (ox + f / 2 - t / 2), y, 0);
      }
      const frame = Mesh.MergeMeshes(frameParts, true, true);
      if (frame) {
        frame.name = "enclosureFrame";
        frame.material = this.alu;
        frame.parent = root;
        frame.isPickable = false;
        frame.freezeWorldMatrix();
        this.sm.addShadowCaster(frame);
        this.casters.push(frame);
      }
    }
    this.applyVisibility(enc);
  }

  applyVisibility(enc: EnclosureDef): void {
    for (const [name, meshes] of Object.entries(this.panels)) {
      const hidden = enc.hidden[name as keyof EnclosureDef["hidden"]];
      for (const m of meshes) m.isVisible = !hidden;
    }
    this.acrylic.alpha = this.xray ? Math.min(0.05, enc.opacity) : enc.opacity;
  }

  /** Walls facing the camera can be faded so the interior stays readable from every angle. */
  fadeTowardCamera(camX: number, camZ: number, enc: EnclosureDef): void {
    const n = camZ < -enc.depth / 2 ? 1 : 0;
    const s = camZ > enc.depth / 2 ? 2 : 0;
    const w = camX < -enc.width / 2 ? 4 : 0;
    const e = camX > enc.width / 2 ? 8 : 0;
    const mask = n | s | w | e;
    if (mask === this.lastFadeMask) return;
    this.lastFadeMask = mask;
    const set = (name: string, bit: number) => {
      const list = this.panels[name];
      if (!list) return;
      const v = bit ? 0.3 : 1;
      for (let i = 0; i < list.length; i++) list[i]!.visibility = v;
    };
    set("north", n);
    set("south", s);
    set("west", w);
    set("east", e);
  }

  private releaseCasters(): void {
    for (const m of this.casters) this.sm.removeShadowCaster(m);
    this.casters = [];
  }

  dispose(): void {
    this.releaseCasters();
    this.root?.dispose(false, false);
    this.root = null;
  }
}
