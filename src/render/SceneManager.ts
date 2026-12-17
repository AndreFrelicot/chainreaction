import { ArcRotateCamera } from "@babylonjs/core/Cameras/arcRotateCamera";
import { Camera } from "@babylonjs/core/Cameras/camera";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine";
import { Constants } from "@babylonjs/core/Engines/constants";
import { Engine } from "@babylonjs/core/Engines/engine";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight";
import { PointLight } from "@babylonjs/core/Lights/pointLight";
import { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator";
import { ColorCurves } from "@babylonjs/core/Materials/colorCurves";
import { ImageProcessingConfiguration } from "@babylonjs/core/Materials/imageProcessingConfiguration";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { HDRFiltering } from "@babylonjs/core/Materials/Textures/Filtering/hdrFiltering";
import { HDRIrradianceFiltering } from "@babylonjs/core/Materials/Textures/Filtering/hdrIrradianceFiltering";
import { RawCubeTexture } from "@babylonjs/core/Materials/Textures/rawCubeTexture";
import { RenderTargetTexture } from "@babylonjs/core/Materials/Textures/renderTargetTexture";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import { Color3, Color4 } from "@babylonjs/core/Maths/math.color";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder";
import { CreateCylinder } from "@babylonjs/core/Meshes/Builders/cylinderBuilder";
import { CreateGround } from "@babylonjs/core/Meshes/Builders/groundBuilder";
import { CreatePlane } from "@babylonjs/core/Meshes/Builders/planeBuilder";
import { ExtrudeShape } from "@babylonjs/core/Meshes/Builders/shapeBuilder";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { MotionBlurPostProcess } from "@babylonjs/core/PostProcesses/motionBlurPostProcess";
import { DefaultRenderingPipeline } from "@babylonjs/core/PostProcesses/RenderPipeline/Pipelines/defaultRenderingPipeline";
import { SSAO2RenderingPipeline } from "@babylonjs/core/PostProcesses/RenderPipeline/Pipelines/ssao2RenderingPipeline";
import { Scene } from "@babylonjs/core/scene";
// Required Babylon side-effect modules for tree-shaken builds
import "@babylonjs/core/Culling/ray";
import "@babylonjs/core/Engines/Extensions/engine.dynamicTexture";
import "@babylonjs/core/Engines/Extensions/engine.multiRender";
import "@babylonjs/core/Lights/Shadows/shadowGeneratorSceneComponent";
import "@babylonjs/core/Meshes/thinInstanceMesh";
import "@babylonjs/core/PostProcesses/RenderPipeline/postProcessRenderPipelineManagerSceneComponent";
import "@babylonjs/core/Rendering/depthRendererSceneComponent";
import "@babylonjs/core/Rendering/geometryBufferRendererSceneComponent";
import "@babylonjs/core/Rendering/prePassRendererSceneComponent";
import { type EnvironmentDef, envRadiance, getEnvironment } from "./Environments";
import { createSoftShadowTexture, createSurfaceTexture, TABLE_TILE } from "./textures";
import { initialQuality, isSafeMode } from "../app/gpuSafety";

export type QualityId = "performance" | "balanced" | "high" | "ultra" | "offline";

export interface QualityPreset {
  label: string;
  scaling: number;
  /** Maximum devicePixelRatio rendered at this quality (caps Retina fillrate on integrated GPUs). */
  maxDpr: number;
  shadowSize: number;
  pcss: boolean;
  ssao: boolean;
  msaa: number;
  fxaa: boolean;
  bloom: boolean;
  trapDetail: number;
  ballSegments: number;
}

/** Pixels rendered at most by the sharper phone rendering (see scalingFor). */
const SAFE_PIXELS = 900_000;

export const QUALITY: Record<QualityId, QualityPreset> = {
  performance: {
    label: "Performance",
    scaling: 1.25,
    maxDpr: 1,
    shadowSize: 1024,
    pcss: false,
    ssao: false,
    msaa: 1,
    fxaa: true,
    bloom: false,
    trapDetail: 0,
    ballSegments: 8,
  },
  balanced: {
    label: "Balanced",
    scaling: 1,
    maxDpr: 1.25,
    shadowSize: 1024,
    pcss: false,
    ssao: false,
    msaa: 2,
    fxaa: false,
    bloom: true,
    trapDetail: 1,
    ballSegments: 12,
  },
  high: {
    label: "High",
    scaling: 1,
    maxDpr: 1.5,
    shadowSize: 2048,
    pcss: false,
    ssao: false,
    msaa: 4,
    fxaa: false,
    bloom: true,
    trapDetail: 2,
    ballSegments: 14,
  },
  ultra: {
    label: "Ultra",
    scaling: 1,
    maxDpr: 2,
    shadowSize: 4096,
    pcss: true,
    ssao: true,
    msaa: 4,
    fxaa: true,
    bloom: true,
    trapDetail: 2,
    ballSegments: 20,
  },
  offline: {
    label: "Offline cinematic",
    scaling: 0.5,
    maxDpr: 2,
    shadowSize: 4096,
    pcss: true,
    ssao: true,
    msaa: 4,
    fxaa: true,
    bloom: true,
    trapDetail: 2,
    ballSegments: 32,
  },
};

export interface PostSettings {
  exposure: number;
  contrast: number;
  /** Color temperature offset: -1 (cool) … +1 (warm). */
  whiteBalance: number;
  bloom: number;
  dof: boolean;
  fStop: number;
  focusDistance: number;
  motionBlur: boolean;
  grain: boolean;
  vignette: boolean;
}

export function defaultPost(): PostSettings {
  return {
    exposure: 1,
    contrast: 1,
    whiteBalance: 0,
    bloom: 0.35,
    dof: false,
    fStop: 2.8,
    focusDistance: 0.6,
    motionBlur: false,
    grain: true,
    vignette: true,
  };
}

/**
 * Owns the Babylon engine, scene, cameras, lights, environment and post-processing.
 */
export class SceneManager {
  engine!: AbstractEngine;
  scene!: Scene;
  orbit!: ArcRotateCamera;
  cine!: FreeCamera;
  top!: FreeCamera;
  key!: DirectionalLight;
  fill!: HemisphericLight;
  rim: PointLight | null = null;
  shadows!: ShadowGenerator;
  pipeline!: DefaultRenderingPipeline;
  ssao: SSAO2RenderingPipeline | null = null;
  motionBlur: MotionBlurPostProcess | null = null;
  env!: EnvironmentDef;
  quality: QualityId = initialQuality();
  /** Phone/tablet or earlier GPU failure: light defaults, presets don't raise the quality. */
  readonly safeMode = isSafeMode();
  post: PostSettings = defaultPost();
  isWebGPU = false;
  envRoot: TransformNode | null = null;
  tableMat!: PBRMaterial;
  shadowCasters = new Set<Mesh>();
  /** Size of the experiment area, used to frame shadows and the environment. */
  stageSize = 1.5;
  private shadowsLive = true;
  /** Set during an offline export, which owns the size of the drawing buffer. */
  sizeLocked = false;
  /**
   * The scene is shown in a portrait viewport (phone): the field of view then applies to the width,
   * so the whole table stays in view instead of being cropped on both sides.
   */
  portraitView = false;

  async init(canvas: HTMLCanvasElement, preferWebGPU = true): Promise<void> {
    const forceGL = new URLSearchParams(location.search).get("engine") === "webgl";
    if (preferWebGPU && !forceGL && typeof navigator !== "undefined" && "gpu" in navigator) {
      try {
        const [{ WebGPUEngine }] = await Promise.all([
          import("@babylonjs/core/Engines/webgpuEngine"),
          import("@babylonjs/core/Engines/WebGPU/Extensions/engine.multiRender"),
        ]);
        if (await WebGPUEngine.IsSupportedAsync) {
          const e = new WebGPUEngine(canvas, {
            antialias: !this.safeMode,
            stencil: true,
            adaptToDeviceRatio: true,
            powerPreference: "high-performance",
          } as never);
          await e.initAsync();
          this.engine = e;
          this.isWebGPU = true;
        }
      } catch (err) {
        console.warn("WebGPU init failed, falling back to WebGL2", err);
      }
    }
    if (!this.engine) {
      this.engine = new Engine(
        canvas,
        true,
        {
          preserveDrawingBuffer: true,
          stencil: true,
          // the post-process pipeline does its own anti-aliasing; a multisampled canvas costs memory
          antialias: !this.safeMode,
          powerPreference: "high-performance",
        },
        true,
      );
    }
    const scene = new Scene(this.engine);
    this.scene = scene;
    scene.useRightHandedSystem = false;
    scene.skipPointerMovePicking = true;
    scene.autoClear = true;

    const orbit = new ArcRotateCamera("orbit", -Math.PI / 3, 1.0, 1.6, new Vector3(0, 0.05, 0), scene);
    orbit.minZ = 0.004;
    orbit.maxZ = 60;
    orbit.lowerRadiusLimit = 0.06;
    orbit.upperRadiusLimit = 12;
    orbit.upperBetaLimit = Math.PI / 2 - 0.02;
    orbit.wheelDeltaPercentage = 0.02;
    orbit.useNaturalPinchZoom = true;
    orbit.panningSensibility = 2500;
    orbit.angularSensibilityX = orbit.angularSensibilityY = 1400;
    orbit.inertia = 0.85;
    orbit.fov = 0.7;
    orbit.attachControl(canvas, true);
    this.orbit = orbit;

    this.cine = new FreeCamera("cine", new Vector3(1, 0.5, -1), scene);
    this.cine.minZ = 0.004;
    this.cine.maxZ = 60;
    this.cine.fov = 0.7;

    this.top = new FreeCamera("top", new Vector3(0, 5, 0), scene);
    this.top.mode = Camera.ORTHOGRAPHIC_CAMERA;
    this.top.rotation.set(Math.PI / 2, 0, 0);
    this.top.minZ = 0.1;
    this.top.maxZ = 20;
    scene.activeCamera = orbit;
    scene.onBeforeRenderObservable.add(() => {
      this.updateFog();
      const portrait = this.portraitView && this.engine.getRenderWidth() < this.engine.getRenderHeight();
      const mode = portrait ? Camera.FOVMODE_HORIZONTAL_FIXED : Camera.FOVMODE_VERTICAL_FIXED;
      this.orbit.fovMode = this.cine.fovMode = mode;
    });

    this.key = new DirectionalLight("key", new Vector3(-0.4, -1, 0.3), scene);
    this.key.position = new Vector3(2, 4, -1.5);
    this.key.autoUpdateExtends = true;
    this.key.autoCalcShadowZBounds = true;
    this.fill = new HemisphericLight("fill", new Vector3(0, 1, 0), scene);

    this.createShadows();
    this.createPipeline();
    await this.setEnvironment("studio");
    this.applyQuality(this.quality);
    // follows the window, the panels opening and closing, and the phone being turned
    new ResizeObserver(() => this.resize()).observe(canvas.parentElement ?? canvas);
  }

  get activeCamera(): Camera {
    return this.scene.activeCamera!;
  }

  private createShadows(): void {
    const q = QUALITY[this.quality];
    this.shadows?.dispose();
    const sg = new ShadowGenerator(q.shadowSize, this.key);
    sg.bias = 0.0008;
    sg.normalBias = 0.004;
    if (q.pcss) {
      sg.useContactHardeningShadow = true;
      sg.contactHardeningLightSizeUVRatio = 0.04;
      sg.filteringQuality = ShadowGenerator.QUALITY_HIGH;
    } else {
      sg.usePercentageCloserFiltering = true;
      sg.filteringQuality = q.shadowSize >= 2048 ? ShadowGenerator.QUALITY_MEDIUM : ShadowGenerator.QUALITY_LOW;
    }
    sg.darkness = 0.05;
    sg.transparencyShadow = false;
    for (const m of this.shadowCasters) sg.addShadowCaster(m, false);
    this.shadows = sg;
    this.shadowsLive = true;
  }

  /** Pause shadow map re-rendering when nothing in the scene moved; re-enable on motion. */
  setShadowsLive(live: boolean): void {
    const map = this.shadows?.getShadowMap();
    if (!map) return;
    if (live) {
      if (!this.shadowsLive) {
        map.refreshRate = RenderTargetTexture.REFRESHRATE_RENDER_ONEVERYFRAME;
        this.shadowsLive = true;
      }
    } else if (this.shadowsLive) {
      map.refreshRate = RenderTargetTexture.REFRESHRATE_RENDER_ONCE;
      this.shadowsLive = false;
    }
  }

  /** Force a single shadow map refresh (e.g. after layout rebuild or seek while paused). */
  invalidateShadows(): void {
    const map = this.shadows?.getShadowMap();
    if (!map) return;
    map.refreshRate = RenderTargetTexture.REFRESHRATE_RENDER_ONCE;
    map.resetRefreshCounter();
    this.shadowsLive = false;
  }

  addShadowCaster(m: Mesh): void {
    this.shadowCasters.add(m);
    this.shadows.addShadowCaster(m, false);
    m.receiveShadows = true;
  }

  removeShadowCaster(m: Mesh): void {
    this.shadowCasters.delete(m);
    this.shadows.removeShadowCaster(m, false);
  }

  private createPipeline(): void {
    const p = new DefaultRenderingPipeline("post", true, this.scene, [this.orbit, this.cine, this.top]);
    p.imageProcessingEnabled = true;
    p.imageProcessing.toneMappingEnabled = true;
    p.imageProcessing.toneMappingType = ImageProcessingConfiguration.TONEMAPPING_ACES;
    p.imageProcessing.colorCurvesEnabled = true;
    p.imageProcessing.colorCurves = new ColorCurves();
    p.bloomEnabled = true;
    p.bloomThreshold = 0.85;
    p.bloomKernel = 48;
    p.bloomScale = 0.5;
    p.depthOfField.focalLength = 50;
    p.depthOfFieldBlurLevel = 1;
    this.pipeline = p;
  }

  applyPost(): void {
    const p = this.pipeline;
    const s = this.post;
    const q = QUALITY[this.quality];
    p.imageProcessing.exposure = s.exposure * this.env.exposure;
    p.imageProcessing.contrast = s.contrast * this.env.contrast;
    p.bloomEnabled = q.bloom && s.bloom > 0;
    p.bloomWeight = s.bloom;
    p.depthOfFieldEnabled = s.dof;
    p.depthOfField.fStop = s.fStop;
    p.depthOfField.focusDistance = s.focusDistance * 1000;
    p.grainEnabled = s.grain;
    p.grain.intensity = 6;
    p.grain.animated = true;
    p.imageProcessing.vignetteEnabled = s.vignette;
    p.imageProcessing.vignetteWeight = 1.2;
    p.imageProcessing.vignetteStretch = 0.3;
    const curves = p.imageProcessing.colorCurves!;
    const wb = s.whiteBalance;
    curves.globalHue = wb >= 0 ? 35 : 215;
    curves.globalDensity = Math.abs(wb) * 45;
    curves.globalSaturation = 0;
    if (s.motionBlur && !this.motionBlur) {
      this.motionBlur = new MotionBlurPostProcess("mb", this.scene, 1.0, this.scene.activeCamera);
      this.motionBlur.motionStrength = 0.6;
      this.motionBlur.motionBlurSamples = 16;
    } else if (!s.motionBlur && this.motionBlur) {
      this.motionBlur.dispose();
      this.motionBlur = null;
    }
  }

  /** Fit the drawing buffer to the canvas. */
  resize(): void {
    if (this.sizeLocked) return;
    const canvas = this.engine.getRenderingCanvas();
    if (!canvas?.clientWidth || !canvas.clientHeight) return;
    this.portraitView = canvas.clientWidth < canvas.clientHeight;
    this.engine.setHardwareScalingLevel(this.scalingFor(QUALITY[this.quality]));
    this.engine.resize();
  }

  /** CSS pixels per rendered pixel. */
  private scalingFor(q: QualityPreset): number {
    const dpr = window.devicePixelRatio || 1;
    const scaling = q.scaling / Math.min(q.maxDpr, dpr);
    const canvas = this.engine.getRenderingCanvas();
    if (!this.safeMode || !canvas?.clientWidth || !canvas.clientHeight) return scaling;
    // A phone's canvas has few CSS pixels: render it sharper, up to a fixed budget of GPU memory.
    const sharp = Math.sqrt(SAFE_PIXELS / (canvas.clientWidth * canvas.clientHeight));
    return Math.min(scaling, 1 / Math.min(sharp, dpr, 2));
  }

  applyQuality(id: QualityId): void {
    const prevShadow = QUALITY[this.quality].shadowSize;
    const prevPcss = QUALITY[this.quality].pcss;
    this.quality = id;
    const q = QUALITY[id];
    this.engine.setHardwareScalingLevel(this.scalingFor(q));
    this.pipeline.samples = q.msaa;
    this.pipeline.fxaaEnabled = q.fxaa;
    if (prevShadow !== q.shadowSize || prevPcss !== q.pcss || !this.shadows) this.createShadows();
    if (q.ssao && !this.ssao) {
      try {
        const ssao = new SSAO2RenderingPipeline(
          "ssao",
          this.scene,
          { ssaoRatio: id === "offline" ? 1 : 0.5, blurRatio: id === "offline" ? 1 : 0.5 },
          [this.orbit, this.cine],
        );
        ssao.radius = 0.035;
        ssao.totalStrength = 1.1;
        ssao.base = 0.15;
        ssao.samples = id === "offline" ? 24 : 12;
        ssao.maxZ = 8;
        ssao.minZAspect = 0.4;
        ssao.expensiveBlur = id === "offline";
        this.ssao = ssao;
      } catch (e) {
        console.warn("SSAO unavailable", e);
      }
    } else if (!q.ssao && this.ssao) {
      this.ssao.dispose();
      this.ssao = null;
    }
    this.applyPost();
  }

  // ---------------------------------------------------------------- environment

  async setEnvironment(id: string): Promise<void> {
    const env = getEnvironment(id);
    this.env = env;
    const scene = this.scene;
    scene.clearColor = new Color4(env.clear[0], env.clear[1], env.clear[2], 1);
    const dir = new Vector3(...env.key.dir).normalize();
    this.key.direction = dir;
    this.key.position = dir.scale(-4);
    this.key.diffuse = new Color3(...env.key.color);
    this.key.specular = new Color3(...env.key.color);
    this.key.intensity = env.key.intensity;
    this.fill.diffuse = new Color3(...env.fill.color);
    this.fill.groundColor = new Color3(...env.fill.ground);
    this.fill.specular = Color3.Black();
    this.fill.intensity = env.fill.intensity;
    this.rim?.dispose();
    this.rim = null;
    if (env.rim) {
      this.rim = new PointLight("rim", new Vector3(...env.rim.pos), scene);
      this.rim.diffuse = new Color3(...env.rim.color);
      this.rim.intensity = env.rim.intensity;
      this.rim.range = 8;
    }
    if (env.fog) {
      // Linear fog measured from the camera's target: the stage always stays clear and only what
      // lies beyond it fades out, whatever the zoom (a fixed density hid everything when zoomed out).
      scene.fogMode = Scene.FOGMODE_LINEAR;
      scene.fogColor = new Color3(...env.fog.color);
      this.updateFog();
    } else scene.fogMode = Scene.FOGMODE_NONE;
    this.buildBackdrop(env);
    await this.buildEnvironmentTexture(env);
    if (this.pipeline) this.applyPost();
  }

  private async buildEnvironmentTexture(env: EnvironmentDef): Promise<void> {
    const size = 128;
    const faces: Uint16Array[] = [];
    const c = [0, 0, 0];
    for (let f = 0; f < 6; f++) {
      const data = new Uint16Array(size * size * 4);
      for (let y = 0; y < size; y++)
        for (let x = 0; x < size; x++) {
          const u = (2 * (x + 0.5)) / size - 1;
          const v = (2 * (y + 0.5)) / size - 1;
          let dx: number, dy: number, dz: number;
          switch (f) {
            case 0:
              dx = 1;
              dy = -v;
              dz = -u;
              break;
            case 1:
              dx = -1;
              dy = -v;
              dz = u;
              break;
            case 2:
              dx = u;
              dy = 1;
              dz = v;
              break;
            case 3:
              dx = u;
              dy = -1;
              dz = -v;
              break;
            case 4:
              dx = u;
              dy = -v;
              dz = 1;
              break;
            default:
              dx = -u;
              dy = -v;
              dz = -1;
          }
          const l = Math.hypot(dx, dy, dz);
          envRadiance(env, dx / l, dy / l, dz / l, c);
          const i = (y * size + x) * 4;
          data[i] = toHalf(c[0]!);
          data[i + 1] = toHalf(c[1]!);
          data[i + 2] = toHalf(c[2]!);
          data[i + 3] = toHalf(1);
        }
      faces.push(data);
    }
    const old = this.scene.environmentTexture;
    const cube = new RawCubeTexture(
      this.scene,
      faces,
      size,
      Constants.TEXTUREFORMAT_RGBA,
      Constants.TEXTURETYPE_HALF_FLOAT,
      true,
      false,
      Texture.TRILINEAR_SAMPLINGMODE,
    );
    cube.gammaSpace = false;
    cube.lodGenerationScale = 0.8;
    try {
      const irr = await new HDRIrradianceFiltering(this.engine).prefilter(cube);
      if (irr) cube.irradianceTexture = irr;
      await new HDRFiltering(this.engine).prefilter(cube);
    } catch (e) {
      console.warn("Environment prefiltering unavailable, using raw cube", e);
    }
    this.scene.environmentTexture = cube;
    this.scene.environmentIntensity = env.envIntensity;
    old?.dispose();
    this.scene.markAllMaterialsAsDirty(Constants.MATERIAL_TextureDirtyFlag);
  }

  private buildBackdrop(env: EnvironmentDef): void {
    this.envRoot?.dispose(false, true);
    const root = new TransformNode("envRoot", this.scene);
    this.envRoot = root;
    const scene = this.scene;
    const floorY = -0.76;
    const ts = Math.max(env.table.size, this.stageSize + 1.2);

    // Table top + legs
    const tableMat = new PBRMaterial("tableMat", scene);
    const tex = createSurfaceTexture(
      scene,
      "tableTex_" + env.id,
      env.table.color,
      env.table.kind === "laminate" ? 0.5 : 0.25,
      env.table.kind,
    );
    tex.uScale = tex.vScale = Math.max(1, ts / TABLE_TILE);
    tableMat.albedoTexture = tex;
    tableMat.roughness = env.table.roughness;
    tableMat.metallic = env.table.metallic;
    tableMat.environmentIntensity = 1;
    this.tableMat = tableMat;
    const top = CreateBox("tableTop", { width: ts, height: 0.04, depth: ts }, scene);
    top.position.y = -0.02;
    top.material = tableMat;
    top.receiveShadows = true;
    top.parent = root;
    top.isPickable = true;
    const legMat = new PBRMaterial("legMat", scene);
    legMat.albedoColor = new Color3(0.08, 0.08, 0.09);
    legMat.metallic = 0.8;
    legMat.roughness = 0.4;
    const legParts: Mesh[] = [];
    for (const sx of [-1, 1])
      for (const sz of [-1, 1]) {
        const leg = CreateCylinder("legPart", { height: -floorY - 0.04, diameter: 0.06, tessellation: 12 }, scene);
        leg.position.set((sx * ts) / 2 - sx * 0.15, (floorY - 0.04) / 2, (sz * ts) / 2 - sz * 0.15);
        legParts.push(leg);
      }
    const legs = Mesh.MergeMeshes(legParts, true, true);
    if (legs) {
      legs.name = "tableLegs";
      legs.material = legMat;
      legs.parent = root;
      legs.isPickable = false;
    }

    // Backdrop
    const bmat = new PBRMaterial("backdropMat", scene);
    bmat.albedoColor = new Color3(...env.backdropColor);
    bmat.roughness = env.backdropRoughness;
    bmat.metallic = 0;
    // the backdrop grows with the table so large layouts never run into it
    const half = Math.max(6, ts / 2 + 3);
    if (env.backdrop === "cyclorama") {
      const R = 3.5;
      const path: Vector3[] = [];
      for (let i = 0; i <= 24; i++) {
        const a = (i / 24) * (Math.PI / 2);
        path.push(new Vector3(0, floorY + R - Math.cos(a) * R, -6 + 6 - Math.sin(a) * R + R));
      }
      path.unshift(new Vector3(0, floorY, 2 * half + R));
      path.push(new Vector3(0, floorY + 10, 0));
      const shape = [new Vector3(-2 * half, 0, 0), new Vector3(2 * half, 0, 0)];
      const sweep = ExtrudeShape("cyc", { shape, path, sideOrientation: 2 }, scene);
      // the curve starts rising 1 m behind the table's back edge
      sweep.position.z = -(ts / 2 + 1) - R;
      sweep.material = bmat;
      sweep.parent = root;
      sweep.isPickable = false;
    } else if (env.backdrop === "room") {
      const room = CreateBox("room", { width: 2 * half, height: 6, depth: 2 * half, sideOrientation: 1 }, scene);
      room.position.y = floorY + 3;
      room.material = bmat;
      room.parent = root;
      room.isPickable = false;
      // light panels in the ceiling (merged into 1 draw call)
      const panelMat = new StandardMaterial("panelMat", scene);
      panelMat.disableLighting = true;
      panelMat.emissiveColor = env.neonTubes ? new Color3(0.4, 0.15, 1) : new Color3(1, 0.98, 0.95);
      const panelParts: Mesh[] = [];
      for (let i = -1; i <= 1; i++) {
        const panel = CreatePlane("panelPart", { width: 1.2, height: 0.3, sideOrientation: 2 }, scene);
        panel.rotation.x = Math.PI / 2;
        panel.position.set(i * 1.8, floorY + 5.95, 0);
        panelParts.push(panel);
      }
      const panels = Mesh.MergeMeshes(panelParts, true, true);
      if (panels) {
        panels.name = "ceilingPanels";
        panels.material = panelMat;
        panels.parent = root;
        panels.isPickable = false;
      }
      if (env.neonTubes) {
        const colors = [new Color3(1, 0.1, 0.75), new Color3(0.1, 0.85, 1), new Color3(0.55, 0.2, 1)];
        for (let i = 0; i < 6; i++) {
          const m = new StandardMaterial("neon" + i, scene);
          m.disableLighting = true;
          m.emissiveColor = colors[i % 3]!.scale(3);
          const tube = CreateCylinder("tube", { height: 3.5, diameter: 0.04, tessellation: 12 }, scene);
          tube.rotation.z = Math.PI / 2;
          const a = (i / 6) * Math.PI * 2;
          tube.position.set(Math.cos(a) * 5.8, floorY + 1.2 + (i % 2) * 1.4, Math.sin(a) * 5.8);
          tube.rotation.y = -a + Math.PI / 2;
          tube.material = m;
          tube.parent = root;
        }
      }
    } else {
      const ground = CreateGround("ground", { width: 30, height: 30 }, scene);
      ground.position.y = floorY;
      ground.material = bmat;
      ground.parent = root;
      ground.isPickable = false;
    }
    // Only the table top receives the key light's shadow map: the floor lies under the
    // table, so ball/trap shadows on it would leak through the (non-casting) top. The
    // table itself is grounded by a soft fake shadow, offset along the key light.
    const shadowMat = new StandardMaterial("tableShadowMat", scene);
    shadowMat.disableLighting = true;
    shadowMat.diffuseColor = shadowMat.emissiveColor = Color3.Black();
    const shadowTex = createSoftShadowTexture(scene);
    shadowTex.getAlphaFromRGB = true;
    shadowMat.opacityTexture = shadowTex;
    shadowMat.alpha = 0.55;
    shadowMat.disableDepthWrite = true;
    const tableShadow = CreateGround("tableShadow", { width: ts * 1.25, height: ts * 1.25 }, scene);
    const dir = this.key.direction;
    const drop = -floorY / Math.max(0.2, -dir.y);
    tableShadow.position.set(dir.x * drop, floorY + 0.004, dir.z * drop);
    tableShadow.material = shadowMat;
    tableShadow.parent = root;
    tableShadow.isPickable = false;
    for (const m of root.getChildMeshes()) {
      m.receiveShadows = m === top;
      m.freezeWorldMatrix();
    }
  }

  /** Keep the fog band just beyond the stage, as seen from the current camera. */
  updateFog(): void {
    const fog = this.env?.fog;
    if (!fog) return;
    const cam = this.scene.activeCamera;
    if (!cam) return;
    const target = cam === this.orbit ? this.orbit.target : Vector3.ZeroReadOnly;
    const d = Vector3.Distance(cam.globalPosition, target);
    // fog.density scales how quickly the surroundings fade (0.25: ~3 m band)
    this.scene.fogStart = d + this.stageSize * 0.6 + 0.3;
    this.scene.fogEnd = this.scene.fogStart + 0.75 / Math.max(0.05, fog.density);
  }

  /** Fit the shadow frustum and table to the experiment size. */
  setStage(size: number): void {
    const changed = Math.abs(size - this.stageSize) > 0.3;
    this.stageSize = size;
    this.key.shadowFrustumSize = 0;
    this.key.orthoLeft = -size;
    this.key.orthoRight = size;
    this.key.orthoTop = size;
    this.key.orthoBottom = -size;
    if (changed) this.buildBackdrop(this.env);
  }

  setActiveCamera(cam: Camera): void {
    if (this.scene.activeCamera === cam) return;
    this.scene.activeCamera = cam;
    if (this.motionBlur) {
      this.motionBlur.dispose();
      this.motionBlur = null;
      this.applyPost();
    }
  }
}

const _halfF32 = new Float32Array(1);
const _halfU32 = new Uint32Array(_halfF32.buffer);

/** float32 → IEEE half float bits (zero allocation). */
function toHalf(v: number): number {
  _halfF32[0] = Math.min(65000, Math.max(0, v));
  const u = _halfU32[0]!;
  const sign = (u >> 16) & 0x8000;
  let exp = ((u >> 23) & 0xff) - 127 + 15;
  let mant = (u >> 13) & 0x3ff;
  if (exp <= 0) {
    if (exp < -10) return sign;
    mant = ((u & 0x7fffff) | 0x800000) >> (1 - exp + 13);
    return sign | mant;
  }
  if (exp >= 31) {
    exp = 30;
    mant = 0x3ff;
  }
  return sign | (exp << 10) | mant;
}
