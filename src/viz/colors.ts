/** Color utilities and scientific color ramps (all values linear-ish 0..1). */

export function hexToRgb(hex: string | number): [number, number, number] {
  const v = typeof hex === "number" ? hex : parseInt(hex.replace("#", ""), 16);
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
}

export function rgbToHex(r: number, g: number, b: number): string {
  const c = (x: number) =>
    Math.round(Math.max(0, Math.min(1, x)) * 255)
      .toString(16)
      .padStart(2, "0");
  return "#" + c(r) + c(g) + c(b);
}

export function hsv(h: number, s: number, v: number, out: number[] | Float32Array, o = 0): void {
  h = ((h % 1) + 1) % 1;
  const i = Math.floor(h * 6);
  const f = h * 6 - i;
  const p = v * (1 - s);
  const q = v * (1 - f * s);
  const t = v * (1 - (1 - f) * s);
  let r: number, g: number, b: number;
  switch (i % 6) {
    case 0:
      r = v;
      g = t;
      b = p;
      break;
    case 1:
      r = q;
      g = v;
      b = p;
      break;
    case 2:
      r = p;
      g = v;
      b = t;
      break;
    case 3:
      r = p;
      g = q;
      b = v;
      break;
    case 4:
      r = t;
      g = p;
      b = v;
      break;
    default:
      r = v;
      g = p;
      b = q;
  }
  out[o] = r;
  out[o + 1] = g;
  out[o + 2] = b;
}

const RAMPS: Record<string, [number, number, number][]> = {
  inferno: [
    [0, 0, 0.015],
    [0.26, 0.04, 0.41],
    [0.58, 0.15, 0.4],
    [0.87, 0.32, 0.23],
    [0.99, 0.65, 0.04],
    [0.99, 1, 0.64],
  ],
  viridis: [
    [0.27, 0, 0.33],
    [0.23, 0.32, 0.55],
    [0.13, 0.57, 0.55],
    [0.37, 0.79, 0.38],
    [0.99, 0.91, 0.14],
  ],
  plasma: [
    [0.05, 0.03, 0.53],
    [0.49, 0.01, 0.66],
    [0.8, 0.28, 0.47],
    [0.97, 0.59, 0.25],
    [0.94, 0.98, 0.13],
  ],
  turbo: [
    [0.19, 0.07, 0.23],
    [0.16, 0.47, 0.93],
    [0.1, 0.85, 0.71],
    [0.64, 0.99, 0.23],
    [0.98, 0.73, 0.22],
    [0.89, 0.27, 0.05],
    [0.48, 0.02, 0.01],
  ],
  ice: [
    [0.02, 0.02, 0.08],
    [0.1, 0.2, 0.5],
    [0.3, 0.6, 0.9],
    [0.8, 0.95, 1],
  ],
  fire: [
    [0.05, 0, 0],
    [0.5, 0.05, 0],
    [0.95, 0.35, 0],
    [1, 0.8, 0.2],
    [1, 1, 0.85],
  ],
};

export const RAMP_NAMES = Object.keys(RAMPS);

export function ramp(name: string, t: number, out: number[] | Float32Array, o = 0): void {
  const r = RAMPS[name] ?? RAMPS.inferno!;
  t = Math.max(0, Math.min(1, t)) * (r.length - 1);
  const i = Math.min(r.length - 2, Math.floor(t));
  const f = t - i;
  const a = r[i]!;
  const b = r[i + 1]!;
  out[o] = a[0] + (b[0] - a[0]) * f;
  out[o + 1] = a[1] + (b[1] - a[1]) * f;
  out[o + 2] = a[2] + (b[2] - a[2]) * f;
}

const SRGB_LUT_N = 1024;
const SRGB_LUT = new Float32Array(SRGB_LUT_N + 1);
for (let i = 0; i <= SRGB_LUT_N; i++) {
  const c = i / SRGB_LUT_N;
  SRGB_LUT[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/** sRGB (0..1) → linear, used before writing instance colors consumed by PBR shaders. */
export function srgbToLinear(c: number): number {
  if (c <= 0) return 0;
  if (c >= 1) return 1;
  const x = c * SRGB_LUT_N;
  const i = x | 0;
  const a = SRGB_LUT[i]!;
  return a + (SRGB_LUT[i + 1]! - a) * (x - i);
}
