import type { LaunchDef, LayoutDef, PhysicsSettings } from "../core/types";
import { fitEnclosure, generateLayout, type GeneratorParams } from "../editor/LayoutGenerator";
import { SimClient } from "../sim/SimClient";
import { AnalyticsEngine } from "./AnalyticsEngine";
import { Rng } from "../core/rng";

export interface SweepParam {
  key: string;
  label: string;
  unit: string;
  min: number;
  max: number;
  /** Display scale (e.g. kg → g). */
  scale: number;
  apply: (ctx: { settings: PhysicsSettings; gen: GeneratorParams }, v: number) => void;
  /** Changing it requires regenerating the layout from the generator. */
  layout?: boolean;
}

export const SWEEP_PARAMS: SweepParam[] = [
  {
    key: "spacing",
    label: "Trap spacing",
    unit: "mm",
    min: 0.1,
    max: 0.3,
    scale: 1000,
    layout: true,
    apply: (c, v) => {
      const k = c.gen.spacingZ / c.gen.spacingX;
      c.gen.spacingX = v;
      c.gen.spacingZ = v * k;
    },
  },
  {
    key: "sensitivity",
    label: "Trigger threshold",
    unit: "m/s",
    min: 0.1,
    max: 1.5,
    scale: 1,
    apply: (c, v) => (c.settings.sensitivity = v),
  },
  {
    key: "actuator",
    label: "Spring power",
    unit: "×",
    min: 0.3,
    max: 2,
    scale: 1,
    apply: (c, v) => (c.settings.actuatorIntensity = v),
  },
  {
    key: "restitution",
    label: "Ball restitution",
    unit: "",
    min: 0.3,
    max: 0.98,
    scale: 1,
    apply: (c, v) => (c.settings.ballRestitution = v),
  },
  { key: "gravity", label: "Gravity", unit: "m/s²", min: 1.6, max: 20, scale: 1, apply: (c, v) => (c.settings.gravity = v) },
  { key: "mass", label: "Ball mass", unit: "g", min: 0.001, max: 0.01, scale: 1000, apply: (c, v) => (c.settings.ballMass = v) },
  {
    key: "friction",
    label: "Ball friction",
    unit: "",
    min: 0.05,
    max: 1,
    scale: 1,
    apply: (c, v) => (c.settings.ballFriction = v),
  },
  { key: "drag", label: "Air drag Cd", unit: "", min: 0, max: 1.5, scale: 1, apply: (c, v) => (c.settings.airDrag = v) },
];

export const SWEEP_METRICS = [
  ["activationPct", "Activated (%)"],
  ["duration", "Reaction duration (s)"],
  ["maxGeneration", "Max generation"],
  ["maxAirborne", "Peak airborne balls"],
  ["meanR", "Mean reproduction factor R"],
  ["maxActivationRate", "Peak activation rate (/s)"],
] as const;
export type SweepMetric = (typeof SWEEP_METRICS)[number][0];

export interface ExperimentConfig {
  param: string;
  min: number;
  max: number;
  steps: number;
  repeats: number;
  maxTime: number;
}

export interface ExperimentResult {
  value: number;
  repeat: number;
  activationPct: number;
  duration: number;
  maxGeneration: number;
  maxAirborne: number;
  meanR: number;
  maxActivationRate: number;
  simTime: number;
  wallMs: number;
}

export function defaultExperiment(): ExperimentConfig {
  return { param: "spacing", min: 0.11, max: 0.22, steps: 6, repeats: 2, maxTime: 20 };
}

/**
 * Runs headless parameter sweeps in a pool of simulation workers (the interactive simulation is
 * untouched). Each run varies the launch point slightly (seeded) and the per-trap spring spread, so
 * repeats measure the sensitivity of the outcome to initial conditions.
 */
export class ExperimentRunner {
  running = false;
  results: ExperimentResult[] = [];
  done = 0;
  total = 0;
  private clients: SimClient[] = [];
  private cancelled = false;

  async run(
    cfg: ExperimentConfig,
    base: { layout: LayoutDef; settings: PhysicsSettings; gen: GeneratorParams; launches: LaunchDef[] },
    onProgress: (r: ExperimentRunner) => void,
  ): Promise<ExperimentResult[]> {
    const param = SWEEP_PARAMS.find((p) => p.key === cfg.param)!;
    this.running = true;
    this.cancelled = false;
    this.results = [];
    this.done = 0;
    const jobs: { value: number; repeat: number }[] = [];
    const steps = Math.max(1, cfg.steps);
    for (let i = 0; i < steps; i++) {
      const v = steps === 1 ? cfg.min : cfg.min + ((cfg.max - cfg.min) * i) / (steps - 1);
      for (let r = 0; r < Math.max(1, cfg.repeats); r++) jobs.push({ value: v, repeat: r });
    }
    this.total = jobs.length;
    const nWorkers = Math.max(1, Math.min(jobs.length, Math.min(4, (navigator.hardwareConcurrency || 4) - 1)));
    this.clients = Array.from({ length: nWorkers }, () => new SimClient());
    onProgress(this);
    let next = 0;
    const work = async (client: SimClient) => {
      await client.ready();
      while (!this.cancelled && next < jobs.length) {
        const job = jobs[next++]!;
        const r = await this.runOne(client, param, job.value, job.repeat, cfg, base);
        if (this.cancelled || !r) break;
        this.results.push(r);
        this.done++;
        onProgress(this);
      }
    };
    try {
      await Promise.all(this.clients.map(work));
    } finally {
      this.clients.forEach((c) => c.dispose());
      this.clients = [];
      this.running = false;
      onProgress(this);
    }
    return this.results;
  }

  cancel(): void {
    this.cancelled = true;
    // Terminating the workers stops any run in progress immediately.
    this.clients.forEach((c) => c.dispose());
  }

  private async runOne(
    client: SimClient,
    param: SweepParam,
    value: number,
    repeat: number,
    cfg: ExperimentConfig,
    base: { layout: LayoutDef; settings: PhysicsSettings; gen: GeneratorParams; launches: LaunchDef[] },
  ): Promise<ExperimentResult | null> {
    const settings = { ...base.settings };
    const gen = { ...base.gen };
    param.apply({ settings, gen }, value);
    let layout: LayoutDef = structuredClone(base.layout);
    if (param.layout) {
      layout = generateLayout(gen);
      layout.enclosure = { ...base.layout.enclosure, autoFit: true };
      fitEnclosure(layout);
    }
    layout.seed = (base.layout.seed + repeat * 7919) >>> 0;
    const rng = new Rng(1234 + repeat * 31);
    const launches = (base.launches.length ? base.launches : [defaultLaunch(layout)]).map((l) => ({
      ...l,
      pos: [l.pos[0] + (repeat ? rng.range(-0.004, 0.004) : 0), l.pos[1], l.pos[2] + (repeat ? rng.range(-0.004, 0.004) : 0)] as [
        number,
        number,
        number,
      ],
    }));
    const t0 = performance.now();
    const rec = await client.build(layout, settings, launches, 30);
    await new Promise<void>((resolve) => {
      const check = () => {
        if (this.cancelled || client.done || rec.duration >= cfg.maxTime - 1e-3) resolve();
      };
      client.onChunk = check;
      client.onError = () => resolve();
      client.runTo(cfg.maxTime);
      check();
    });
    client.onChunk = null;
    if (this.cancelled) return null;
    const a = new AnalyticsEngine();
    a.attach(rec);
    const s = a.at(rec.duration);
    const g = a.generations();
    return {
      value,
      repeat,
      activationPct: s.activationPct,
      duration: s.duration,
      maxGeneration: s.maxGeneration,
      maxAirborne: s.maxAirborne,
      meanR: g.meanR,
      maxActivationRate: s.maxActivationRate,
      simTime: rec.duration,
      wallMs: performance.now() - t0,
    };
  }
}

/** A ball dropped on the trigger plate of the trap closest to the layout center. */
export function defaultLaunch(layout: LayoutDef): LaunchDef {
  let best = layout.traps[0];
  let bd = Infinity;
  for (const t of layout.traps) {
    const d = t.x * t.x + t.z * t.z;
    if (d < bd) {
      bd = d;
      best = t;
    }
  }
  const lx = 0.026; // trigger plate center, trap local +X
  const x = best ? best.x + lx * Math.cos(best.yaw) : 0;
  const z = best ? best.z - lx * Math.sin(best.yaw) : 0;
  return { t: 0.05, pos: [x, 0.3, z], vel: [0, 0, 0], spin: [0, 0, 0], color: 0xff6a1a, launcher: 0 };
}

/** Aggregate repeats: mean, min and max per swept value. */
export function aggregate(
  results: ExperimentResult[],
  metric: SweepMetric,
): { value: number; mean: number; min: number; max: number; n: number }[] {
  const by = new Map<number, number[]>();
  for (const r of results) {
    const k = +r.value.toFixed(9);
    if (!by.has(k)) by.set(k, []);
    by.get(k)!.push(r[metric]);
  }
  return [...by.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([value, vs]) => ({
      value,
      mean: vs.reduce((s, v) => s + v, 0) / vs.length,
      min: Math.min(...vs),
      max: Math.max(...vs),
      n: vs.length,
    }));
}

export function resultsToCSV(results: ExperimentResult[], paramLabel: string): string {
  const cols = [
    "value",
    "repeat",
    "activationPct",
    "duration",
    "maxGeneration",
    "maxAirborne",
    "meanR",
    "maxActivationRate",
    "simTime",
    "wallMs",
  ] as const;
  const rows = [[paramLabel, ...cols.slice(1)].join(",")];
  for (const r of results) rows.push(cols.map((c) => (typeof r[c] === "number" ? +r[c].toFixed(5) : r[c])).join(","));
  return rows.join("\n");
}
