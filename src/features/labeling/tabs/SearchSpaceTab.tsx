import { useMemo, useState } from "react";
import Plot from "react-plotly.js";
import type { Data, PlotMouseEvent, Shape } from "plotly.js";
import { btnSm } from "@/features/review/components/primitives";
import { HEAT_SCALE, heatColorAt, heatRgba } from "@/lib/viz/heatScale";
import { flattenSurface, fmtFrac, fmtPct, formatScore, LEGACY_SCORE, quantileThreshold, signedLog, signedLogTicks, unpackIndex, type Model, type ScoreMeta } from "../lib";
import { axis, baseLayout, Card, Legend, palette, PLOT_CONFIG, Segmented, SelectField, Unavailable } from "../ui";
import { useArtifact, useResults, type CellIdx } from "../state";
import { RANK_MODES } from "../research";
import { MODEL_LABEL, RANK_LABEL } from "./OverviewTab";

/** Column arrays shared by the 3D view and the scatter. `index` links back to grid cells when available. */
type Points = {
  n: number;
  tp: ArrayLike<number>;
  sl: ArrayLike<number>;
  h: ArrayLike<number>;
  label: ArrayLike<number>;
  mtm: ArrayLike<number> | null;
  index: ArrayLike<number> | null;
  source: string;
};

type VoxelRaw = { tp?: number[]; sl?: number[]; h?: number[]; metric?: number[] } | { tp: number; sl: number; h: number; metric: number }[];

function pointsFromVoxel(raw: VoxelRaw | null): Points | null {
  if (!raw) return null;
  if (Array.isArray(raw)) {
    if (!raw.length) return null;
    return {
      n: raw.length,
      tp: raw.map((d) => d.tp),
      sl: raw.map((d) => d.sl),
      h: raw.map((d) => d.h),
      label: raw.map((d) => (Number.isFinite(d.metric) ? d.metric : NaN)),
      mtm: null,
      index: null,
      source: "voxel export",
    };
  }
  const { tp, sl, h, metric } = raw;
  if (!Array.isArray(tp) || !Array.isArray(sl) || !Array.isArray(h) || !Array.isArray(metric) || metric.length !== tp.length) return null;
  return { n: tp.length, tp, sl, h, label: metric, mtm: null, index: null, source: "voxel export" };
}

/** Full grid from the audit surface; older runs fall back to the optimizer's voxel export (label payoff only). */
function usePoints(): { points: Points | null; loading: boolean; complete: boolean } {
  const { surface, runId, artifacts, symbol } = useResults();
  const complete = surface?.source === "audit";
  const flat = useMemo(() => (complete && surface ? { ...flattenSurface(surface), source: "audit surface" } : null), [complete, surface]);
  const voxel = useArtifact<VoxelRaw>(runId, artifacts, [`${symbol}_voxel_cube_cagr`, "voxel_cube_cagr", "voxel_points", "voxel_points_top"], !complete);
  const fromVoxel = useMemo(() => pointsFromVoxel(voxel.data), [voxel.data]);
  return { points: flat ?? fromVoxel, loading: !flat && voxel.loading, complete };
}

function tailThreshold(values: ArrayLike<number>, share: number, lowerIsBetter: boolean): number {
  if (!lowerIsBetter) return quantileThreshold(values, share);
  const neg = new Float64Array(values.length);
  for (let i = 0; i < values.length; i++) neg[i] = Number.isFinite(values[i]!) ? -values[i]! : NaN;
  const t = quantileThreshold(neg, share);
  return t === -Infinity ? Infinity : -t;
}

function inTail(v: number, thr: number, lowerIsBetter: boolean): boolean {
  return lowerIsBetter ? v <= thr : v >= thr;
}

function absMax(arr: ArrayLike<number>): number {
  let m = 0;
  for (let i = 0; i < arr.length; i++) {
    const v = Math.abs(arr[i]!);
    if (Number.isFinite(v) && v > m) m = v;
  }
  return Math.max(m, 1);
}

export default function SearchSpaceTab() {
  const { points, loading, complete } = usePoints();
  const { metrics } = useResults();
  return (
    <div className="space-y-5">
      {points ? <VoxelCube points={points} complete={complete} /> : <Unavailable height={320}>{loading ? "Loading the parameter grid…" : "No 3D search-space export for this run."}</Unavailable>}
      {points ? <ParameterScatter points={points} /> : null}
      <div className="grid gap-5 xl:grid-cols-2">
        {points ? <ScoreDistribution points={points} /> : null}
        <Correlation metrics={metrics} />
      </div>
      <GridScatters metrics={metrics} />
    </div>
  );
}

// ------------------------------------------------------------------
// 3D voxel cube
// ------------------------------------------------------------------

const SHARES = [
  { value: "0.01", label: "Top 1%" },
  { value: "0.1", label: "Top 10%" },
  { value: "0.25", label: "Top 25%" },
  { value: "1", label: "All" },
] as const;
type Share = (typeof SHARES)[number]["value"];

function linkOf(points: Points, i: number, surfaceFor: (packed: number) => CellIdx | null): CellIdx | null {
  return points.index ? surfaceFor(points.index[i]!) : null;
}

function VoxelCube({ points, complete }: { points: Points; complete: boolean }) {
  const { surface, model, setModel, hIndex, cell, bestIdx, select, rankMode, research, pilot } = useResults();
  const { theme, diverging, sequential } = palette(pilot);
  const effModel: Model = model === "mtm" && points.mtm ? "mtm" : "label";
  const scoreCube = complete && rankMode !== "profitability" ? research?.metrics[rankMode] ?? null : null;
  const scoreName = RANK_MODES.find((m) => m.value === rankMode)!.label;
  const scoreVals = useMemo(() => {
    if (!scoreCube || !points.index || !surface) return null;
    const out = new Float64Array(points.n);
    for (let i = 0; i < points.n; i++) {
      const { hi, si, ti } = unpackIndex(surface, points.index[i]!);
      out[i] = scoreCube[hi]?.[si]?.[ti] ?? NaN;
    }
    return out;
  }, [scoreCube, points, surface]);
  const [share, setShare] = useState<Share>("0.1");
  const [logH, setLogH] = useState(true);
  const [context, setContext] = useState(false);
  const [rev, setRev] = useState(0);

  const score: ScoreMeta = surface?.score ?? LEGACY_SCORE;
  const vals = scoreVals ?? (effModel === "mtm" && points.mtm ? points.mtm : points.label);
  const lower = score.lower_is_better === true && !scoreVals && effModel === "label";
  const limit = useMemo(() => absMax(vals), [vals]);
  const ticks = useMemo(() => signedLogTicks(limit), [limit]);
  const thr = useMemo(() => tailThreshold(vals, Number(share), lower), [vals, share, lower]);

  const built = useMemo(() => {
    const shown: number[] = [];
    const rest: number[] = [];
    for (let i = 0; i < points.n; i++) {
      const v = vals[i]!;
      if (!Number.isFinite(v)) continue;
      (inTail(v, thr, lower) ? shown : rest).push(i);
    }
    const pick = (idx: number[], f: (i: number) => number) => idx.map(f);
    return {
      shown,
      x: pick(shown, (i) => points.tp[i]! * 100),
      y: pick(shown, (i) => points.sl[i]! * 100),
      z: pick(shown, (i) => points.h[i]!),
      c: pick(shown, (i) => (scoreVals ? vals[i]! : signedLog(lower ? -vals[i]! : vals[i]!))),
      cd: shown.map((i) => {
        const active = effModel === "mtm" && points.mtm ? points.mtm[i]! : points.label[i]!;
        const otherValue = effModel === "mtm" ? points.label[i]! : points.mtm ? points.mtm[i]! : NaN;
        const activeMeta = effModel === "mtm" ? { ...LEGACY_SCORE, label: "Market-valued CAGR" } : score;
        const otherMeta = effModel === "mtm" ? score : { ...LEGACY_SCORE, label: "Market-valued CAGR" };
        return [points.label[i]!, points.mtm ? points.mtm[i]! : NaN, scoreVals ? scoreVals[i]! : NaN, formatScore(activeMeta, active), formatScore(otherMeta, otherValue)];
      }),
      rest,
    };
  }, [points, vals, thr, scoreVals, lower, score, effModel]);

  const restTrace = useMemo(() => {
    if (!context) return null;
    const r = built.rest;
    return {
      type: "scatter3d",
      mode: "markers",
      x: r.map((i) => points.tp[i]! * 100),
      y: r.map((i) => points.sl[i]! * 100),
      z: r.map((i) => points.h[i]!),
      marker: { size: 1.2, color: pilot ? "rgba(166,236,200,0.6)" : "rgba(255,255,255,0.6)", opacity: 0.05 },
      hoverinfo: "skip",
    } as Data;
  }, [context, built.rest, points, pilot]);

  const unpack = (packed: number) => (surface ? unpackIndex(surface, packed) : null);

  const traces: Data[] = [
    {
      type: "scatter3d",
      mode: "markers",
      x: built.x,
      y: built.y,
      z: built.z,
      customdata: built.cd as unknown as number[],
      marker: {
        size: built.shown.length > 40000 ? 1.6 : built.shown.length > 8000 ? 2.2 : 3,
        opacity: 0.9,
        color: built.c,
        colorscale: scoreVals ? sequential : diverging,
        cmin: scoreVals ? 0 : -signedLog(limit),
        cmax: scoreVals ? 100 : signedLog(limit),
        colorbar: {
          title: { text: scoreVals ? `${scoreName} (0–100)` : effModel === "mtm" ? "Market-valued CAGR" : score.kind === "cagr" ? "CAGR (signed log scale)" : score.label, side: "right", font: { size: 11, color: theme.title } },
          thickness: 9,
          len: 0.7,
          outlinewidth: 0,
          ...(scoreVals ? { tickvals: [0, 25, 50, 75, 100] } : { tickvals: ticks.vals, ticktext: ticks.text }),
          tickfont: { size: 10.5, color: theme.tick },
        },
      },
      hovertemplate:
        "TP %{x:.2f}% · SL %{y:.2f}% · %{z} bars" +
        (scoreVals ? `<br>${scoreName}: %{customdata[2]:.0f} / 100` : "") +
        `<br>${effModel === "mtm" ? "Market-valued CAGR" : score.label}: %{customdata[3]}` +
        (points.mtm ? `<br>${effModel === "mtm" ? score.label : "Market-valued CAGR"}: %{customdata[4]}` : "") +
        "<extra></extra>",
    } as Data,
  ];
  if (restTrace) traces.push(restTrace);
  if (surface && bestIdx && complete) {
    traces.push({
      type: "scatter3d",
      mode: "markers",
      x: [surface.tp[bestIdx.ti]! * 100],
      y: [surface.sl[bestIdx.si]! * 100],
      z: [surface.horizons[bestIdx.hi]!],
      marker: { size: 6, symbol: "diamond", color: "#fff", line: { color: "#000", width: 1 } },
      hoverinfo: "skip",
    } as Data);
  }
  if (surface && cell && complete) {
    traces.push({
      type: "scatter3d",
      mode: "markers",
      x: [surface.tp[cell.ti]! * 100],
      y: [surface.sl[cell.si]! * 100],
      z: [surface.horizons[hIndex]!],
      marker: { size: 9, symbol: "circle-open", color: theme.select, line: { color: theme.select, width: 3 } },
      hoverinfo: "skip",
    } as Data);
  }

  const onClick = (e: Readonly<PlotMouseEvent>) => {
    const p = e.points?.[0];
    if (!p || p.curveNumber !== 0) return;
    const i = built.shown[p.pointNumber];
    if (i == null) return;
    const c = linkOf(points, i, unpack);
    if (c) select(c);
  };

  const axisStyle = (title: string, extra: Record<string, unknown> = {}) => ({
    title: { text: title, font: { size: 11.5, color: theme.title } },
    tickfont: { size: 10.5, color: theme.tick },
    gridcolor: "rgba(255,255,255,0.08)",
    zerolinecolor: "rgba(255,255,255,0.12)",
    linecolor: "rgba(255,255,255,0.16)",
    backgroundcolor: "rgba(0,0,0,0)",
    showbackground: false,
    ...extra,
  });

  const selTp = surface && cell ? surface.tp[cell.ti] : null;
  const selSl = surface && cell ? surface.sl[cell.si] : null;
  const selH = surface ? surface.horizons[hIndex] : null;

  return (
    <Card
      title="TP × SL × horizon search space"
      note={`Every evaluated cell of the grid (${points.n.toLocaleString("en-US")} from the ${points.source}). Colour ${scoreVals ? `shows ${scoreName.toLowerCase()} (0–100), the ranking chosen on the overview` : "uses the same signed-log scale as the heatmap"}. Drag to rotate, scroll to zoom${complete ? ", click a point to select that cell everywhere" : ""}. Filtering by score share keeps the rendering responsive; “All” draws every cell. The cube shows where high scores concentrate, not whether they hold out of sample.${complete ? "" : " This run predates the methodology audit: only the label-payoff score is available and points cannot be linked to the heatmap."}`}
      aside={
        <Segmented
          label="Payoff model"
          value={effModel}
          onChange={setModel}
          options={[
            { value: "label", label: score.kind === "cagr" ? "Label payoff" : score.label },
            { value: "mtm", label: "Market-valued", disabled: !points.mtm, title: points.mtm ? "CAGR with expiries valued at the close. This does not re-rank the run." : "Not available for this run" },
          ]}
        />
      }
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-white/[0.07] pb-2.5">
        <Segmented label="Cells shown" value={share} onChange={setShare} options={SHARES.map((s) => ({ ...s }))} />
        <label className="flex items-center gap-2 text-[12.5px] text-white/55">
          <input type="checkbox" checked={logH} onChange={(e) => setLogH(e.target.checked)} className="accent-white" />
          Log horizon axis
        </label>
        <label className="flex items-center gap-2 text-[12.5px] text-white/55">
          <input type="checkbox" checked={context} onChange={(e) => setContext(e.target.checked)} className="accent-white" />
          Show remaining cells faintly
        </label>
        <button type="button" className={btnSm} onClick={() => setRev((r) => r + 1)}>
          Reset view
        </button>
        <span className="font-digits text-[12px] tabular-nums text-white/40">
          {built.shown.length.toLocaleString("en-US")} cells{Number(share) < 1 ? ` · score ≥ ${scoreVals ? thr.toFixed(0) : fmtPct(thr, 1)}` : ""}
        </span>
      </div>
      <div className="mt-1.5 grid gap-4 lg:grid-cols-[minmax(0,1fr)_220px]">
        <div className="h-[480px] min-w-0 sm:h-[600px]">
          <Plot
            data={traces}
            layout={baseLayout({
              margin: { l: 0, r: 0, t: 0, b: 0 },
              uirevision: rev,
              scene: {
                bgcolor: "rgba(0,0,0,0)",
                xaxis: axisStyle("Take profit (%)", { ticksuffix: "%" }),
                yaxis: axisStyle("Stop loss (%)", { ticksuffix: "%" }),
                zaxis: axisStyle("Horizon (days)", logH ? { type: "log" } : {}),
                camera: { eye: { x: 1.35, y: -1.3, z: 0.75 } },
                aspectmode: "cube",
              },
            })}
            config={{ ...PLOT_CONFIG, scrollZoom: true }}
            style={{ width: "100%", height: "100%" }}
            onClick={onClick}
            useResizeHandler
          />
        </div>
        <div className="space-y-3 text-[12.5px]">
          <Legend
            items={[
              ...(complete ? [{ label: `highest ${RANK_LABEL[rankMode]}`, color: "#fff", kind: "star" as const }, { label: "selected cell", color: theme.select, kind: "ring" as const }] : []),
            ]}
          />
          {complete && selTp != null && selSl != null ? (
            <div className="rounded-lg border border-white/[0.08] p-3">
              <p className="text-white/45">Selected cell</p>
              <p className="mt-1 font-digits text-[13px] leading-5 tabular-nums text-white">
                TP {fmtFrac(selTp)}
                <br />
                SL {fmtFrac(selSl)} · {selH} d
              </p>
              <button type="button" className={`${btnSm} mt-2.5`} onClick={() => cell && select({ hi: hIndex, ...cell }, true)}>
                Open in heatmap
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </Card>
  );
}

// ------------------------------------------------------------------
// Shared Grad-CAM-style heat scale (scatter · histogram · correlation)
// ------------------------------------------------------------------

/** Percentile rank 0–100 for each finite value (highest → 100). Non-finite → NaN. */
function percentileRanks(values: ArrayLike<number>): Float64Array {
  const n = values.length;
  const out = new Float64Array(n);
  const indexed: { i: number; v: number }[] = [];
  for (let i = 0; i < n; i++) {
    const v = values[i]!;
    if (Number.isFinite(v)) indexed.push({ i, v });
    else out[i] = NaN;
  }
  indexed.sort((a, b) => a.v - b.v || a.i - b.i);
  const m = indexed.length;
  for (let r = 0; r < m; r++) out[indexed[r]!.i] = m <= 1 ? 100 : (r / (m - 1)) * 100;
  return out;
}

// ------------------------------------------------------------------
// Parameter scatter
// ------------------------------------------------------------------

type XKey = "h" | "tp" | "sl" | "spread" | "label";
type YKey = "label" | "mtm";

const X_OPTS: { value: XKey; label: string }[] = [
  { value: "h", label: "Horizon (bars)" },
  { value: "tp", label: "Take profit (%)" },
  { value: "sl", label: "Stop loss (%)" },
  { value: "spread", label: "Spread TP − SL (pp)" },
  { value: "label", label: "Label-payoff CAGR (%)" },
];

const H_RANGES = [
  { value: "all", label: "All horizons", lo: 0, hi: Infinity },
  { value: "1-5", label: "1–5 bars", lo: 1, hi: 5 },
  { value: "6-20", label: "6–20 bars", lo: 6, hi: 20 },
  { value: "21-60", label: "21–60 bars", lo: 21, hi: 60 },
  { value: "61+", label: "61+ bars", lo: 61, hi: Infinity },
] as const;
type HRange = (typeof H_RANGES)[number]["value"];

function ParameterScatter({ points }: { points: Points }) {
  const { surface, audit, cell, hIndex, select, pilot } = useResults();
  const theme = palette(pilot).theme;
  const [x, setX] = useState<XKey>(points.mtm ? "label" : "h");
  const [y, setY] = useState<YKey>(points.mtm ? "mtm" : "label");
  const [range, setRange] = useState<HRange>("all");
  const [share, setShare] = useState<Share>("1");
  const score: ScoreMeta = surface?.score ?? LEGACY_SCORE;
  const yKey: YKey = y === "mtm" && !points.mtm ? "label" : y;
  const yVals = yKey === "mtm" ? points.mtm! : points.label;
  const lower = score.lower_is_better === true && yKey === "label";
  const pctAll = useMemo(() => percentileRanks(yVals), [yVals]);

  const val = (k: XKey, i: number): number => {
    switch (k) {
      case "h":
        return points.h[i]!;
      case "tp":
        return points.tp[i]! * 100;
      case "sl":
        return points.sl[i]! * 100;
      case "spread":
        return (points.tp[i]! - points.sl[i]!) * 100;
      case "label":
        return points.label[i]!;
    }
  };

  const thr = useMemo(() => tailThreshold(yVals, Number(share), lower), [yVals, share, lower]);
  const built = useMemo(() => {
    const r = H_RANGES.find((o) => o.value === range)!;
    const idx: number[] = [];
    for (let i = 0; i < points.n; i++) {
      const hv = points.h[i]!;
      const yv = yVals[i]!;
      if (!Number.isFinite(yv) || hv < r.lo || hv > r.hi || !inTail(yv, thr, lower)) continue;
      if (x === "label" && !Number.isFinite(points.label[i]!)) continue;
      idx.push(i);
    }
    return {
      idx,
      x: idx.map((i) => val(x, i)),
      y: idx.map((i) => yVals[i]!),
      c: idx.map((i) => pctAll[i]!),
      cd: idx.map((i) => [points.tp[i]! * 100, points.sl[i]! * 100, points.h[i]!, points.label[i]!, points.mtm ? points.mtm[i]! : NaN, pctAll[i]!]),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [points, yVals, pctAll, x, range, thr, lower]);

  const unpack = (packed: number) => (surface ? unpackIndex(surface, packed) : null);
  const xOpts = X_OPTS.map((o) => (o.value === "label" && score.kind !== "cagr" ? { ...o, label: score.label } : o));
  const xLabel = xOpts.find((o) => o.value === x)!.label;
  const yLabel = yKey === "mtm" ? "Market-valued CAGR (%)" : score.kind === "cagr" ? "Label-payoff CAGR (%)" : score.label;

  const traces: Data[] = [
    {
      type: "scattergl",
      mode: "markers",
      x: built.x,
      y: built.y,
      customdata: built.cd as unknown as number[],
      marker: {
        size: 3.5,
        color: built.c,
        colorscale: HEAT_SCALE,
        cmin: 0,
        cmax: 100,
        colorbar: {
          title: { text: "Percentile", side: "right", font: { size: 11, color: theme.title } },
          thickness: 8,
          len: 0.8,
          outlinewidth: 0,
          tickfont: { size: 10.5, color: theme.tick },
          tickvals: [0, 50, 75, 90, 99],
          ticktext: lower ? ["Low", "50", "High 25%", "High 10%", "High 1%"] : ["0", "50", "Top 25%", "Top 10%", "Top 1%"],
          ticklen: 3,
        },
      },
      hovertemplate:
        "TP %{customdata[0]:.2f}% · SL %{customdata[1]:.2f}% · %{customdata[2]} bars<br>" +
        `${score.label}: %{customdata[3]:.4g}` +
        (points.mtm ? "<br>Market-valued CAGR: %{customdata[4]:.1f}%" : "") +
        "<br>Percentile: %{customdata[5]:.0f}<extra></extra>",
    } as Data,
  ];

  const shapes: Partial<Shape>[] = [];
  if (x === "label" && yKey === "mtm") {
    let lo = Infinity;
    let hi = -Infinity;
    for (const v of built.y) {
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    if (Number.isFinite(lo) && Number.isFinite(hi)) shapes.push({ type: "line", x0: lo, x1: hi, y0: lo, y1: hi, line: { color: "rgba(255,255,255,0.3)", width: 1, dash: "dot" } });
  }
  shapes.push({ type: "line", xref: "paper", x0: 0, x1: 1, y0: 0, y1: 0, line: { color: "rgba(255,255,255,0.2)", width: 1 } });

  if (audit?.candidates?.length && surface) {
    const cands = audit.candidates;
    const cx = (c: (typeof cands)[number]) => (x === "h" ? c.h : x === "tp" ? c.tp * 100 : x === "sl" ? c.sl * 100 : x === "spread" ? (c.tp - c.sl) * 100 : c.cagr_pct ?? NaN);
    traces.push({
      type: "scatter",
      mode: "markers",
      x: cands.map(cx),
      y: cands.map((c) => (yKey === "mtm" ? c.mtm_cagr_pct : c.cagr_pct) ?? NaN),
      customdata: cands.map((c) => c.rank) as unknown as number[],
      marker: { size: 10, symbol: "circle-open", color: "#fff", line: { width: 1.5, color: "#fff" } },
      hovertemplate: "Candidate #%{customdata}<extra></extra>",
    } as Data);
  }
  if (surface && cell && points.index) {
    const i = hIndex * surface.sl.length * surface.tp.length + cell.si * surface.tp.length + cell.ti;
    traces.push({
      type: "scatter",
      mode: "markers",
      x: [val(x, i)],
      y: [yVals[i]!],
      marker: { size: 14, symbol: "square-open", color: theme.select, line: { width: 2, color: theme.select } },
      hoverinfo: "skip",
    } as Data);
  }

  const onClick = (e: Readonly<PlotMouseEvent>) => {
    const p = e.points?.[0];
    if (!p) return;
    if (p.curveNumber === 0) {
      const i = built.idx[p.pointNumber];
      if (i != null && points.index) {
        const c = unpack(points.index[i]!);
        if (c) select(c);
      }
    } else if (p.curveNumber === 1 && audit && surface) {
      const c = audit.candidates[p.pointNumber];
      if (c) select({ hi: surface.horizons.indexOf(c.h), si: surface.sl.findIndex((v) => Math.abs(v - c.sl) < 1e-9), ti: surface.tp.findIndex((v) => Math.abs(v - c.tp) < 1e-9) });
    }
  };

  const scatterNote =
    "Each point is one grid cell, coloured by percentile of the y-axis score across the full grid. Choose what to plot, filter by horizon or score, and click a point or a ringed candidate to select it in the heatmap and 3D view." +
    (x === "label" && yKey === "mtm"
      ? " Points below the dotted line score lower once expired trades are valued at the close. The vertical spread shows how weakly the optimizer’s objective ranks cells by their market-valued result."
      : "");

  return (
    <Card title="Parameter-space scatter" note={scatterNote}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-white/[0.07] pb-2.5">
        <SelectField label="x" value={x} onChange={setX} options={xOpts.filter((o) => o.value !== "label" || yKey !== "label")} />
        <SelectField
          label="y"
          value={yKey}
          onChange={setY}
          options={[{ value: "label", label: "Label-payoff CAGR" }, ...(points.mtm ? [{ value: "mtm" as const, label: "Market-valued CAGR" }] : [])]}
        />
        <SelectField label="Horizons" value={range} onChange={setRange} options={H_RANGES.map((r) => ({ value: r.value, label: r.label }))} />
        <Segmented label="Score share" value={share} onChange={setShare} options={SHARES.map((s) => ({ ...s }))} />
        <span className="font-digits text-[12px] tabular-nums text-white/40">{built.idx.length.toLocaleString("en-US")} cells</span>
      </div>
      <div className="mt-1.5 h-[400px] min-w-0">
        <Plot
          data={traces}
          layout={baseLayout({
            margin: { l: 64, r: 10, t: 8, b: 48 },
            xaxis: axis(xLabel, x === "h" ? { type: "log", tickvals: [1, 2, 5, 10, 20, 50, 100, 200] } : {}),
            yaxis: axis(yLabel, { ticksuffix: "%" }),
            shapes,
            hovermode: "closest",
          })}
          config={PLOT_CONFIG}
          style={{ width: "100%", height: "100%" }}
          onClick={onClick}
          useResizeHandler
        />
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1">
        <Legend
          items={[
            { label: "low percentile", color: HEAT_SCALE[0]![1], kind: "box" },
            { label: "high percentile", color: HEAT_SCALE[HEAT_SCALE.length - 1]![1], kind: "box" },
            ...(audit?.candidates?.length ? [{ label: "ranked candidates", color: "#fff", kind: "ring" as const }] : []),
            ...(points.index ? [{ label: "selected", color: theme.select, kind: "ring" as const }] : []),
            ...(x === "label" && yKey === "mtm" ? [{ label: "y = x (no inflation)", color: "rgba(255,255,255,0.4)", dash: "dot" as const }] : []),
          ]}
        />
      </div>
    </Card>
  );
}

// ------------------------------------------------------------------
// Distribution, correlation, sampled grid scatters
// ------------------------------------------------------------------

const HIST_NBINS = 90;

/** Pre-bin scores so each bar can take a colour from HEAT_SCALE (Plotly histogram is single-colour). */
function heatHistBars(values: number[], xMin: number, xMax: number, nbins: number) {
  const span = Math.max(xMax - xMin, 1e-9);
  const width = span / nbins;
  const counts = new Array<number>(nbins).fill(0);
  for (const v of values) {
    if (!Number.isFinite(v)) continue;
    const b = Math.min(nbins - 1, Math.max(0, Math.floor(((v - xMin) / span) * nbins)));
    counts[b]! += 1;
  }
  const centers: number[] = [];
  const colors: string[] = [];
  const ys: number[] = [];
  for (let b = 0; b < nbins; b++) {
    const c = counts[b]!;
    if (c <= 0) continue;
    const center = xMin + (b + 0.5) * width;
    centers.push(center);
    ys.push(c);
    colors.push(heatColorAt((center - xMin) / span));
  }
  return { centers, ys, colors, width };
}

function ScoreDistribution({ points }: { points: Points }) {
  const { surface, audit, pilot } = useResults();
  const rankingIsCagr = !surface?.score || surface.score.kind === "cagr";
  const toArr = (a: ArrayLike<number>) => Array.from(a).filter((v) => Number.isFinite(v));
  const label = useMemo(() => toArr(points.label), [points.label]);
  const mtm = useMemo(() => (points.mtm ? toArr(points.mtm) : null), [points.mtm]);
  const best = audit?.best?.cagr_pct ?? (label.length ? label.reduce((m, v) => (v > m ? v : m), -Infinity) : null);

  const { xMin, xMax, labelBars, mtmBars } = useMemo(() => {
    let lo = Infinity;
    let hi = -Infinity;
    for (const v of label) {
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    if (mtm) {
      for (const v of mtm) {
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
    }
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
      lo = 0;
      hi = 1;
    }
    return {
      xMin: lo,
      xMax: hi,
      labelBars: heatHistBars(label, lo, hi, HIST_NBINS),
      mtmBars: mtm ? heatHistBars(mtm, lo, hi, HIST_NBINS) : null,
    };
  }, [label, mtm]);

  const labelColor = pilot ? "#C4B5FD" : "rgba(255, 255, 255, 0.9)";
  const mtmColors = mtmBars
    ? mtmBars.centers.map((center) => {
        const t = (center - xMin) / Math.max(xMax - xMin, 1e-9);
        return heatRgba(t, 0.82);
      })
    : null;

  const traces: Data[] = [
    {
      type: "bar",
      name: rankingIsCagr ? "Label payoff" : surface?.score.label ?? "Ranking score",
      x: labelBars.centers,
      y: labelBars.ys,
      width: labelBars.width * 0.92,
      marker: {
        color: labelColor,
        line: { width: 0 },
      },
      hovertemplate: rankingIsCagr ? "%{x:.1f}%<br>%{y:,} cells<extra>Label payoff</extra>" : "%{x:.4g}<br>%{y:,} cells<extra></extra>",
    } as Data,
  ];
  if (rankingIsCagr && mtmBars && mtmColors) {
    traces.push({
      type: "bar",
      name: "Market-valued",
      x: mtmBars.centers,
      y: mtmBars.ys,
      width: mtmBars.width * 0.72,
      marker: {
        color: mtmColors,
        line: { color: "rgba(255,255,255,0.28)", width: 0.5 },
      },
      hovertemplate: "%{x:.1f}%<br>%{y:,} cells<extra>Market-valued</extra>",
    } as Data);
  }

  return (
    <Card
      title="Distribution of scores across the grid"
      note={rankingIsCagr
        ? `Finite cells in the grid, not a sample. Label-payoff CAGR is ${pilot ? "purple" : "white"}; market-valued bars follow CAGR on the shared purple→yellow scale. Blank ranking scores are omitted. The selected cell is chosen in-sample.`
        : `Distribution of ${surface?.score.label ?? "the ranking score"}. Market-valued CAGR is not on this axis because it is a different quantity. Blank scores were simulated and not ranked.`}
      aside={
        <Legend
          items={[
            { label: rankingIsCagr ? "Label payoff" : surface?.score.label ?? "Ranking score", color: labelColor, kind: "box" },
            ...(mtm ? [{ label: "Market-valued", color: heatColorAt(0.72), kind: "box" as const }] : []),
          ]}
        />
      }
    >
      <div className="h-[340px]">
        <Plot
          data={traces}
          layout={baseLayout({
            barmode: "overlay",
            bargap: 0,
            margin: { l: 52, r: 8, t: 6, b: 42 },
            xaxis: axis("CAGR (%)", { ticksuffix: "%", range: [xMin, xMax] }),
            yaxis: axis("Cells (log scale)", { type: "log" }),
            shapes: best != null ? [{ type: "line", xref: "x", yref: "paper", x0: best, x1: best, y0: 0, y1: 1, line: { color: "rgba(255,255,255,0.6)", width: 1, dash: "dot" } }] : [],
            annotations: best != null ? [{ x: best, y: 1, xref: "x", yref: "paper", text: `top cell ${fmtPct(best, 0)}`, showarrow: false, xanchor: "right", yanchor: "top", font: { size: 11, color: palette(pilot).theme.tick } }] : [],
          })}
          config={PLOT_CONFIG}
          style={{ width: "100%", height: "100%" }}
          useResizeHandler
        />
      </div>
    </Card>
  );
}

/** Compact axis labels so the matrix can fill the panel. */
const CORR_LABELS: Record<string, string> = {
  tp_frac: "TP",
  sl_frac: "SL",
  h: "Horizon",
  compounded_cagr_pct: "Label CAGR",
  max_drawdown_pct: "Max DD",
};

const CORR_HOVER: Record<string, string> = {
  tp_frac: "Take profit",
  sl_frac: "Stop loss",
  h: "Horizon",
  compounded_cagr_pct: "Label CAGR",
  max_drawdown_pct: "Realised max DD",
};

/** Signed ρ on a black cell: purple → neutral → mint. Values are not rescaled. */
function signedRhoColor(rho: number): string {
  const t = Math.max(-1, Math.min(1, rho));
  const mix = (a: string, b: string, u: number) => {
    const parse = (hex: string) => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
    const [r0, g0, b0] = parse(a);
    const [r1, g1, b1] = parse(b);
    const h = (n: number) => Math.round(n).toString(16).padStart(2, "0");
    return `#${h(r0 + (r1 - r0) * u)}${h(g0 + (g1 - g0) * u)}${h(b0 + (b1 - b0) * u)}`;
  };
  return t < 0 ? mix("#C4B5FD", "#FAFAFA", t + 1) : mix("#FAFAFA", "#A6ECC8", t);
}

/** Correlation matrix: black cells, white structure, gradient-coloured values only. */
function Correlation({ metrics }: { metrics: Record<string, any> | null }) {
  const { pilot } = useResults();
  const corr = metrics?.correlation_data;
  if (!corr?.matrix || !corr?.labels) return <Unavailable>No parameter correlation matrix was exported for this run.</Unavailable>;
  const raw = corr.matrix as number[][];
  const keys = corr.labels as string[];
  const labels = keys.map((l) => CORR_LABELS[l] ?? l);
  const hoverNames = keys.map((l) => CORR_HOVER[l] ?? CORR_LABELS[l] ?? l);
  const n = labels.length;

  return (
    <Card
      title="Parameter correlation"
      note={
        pilot
          ? "Pearson ρ across all grid cells, as exported by the optimizer. Linear association only. Number colour is diverging: purple is negative, neutral is about zero, mint is positive. The values are unchanged."
          : "Pearson ρ across all grid cells, as exported by the optimizer. Linear association only. Black cells with white outlines; numerical colour follows the shared purple→yellow scale (negative → positive)."
      }
    >
      <div className="flex h-[340px] min-h-0 gap-3">
        <div
          className="grid min-h-0 min-w-0 flex-1"
          style={{
            gridTemplateColumns: `minmax(4.5rem,auto) repeat(${n}, minmax(0,1fr))`,
            gridTemplateRows: `auto repeat(${n}, minmax(0,1fr))`,
            gap: "4px",
          }}
        >
          <div />
          {labels.map((lab, xi) => (
            <div key={`c-${lab}`} className="flex items-end justify-center px-0.5 pb-1 text-center text-[11px] font-medium leading-tight text-white/55" title={hoverNames[xi]}>
              {lab}
            </div>
          ))}
          {raw.map((row, yi) => (
            <div key={`r-${labels[yi]}`} className="contents">
              <div className="flex items-center justify-end pr-2 text-[11px] font-medium leading-tight text-white/55" title={hoverNames[yi]}>
                {labels[yi]}
              </div>
              {row.map((v, xi) => {
                const finite = Number.isFinite(v);
                const rho = finite ? (v as number) : null;
                const t = rho == null ? 0.5 : (Math.max(-1, Math.min(1, rho)) + 1) / 2;
                const title = `${hoverNames[yi]} × ${hoverNames[xi]}${finite ? ` · ρ = ${(v as number).toFixed(3)}` : " · missing"}`;
                return (
                  <div
                    key={`${yi}-${xi}`}
                    title={title}
                    className="flex min-h-0 items-center justify-center rounded-[3.5px] font-digits text-[13px] tabular-nums"
                    style={
                      finite
                        ? {
                            background: "#000000",
                            border: "1px solid rgba(255, 255, 255, 0.55)",
                            color: pilot ? signedRhoColor(v as number) : heatColorAt(t),
                          }
                        : {
                            background: "#000000",
                            border: "1px solid rgba(255, 255, 255, 0.22)",
                            color: "rgba(255,255,255,0.35)",
                          }
                    }
                  >
                    {finite ? (v as number).toFixed(2) : "—"}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
        <div className="flex w-8 shrink-0 flex-col items-center gap-1 py-1">
          <span className="text-[10px] text-white/45">ρ</span>
          <div
            className="w-2 flex-1 rounded-sm border border-white/15"
            style={{
              background: pilot
                ? "linear-gradient(180deg, #A6ECC8, #FAFAFA, #C4B5FD)"
                : `linear-gradient(180deg, ${HEAT_SCALE.map(([, c]) => c).reverse().join(", ")})`,
            }}
            title={pilot ? "Pearson ρ from +1 (mint) through 0 (neutral) to −1 (purple)" : "Pearson ρ from +1 (yellow) to −1 (purple) — matches cell number colours"}
          />
          <div className="flex w-full flex-col items-center gap-0.5 font-digits text-[9.5px] tabular-nums text-white/40">
            <span>+1</span>
            <span>0</span>
            <span>−1</span>
          </div>
        </div>
      </div>
    </Card>
  );
}

function sampleNote(d: { displayed_points?: number; total_points?: number; sampled?: boolean } | undefined) {
  if (!d?.total_points) return "";
  return d.sampled ? `${(d.displayed_points ?? 0).toLocaleString("en-US")} of ${d.total_points.toLocaleString("en-US")} cells (density-balanced sample exported by the optimizer)` : `All ${d.total_points.toLocaleString("en-US")} cells`;
}

function GridScatters({ metrics }: { metrics: Record<string, any> | null }) {
  const { pilot } = useResults();
  const sc = metrics?.scatter_data;
  const pr = metrics?.prediction_data;
  if (!sc?.max_dd?.length && !pr?.l1_rate?.length) return null;
  const pointStyle = { size: 2.8, color: pilot ? "rgba(166,236,200,0.62)" : "rgba(255,255,255,0.4)" };
  return (
    <div className="grid gap-5 xl:grid-cols-2">
      {sc?.max_dd?.length ? (
        <Card title="CAGR vs realised drawdown" note={`${sampleNote(sc)}. Drawdown counts closed trades only, so it understates risk. Points carry no parameters, so they cannot be linked to cells.`}>
          <div className="h-[320px]">
            <Plot
              data={[{ type: "scattergl", mode: "markers", x: sc.max_dd, y: sc.cagr, marker: pointStyle, hovertemplate: "Drawdown %{x:.2f}%<br>CAGR %{y:.1f}%<extra></extra>" } as Data]}
              layout={baseLayout({ margin: { l: 56, r: 8, t: 6, b: 42 }, xaxis: axis("Realised max drawdown (%)", { ticksuffix: "%" }), yaxis: axis("Label-payoff CAGR (%)", { ticksuffix: "%" }), hovermode: "closest" })}
              config={PLOT_CONFIG}
              style={{ width: "100%", height: "100%" }}
              useResizeHandler
            />
          </div>
        </Card>
      ) : null}
      {pr?.l1_rate?.length ? (
        <Card title="TP-hit share vs cumulative linear P/L" note={`${sampleNote(pr)}. TP-hit share = TP exits / (TP + SL exits); expired trades are excluded from it.`}>
          <div className="h-[320px]">
            <Plot
              data={[
                {
                  type: "scattergl",
                  mode: "markers",
                  x: pr.l1_rate,
                  y: (pr.pnl as number[]).map((p) => (Number.isFinite(p) ? p * 100 : NaN)),
                  marker: pointStyle,
                  hovertemplate: "TP-hit share %{x:.2f}<br>Linear P/L %{y:.1f}%<extra></extra>",
                } as Data,
              ]}
              layout={baseLayout({ margin: { l: 56, r: 8, t: 6, b: 42 }, xaxis: axis("TP-hit share", { tickformat: ".0%" }), yaxis: axis("Cumulative linear P/L (%)", { ticksuffix: "%" }), hovermode: "closest" })}
              config={PLOT_CONFIG}
              style={{ width: "100%", height: "100%" }}
              useResizeHandler
            />
          </div>
        </Card>
      ) : null}
    </div>
  );
}
