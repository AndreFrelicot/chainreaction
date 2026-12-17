import {
  ExperimentRunner,
  SWEEP_METRICS,
  SWEEP_PARAMS,
  type SweepMetric,
  aggregate,
  defaultExperiment,
  resultsToCSV,
} from "../../analytics/ExperimentRunner";
import { Recording } from "../../replay/Recording";
import { BarChart, LineChart, MapChart, SERIES, blueRamp, fmtShort } from "../charts";
import { button, download, el, fmtBytes, panelTitle, pickFile, section, select, slider, toast } from "../controls";
import type { PanelSet, Ui } from "../Ui";

const REGIME_TEXT = {
  subcritical: ["▼", "Subcritical", "Each generation triggers fewer traps than the previous one: the reaction dies out."],
  critical: ["■", "Critical", "Each generation triggers about as many traps as the previous one."],
  supercritical: ["▲", "Supercritical", "Each generation triggers more traps than the previous one: the reaction grows."],
  unknown: ["·", "Not enough generations", "Run a reaction with at least two generations."],
} as const;

export function buildAnalyzePanels(ui: Ui): PanelSet {
  const app = ui.app;
  const runner = new ExperimentRunner();
  const exp = defaultExperiment();
  const expView = { metric: "activationPct" as SweepMetric };
  let lastSeries = -1;
  let charts: { cumul: LineChart; rate: LineChart; air: LineChart; coll: LineChart; kin: LineChart; map: MapChart } | null = null;
  let leftRefresh: (() => void) | null = null;

  const seek = (t: number) => {
    app.playback.playing = false;
    app.playback.t = Math.max(0, Math.min(t, app.recording?.duration ?? 0));
  };

  // Charts follow the playhead; data refresh is throttled to new recording content.
  app.frameHooks.add(() => {
    if (app.mode !== "analyze" || !charts || !app.recording) return;
    const t = app.playback.t;
    for (const c of [charts.cumul, charts.rate, charts.air, charts.coll, charts.kin]) c.setCursor(t);
    const key = app.recording.frames + app.recording.events.count * 1e-7;
    if (key !== lastSeries) {
      lastSeries = key;
      refreshCharts();
      leftRefresh?.();
    }
  });

  const refreshCharts = () => {
    const rec = app.recording;
    if (!rec || !charts) return;
    const a = app.analytics;
    const dt = Math.max(0.02, rec.duration / 400);
    const s = a.series(dt);
    charts.cumul.set(s.t, s.cumulative);
    charts.rate.set(s.t, s.rate);
    charts.air.set(s.t, s.airborne);
    charts.coll.set(s.t, s.collisions);
    charts.kin.set(
      s.t,
      Array.from(s.kinetic, (v) => v * 1000),
    );
    const traps = rec.header.layout.traps;
    const actT = new Map<number, number>();
    for (let i = 0; i < a.actTrap.length; i++) actT.set(a.actTrap[i]!, a.actTimes[i]!);
    const t0 = a.actTimes.length ? a.actTimes[0]! : 0;
    charts.map.set(traps.map((t, i) => ({ x: t.x, z: t.z, v: actT.has(i) ? actT.get(i)! - t0 : null, id: i })));
  };

  // ------------------------------------------------------------------ left: summary, generations, export, experiments
  const left = (host: HTMLElement) => {
    const summary = el("div");
    const gensHost = el("div");
    const genChart = new BarChart({
      title: "Activations per generation",
      sub: "traps",
      color: SERIES.blue,
      label: (i) => `G${i + 1}`,
    });
    const rChart = new BarChart({
      title: "Reproduction factor R",
      sub: "act(g+1) / act(g)",
      color: SERIES.aqua,
      label: (i) => `G${i + 1}→${i + 2}`,
      fmt: (v) => v.toFixed(v < 10 ? 2 : 0),
      reference: { value: 1, label: "R = 1" },
    });
    let showTable = false;
    const tableHost = el("div");

    const render = () => {
      const rec = app.recording;
      const a = app.analytics;
      if (!rec || !a.rec) {
        summary.replaceChildren(el("div", { class: "note" }, "No simulation yet."));
        return;
      }
      const s = a.at(rec.duration);
      const g = a.generations();
      const tile = (k: string, v: string) => el("div", {}, el("div", { class: "k" }, k), el("div", { class: "v" }, v));
      const reg = REGIME_TEXT[g.regime];
      summary.replaceChildren(
        el(
          "div",
          { class: "hero" },
          tile("Activated", `${s.activationPct.toFixed(1)}%`),
          tile("Duration", `${s.duration.toFixed(2)} s`),
          tile("Generations", String(s.maxGeneration)),
          tile("Peak airborne", String(s.maxAirborne)),
          tile("Peak rate", `${s.maxActivationRate.toFixed(0)}/s`),
          tile("Collisions", fmtShort(s.collisions)),
        ),
        el(
          "div",
          { style: { marginTop: "10px" } },
          el(
            "div",
            { class: "regime" },
            el("span", {}, reg[0]),
            el("span", {}, reg[1]),
            g.R.length ? el("span", { class: "note" }, `mean R ≈ ${g.meanR.toFixed(2)}`) : null,
          ),
          el("div", { class: "note" }, reg[2]),
          el(
            "div",
            { class: "note", style: { marginTop: "4px" } },
            "Educational analogy with neutron chain reactions; R excludes the first and last (finite-size) generations.",
          ),
        ),
        el(
          "div",
          { class: "kv", style: { marginTop: "10px" } },
          el("span", {}, "Traps activated"),
          el("span", {}, `${s.activated} / ${s.totalTraps}`),
          el("span", {}, "Ball–ball collisions"),
          el("span", {}, fmtShort(s.ballBall)),
          el("span", {}, "Launched balls"),
          el("span", {}, String(s.launched)),
          el("span", {}, "Longest causal chain"),
          el("span", {}, `${a.longestChain().length} traps`),
          el("span", {}, "Simulated"),
          el("span", {}, `${rec.duration.toFixed(2)} s${rec.complete ? " (settled)" : ""}`),
          el("span", {}, "Recording"),
          el("span", {}, fmtBytes(rec.byteSize())),
        ),
      );
      const counts = g.counts.slice(1);
      genChart.set(counts);
      rChart.set(g.R.slice(1));
      if (showTable) {
        const rows = counts.map((c, i) =>
          el(
            "tr",
            {},
            el("td", {}, `G${i + 1}`),
            el("td", {}, String(c)),
            el("td", {}, g.R[i + 1] !== undefined ? g.R[i + 1]!.toFixed(2) : "—"),
          ),
        );
        tableHost.replaceChildren(
          el(
            "table",
            { class: "data" },
            el("tr", {}, el("th", {}, "Generation"), el("th", {}, "Traps"), el("th", {}, "R → next")),
            ...rows,
          ),
        );
      } else tableHost.replaceChildren();
    };
    leftRefresh = render;

    const tableBtn = button("Table view", () => {
      showTable = !showTable;
      tableBtn.classList.toggle("active", showTable);
      render();
    });
    gensHost.append(genChart.el, rChart.el, el("div", { class: "row-btns" }, tableBtn), tableHost);

    // experiments
    const expHost = el("div");
    const progress = el("div", { class: "progress" }, el("div"));
    const expChart = new LineChart({ title: "Result", color: SERIES.orange, height: 110 });
    const expNote = el("div", { class: "note" });
    const renderExp = () => {
      const param = SWEEP_PARAMS.find((p) => p.key === exp.param)!;
      const agg = aggregate(runner.results, expView.metric);
      expChart.set(
        agg.map((a) => a.value),
        agg.map((a) => a.mean),
      );
      expChart.setXLabel((x) =>
        `${(x * param.scale).toFixed(param.scale > 1 ? 0 : 2)} ${param.unit}`);
      (progress.firstChild as HTMLElement).style.width = `${runner.total ? (runner.done / runner.total) * 100 : 0}%`;
      expNote.textContent = runner.running
        ? `Running ${runner.done} / ${runner.total}…`
        : runner.results.length
          ? `${runner.results.length} runs. Mean of ${exp.repeats} repeat(s) per value (launch point jittered ±4 mm).`
          : "Sweeps run headless in background workers; the main simulation is untouched.";
    };
    const renderExpControls = () => {
      const param = SWEEP_PARAMS.find((p) => p.key === exp.param)!;
      expHost.replaceChildren(
        select(
          "Parameter",
          exp,
          "param",
          SWEEP_PARAMS.map((p) => [p.key, p.label] as [string, string]),
          () => {
            const p = SWEEP_PARAMS.find((q) => q.key === exp.param)!;
            exp.min = p.min;
            exp.max = p.max;
            renderExpControls();
          },
        ),
        slider("From", exp, "min", {
          min: param.min,
          max: param.max,
          step: (param.max - param.min) / 200,
          scale: param.scale,
          unit: param.unit,
        }),
        slider("To", exp, "max", {
          min: param.min,
          max: param.max,
          step: (param.max - param.min) / 200,
          scale: param.scale,
          unit: param.unit,
        }),
        slider("Steps", exp, "steps", { min: 2, max: 24, step: 1, digits: 0 }),
        slider("Repeats", exp, "repeats", { min: 1, max: 10, step: 1, digits: 0 }),
        slider("Max sim time", exp, "maxTime", { min: 2, max: 120, step: 1, unit: "s", digits: 0 }),
        select(
          "Metric",
          expView,
          "metric",
          SWEEP_METRICS.map((m) => [m[0], m[1]] as [string, string]),
          () => renderExp(),
        ),
        el(
          "div",
          { class: "row-btns" },
          runner.running
            ? button("Cancel", () => runner.cancel(), { icon: "x", cls: "danger" })
            : button(
                "Run sweep",
                async () => {
                  const pr = app.project;
                  const run = runner.run(
                    exp,
                    { layout: pr.layout, settings: pr.physics, gen: pr.generator, launches: pr.schedule },
                    () => renderExp(),
                  );
                  renderExpControls();
                  try {
                    await run;
                    toast(`Sweep finished: ${runner.results.length} runs`);
                  } catch (e) {
                    toast(`Sweep failed: ${(e as Error).message}`, true);
                  }
                  renderExpControls();
                },
                { icon: "flask", cls: "primary" },
              ),
          button(
            "CSV",
            () => {
              if (!runner.results.length) return toast("No results yet", true);
              download(new Blob([resultsToCSV(runner.results, param.label)], { type: "text/csv" }), `sweep-${param.key}.csv`);
            },
            { icon: "download" },
          ),
        ),
        progress,
        expNote,
        expChart.el,
      );
      renderExp();
    };
    renderExpControls();

    host.append(
      panelTitle("Analyze"),
      section("Summary", [summary]),
      section("Generations", [gensHost]),
      section(
        "Export data",
        [
          el(
            "div",
            { class: "row-btns" },
            button(
              "CSV",
              () => {
                if (!app.recording) return;
                download(new Blob([app.analytics.toCSV(0.02)], { type: "text/csv" }), "chain-reaction-timeseries.csv");
              },
              { icon: "download", tip: "Time series sampled every 20 ms" },
            ),
            button(
              "JSON",
              () => {
                if (!app.recording) return;
                download(
                  new Blob([JSON.stringify(app.analytics.toJSON(), null, 1)], { type: "application/json" }),
                  "chain-reaction-analysis.json",
                );
              },
              { icon: "download", tip: "Summary, generations and every activation with its cause" },
            ),
          ),
          el(
            "div",
            { class: "row-btns" },
            button(
              "Save recording",
              () => {
                if (!app.recording) return;
                download(app.recording.serialize(), "chain-reaction.crrec");
              },
              { icon: "save", tip: "Binary replay file (layout, physics, frames, events)" },
            ),
            button(
              "Load recording",
              async () => {
                const f = await pickFile(".crrec,application/octet-stream");
                if (!f) return;
                try {
                  const rec = await Recording.deserialize(await f.arrayBuffer());
                  app.loadRecording(rec);
                  toast(`Recording loaded (${rec.duration.toFixed(2)} s)`);
                } catch (e) {
                  toast(`Invalid recording: ${(e as Error).message}`, true);
                }
              },
              { icon: "open" },
            ),
          ),
        ],
        { collapsed: true },
      ),
      section("Experiments", [expHost], { collapsed: true }),
    );
    render();
  };

  // ------------------------------------------------------------------ right: time series
  const right = (host: HTMLElement) => {
    charts = {
      cumul: new LineChart({ title: "Traps activated", color: SERIES.blue, area: true, onSeek: seek }),
      rate: new LineChart({ title: "Activation rate", unit: "/s", color: SERIES.orange, onSeek: seek }),
      air: new LineChart({ title: "Airborne balls", color: SERIES.aqua, area: true, onSeek: seek }),
      coll: new LineChart({ title: "Collision rate", unit: "/s", color: SERIES.blue, onSeek: seek }),
      kin: new LineChart({ title: "Kinetic energy", unit: "mJ", color: SERIES.orange, onSeek: seek, fmt: (v) => fmtShort(v) }),
      map: new MapChart("Activation map", "top view", blueRamp, (v, id) =>
        v === null ? `<b>Trap ${id}</b><span>not activated</span>` : `<b>Trap ${id}</b><span>+${v.toFixed(2)} s</span>`,
      ),
    };
    const legend = el(
      "div",
      { class: "note", style: { display: "flex", gap: "8px", alignItems: "center" } },
      el("span", {
        style: {
          width: "60px",
          height: "6px",
          borderRadius: "3px",
          background: `linear-gradient(90deg, ${blueRamp(0)}, ${blueRamp(1)})`,
        },
      }),
      el("span", {}, "early → late"),
      el("span", { style: { width: "8px", height: "8px", borderRadius: "4px", background: "#3a3f4a" } }),
      el("span", {}, "not activated"),
    );
    host.append(
      panelTitle("Time series"),
      el(
        "div",
        { style: { padding: "6px 14px" } },
        charts.cumul.el,
        charts.rate.el,
        charts.air.el,
        charts.coll.el,
        charts.kin.el,
        charts.map.el,
        legend,
        el("div", { class: "note", style: { marginTop: "6px" } }, "Click a chart to move the playhead."),
      ),
    );
    lastSeries = -1;
    requestAnimationFrame(() => refreshCharts());
  };

  return { left, right };
}
