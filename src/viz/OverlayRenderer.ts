import { Constants } from "@babylonjs/core/Engines/constants";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { Color3, Color4 } from "@babylonjs/core/Maths/math.color";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { CreateLineSystem } from "@babylonjs/core/Meshes/Builders/linesBuilder";
import { CreateSphere } from "@babylonjs/core/Meshes/Builders/sphereBuilder";
import type { LinesMesh } from "@babylonjs/core/Meshes/linesMesh";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import type { Application } from "../app/Application";
import type { Recording } from "../replay/Recording";
import { hexToRgb, ramp } from "./colors";

const CACHE_HZ = 60;
/** Upper bound on the position cache (bytes); beyond it the cache rate is halved. */
const CACHE_BUDGET = 96 * 1024 * 1024;

/**
 * Recording-derived overlays: light trails / long exposure, motion ghosts and the causal network.
 * Everything is computed from the recording at the playhead, so overlays scrub and replay exactly.
 */
export class OverlayRenderer {
  private rec: Recording | null = null;
  private pos: Float32Array[] = [];
  private vis: Uint8Array[] = [];
  private rate = CACHE_HZ;
  /** One mesh kept for the whole session: a new one each frame would never be ready in time to be drawn. */
  private trails: Mesh;
  private trailKey = "";
  private trailPos = new Float32Array(0);
  private trailCol = new Float32Array(0);
  private ghostKey = "";
  private network: LinesMesh | null = null;
  private networkKey = "";
  private ghostMesh: Mesh;
  private tmpColor = [0, 0, 0];

  constructor(private app: Application) {
    const scene = app.sm.scene;
    this.ghostMesh = CreateSphere("ghosts", { diameter: 1, segments: 8 }, scene);
    const gm = new StandardMaterial("ghostsMat", scene);
    gm.disableLighting = true;
    gm.emissiveColor = Color3.White();
    gm.alpha = 0.22;
    this.ghostMesh.material = gm;
    this.ghostMesh.isPickable = false;
    this.ghostMesh.isVisible = false;
    this.ghostMesh.alwaysSelectAsActiveMesh = true;
    this.trails = new Mesh("trails", scene);
    const tm = new StandardMaterial("trailsMat", scene);
    tm.disableLighting = true;
    tm.emissiveColor = Color3.White();
    tm.backFaceCulling = false;
    tm.disableDepthWrite = true;
    this.trails.material = tm;
    this.trails.isPickable = false;
    this.trails.isVisible = false;
    this.trails.alwaysSelectAsActiveMesh = true;
    this.trails.hasVertexAlpha = true;
    app.frameHooks.add(() => this.update());
    app.drawOverlays = () => this.update();
    app.on("rebuild", () => this.reset());
  }

  private reset(): void {
    this.rec = null;
    this.pos = [];
    this.vis = [];
    this.trailKey = "";
    this.ghostKey = "";
    this.networkKey = "";
  }

  /** Extend the position cache up to the recorded head (incremental, forward-only). */
  private extendCache(rec: Recording): void {
    if (rec !== this.rec) {
      this.reset();
      this.rec = rec;
      const n = rec.header.nBalls;
      const bytesPerSec = n * 13 * CACHE_HZ;
      this.rate = bytesPerSec * 60 > CACHE_BUDGET ? CACHE_HZ / 2 : CACHE_HZ;
    }
    const n = rec.header.nBalls;
    let k = this.pos.length;
    const maxSamples = Math.floor(CACHE_BUDGET / Math.max(1, n * 13));
    while (k / this.rate <= rec.duration && k < maxSamples) {
      const st = rec.stateAt(rec.frameAt(k / this.rate));
      this.pos.push(st.pos.slice(0, n * 3));
      this.vis.push(st.visible.slice(0, n));
      k++;
    }
  }

  private update(): void {
    const app = this.app;
    const v = app.project.viz;
    const rec = app.recording;
    const on = rec && !app.previewMode && (v.trails || v.longExposure || v.ghosts);
    if (!on) {
      this.clearTrails();
      this.ghostMesh.isVisible = false;
    } else {
      this.extendCache(rec);
      if (v.trails || v.longExposure) this.drawTrails(app.playback.t);
      else this.clearTrails();
      if (v.ghosts) this.drawGhosts(app.playback.t);
      else this.ghostMesh.isVisible = false;
    }
    if (rec && !app.previewMode && v.causalNetwork) this.drawNetwork(app.playback.t, rec);
    else if (this.network) {
      this.network.dispose();
      this.network = null;
      this.networkKey = "";
    }
  }

  private clearTrails(): void {
    this.trails.isVisible = false;
    this.trailKey = "";
  }

  private ballColor(b: number, speed: number, out: number[]): void {
    const v = this.app.project.viz;
    switch (v.trailColorMode) {
      case "velocity":
        ramp("fire", Math.min(1, speed / 4), out);
        return;
      case "fixed": {
        const [r, g, bl] = hexToRgb(v.trailColor);
        out[0] = r;
        out[1] = g;
        out[2] = bl;
        return;
      }
      case "generation": {
        const gen = this.app.viz.gen[b] ?? -1;
        const cols = v.generationColors;
        const [r, g, bl] = hexToRgb(cols[Math.max(0, Math.min(cols.length - 1, gen))]!);
        out[0] = r;
        out[1] = g;
        out[2] = bl;
        return;
      }
      default: {
        // current displayed ball color (linear) → approximately sRGB for the line shader
        const c = this.app.world.ballColors;
        out[0] = Math.pow(Math.min(1, c[b * 4]!), 1 / 2.2);
        out[1] = Math.pow(Math.min(1, c[b * 4 + 1]!), 1 / 2.2);
        out[2] = Math.pow(Math.min(1, c[b * 4 + 2]!), 1 / 2.2);
      }
    }
  }

  /** Make room for `pairs` pairs of vertices. Every pair is linked to the next one; zero-width pairs separate the trails. */
  private reserveTrails(pairs: number): void {
    if (this.trailPos.length >= pairs * 6) return;
    const cap = Math.ceil(pairs * 1.5) + 1024;
    this.trailPos = new Float32Array(cap * 6);
    this.trailCol = new Float32Array(cap * 8);
    const idx = new Uint32Array((cap - 1) * 6);
    for (let i = 0; i < cap - 1; i++) idx.set([i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2], i * 6);
    this.trails.setVerticesData(VertexBuffer.PositionKind, this.trailPos, true);
    this.trails.setVerticesData(VertexBuffer.ColorKind, this.trailCol, true);
    this.trails.setIndices(idx, cap * 2);
  }

  /** Light trails: one ribbon per moving ball, turned towards the camera. */
  private drawTrails(t: number): void {
    const app = this.app;
    const v = app.project.viz;
    const cam = app.sm.scene.activeCamera;
    if (!cam) return;
    const n = app.frame.visible.length;
    const k1 = Math.min(this.pos.length - 1, Math.floor(t * this.rate));
    const k0 = v.longExposure
      ? Math.max(0, Math.floor(Math.max(0, app.playback.inPoint) * this.rate))
      : Math.max(0, Math.floor((t - v.trailDuration) * this.rate));
    if (k1 <= k0) return this.clearTrails();
    cam.getViewMatrix(true); // the camera may have moved since the last render
    const eye = cam.globalPosition;
    const key = `${t}|${k0}|${k1}|${eye.x}|${eye.y}|${eye.z}|${cam.fov}|${v.colorMode}|${v.trailWidth}|${v.longExposure}|${v.longExposureAdditive}|${v.trailColorMode}|${v.trailColor}|${v.trailOpacity}|${v.trailEmission}`;
    if (key === this.trailKey) return;
    const step = Math.max(1, Math.ceil((k1 - k0) / 240));
    const emission = 0.6 + v.trailEmission * 0.2;
    const maxTrails = 1500;
    const z = app.frame.pos;
    const a = this.pos[k0]!;
    const moving: number[] = [];
    for (let b = 0; b < n && moving.length < maxTrails; b++) {
      if (!app.frame.visible[b]) continue;
      const i = b * 3;
      // skip balls that did not move in the window
      if (Math.abs(a[i]! - z[i]!) + Math.abs(a[i + 1]! - z[i + 1]!) + Math.abs(a[i + 2]! - z[i + 2]!) >= 0.004) moving.push(b);
    }
    this.reserveTrails(moving.length * (Math.ceil((k1 - k0) / step) + 4));
    const P = this.trailPos;
    const C = this.trailCol;
    // never thinner than 1/720 of the picture's height: far trails would break up
    const minWidth = (2 * Math.tan(cam.fov / 2)) / 720;
    const pts: number[] = [];
    let pairs = 0;
    const pair = (x: number, y: number, zz: number, sx: number, sy: number, sz: number, alpha: number) => {
      const o = pairs * 6;
      P[o] = x - sx;
      P[o + 1] = y - sy;
      P[o + 2] = zz - sz;
      P[o + 3] = x + sx;
      P[o + 4] = y + sy;
      P[o + 5] = zz + sz;
      for (let c = pairs * 8; c < pairs * 8 + 8; c += 4) {
        C[c] = this.tmpColor[0]! * emission;
        C[c + 1] = this.tmpColor[1]! * emission;
        C[c + 2] = this.tmpColor[2]! * emission;
        C[c + 3] = alpha;
      }
      pairs++;
    };
    for (const b of moving) {
      pts.length = 0;
      for (let k = k0; k <= k1; k += step) {
        if (!this.vis[k]![b]) continue;
        const p = this.pos[k]!;
        pts.push(p[b * 3]!, p[b * 3 + 1]!, p[b * 3 + 2]!);
      }
      pts.push(z[b * 3]!, z[b * 3 + 1]!, z[b * 3 + 2]!);
      const m = pts.length / 3;
      if (m < 2) continue;
      this.ballColor(b, 0, this.tmpColor);
      pair(pts[0]!, pts[1]!, pts[2]!, 0, 0, 0, 0);
      for (let i = 0; i < m; i++) {
        const x = pts[i * 3]!;
        const y = pts[i * 3 + 1]!;
        const zz = pts[i * 3 + 2]!;
        const p = Math.max(0, i - 1) * 3;
        const q = Math.min(m - 1, i + 1) * 3;
        const dx = pts[q]! - pts[p]!;
        const dy = pts[q + 1]! - pts[p + 1]!;
        const dz = pts[q + 2]! - pts[p + 2]!;
        if (v.trailColorMode === "velocity")
          this.ballColor(b, (Math.hypot(dx, dy, dz) * this.rate) / (step * Math.max(1, (q - p) / 3)), this.tmpColor);
        const ex = eye.x - x;
        const ey = eye.y - y;
        const ez = eye.z - zz;
        // across the trail and perpendicular to the line of sight
        const sx = dy * ez - dz * ey;
        const sy = dz * ex - dx * ez;
        const sz = dx * ey - dy * ex;
        const len = Math.hypot(sx, sy, sz);
        const fade = v.longExposure ? 1 : (i + 1) / m;
        const width = Math.max(v.trailWidth * (0.3 + 0.7 * fade), minWidth * Math.hypot(ex, ey, ez));
        const w = len > 1e-9 ? width / 2 / len : 0;
        pair(x, y, zz, sx * w, sy * w, sz * w, v.trailOpacity * fade);
      }
      const e = (m - 1) * 3;
      pair(pts[e]!, pts[e + 1]!, pts[e + 2]!, 0, 0, 0, 0);
    }
    if (pairs < 2) return this.clearTrails();
    this.trails.updateVerticesData(VertexBuffer.PositionKind, P);
    this.trails.updateVerticesData(VertexBuffer.ColorKind, C);
    this.trails.subMeshes[0]!.indexCount = (pairs - 1) * 6;
    this.trails.material!.alphaMode = v.longExposure && v.longExposureAdditive ? Constants.ALPHA_ADD : Constants.ALPHA_COMBINE;
    this.trails.isVisible = true;
    this.trailKey = key;
  }

  private drawGhosts(t: number): void {
    const app = this.app;
    const v = app.project.viz;
    const gkey = `${t}|${this.pos.length}|${v.ghostCount}|${v.ghostSpacing}`;
    if (gkey === this.ghostKey) return;
    this.ghostKey = gkey;
    const n = app.frame.visible.length;
    const R = app.recording!.header.ballRadius;
    const mats: number[] = [];
    const cols: number[] = [];
    const z = app.frame.pos;
    for (let b = 0; b < n; b++) {
      if (!app.frame.visible[b]) continue;
      for (let g = 1; g <= v.ghostCount; g++) {
        const k = Math.round((t - g * v.ghostSpacing) * this.rate);
        if (k < 0 || k >= this.pos.length || !this.vis[k]![b]) break;
        const p = this.pos[k]!;
        const x = p[b * 3]!;
        const y = p[b * 3 + 1]!;
        const zz = p[b * 3 + 2]!;
        if (Math.abs(x - z[b * 3]!) + Math.abs(y - z[b * 3 + 1]!) + Math.abs(zz - z[b * 3 + 2]!) < R * 0.5) break;
        const s = R * 2 * (1 - (g / (v.ghostCount + 1)) * 0.3);
        mats.push(s, 0, 0, 0, 0, s, 0, 0, 0, 0, s, 0, x, y, zz, 1);
        this.ballColor(b, 0, this.tmpColor);
        const fade = 1 - g / (v.ghostCount + 1);
        cols.push(this.tmpColor[0]! * fade, this.tmpColor[1]! * fade, this.tmpColor[2]! * fade, 1);
      }
    }
    if (!mats.length) {
      this.ghostMesh.isVisible = false;
      return;
    }
    this.ghostMesh.thinInstanceSetBuffer("matrix", new Float32Array(mats), 16, true);
    this.ghostMesh.thinInstanceSetBuffer("color", new Float32Array(cols), 4, true);
    this.ghostMesh.isVisible = true;
  }

  private drawNetwork(t: number, rec: Recording): void {
    const a = this.app.analytics;
    a.index();
    let n = 0;
    while (n < a.actTimes.length && a.actTimes[n]! <= t) n++;
    const v = this.app.project.viz;
    const key = `${n}|${v.highlightLongestChain}|${rec.events.count}`;
    if (key === this.networkKey) return;
    this.networkKey = key;
    this.network?.dispose();
    this.network = null;
    const traps = rec.header.layout.traps;
    const chain = v.highlightLongestChain ? new Set(a.longestChain()) : new Set<number>();
    const lines: Vector3[][] = [];
    const colors: Color4[][] = [];
    const y = 0.06;
    let maxGen = 1;
    for (let i = 0; i < n; i++) maxGen = Math.max(maxGen, a.actGen[i]!);
    const c = [0, 0, 0];
    for (let i = 0; i < n; i++) {
      const to = traps[a.actTrap[i]!];
      const src = a.actSource[i]!;
      const from = src >= 0 ? traps[src] : null;
      if (!to) continue;
      const p1 = new Vector3(to.x, y, to.z);
      const p0 = from ? new Vector3(from.x, y, from.z) : new Vector3(to.x, y + 0.25, to.z);
      // arc between the two traps
      const mid = Vector3.Lerp(p0, p1, 0.5);
      mid.y += Math.min(0.15, Vector3.Distance(p0, p1) * 0.35);
      const pts = [
        p0,
        Vector3.Lerp(p0, mid, 0.5).add(new Vector3(0, 0.02, 0)),
        mid,
        Vector3.Lerp(mid, p1, 0.5).add(new Vector3(0, 0.02, 0)),
        p1,
      ];
      const inChain = chain.has(a.actTrap[i]!) && (src < 0 || chain.has(src));
      if (inChain) c.splice(0, 3, 1, 0.55, 0.15);
      else ramp("viridis", a.actGen[i]! / maxGen, c);
      const alpha = inChain ? 1 : 0.55;
      lines.push(pts);
      colors.push(pts.map(() => new Color4(c[0]!, c[1]!, c[2]!, alpha)));
    }
    if (!lines.length) return;
    const m = CreateLineSystem("causal", { lines, colors, useVertexAlpha: true }, this.app.sm.scene);
    m.isPickable = false;
    this.network = m;
  }
}
