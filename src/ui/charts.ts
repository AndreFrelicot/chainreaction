/**
 * Minimal canvas charts for the analysis panels. One measure per chart (never two y-scales),
 * thin marks, recessive axes, hover crosshair with tooltip, optional playhead and click-to-seek.
 * Series colors come from a validated categorical palette (dark mode, panel surface).
 */
export const SERIES = {
  blue: "#338ced",
  orange: "#e76624",
  aqua: "#00a888",
};
const INK = "#efefef";
const INK2 = "#9c9c9c";
const GRID = "#303030";
const AXIS = "#474747";

export interface LineChartOpts {
  title: string;
  unit?: string;
  color?: string;
  height?: number;
  area?: boolean;
  /** Format a y value for ticks / tooltips. */
  fmt?: (v: number) => string;
  onSeek?: (x: number) => void;
  xLabel?: (x: number) => string;
}

interface Pad {
  l: number;
  r: number;
  t: number;
  b: number;
}

abstract class BaseChart {
  readonly el: HTMLElement;
  protected canvas: HTMLCanvasElement;
  protected ctx: CanvasRenderingContext2D;
  protected tip: HTMLElement;
  protected hoverX: number | null = null;
  protected hoverY = 0;
  protected w = 280;
  protected h: number;
  protected pad: Pad = { l: 34, r: 8, t: 8, b: 18 };

  constructor(title: string, height: number, sub?: string) {
    this.h = height;
    this.el = document.createElement("div");
    this.el.className = "chart";
    const head = document.createElement("div");
    head.className = "chart-head";
    head.innerHTML = `<span>${title}</span>${sub ? `<em>${sub}</em>` : ""}`;
    this.canvas = document.createElement("canvas");
    this.canvas.style.height = `${height}px`;
    this.ctx = this.canvas.getContext("2d")!;
    this.tip = document.createElement("div");
    this.tip.className = "chart-tip";
    const wrap = document.createElement("div");
    wrap.className = "chart-wrap";
    wrap.append(this.canvas, this.tip);
    this.el.append(head, wrap);
    this.canvas.addEventListener("pointermove", (e) => {
      const r = this.canvas.getBoundingClientRect();
      this.hoverX = e.clientX - r.left;
      this.hoverY = e.clientY - r.top;
      this.draw();
    });
    this.canvas.addEventListener("pointerleave", () => {
      this.hoverX = null;
      this.tip.style.display = "none";
      this.draw();
    });
    new ResizeObserver(() => this.draw()).observe(this.canvas);
  }

  protected setup(): boolean {
    const r = this.canvas.getBoundingClientRect();
    if (r.width < 10) return false;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.w = r.width;
    const W = Math.round(r.width * dpr);
    const H = Math.round(this.h * dpr);
    if (this.canvas.width !== W || this.canvas.height !== H) {
      this.canvas.width = W;
      this.canvas.height = H;
    }
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.ctx.clearRect(0, 0, this.w, this.h);
    this.ctx.font = "10px Inter, system-ui, sans-serif";
    return true;
  }

  protected showTip(x: number, y: number, html: string): void {
    this.tip.innerHTML = html;
    this.tip.style.display = "block";
    const tw = this.tip.offsetWidth;
    this.tip.style.left = `${Math.min(this.w - tw - 2, Math.max(2, x + 10))}px`;
    this.tip.style.top = `${Math.max(0, y - 30)}px`;
  }

  protected yAxis(max: number, fmt: (v: number) => string): void {
    const c = this.ctx;
    const { l, r, t, b } = this.pad;
    const ticks = niceTicks(max, 3);
    c.lineWidth = 1;
    for (const v of ticks) {
      const y = t + (1 - v / (ticks[ticks.length - 1] || 1)) * (this.h - t - b);
      c.strokeStyle = v === 0 ? AXIS : GRID;
      c.beginPath();
      c.moveTo(l, Math.round(y) + 0.5);
      c.lineTo(this.w - r, Math.round(y) + 0.5);
      c.stroke();
      c.fillStyle = INK2;
      c.textAlign = "right";
      c.textBaseline = "middle";
      c.fillText(fmt(v), l - 5, y);
    }
  }

  abstract draw(): void;
}

/** Line/area chart over time (x = seconds). */
export class LineChart extends BaseChart {
  private xs: ArrayLike<number> = [];
  private ys: ArrayLike<number> = [];
  private cursor = -1;
  private max = 1;

  constructor(private o: LineChartOpts) {
    super(o.title, o.height ?? 96, o.unit);
    this.canvas.addEventListener("click", (e) => {
      if (!o.onSeek || !this.xs.length) return;
      const r = this.canvas.getBoundingClientRect();
      o.onSeek(this.xAt(e.clientX - r.left));
    });
    if (o.onSeek) this.canvas.style.cursor = "pointer";
  }

  set(xs: ArrayLike<number>, ys: ArrayLike<number>): void {
    this.xs = xs;
    this.ys = ys;
    let m = 0;
    for (let i = 0; i < ys.length; i++) m = Math.max(m, ys[i]!);
    this.max = niceMax(m);
    this.draw();
  }

  setXLabel(f: (x: number) => string): void {
    this.o.xLabel = f;
    this.draw();
  }

  setCursor(x: number): void {
    if (Math.abs(x - this.cursor) < 1e-4) return;
    this.cursor = x;
    this.draw();
  }

  private x0(): number {
    return this.xs.length ? this.xs[0]! : 0;
  }

  private x1(): number {
    return this.xs.length ? Math.max(this.xs[this.xs.length - 1]!, this.x0() + 1e-3) : 1;
  }

  private px(x: number): number {
    const { l, r } = this.pad;
    return l + ((x - this.x0()) / (this.x1() - this.x0())) * (this.w - l - r);
  }

  private xAt(px: number): number {
    const { l, r } = this.pad;
    return this.x0() + ((px - l) / (this.w - l - r)) * (this.x1() - this.x0());
  }

  private py(v: number): number {
    const { t, b } = this.pad;
    return t + (1 - v / this.max) * (this.h - t - b);
  }

  draw(): void {
    if (!this.setup()) return;
    const c = this.ctx;
    const fmt = this.o.fmt ?? fmtShort;
    this.yAxis(this.max, fmt);
    const n = this.xs.length;
    // x labels (start / end)
    c.fillStyle = INK2;
    c.textBaseline = "top";
    c.textAlign = "left";
    const xl = this.o.xLabel ?? ((x: number) => `${x.toFixed(1)} s`);
    c.fillText(xl(this.x0()), this.pad.l, this.h - this.pad.b + 4);
    c.textAlign = "right";
    c.fillText(xl(this.x1()), this.w - this.pad.r, this.h - this.pad.b + 4);
    if (n < 2) {
      c.textAlign = "center";
      c.fillText("No data yet", this.w / 2, this.h / 2 - 6);
      return;
    }
    const color = this.o.color ?? SERIES.blue;
    c.beginPath();
    for (let i = 0; i < n; i++) {
      const x = this.px(this.xs[i]!);
      const y = this.py(this.ys[i]!);
      if (i === 0) c.moveTo(x, y);
      else c.lineTo(x, y);
    }
    if (this.o.area) {
      const path = new Path2D();
      path.moveTo(this.px(this.xs[0]!), this.py(0));
      for (let i = 0; i < n; i++) path.lineTo(this.px(this.xs[i]!), this.py(this.ys[i]!));
      path.lineTo(this.px(this.xs[n - 1]!), this.py(0));
      c.save();
      c.globalAlpha = 0.18;
      c.fillStyle = color;
      c.fill(path);
      c.restore();
    }
    c.strokeStyle = color;
    c.lineWidth = 2;
    c.lineJoin = "round";
    c.stroke();
    // playhead
    if (this.cursor >= this.x0() && this.cursor <= this.x1()) {
      const x = Math.round(this.px(this.cursor)) + 0.5;
      c.strokeStyle = "#ff8a3d";
      c.lineWidth = 1;
      c.beginPath();
      c.moveTo(x, this.pad.t);
      c.lineTo(x, this.h - this.pad.b);
      c.stroke();
    }
    // hover crosshair + tooltip
    if (this.hoverX !== null && this.hoverX >= this.pad.l) {
      const xv = this.xAt(this.hoverX);
      const i = nearestIndex(this.xs, xv);
      const x = this.px(this.xs[i]!);
      const y = this.py(this.ys[i]!);
      c.strokeStyle = INK2;
      c.setLineDash([3, 3]);
      c.beginPath();
      c.moveTo(Math.round(x) + 0.5, this.pad.t);
      c.lineTo(Math.round(x) + 0.5, this.h - this.pad.b);
      c.stroke();
      c.setLineDash([]);
      c.fillStyle = color;
      c.strokeStyle = "#121419";
      c.lineWidth = 2;
      c.beginPath();
      c.arc(x, y, 4, 0, Math.PI * 2);
      c.fill();
      c.stroke();
      this.showTip(x, y, `<b>${fmt(this.ys[i]!)}${this.o.unit ? " " + this.o.unit : ""}</b><span>${xl(this.xs[i]!)}</span>`);
    } else this.tip.style.display = "none";
  }
}

export interface BarChartOpts {
  title: string;
  sub?: string;
  color?: string;
  height?: number;
  fmt?: (v: number) => string;
  label?: (i: number) => string;
  /** Optional horizontal reference line (e.g. R = 1). */
  reference?: { value: number; label: string };
  /** Per-bar color override (e.g. highlight). */
  barColor?: (i: number, v: number) => string;
}

/** Vertical bar chart for categories (generations). */
export class BarChart extends BaseChart {
  private values: number[] = [];

  constructor(private o: BarChartOpts) {
    super(o.title, o.height ?? 96, o.sub);
  }

  set(values: number[]): void {
    this.values = values;
    this.draw();
  }

  draw(): void {
    if (!this.setup()) return;
    const c = this.ctx;
    const fmt = this.o.fmt ?? fmtShort;
    const label = this.o.label ?? ((i: number) => String(i));
    const vals = this.values;
    let m = 0;
    for (const v of vals) m = Math.max(m, v);
    if (this.o.reference) m = Math.max(m, this.o.reference.value * 1.2);
    const max = niceMax(m);
    this.yAxis(max, fmt);
    const { l, r, t, b } = this.pad;
    const n = vals.length;
    if (!n) {
      c.fillStyle = INK2;
      c.textAlign = "center";
      c.fillText("No activations yet", this.w / 2, this.h / 2 - 6);
      return;
    }
    const slot = (this.w - l - r) / n;
    const bw = Math.max(2, Math.min(28, slot - 2));
    const py = (v: number) => t + (1 - v / max) * (this.h - t - b);
    const every = Math.ceil(n / Math.max(1, Math.floor((this.w - l - r) / 22)));
    let hover = -1;
    if (this.hoverX !== null) hover = Math.floor((this.hoverX - l) / slot);
    for (let i = 0; i < n; i++) {
      const x = l + i * slot + (slot - bw) / 2;
      const y = py(vals[i]!);
      const y0 = py(0);
      c.fillStyle = this.o.barColor?.(i, vals[i]!) ?? this.o.color ?? SERIES.blue;
      c.globalAlpha = hover >= 0 && hover !== i ? 0.55 : 1;
      roundTop(c, x, y, bw, y0 - y, Math.min(4, bw / 2));
      c.globalAlpha = 1;
      if (i % every === 0) {
        c.fillStyle = INK2;
        c.textAlign = "center";
        c.textBaseline = "top";
        c.fillText(label(i), x + bw / 2, this.h - b + 4);
      }
    }
    if (this.o.reference) {
      const y = Math.round(py(this.o.reference.value)) + 0.5;
      c.strokeStyle = INK;
      c.setLineDash([4, 3]);
      c.lineWidth = 1;
      c.beginPath();
      c.moveTo(l, y);
      c.lineTo(this.w - r, y);
      c.stroke();
      c.setLineDash([]);
      c.fillStyle = INK;
      c.textAlign = "right";
      c.textBaseline = "bottom";
      c.fillText(this.o.reference.label, this.w - r, y - 2);
    }
    if (hover >= 0 && hover < n) {
      const x = l + hover * slot + slot / 2;
      this.showTip(x, py(vals[hover]!), `<b>${fmt(vals[hover]!)}</b><span>${label(hover)}</span>`);
    } else this.tip.style.display = "none";
  }
}

/** Top-down map of trap positions colored by a value (e.g. activation time); null = not activated. */
export class MapChart extends BaseChart {
  private pts: { x: number; z: number; v: number | null; id: number }[] = [];
  private vmax = 1;

  constructor(
    title: string,
    sub: string,
    private ramp: (t: number) => string,
    private fmt: (v: number | null, id: number) => string,
    height = 180,
  ) {
    super(title, height, sub);
    this.pad = { l: 6, r: 6, t: 6, b: 6 };
  }

  set(pts: { x: number; z: number; v: number | null; id: number }[]): void {
    this.pts = pts;
    let m = 0;
    for (const p of pts) if (p.v !== null) m = Math.max(m, p.v);
    this.vmax = m || 1;
    this.draw();
  }

  draw(): void {
    if (!this.setup()) return;
    const c = this.ctx;
    const pts = this.pts;
    if (!pts.length) return;
    let x0 = Infinity,
      x1 = -Infinity,
      z0 = Infinity,
      z1 = -Infinity;
    for (const p of pts) {
      x0 = Math.min(x0, p.x);
      x1 = Math.max(x1, p.x);
      z0 = Math.min(z0, p.z);
      z1 = Math.max(z1, p.z);
    }
    const { l, r, t, b } = this.pad;
    const sx = (this.w - l - r) / Math.max(1e-3, x1 - x0);
    const sz = (this.h - t - b) / Math.max(1e-3, z1 - z0);
    const s = Math.min(sx, sz);
    const ox = l + (this.w - l - r - (x1 - x0) * s) / 2;
    const oz = t + (this.h - t - b - (z1 - z0) * s) / 2;
    const rad = Math.max(1.5, Math.min(6, 0.04 * s));
    const toPx = (p: { x: number; z: number }) => [ox + (p.x - x0) * s, oz + (z1 - p.z) * s] as const;
    let best = -1;
    let bestD = 144;
    pts.forEach((p, i) => {
      const [x, y] = toPx(p);
      c.fillStyle = p.v === null ? "#3a3f4a" : this.ramp(p.v / this.vmax);
      c.beginPath();
      c.arc(x, y, rad, 0, Math.PI * 2);
      c.fill();
      if (this.hoverX !== null) {
        const d = (x - this.hoverX) ** 2 + (y - this.hoverY) ** 2;
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      }
    });
    if (best >= 0) {
      const [x, y] = toPx(pts[best]!);
      c.strokeStyle = INK;
      c.lineWidth = 1.5;
      c.beginPath();
      c.arc(x, y, rad + 2, 0, Math.PI * 2);
      c.stroke();
      this.showTip(x, y, this.fmt(pts[best]!.v, pts[best]!.id));
    } else this.tip.style.display = "none";
  }
}

function roundTop(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  if (h <= 0.5) return;
  r = Math.min(r, h);
  c.beginPath();
  c.moveTo(x, y + h);
  c.lineTo(x, y + r);
  c.quadraticCurveTo(x, y, x + r, y);
  c.lineTo(x + w - r, y);
  c.quadraticCurveTo(x + w, y, x + w, y + r);
  c.lineTo(x + w, y + h);
  c.closePath();
  c.fill();
}

function nearestIndex(xs: ArrayLike<number>, x: number): number {
  let lo = 0;
  let hi = xs.length - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (xs[m]! < x) lo = m;
    else hi = m;
  }
  return Math.abs(xs[lo]! - x) < Math.abs(xs[hi]! - x) ? lo : hi;
}

export function niceMax(m: number): number {
  if (m <= 0) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(m)));
  for (const k of [1, 2, 2.5, 5, 10]) if (k * p >= m) return k * p;
  return 10 * p;
}

function niceTicks(max: number, n: number): number[] {
  const out: number[] = [];
  for (let i = 0; i <= n; i++) out.push((max * i) / n);
  return out;
}

export function fmtShort(v: number): string {
  const a = Math.abs(v);
  if (a >= 1e6) return (v / 1e6).toFixed(1) + "M";
  if (a >= 1e4) return (v / 1e3).toFixed(0) + "k";
  if (a >= 1e3) return (v / 1e3).toFixed(1) + "k";
  if (a >= 10 || a === 0) return v.toFixed(0);
  if (a >= 1) return v.toFixed(1);
  if (a >= 0.01) return v.toFixed(2);
  return v.toExponential(1);
}

/** Sequential single-hue ramp (blue) for dark surfaces: dark → light means early → late. */
export function blueRamp(t: number): string {
  t = Math.max(0, Math.min(1, t));
  // from #0d3a73 (early) to #b9dcff (late)
  const a = [13, 58, 115];
  const b = [185, 220, 255];
  return `rgb(${a.map((v, i) => Math.round(v + (b[i]! - v) * t)).join(",")})`;
}
