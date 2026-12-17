import type { Mask } from "./LayoutGenerator";

/** Browser-only helpers turning text or images into generator masks. */

/** Rasterize text into a mask (dark = trap). */
export function textMask(text: string): Mask {
  const h = 18;
  const c = document.createElement("canvas");
  const ctx = c.getContext("2d")!;
  ctx.font = `bold ${h}px sans-serif`;
  const w = Math.max(4, Math.ceil(ctx.measureText(text || " ").width) + 4);
  c.width = w;
  c.height = h + 6;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.fillStyle = "#000";
  ctx.font = `bold ${h}px sans-serif`;
  ctx.textBaseline = "middle";
  ctx.fillText(text, 2, c.height / 2);
  return canvasMask(c);
}

/** Load an image or SVG file into a mask, downsampled to at most 96 px. */
export async function imageMask(f: File): Promise<Mask> {
  const url = URL.createObjectURL(f);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const k = 96 / Math.max(img.naturalWidth || 96, img.naturalHeight || 96);
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round((img.naturalWidth || 96) * k));
    c.height = Math.max(1, Math.round((img.naturalHeight || 96) * k));
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(img, 0, 0, c.width, c.height);
    return canvasMask(c);
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function canvasMask(c: HTMLCanvasElement): Mask {
  const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
  const data = new Uint8Array(c.width * c.height);
  for (let i = 0; i < data.length; i++) data[i] = (d[i * 4]! * 0.3 + d[i * 4 + 1]! * 0.59 + d[i * 4 + 2]! * 0.11) | 0;
  return { width: c.width, height: c.height, data };
}


