import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { DynamicTexture } from "@babylonjs/core/Materials/Textures/dynamicTexture";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { CreateSphere } from "@babylonjs/core/Meshes/Builders/sphereBuilder";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import { TRAP, restingBallLocal, slotForBall } from "../core/trapSpec";
import type { LayoutDef } from "../core/types";
import { FrameState } from "../replay/Recording";
import type { SceneManager } from "./SceneManager";
import { createBallTexture, createWoodTextures } from "./textures";
import { buildTrapMeshes, type TrapMeshes } from "./TrapModel";

export type BallLook = "plastic" | "neon" | "metal" | "glass" | "uv" | "mono";
export type TrapLook = "normal" | "xray" | "wireframe" | "dark";

/**
 * Visual representation of the experiment: thin-instanced traps and balls.
 * Reads only FrameState (recorded/interpolated data), never the physics world.
 */
export class WorldView {
  traps: TrapMeshes | null = null;
  balls: Mesh | null = null;
  nTraps = 0;
  nBalls = 0;
  ballRadius = 0.02;
  layout: LayoutDef | null = null;
  private baseMats = new Float32Array(0);
  private shadowMats = new Float32Array(0);
  private barMats = new Float32Array(0);
  private ballMatrix = new Float32Array(0);
  ballColors = new Float32Array(0);
  trapColors = new Float32Array(0);
  private lastAngles = new Float32Array(0);
  private lastTrapPos = new Float32Array(0);
  private lastTrapQuat = new Float32Array(0);
  private lastBallVis = new Uint8Array(0);
  private lastBallPos = new Float32Array(0);
  private lastBallQuat = new Float32Array(0);
  private detail = -1;
  private ballSegments = 0;
  private readonly tmpPos = new Float32Array(3);
  private readonly tmpQuat = new Float32Array(4);

  readonly woodMat: PBRMaterial;
  readonly metalMat: PBRMaterial;
  readonly cupMat: PBRMaterial;
  readonly shadowMat: StandardMaterial;
  readonly ballMaterials: Record<BallLook, PBRMaterial>;
  ballLook: BallLook = "plastic";
  trapLook: TrapLook = "normal";

  constructor(private sm: SceneManager) {
    const scene = sm.scene;
    const wood = createWoodTextures(scene);
    this.woodMat = new PBRMaterial("wood", scene);
    this.woodMat.albedoTexture = wood.albedo;
    this.woodMat.metallicTexture = wood.rough;
    this.woodMat.useRoughnessFromMetallicTextureGreen = true;
    this.woodMat.useMetallnessFromMetallicTextureBlue = true;
    this.woodMat.useRoughnessFromMetallicTextureAlpha = false;
    this.woodMat.metallic = 1;
    this.woodMat.roughness = 1;
    this.woodMat.bumpTexture = wood.bump;
    this.woodMat.bumpTexture.level = 0.35;
    this.woodMat.clearCoat.isEnabled = true;
    this.woodMat.clearCoat.intensity = 0.25;
    this.woodMat.clearCoat.roughness = 0.35;

    this.metalMat = new PBRMaterial("steel", scene);
    this.metalMat.albedoColor = new Color3(0.82, 0.83, 0.86);
    this.metalMat.metallic = 1;
    this.metalMat.roughness = 0.22;

    this.cupMat = new PBRMaterial("cupMetal", scene);
    this.cupMat.albedoColor = new Color3(0.86, 0.72, 0.45);
    this.cupMat.metallic = 1;
    this.cupMat.roughness = 0.28;
    this.cupMat.backFaceCulling = false;

    this.shadowMat = new StandardMaterial("contactShadow", scene);
    const st = new DynamicTexture("shadowTex", { width: 128, height: 128 }, scene, true);
    const ctx = st.getContext() as CanvasRenderingContext2D;
    const g = ctx.createRadialGradient(64, 64, 4, 64, 64, 64);
    g.addColorStop(0, "rgba(0,0,0,0.55)");
    g.addColorStop(0.55, "rgba(0,0,0,0.3)");
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 128);
    st.update();
    st.hasAlpha = true;
    this.shadowMat.diffuseTexture = st;
    this.shadowMat.useAlphaFromDiffuseTexture = true;
    this.shadowMat.disableLighting = true;
    this.shadowMat.emissiveColor = Color3.Black();
    this.shadowMat.diffuseColor = Color3.Black();
    this.shadowMat.alpha = 0.9;
    this.shadowMat.disableDepthWrite = true;
    this.shadowMat.zOffset = -2;

    const ballTex = createBallTexture(scene);
    const plastic = new PBRMaterial("ballPlastic", scene);
    plastic.albedoTexture = ballTex;
    plastic.albedoColor = new Color3(0.88, 0.88, 0.88);
    plastic.metallic = 0;
    plastic.roughness = 0.42;
    plastic.environmentIntensity = 0.9;

    const neon = new PBRMaterial("ballNeon", scene);
    neon.unlit = true;
    neon.albedoColor = new Color3(1, 1, 1);

    const metal = new PBRMaterial("ballMetal", scene);
    metal.metallic = 1;
    metal.roughness = 0.08;
    metal.albedoColor = new Color3(0.95, 0.95, 0.95);

    const glass = new PBRMaterial("ballGlass", scene);
    glass.metallic = 0;
    glass.roughness = 0.02;
    glass.alpha = 0.35;
    glass.indexOfRefraction = 1.5;
    glass.useRadianceOverAlpha = true;
    glass.useSpecularOverAlpha = true;
    glass.albedoColor = new Color3(0.9, 0.95, 1);

    const uv = new PBRMaterial("ballUV", scene);
    uv.albedoTexture = ballTex;
    uv.roughness = 0.5;
    uv.metallic = 0;
    uv.emissiveTexture = ballTex;
    uv.emissiveColor = new Color3(0.6, 0.6, 0.6);

    const mono = new PBRMaterial("ballMono", scene);
    mono.albedoTexture = ballTex;
    mono.roughness = 0.6;
    mono.metallic = 0;

    this.ballMaterials = { plastic, neon, metal, glass, uv, mono };
  }

  /** (Re)build instance buffers for a layout. nBalls includes launcher pool balls. */
  build(layout: LayoutDef, nBalls: number, ballRadius: number, detail: number, ballSegments: number): void {
    this.layout = layout;
    const n = layout.traps.length;
    if (!this.traps || detail !== this.detail) {
      this.disposeTraps();
      this.traps = buildTrapMeshes(this.sm.scene, detail);
      this.traps.base.material = this.woodMat;
      this.traps.metal.material = this.metalMat;
      this.traps.bar.material = this.metalMat;
      this.traps.cups.material = this.cupMat;
      this.traps.shadow.material = this.shadowMat;
      // Only substantial solid parts cast shadows; sub-millimeter spring wires and small cups are sub-texel.
      for (const m of [this.traps.base, this.traps.bar]) this.sm.addShadowCaster(m);
      for (const m of [this.traps.base, this.traps.metal, this.traps.bar, this.traps.cups, this.traps.shadow]) {
        m.freezeWorldMatrix();
      }
      // Non-shadow-caster instanced meshes are always active; skip per-instance bounding-box scans on rebuild.
      this.traps.metal.doNotSyncBoundingInfo = true;
      this.traps.cups.doNotSyncBoundingInfo = true;
      this.traps.shadow.doNotSyncBoundingInfo = true;
      this.detail = detail;
      this.applyTrapLook();
    }
    if (!this.balls || ballSegments !== this.ballSegments) {
      if (this.balls) {
        this.sm.removeShadowCaster(this.balls);
        this.balls.dispose();
      }
      this.balls = CreateSphere("balls", { diameter: 2, segments: ballSegments }, this.sm.scene);
      this.balls.isPickable = false;
      this.balls.alwaysSelectAsActiveMesh = true;
      this.balls.freezeWorldMatrix();
      this.balls.material = this.ballMaterials[this.ballLook];
      this.sm.addShadowCaster(this.balls);
      this.ballSegments = ballSegments;
      this.nBalls = -1;
    }
    this.nTraps = n;
    this.ballRadius = ballRadius;
    this.baseMats = new Float32Array(n * 16);
    this.shadowMats = new Float32Array(n * 16);
    this.barMats = new Float32Array(n * 16);
    this.lastAngles = new Float32Array(n).fill(-999);
    this.lastTrapPos = new Float32Array(n * 3).fill(NaN);
    this.lastTrapQuat = new Float32Array(n * 4).fill(NaN);
    this.trapColors = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      // subtle per-trap wood variation
      const v = 0.9 + 0.1 * Math.abs((Math.sin(i * 12.9898 + layout.seed) * 43758.5453) % 1);
      this.trapColors.set([v, v * (0.97 + (0.03 * ((i * 7) % 3)) / 2), v * 0.96, 1], i * 4);
    }
    const tm = this.traps!;
    tm.base.thinInstanceSetBuffer("matrix", n ? this.baseMats : null, 16, false);
    tm.metal.thinInstanceSetBuffer("matrix", n ? this.baseMats : null, 16, false);
    tm.shadow.thinInstanceSetBuffer("matrix", n ? this.shadowMats : null, 16, false);
    for (const m of [tm.base, tm.metal, tm.shadow]) m.isVisible = n > 0;
    tm.base.thinInstanceSetBuffer("color", n ? this.trapColors : null, 4, false);
    tm.bar.thinInstanceSetBuffer("matrix", n ? this.barMats : null, 16, false);
    tm.cups.thinInstanceSetBuffer("matrix", n ? this.barMats : null, 16, false);
    tm.bar.isVisible = tm.cups.isVisible = n > 0;
    this.applyTrapLook();
    this.setBallCount(nBalls);
    const rest = new FrameState(0, n);
    rest.setLayoutPoses(layout);
    this.updateTraps(rest);
  }

  setBallCount(nBalls: number): void {
    if (nBalls === this.nBalls) {
      this.lastBallVis.fill(255);
      return;
    }
    this.nBalls = nBalls;
    this.ballMatrix = new Float32Array(nBalls * 16);
    this.ballColors = new Float32Array(nBalls * 4).fill(1);
    this.lastBallVis = new Uint8Array(nBalls).fill(255);
    this.lastBallPos = new Float32Array(nBalls * 3);
    this.lastBallQuat = new Float32Array(nBalls * 4);
    this.balls!.thinInstanceSetBuffer("matrix", nBalls ? this.ballMatrix : null, 16, false);
    this.balls!.thinInstanceSetBuffer("color", nBalls ? this.ballColors : null, 4, false);
    this.balls!.isVisible = nBalls > 0;
  }

  /**
   * Update base, contact shadow, bar and cup matrices of the traps whose base pose or bar angle
   * changed. Returns true if any changed.
   */
  updateTraps(s: FrameState): boolean {
    if (!this.traps || !this.nTraps) return false;
    const n = this.nTraps;
    let minMoved = n;
    let maxMoved = -1;
    let minSwung = n;
    let maxSwung = -1;
    const tp = s.trapPos;
    const tq = s.trapQuat;
    const ta = s.trapAngle;
    const la = this.lastAngles;
    const lp = this.lastTrapPos;
    const lq = this.lastTrapQuat;
    const baseMats = this.baseMats;
    const shadowMats = this.shadowMats;
    const barMats = this.barMats;
    const bp = this.tmpPos;
    const bq = this.tmpQuat;
    for (let i = 0; i < n; i++) {
      const a = ta[i]!;
      const i3 = i * 3;
      const i4 = i * 4;
      const px = tp[i3]!,
        py = tp[i3 + 1]!,
        pz = tp[i3 + 2]!;
      const qx = tq[i4]!,
        qy = tq[i4 + 1]!,
        qz = tq[i4 + 2]!,
        qw = tq[i4 + 3]!;
      const poseChanged =
        px !== lp[i3] ||
        py !== lp[i3 + 1] ||
        pz !== lp[i3 + 2] ||
        qx !== lq[i4] ||
        qy !== lq[i4 + 1] ||
        qz !== lq[i4 + 2] ||
        qw !== lq[i4 + 3];
      if (!poseChanged && a === la[i]) continue;
      const o = i * 16;
      if (poseChanged) {
        lp[i3] = px;
        lp[i3 + 1] = py;
        lp[i3 + 2] = pz;
        lq[i4] = qx;
        lq[i4 + 1] = qy;
        lq[i4 + 2] = qz;
        lq[i4 + 3] = qw;
        composeMatrix(tp, i3, tq, i4, 1, baseMats, o);
        // the contact shadow stays on the table under the base (yaw from horizontal +X projection, no trig)
        const ax = 1 - 2 * (qy * qy + qz * qz);
        const az = 2 * (qx * qz - qy * qw);
        const len = Math.sqrt(ax * ax + az * az);
        const c = len > 1e-8 ? ax / len : 1;
        const sn = len > 1e-8 ? -az / len : 0;
        shadowMats[o] = c;
        shadowMats[o + 1] = 0;
        shadowMats[o + 2] = -sn;
        shadowMats[o + 3] = 0;
        shadowMats[o + 4] = 0;
        shadowMats[o + 5] = 1;
        shadowMats[o + 6] = 0;
        shadowMats[o + 7] = 0;
        shadowMats[o + 8] = sn;
        shadowMats[o + 9] = 0;
        shadowMats[o + 10] = c;
        shadowMats[o + 11] = 0;
        shadowMats[o + 12] = px;
        shadowMats[o + 13] = 0;
        shadowMats[o + 14] = pz;
        shadowMats[o + 15] = 1;
        if (i < minMoved) minMoved = i;
        if (i > maxMoved) maxMoved = i;
      }
      la[i] = a;
      barPose(tp, i3, tq, i4, a, bp, bq);
      composeMatrix(bp, 0, bq, 0, 1, barMats, o);
      if (i < minSwung) minSwung = i;
      if (i > maxSwung) maxSwung = i;
    }
    if (maxMoved >= minMoved) {
      uploadMatrixRange(this.traps.base, baseMats, minMoved, maxMoved, n);
      uploadMatrixRange(this.traps.metal, baseMats, minMoved, maxMoved, n);
      uploadMatrixRange(this.traps.shadow, shadowMats, minMoved, maxMoved, n);
    }
    if (maxSwung >= minSwung) {
      uploadMatrixRange(this.traps.bar, barMats, minSwung, maxSwung, n);
      uploadMatrixRange(this.traps.cups, barMats, minSwung, maxSwung, n);
    }
    return maxSwung >= minSwung;
  }

  /** Apply a reconstructed frame. Returns true if any ball or bar transform changed. */
  applyFrame(s: FrameState): boolean {
    const m = this.ballMatrix;
    const r = this.ballRadius;
    const n = Math.min(this.nBalls, s.visible.length);
    const lvis = this.lastBallVis;
    const lpos = this.lastBallPos;
    const lq = this.lastBallQuat;
    const pos = s.pos;
    const quat = s.quat;
    const vis = s.visible;
    let minChanged = n;
    let maxChanged = -1;
    for (let b = 0; b < n; b++) {
      const v = vis[b]!;
      const o = b * 16;
      if (!v) {
        if (lvis[b] !== 0) {
          m.fill(0, o, o + 16);
          m[o + 13] = -100;
          m[o + 15] = 1;
          lvis[b] = 0;
          if (b < minChanged) minChanged = b;
          if (b > maxChanged) maxChanged = b;
        }
        continue;
      }
      const p3 = b * 3;
      const q4 = b * 4;
      const px = pos[p3]!,
        py = pos[p3 + 1]!,
        pz = pos[p3 + 2]!;
      const qx = quat[q4]!,
        qy = quat[q4 + 1]!,
        qz = quat[q4 + 2]!,
        qw = quat[q4 + 3]!;
      if (
        lvis[b] === 1 &&
        lpos[p3] === px &&
        lpos[p3 + 1] === py &&
        lpos[p3 + 2] === pz &&
        lq[q4] === qx &&
        lq[q4 + 1] === qy &&
        lq[q4 + 2] === qz &&
        lq[q4 + 3] === qw
      ) {
        continue;
      }
      lvis[b] = 1;
      lpos[p3] = px;
      lpos[p3 + 1] = py;
      lpos[p3 + 2] = pz;
      lq[q4] = qx;
      lq[q4 + 1] = qy;
      lq[q4 + 2] = qz;
      lq[q4 + 3] = qw;
      composeMatrix(pos, p3, quat, q4, r, m, o);
      if (b < minChanged) minChanged = b;
      if (b > maxChanged) maxChanged = b;
    }
    const ballsChanged = maxChanged >= minChanged;
    if (ballsChanged && this.balls) uploadMatrixRange(this.balls, m, minChanged, maxChanged, this.nBalls);
    const trapsChanged = this.updateTraps(s);
    return ballsChanged || trapsChanged;
  }

  updateBallColors(minIdx = 0, maxIdx = this.nBalls - 1): void {
    const mesh = this.balls;
    if (!mesh || maxIdx < minIdx) return;
    if (minIdx === 0 && maxIdx >= this.nBalls - 1) {
      mesh.thinInstanceBufferUpdated("color");
      return;
    }
    const vb = (mesh as any)._userThinInstanceBuffersStorage?.vertexBuffers?.instanceColor;
    if (vb?.updateDirectly) {
      vb.updateDirectly(this.ballColors.subarray(minIdx * 4, (maxIdx + 1) * 4), minIdx * 4, false);
    } else {
      mesh.thinInstanceBufferUpdated("color");
    }
  }

  updateTrapColors(): void {
    this.traps?.base.thinInstanceBufferUpdated("color");
  }

  setBallLook(look: BallLook): void {
    this.ballLook = look;
    if (this.balls) this.balls.material = this.ballMaterials[look];
  }

  setTrapLook(look: TrapLook): void {
    this.trapLook = look;
    this.applyTrapLook();
  }

  private applyTrapLook(): void {
    const xray = this.trapLook === "xray";
    const wire = this.trapLook === "wireframe";
    for (const mat of [this.woodMat, this.metalMat, this.cupMat]) {
      mat.wireframe = wire;
      mat.alpha = xray ? 0.18 : 1;
      mat.transparencyMode = xray ? PBRMaterial.MATERIAL_ALPHABLEND : PBRMaterial.MATERIAL_OPAQUE;
    }
    this.woodMat.albedoColor = this.trapLook === "dark" ? new Color3(0.12, 0.12, 0.13) : Color3.White();
    if (this.traps) this.traps.shadow.isVisible = !xray && !wire && this.nTraps > 0;
  }

  /** Preview state from a layout (balls resting on their traps), used by the editor. */
  static previewState(layout: LayoutDef, ballRadius: number, nBalls: number): FrameState {
    const st = new FrameState(nBalls, layout.traps.length);
    st.setLayoutPoses(layout);
    let b = 0;
    for (const t of layout.traps) {
      const count = Math.max(0, Math.min(2, t.balls | 0));
      const c = Math.cos(t.yaw);
      const s = Math.sin(t.yaw);
      for (let k = 0; k < count; k++) {
        const l = restingBallLocal(slotForBall(count, k), ballRadius);
        st.pos[b * 3] = t.x + l[0] * c + l[2] * s;
        st.pos[b * 3 + 1] = l[1];
        st.pos[b * 3 + 2] = t.z - l[0] * s + l[2] * c;
        st.quat[b * 4 + 3] = 1;
        st.visible[b] = 1;
        b++;
      }
    }
    return st;
  }

  private disposeTraps(): void {
    if (!this.traps) return;
    for (const m of Object.values(this.traps)) {
      this.sm.removeShadowCaster(m);
      m.dispose();
    }
    this.traps = null;
  }

  dispose(): void {
    this.disposeTraps();
    if (this.balls) {
      this.sm.removeShadowCaster(this.balls);
      this.balls.dispose();
      this.balls = null;
    }
  }
}

/** Trap world matrix (Babylon RotationY(yaw) then translation). */
export function trapMatrix(x: number, z: number, yaw: number, out: Float32Array, o: number): void {
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  out[o] = c;
  out[o + 1] = 0;
  out[o + 2] = -s;
  out[o + 3] = 0;
  out[o + 4] = 0;
  out[o + 5] = 1;
  out[o + 6] = 0;
  out[o + 7] = 0;
  out[o + 8] = s;
  out[o + 9] = 0;
  out[o + 10] = c;
  out[o + 11] = 0;
  out[o + 12] = x;
  out[o + 13] = 0;
  out[o + 14] = z;
  out[o + 15] = 1;
}

/** Upload only the modified instance matrix range [minIdx..maxIdx] to the GPU buffer. */
function uploadMatrixRange(mesh: Mesh, data: Float32Array, minIdx: number, maxIdx: number, total: number): void {
  if (minIdx === 0 && maxIdx >= total - 1) {
    mesh.thinInstanceBufferUpdated("matrix");
    return;
  }
  const buf = (mesh as any)._thinInstanceDataStorage?.matrixBuffer;
  if (buf?.updateDirectly) {
    const count = maxIdx - minIdx + 1;
    buf.updateDirectly(data.subarray(minIdx * 16, (maxIdx + 1) * 16), minIdx * 16, count);
  } else {
    mesh.thinInstanceBufferUpdated("matrix");
  }
}

let cachedBarTheta = 0;
let cachedBarHz = 0;
let cachedBarHw = 1;

/**
 * Bar pose for a base pose and bar angle θ: pivot position, and orientation base ⊗ rotation about
 * the local Z axis by −θ (θ = 0: bar cocked along −X). Same convention as Simulation.barPose.
 */
export function barPose(
  p: Float32Array,
  po: number,
  q: Float32Array,
  qo: number,
  theta: number,
  outPos: Float32Array,
  outQ: Float32Array,
): void {
  const qx = q[qo]!,
    qy = q[qo + 1]!,
    qz = q[qo + 2]!,
    qw = q[qo + 3]!;
  // pivot (TRAP.pivotX, TRAP.pivotY, 0) rotated by q
  const vx = TRAP.pivotX;
  const vy = TRAP.pivotY;
  const tx = 2 * (-qz * vy);
  const ty = 2 * (qz * vx);
  const tz = 2 * (qx * vy - qy * vx);
  outPos[0] = p[po]! + vx + qw * tx + (qy * tz - qz * ty);
  outPos[1] = p[po + 1]! + vy + qw * ty + (qz * tx - qx * tz);
  outPos[2] = p[po + 2]! + qw * tz + (qx * ty - qy * tx);
  if (theta === 0) {
    outQ[0] = qx;
    outQ[1] = qy;
    outQ[2] = qz;
    outQ[3] = qw;
    return;
  }
  let hz: number, hw: number;
  if (theta === cachedBarTheta) {
    hz = cachedBarHz;
    hw = cachedBarHw;
  } else {
    hz = -Math.sin(theta * 0.5);
    hw = Math.cos(theta * 0.5);
    cachedBarTheta = theta;
    cachedBarHz = hz;
    cachedBarHw = hw;
  }
  outQ[0] = qx * hw + qy * hz;
  outQ[1] = qy * hw - qx * hz;
  outQ[2] = qz * hw + qw * hz;
  outQ[3] = qw * hw - qz * hz;
}

/** Compose scale·rotation(quat)·translation into a Babylon (row-major) matrix. */
export function composeMatrix(
  pos: Float32Array,
  po: number,
  q: Float32Array,
  qo: number,
  s: number,
  out: Float32Array,
  o: number,
): void {
  const x = q[qo]!,
    y = q[qo + 1]!,
    z = q[qo + 2]!,
    w = q[qo + 3]!;
  const xx = x * x,
    yy = y * y,
    zz = z * z,
    xy = x * y,
    zw = z * w,
    zx = z * x,
    yw = y * w,
    yz = y * z,
    xw = x * w;
  out[o] = (1 - 2 * (yy + zz)) * s;
  out[o + 1] = 2 * (xy + zw) * s;
  out[o + 2] = 2 * (zx - yw) * s;
  out[o + 3] = 0;
  out[o + 4] = 2 * (xy - zw) * s;
  out[o + 5] = (1 - 2 * (zz + xx)) * s;
  out[o + 6] = 2 * (yz + xw) * s;
  out[o + 7] = 0;
  out[o + 8] = 2 * (zx + yw) * s;
  out[o + 9] = 2 * (yz - xw) * s;
  out[o + 10] = (1 - 2 * (yy + xx)) * s;
  out[o + 11] = 0;
  out[o + 12] = pos[po]!;
  out[o + 13] = pos[po + 1]!;
  out[o + 14] = pos[po + 2]!;
  out[o + 15] = 1;
}
