import { DynamicTexture } from "@babylonjs/core/Materials/Textures/dynamicTexture";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import type { Scene } from "@babylonjs/core/scene";
import { Rng } from "../core/rng";

/**
 * Small value-noise helper for procedural textures (bitmask-indexed for fast startup).
 * With periods (px, py), the lattice wraps: noise(x + px, y) = noise(x, y + py) = noise(x, y), so a
 * texture sampling x = u·px, y = v·py over u, v ∈ [0, 1) tiles without seams.
 */
function makeNoise(seed: number) {
  const rng = new Rng(seed);
  const perm = new Float32Array(256 * 256);
  for (let i = 0; i < perm.length; i++) perm[i] = rng.next();
  const wrap = (i: number, p: number) => (p > 0 ? ((i % p) + p) % p : i) & 255;
  return (x: number, y: number, px = 0, py = 0) => {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const fx = x - xi;
    const fy = y - yi;
    const sx = fx * fx * (3 - 2 * fx);
    const sy = fy * fy * (3 - 2 * fy);
    const x0 = wrap(xi, px);
    const x1 = wrap(xi + 1, px);
    const r0 = wrap(yi, py) << 8;
    const r1 = wrap(yi + 1, py) << 8;
    const a = perm[r0 | x0]! + (perm[r0 | x1]! - perm[r0 | x0]!) * sx;
    const b = perm[r1 | x0]! + (perm[r1 | x1]! - perm[r1 | x0]!) * sx;
    return a + (b - a) * sy;
  };
}

type Noise = ReturnType<typeof makeNoise>;

/** Fractal noise; with integer periods (px, py) it tiles over [0, px) × [0, py). */
function fbm(noise: Noise, x: number, y: number, oct = 4, px = 0, py = 0): number {
  let v = 0;
  let amp = 0.5;
  let f = 1;
  for (let i = 0; i < oct; i++) {
    v += amp * noise(x * f, y * f, px * f, py * f);
    f *= 2;
    amp *= 0.5;
  }
  return v;
}

/** Deterministic hash of two integers to [0, 1). */
function hash2(a: number, b: number): number {
  let h = Math.imul(a, 0x27d4eb2d) ^ Math.imul(b + 0x165667b1, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}

const smooth = (e0: number, e1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

function canvasTexture(
  scene: Scene,
  name: string,
  w: number,
  h: number,
  draw: (img: ImageData) => void,
  srgb = true,
): DynamicTexture {
  const tex = new DynamicTexture(name, { width: w, height: h }, scene, true, Texture.TRILINEAR_SAMPLINGMODE);
  const ctx = tex.getContext() as CanvasRenderingContext2D;
  const img = ctx.createImageData(w, h);
  draw(img);
  ctx.putImageData(img, 0, 0);
  tex.update(false);
  tex.gammaSpace = srgb;
  tex.anisotropicFilteringLevel = 8;
  return tex;
}

/**
 * Pine wood: long grain along U (trap length), growth rings, pores and subtle staining.
 * Returns albedo and a roughness map packed in the green channel (metallic-roughness texture).
 */
export function createWoodTextures(
  scene: Scene,
  light: [number, number, number] = [222, 186, 132],
  dark: [number, number, number] = [178, 128, 72],
) {
  const W = 1024;
  const H = 512;
  const noise = makeNoise(7);
  const field = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const u = x / W;
      const v = y / H;
      const warp = fbm(noise, u * 3, v * 12, 4) * 2.2;
      const rings = Math.sin((v * 22 + warp + Math.sin(u * 4.0) * 0.35) * Math.PI);
      const ring = Math.pow(Math.abs(rings), 0.35);
      const fine = fbm(noise, u * 180, v * 9, 3);
      const pores = noise(u * 900, v * 60) > 0.86 ? 0.25 : 0;
      field[y * W + x] = Math.min(1, Math.max(0, ring * 0.75 + fine * 0.35 - pores));
    }
  }
  const albedo = canvasTexture(scene, "woodAlbedo", W, H, (img) => {
    for (let i = 0; i < W * H; i++) {
      const t = field[i]!;
      const stain = 0.92 + 0.08 * noise((i % W) / 40, Math.floor(i / W) / 40);
      img.data[i * 4] = (dark[0] + (light[0] - dark[0]) * t) * stain;
      img.data[i * 4 + 1] = (dark[1] + (light[1] - dark[1]) * t) * stain;
      img.data[i * 4 + 2] = (dark[2] + (light[2] - dark[2]) * t) * stain;
      img.data[i * 4 + 3] = 255;
    }
  });
  const rough = canvasTexture(
    scene,
    "woodRough",
    W / 2,
    H / 2,
    (img) => {
      for (let y = 0; y < H / 2; y++)
        for (let x = 0; x < W / 2; x++) {
          const t = field[y * 2 * W + x * 2]!;
          const i = y * (W / 2) + x;
          img.data[i * 4] = 255; // occlusion
          img.data[i * 4 + 1] = 150 + (1 - t) * 70; // roughness
          img.data[i * 4 + 2] = 0; // metallic
          img.data[i * 4 + 3] = 255;
        }
    },
    false,
  );
  // Bump from the grain field
  const bump = canvasTexture(
    scene,
    "woodBump",
    W / 2,
    H / 2,
    (img) => {
      const w = W / 2;
      const h = H / 2;
      const hgt = (x: number, y: number) => field[((y + h) % h) * 2 * W + ((x + w) % w) * 2]!;
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
          const dx = (hgt(x + 1, y) - hgt(x - 1, y)) * 1.2;
          const dy = (hgt(x, y + 1) - hgt(x, y - 1)) * 1.2;
          const i = y * w + x;
          img.data[i * 4] = 128 - dx * 127;
          img.data[i * 4 + 1] = 128 - dy * 127;
          img.data[i * 4 + 2] = 255;
          img.data[i * 4 + 3] = 255;
        }
    },
    false,
  );
  return { albedo, rough, bump };
}

/**
 * Table tennis ball surface: subtle seam around the equator and a small printed marking.
 * Equirectangular mapping matching Babylon sphere UVs.
 */
export function createBallTexture(scene: Scene): DynamicTexture {
  const W = 1024;
  const H = 512;
  const tex = new DynamicTexture("ballTex", { width: W, height: H }, scene, true, Texture.TRILINEAR_SAMPLINGMODE);
  const ctx = tex.getContext() as CanvasRenderingContext2D;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, W, H);
  const noise = makeNoise(3);
  const img = ctx.getImageData(0, 0, W, H);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      // Seam: thin slightly darker line with a faint highlight ridge.
      const d = Math.abs(y - H / 2);
      let v = 255 - (d < 1.5 ? 22 : d < 3 ? 8 : 0) + (d >= 3 && d < 4 ? 4 : 0);
      v -= noise(x / 3, y / 3) * 6; // matte orange-peel texture
      img.data[i] = img.data[i + 1] = img.data[i + 2] = Math.max(0, Math.min(255, v));
    }
  ctx.putImageData(img, 0, 0);
  // Generic printed marking (no brand): three stars and "40+" near the top hemisphere.
  ctx.save();
  ctx.fillStyle = "rgba(40,40,40,0.55)";
  ctx.font = "bold 34px Helvetica, Arial, sans-serif";
  ctx.textAlign = "center";
  ctx.fillText("★ ★ ★", W * 0.25, H * 0.33);
  ctx.font = "bold 28px Helvetica, Arial, sans-serif";
  ctx.fillText("40+", W * 0.25, H * 0.4);
  ctx.restore();
  tex.update(false);
  tex.anisotropicFilteringLevel = 8;
  return tex;
}

/**
 * Tileable surface texture for tables/floors. One tile covers TABLE_TILE metres (see SceneManager).
 * Every pattern uses periodic noise, so repeated tiles join without seams.
 */
export function createSurfaceTexture(
  scene: Scene,
  name: string,
  base: [number, number, number],
  variation: number,
  kind: "laminate" | "concrete" | "plain" | "metal" | "felt",
): DynamicTexture {
  const W = 1024;
  const noise = makeNoise(name.length * 31 + 5);
  // Laminate: PLANKS rows along U (15 cm wide on a 1.2 m tile), each made of two staggered boards.
  const PLANKS = 8;
  const seamW = 2.2 / W; // ≈ 2.6 mm: wide enough to survive mipmapping without aliasing
  const tex = canvasTexture(scene, name, W, W, (img) => {
    for (let y = 0; y < W; y++)
      for (let x = 0; x < W; x++) {
        const u = x / W;
        const v = y / W;
        let t: number;
        let warm = 0;
        switch (kind) {
          case "laminate": {
            const pv = v * PLANKS;
            const row = Math.floor(pv);
            const lv = pv - row; // across the plank, 0..1
            const stagger = hash2(row, 7);
            const bu = (u + stagger) % 1;
            const board = Math.floor(bu * 2);
            const lu = bu * 2 - board; // along the board, 0..1
            const id = row * 2 + board;
            const tone = (hash2(id, 1) - 0.5) * 0.24; // board-to-board shade
            warm = (hash2(id, 2) - 0.5) * 0.06;
            // flat-sawn grain: bands across the board warped into cathedral arches
            const g0 = hash2(id, 3) * 50;
            const warp = fbm(noise, u * 6 + g0, lv * 2, 3, 6, 0) * 1.6;
            const arch = Math.abs(lu - 0.5 - (hash2(id, 4) - 0.5) * 0.4) * 1.4;
            const band = Math.sin((lv * 7 + warp + arch * arch * 3 + g0) * Math.PI * 2);
            const grain = Math.pow(Math.abs(band), 0.6);
            const fine = fbm(noise, u * 64, v * PLANKS * 24, 3, 64, PLANKS * 24);
            t = 0.5 + tone + (grain - 0.5) * 0.45 + (fine - 0.5) * 0.35;
            // soft dark seams between rows and at board ends
            const dv = Math.min(lv, 1 - lv) / PLANKS;
            const du = Math.min(lu, 1 - lu) / 2;
            const seam = Math.max(1 - smooth(0, seamW, dv), 1 - smooth(0, seamW, du));
            t -= seam * 0.55;
            break;
          }
          case "concrete":
            t = 0.5 + (fbm(noise, u * 24, v * 24, 5, 24, 24) - 0.5) * 0.9 + (noise(u * 256, v * 256, 256, 256) > 0.93 ? -0.2 : 0);
            break;
          case "metal":
            // brushed along U
            t = 0.5 + (fbm(noise, u * 2, v * 256, 3, 2, 256) - 0.5) * 0.8;
            break;
          case "felt":
            t = 0.5 + (noise(u * 256, v * 256, 256, 256) - 0.5) * 0.6;
            break;
          default:
            t = 0.5 + (fbm(noise, u * 8, v * 8, 3, 8, 8) - 0.5) * 0.25;
        }
        const k = 1 + (t - 0.5) * variation;
        const i = (y * W + x) * 4;
        img.data[i] = Math.min(255, base[0] * k * (1 + warm));
        img.data[i + 1] = Math.min(255, base[1] * k);
        img.data[i + 2] = Math.min(255, base[2] * k * (1 - warm));
        img.data[i + 3] = 255;
      }
  });
  // DynamicTexture defaults to CLAMP: tiled with uScale > 1, every tile past the first would only
  // smear the edge pixels into streaks.
  tex.wrapU = tex.wrapV = Texture.WRAP_ADDRESSMODE;
  tex.anisotropicFilteringLevel = 16;
  return tex;
}

/** Side of one table texture tile (m). */
export const TABLE_TILE = 1.2;

/**
 * Soft rectangular contact shadow (alpha in the red channel → use as opacity texture with
 * getAlphaFromRGB). `inner` is the fraction of the texture that is fully dark.
 */
export function createSoftShadowTexture(scene: Scene, inner = 0.62): DynamicTexture {
  const S = 128;
  const tex = new DynamicTexture("softShadowTex", { width: S, height: S }, scene, true, Texture.BILINEAR_SAMPLINGMODE);
  const ctx = tex.getContext() as CanvasRenderingContext2D;
  const img = ctx.createImageData(S, S);
  const edge = (u: number): number => {
    // distance from the centre in [0,1]; 1 inside `inner`, smooth falloff to 0 at the border
    const t = Math.min(1, Math.max(0, (Math.abs(u * 2 - 1) - inner) / (1 - inner)));
    return 1 - t * t * (3 - 2 * t);
  };
  for (let y = 0; y < S; y++)
    for (let x = 0; x < S; x++) {
      const a = Math.round(255 * edge((x + 0.5) / S) * edge((y + 0.5) / S));
      const i = (y * S + x) * 4;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = a;
      img.data[i + 3] = 255;
    }
  ctx.putImageData(img, 0, 0);
  tex.update(false);
  tex.wrapU = tex.wrapV = Texture.CLAMP_ADDRESSMODE;
  return tex;
}
