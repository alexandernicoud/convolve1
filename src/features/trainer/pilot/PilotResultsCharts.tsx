/**
 * Chart language for the Trainer results pilot only.
 * Training is white, validation is mint, a third comparison is restrained purple,
 * baselines are dashed neutrals. Global VIZ tokens are left unchanged.
 */
import { useMemo, useState, type ReactNode } from "react";
import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { TrainingEpoch, TrainingSession } from "@/lib/api";
import { axisProps, ChartFrame, ChartPlaceholder, ChartTooltip, type LegendItem } from "@/components/viz/chartKit";
import { cx } from "@/features/review/components/primitives";
import { ema } from "@/lib/viz/smoothing";
import { fmtNum, isFiniteNum, niceScale, paddedDomain } from "@/lib/viz/format";
import { VIZ } from "@/lib/viz/tokens";
import { WORKSPACE_SERIES } from "@/features/workspace/tokens";
import { asvDefinition, checkpointView, vtrDefinition } from "./resultsModel";
import { BalancedRows, pilotSurface } from "./PilotLayout";

export const PILOT_SERIES = WORKSPACE_SERIES;

const tick = { fill: "rgba(250,250,250,0.72)", fontSize: 12, fontFamily: VIZ.digits };
const axis = { ...axisProps, tick, stroke: "rgba(250,250,250,0.22)" };
const grid = { stroke: "rgba(250,250,250,0.08)", vertical: false } as const;

export type CurveId = "loss" | "accuracy" | "ranking" | "classification" | "asv" | "vtr" | "vtrDetail" | "lr";

const CURVE_LABEL: Record<CurveId, string> = {
  loss: "Loss",
  accuracy: "Accuracy",
  ranking: "Ranking",
  classification: "Precision and recall",
  asv: "ASV",
  vtr: "VTR",
  vtrDetail: "Trades and drawdown",
  lr: "Learning rate",
};

type Row = TrainingEpoch & Record<string, number | null | undefined>;

function rowsOf(session: TrainingSession): Row[] {
  return [...(session.history ?? [])].filter((r) => isFiniteNum(r.epoch)).sort((a, b) => a.epoch - b.epoch) as Row[];
}

function has(rows: Row[], key: string) {
  return rows.some((r) => isFiniteNum(r[key]));
}

export function availableCurves(session: TrainingSession): CurveId[] {
  const rows = rowsOf(session);
  const ids: CurveId[] = [];
  if (has(rows, "loss") || has(rows, "val_loss")) ids.push("loss");
  if (has(rows, "accuracy") || has(rows, "val_accuracy")) ids.push("accuracy");
  if (has(rows, "val_asv")) ids.push("asv");
  if (has(rows, "val_vtr")) ids.push("vtr");
  if (has(rows, "val_vtr_executed_trades") || has(rows, "val_vtr_max_drawdown")) ids.push("vtrDetail");
  if (["val_balanced_accuracy", "val_auc", "val_pr_auc"].some((k) => has(rows, k))) ids.push("ranking");
  if (["val_precision", "val_recall", "val_f1", "val_positive_rate"].some((k) => has(rows, k))) ids.push("classification");
  if (has(rows, "learning_rate")) ids.push("lr");
  return ids;
}

export function preferredCurve(session: TrainingSession, available: CurveId[]): CurveId {
  const name = session.selection_metric?.name;
  const want: CurveId | null =
    name === "val_asv" ? "asv" : name === "val_vtr" ? "vtr" : name === "val_accuracy" ? "accuracy" : name === "val_balanced_accuracy" || name === "val_auc" || name === "val_pr_auc" ? "ranking" : name === "val_precision" || name === "val_recall" || name === "val_f1" ? "classification" : "loss";
  if (available.includes(want)) return want;
  return available[0] ?? "loss";
}

export function curveLabel(id: CurveId): string {
  return CURVE_LABEL[id];
}

function unitDomain(rows: Row[], keys: string[]): [number, number] {
  const values = rows.flatMap((r) => keys.map((k) => r[k])).filter(isFiniteNum);
  if (!values.length) return [0, 1];
  return [
    Math.max(0, Math.floor(Math.min(0, ...values) * 20) / 20),
    Math.min(1, Math.ceil(Math.max(0.6, ...values) * 20) / 20),
  ];
}

function econDomain(values: number[], baseline: number | null): [number, number] {
  const all = baseline != null ? [...values, baseline] : values;
  if (!all.length) return [0, 1];
  const lo = Math.min(0, ...all);
  const hi = Math.max(0, ...all);
  const span = hi - lo || 0.01;
  return [lo - span * 0.08, hi + span * 0.08];
}

function CheckpointMark({ epoch, label }: { epoch: number | null; label: string }) {
  if (epoch == null) return null;
  return (
    <ReferenceLine
      x={epoch}
      yAxisId="left"
      stroke={PILOT_SERIES.checkpoint}
      strokeWidth={1}
      label={(props: { viewBox?: { x?: number; y?: number } }) => {
        const x = (props.viewBox?.x ?? 0) + 8;
        const y = (props.viewBox?.y ?? 0) + 16;
        return (
          <text x={x} y={y} fill="rgba(250,250,250,0.75)" fontSize={11} textAnchor="start">
            {label}
          </text>
        );
      }}
    />
  );
}

function pointDot(epoch: number | null, color: string, showAll: boolean) {
  return (props: {
    cx?: number;
    cy?: number;
    payload?: { epoch?: number };
    dataKey?: string | number | ((obj: unknown) => unknown);
  }) => {
    const { cx, cy, payload, dataKey } = props;
    if (String(typeof dataKey === "function" ? "" : dataKey ?? "").endsWith("_s")) return <g />;
    if (cx == null || cy == null) return <g />;
    const selected = epoch != null && payload?.epoch === epoch;
    if (!selected && !showAll) return <g />;
    if (selected) {
      return (
        <g>
          <circle cx={cx} cy={cy} r={6.5} fill="#0D0D0D" stroke={PILOT_SERIES.checkpoint} strokeWidth={1.5} />
          <circle cx={cx} cy={cy} r={2.5} fill={PILOT_SERIES.checkpoint} />
        </g>
      );
    }
    return <circle cx={cx} cy={cy} r={2} fill={color} />;
  };
}

type SeriesSpec = {
  key: string;
  name: string;
  color: string;
  dash?: string;
  yAxisId?: "left" | "right";
  width?: number;
  opacity?: number;
  curve?: "linear" | "stepAfter";
};

function PilotLineChart({
  title,
  note,
  rows,
  series,
  height,
  yDomain,
  yRightDomain,
  yTick,
  yRightTick,
  yLabel,
  tooltip,
  checkpointEpoch,
  checkpointLabel,
  guides,
  csvName,
  csvRows,
  showDots,
  compact = false,
  fill = false,
  header,
}: {
  title?: string;
  note?: ReactNode;
  rows: Row[];
  series: SeriesSpec[];
  height: number;
  yDomain?: [number, number];
  yRightDomain?: [number, number];
  yTick?: (v: number) => string;
  yRightTick?: (v: number) => string;
  yLabel?: string;
  tooltip: (value: unknown, key: string) => string;
  checkpointEpoch: number | null;
  checkpointLabel: string;
  guides?: { y: number; label: string; dash?: string; color?: string; yAxisId?: "left" | "right" }[];
  csvName?: string;
  /** Raw rows for CSV when the plot itself is smoothed. */
  csvRows?: Row[];
  showDots: boolean;
  compact?: boolean;
  fill?: boolean;
  header?: ReactNode;
}) {
  const legend: LegendItem[] = [
    ...series.filter((s) => !s.key.endsWith("_s")).map((s) => ({ label: s.name, color: s.color, dash: s.dash })),
    ...(guides ?? []).map((g) => ({ label: g.label, color: g.color ?? PILOT_SERIES.baseline, dash: g.dash ?? "4 4" })),
    ...(checkpointEpoch != null ? [{ label: checkpointLabel, color: PILOT_SERIES.checkpoint }] : []),
  ];
  const right = series.some((s) => s.yAxisId === "right");
  return (
    <ChartFrame
      title={fill ? undefined : title}
      note={compact || fill ? undefined : note}
      legend={legend}
      height={height}
      fill={fill}
      header={header}
      className={fill ? "h-full" : undefined}
      csv={
        csvName
          ? {
              filename: csvName,
              rows: (csvRows ?? rows) as unknown as Record<string, unknown>[],
              columns: [
                { key: "epoch" },
                ...series.filter((s) => !s.key.endsWith("_s")).map((s) => ({ key: s.key, label: s.name })),
              ],
            }
          : undefined
      }
    >
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={rows} margin={compact || fill ? { top: 8, right: right ? 8 : 12, bottom: 0, left: 0 } : { top: 22, right: right ? 8 : 12, bottom: 16, left: 4 }}>
          <CartesianGrid {...grid} />
          <XAxis dataKey="epoch" type="number" domain={["dataMin", "dataMax"]} allowDecimals={false} {...axis} />
          <YAxis
            yAxisId="left"
            {...axis}
            width={compact || fill ? 44 : 56}
            domain={yDomain ?? ["auto", "auto"]}
            tickFormatter={yTick}
            label={yLabel ? { value: yLabel, angle: -90, position: "insideLeft", offset: 14, fill: "rgba(250,250,250,0.55)", fontSize: 12, style: { textAnchor: "middle" } } : undefined}
          />
          {right ? (
            <YAxis yAxisId="right" orientation="right" {...axis} width={48} domain={yRightDomain ?? ["auto", "auto"]} tickFormatter={yRightTick} />
          ) : null}
          <Tooltip
            cursor={{ stroke: "rgba(250,250,250,0.25)", strokeWidth: 1 }}
            content={(props) => (
              <ChartTooltip
                {...props}
                payload={(props.payload ?? []).filter((row) => !String(row.dataKey ?? "").endsWith("_s"))}
                labelFormat={(l) => `Epoch ${l}${checkpointEpoch != null && Number(l) === checkpointEpoch ? ` · ${checkpointLabel}` : ""}`}
                format={tooltip}
              />
            )}
          />
          {(guides ?? []).map((g) => (
            <ReferenceLine key={g.label} y={g.y} yAxisId={g.yAxisId ?? "left"} stroke={g.color ?? PILOT_SERIES.baseline} strokeDasharray={g.dash ?? "4 4"} />
          ))}
          <CheckpointMark epoch={checkpointEpoch} label={checkpointLabel} />
          {series.map((s) => (
            <Line
              key={s.key}
              yAxisId={s.yAxisId ?? "left"}
              type={s.curve ?? "linear"}
              dataKey={s.key}
              name={s.name}
              stroke={s.color}
              strokeOpacity={s.opacity ?? 1}
              strokeDasharray={s.dash}
              strokeWidth={s.width ?? 2}
              dot={pointDot(checkpointEpoch, s.color, showDots)}
              activeDot={{ r: 4 }}
              isAnimationActive={false}
              connectNulls={false}
            />
          ))}
        </LineChart>
      </ResponsiveContainer>
    </ChartFrame>
  );
}

function withSmooth(rows: Row[], keys: string[], on: boolean): Row[] {
  if (!on) return rows;
  const smoothed = Object.fromEntries(keys.map((k) => [k, ema(rows.map((r) => (isFiniteNum(r[k]) ? r[k] : null)), 0.6)]));
  return rows.map((r, i) => {
    const extra: Record<string, number | null> = {};
    for (const k of keys) extra[`${k}_s`] = smoothed[k][i];
    return { ...r, ...extra };
  });
}

export function PilotCurve({
  id,
  session,
  runId,
  height = 360,
  compact = false,
  fill = false,
  leading,
  checkpointLabel,
}: {
  id: CurveId;
  session: TrainingSession;
  runId: string;
  height?: number;
  /** Overview: the selector already names the series, so the plot title is omitted. */
  compact?: boolean;
  /** Plot grows to fill the parent. Controls, legend and CSV share one row. */
  fill?: boolean;
  /** Chart selector, placed on the same row as smoothing, the legend and CSV. */
  leading?: ReactNode;
  /** Replaces the saved-checkpoint mark. Live training uses this for a provisional best epoch. */
  checkpointLabel?: string;
}) {
  const [smooth, setSmooth] = useState(false);
  const [recall, setRecall] = useState(false);
  const base = useMemo(() => rowsOf(session), [session]);
  const cp = checkpointView(session);
  const epoch = cp.savedEpoch;
  const mark = checkpointLabel ?? (cp.kind === "fallback" ? `Fallback · ${epoch}` : `Selected · ${epoch ?? ""}`);
  const showDots = base.length > 0 && base.length <= 40;
  if (!base.length) {
    return <ChartPlaceholder height={height}>No completed epochs were recorded, so there is no curve to plot.</ChartPlaceholder>;
  }

  if (id === "loss" || id === "accuracy") {
    const trainKey = id === "loss" ? "loss" : "accuracy";
    const valKey = id === "loss" ? "val_loss" : "val_accuracy";
    const extraKey = id === "accuracy" && recall && has(base, "val_label_1_recall") ? "val_label_1_recall" : null;
    const keys = [trainKey, valKey, ...(extraKey ? [extraKey] : [])];
    const rows = withSmooth(base, [trainKey, valKey], smooth);
    const values = base.flatMap((r) => keys.map((k) => r[k]));
    const clamp: [number, number] = id === "accuracy" ? [0, 1] : [0, Number.POSITIVE_INFINITY];
    const scale = niceScale(paddedDomain(values, { clamp, pad: 0.06 }), 5, id === "accuracy" ? [0, 1] : undefined);
    const series: SeriesSpec[] = [];
    if (has(base, trainKey)) series.push({ key: trainKey, name: "Training", color: PILOT_SERIES.training, width: smooth ? 1.25 : 1.75, opacity: smooth ? 0.28 : 1 });
    if (has(base, valKey)) series.push({ key: valKey, name: "Validation", color: PILOT_SERIES.validation, width: smooth ? 1.25 : 2, opacity: smooth ? 0.28 : 1 });
    if (extraKey) series.push({ key: extraKey, name: "Validation recall (label 1)", color: PILOT_SERIES.comparison, dash: "5 4", width: 1.5 });
    if (smooth && has(base, trainKey)) series.push({ key: `${trainKey}_s`, name: "Training smoothed", color: PILOT_SERIES.training, width: 2 });
    if (smooth && has(base, valKey)) series.push({ key: `${valKey}_s`, name: "Validation smoothed", color: PILOT_SERIES.validation, width: 2.25 });
    const controls = (
      <div className={cx(compact || fill ? "gap-3 text-[12px]" : "gap-4 text-[13px]", "flex flex-wrap items-center text-[#FAFAFA]/70")}>
        {leading}
        <label className="inline-flex cursor-pointer items-center gap-2">
          <input type="checkbox" className="h-3.5 w-3.5 accent-[#FAFAFA]" checked={smooth} onChange={(e) => setSmooth(e.target.checked)} />
          Smooth (EMA 0.6)
        </label>
        {id === "accuracy" && has(base, "val_label_1_recall") ? (
          <label className="inline-flex cursor-pointer items-center gap-2">
            <input type="checkbox" className="h-3.5 w-3.5 accent-[#FAFAFA]" checked={recall} onChange={(e) => setRecall(e.target.checked)} />
            Label 1 recall
          </label>
        ) : null}
        {smooth && !compact && !fill ? <span className="text-[#FAFAFA]/45">The line is smoothed. The tooltip and CSV stay on the raw epoch values.</span> : null}
      </div>
    );
    return (
      <div className={fill ? "flex h-full min-h-0 flex-col" : undefined}>
        {fill ? null : <div className={compact ? "mb-1" : "mb-2"}>{controls}</div>}
        <PilotLineChart
          fill={fill}
          header={fill ? controls : undefined}
          title={compact ? undefined : id === "loss" ? "Loss" : "Accuracy"}
          note={
            id === "loss"
              ? "Binary cross-entropy per epoch. The network minimises this loss. Lower is better. It is not the economic objective."
              : "Share of images classified correctly per epoch. Validation images are held out from fitting."
          }
          rows={rows}
          csvRows={base}
          series={series}
          height={height}
          yDomain={scale?.domain}
          yTick={id === "accuracy" ? (v) => `${Math.round(v * 100)}%` : (v) => String(Number(v.toFixed(3)))}
          yLabel={compact || fill ? undefined : id === "loss" ? "Loss" : "Accuracy"}
          tooltip={(v) => (id === "accuracy" ? (isFiniteNum(v) ? `${(v * 100).toFixed(1)}%` : "—") : fmtNum(v, 4))}
          checkpointEpoch={epoch}
          checkpointLabel={mark}
          csvName={`training_${runId}_${id}.csv`}
          showDots={showDots && !smooth}
          compact={compact}
        />
      </div>
    );
  }

  const overviewHeader = fill ? leading : undefined;

  if (id === "asv" || id === "vtr") {
    const key = id === "asv" ? "val_asv" : "val_vtr";
    const summary = (session.summary ?? {}) as {
      asv?: { unconditional_baseline?: { unconditional_asv?: number } };
      vtr?: { unconditional_baseline?: { unconditional_vtr?: number } };
    };
    const baseline = id === "asv" ? summary.asv?.unconditional_baseline?.unconditional_asv : summary.vtr?.unconditional_baseline?.unconditional_vtr;
    const values = base.map((r) => r[key]).filter(isFiniteNum);
    return (
      <PilotLineChart
        title={compact ? undefined : id === "asv" ? "Annualised Signal Value" : "Validation Trading Return"}
        note={id === "asv" ? asvDefinition(session) : vtrDefinition(session)}
        rows={base}
        series={[{ key, name: id === "asv" ? "Validation ASV" : "Validation VTR", color: PILOT_SERIES.validation }]}
        height={height}
        yDomain={econDomain(values, isFiniteNum(baseline) ? baseline : null)}
        yTick={(v) => `${(v * 100).toFixed(0)}%`}
        yLabel={compact || fill ? undefined : id === "asv" ? "ASV" : "VTR"}
        tooltip={(v) => (isFiniteNum(v) ? `${(v * 100).toFixed(2)}%/yr` : "—")}
        checkpointEpoch={epoch}
        checkpointLabel={mark}
        guides={[
          { y: 0, label: "Zero", color: PILOT_SERIES.zero, dash: "2 4" },
          ...(isFiniteNum(baseline) ? [{ y: baseline, label: id === "asv" ? "Unconditional ASV" : "Unconditional VTR" }] : []),
        ]}
        csvName={`training_${runId}_${id}.csv`}
        showDots={showDots}
        compact={compact}
        fill={fill}
        header={overviewHeader}
      />
    );
  }

  if (id === "vtrDetail") {
    return (
      <PilotLineChart
        title={compact ? undefined : "Validation trades and drawdown"}
        note="Executed trades are capital-constrained fills. Positive predictions and ASV signals can be higher when the portfolio skips entries. Drawdown is the validation simulation, not an independent backtest."
        rows={base}
        series={[
          { key: "val_vtr_executed_trades", name: "Executed trades", color: PILOT_SERIES.training, yAxisId: "left" },
          { key: "val_vtr_max_drawdown", name: "Max drawdown", color: PILOT_SERIES.validation, dash: "5 4", yAxisId: "right" },
        ]}
        height={height}
        yRightTick={(v) => `${(v * 100).toFixed(0)}%`}
        yLabel={compact || fill ? undefined : "Trades"}
        tooltip={(v, key) => (key === "val_vtr_max_drawdown" ? (isFiniteNum(v) ? `${(v * 100).toFixed(1)}%` : "—") : fmtNum(v, 0))}
        checkpointEpoch={epoch}
        checkpointLabel={mark}
        csvName={`training_${runId}_vtr_detail.csv`}
        showDots={false}
        compact={compact}
        fill={fill}
        header={overviewHeader}
      />
    );
  }

  if (id === "ranking") {
    const specs = [
      { key: "val_balanced_accuracy", name: "Balanced accuracy", color: PILOT_SERIES.training },
      { key: "val_auc", name: "ROC-AUC", color: PILOT_SERIES.validation },
      { key: "val_pr_auc", name: "PR-AUC", color: PILOT_SERIES.comparison, dash: "5 4" },
    ].filter((s) => has(base, s.key));
    return (
      <PilotLineChart
        title={compact ? undefined : "Validation ranking by epoch"}
        note="Scalar ROC-AUC and PR-AUC at each epoch. This is not a ROC curve or a precision-recall curve. 0.5 is chance for ROC-AUC and balanced accuracy."
        rows={base}
        series={specs}
        height={height}
        yDomain={unitDomain(base, specs.map((s) => s.key))}
        yTick={(v) => v.toFixed(2)}
        yLabel={compact || fill ? undefined : "Score"}
        tooltip={(v) => fmtNum(v, 3)}
        checkpointEpoch={epoch}
        checkpointLabel={mark}
        guides={[{ y: 0.5, label: "Chance (0.5)" }]}
        csvName={`training_${runId}_ranking.csv`}
        showDots={showDots}
        compact={compact}
        fill={fill}
        header={overviewHeader}
      />
    );
  }

  if (id === "classification") {
    const specs = [
      { key: "val_precision", name: "Precision", color: PILOT_SERIES.training },
      { key: "val_recall", name: "Recall", color: PILOT_SERIES.validation },
      { key: "val_f1", name: "F1", color: PILOT_SERIES.comparison, dash: "5 4" },
      { key: "val_positive_rate", name: "Positive rate", color: "rgba(250,250,250,0.55)", dash: "2 3" },
    ].filter((s) => has(base, s.key));
    return (
      <PilotLineChart
        title={compact ? undefined : "Validation precision, recall and positives"}
        note="Precision is undefined, and the line breaks, when an epoch has no positive predictions."
        rows={base}
        series={specs}
        height={height}
        yDomain={unitDomain(base, specs.map((s) => s.key))}
        yTick={(v) => v.toFixed(2)}
        yLabel={compact || fill ? undefined : "Share"}
        tooltip={(v) => fmtNum(v, 3)}
        checkpointEpoch={epoch}
        checkpointLabel={mark}
        csvName={`training_${runId}_classification.csv`}
        showDots={showDots}
        compact={compact}
        fill={fill}
        header={overviewHeader}
      />
    );
  }

  const lr = base.map((r) => r.learning_rate).filter(isFiniteNum);
  const lrMax = lr.length ? Math.max(...lr) : 1;
  return (
    <PilotLineChart
      title={compact ? undefined : "Learning rate"}
      note="Value at the end of each epoch."
      rows={base}
      series={[{ key: "learning_rate", name: "Learning rate", color: PILOT_SERIES.training, curve: "stepAfter" }]}
      height={height}
      yDomain={[0, lrMax * 1.08]}
      yTick={(v) => v.toExponential(1)}
      yLabel={compact || fill ? undefined : "Learning rate"}
      tooltip={(v) => (isFiniteNum(v) ? v.toExponential(2) : "—")}
      checkpointEpoch={epoch}
      checkpointLabel={mark}
      csvName={`training_${runId}_learning_rate.csv`}
      showDots={false}
      compact={compact}
      fill={fill}
      header={overviewHeader}
    />
  );
}

/** True only when two or more recorded epoch learning rates are the same value. */
export function recordedLearningRate(session: TrainingSession): { value: number; constant: boolean } | null {
  const rates = rowsOf(session).map((r) => r.learning_rate).filter(isFiniteNum);
  if (!rates.length) return null;
  const hi = Math.max(...rates);
  const lo = Math.min(...rates);
  return { value: rates[rates.length - 1], constant: rates.length >= 2 && hi - lo <= Math.max(1e-12, hi * 1e-4) };
}

export function PilotCurveSet({ session, runId, height = 148 }: { session: TrainingSession; runId: string; height?: number }) {
  const ids = availableCurves(session);
  const rate = recordedLearningRate(session);
  const constant = rate?.constant ? rate.value : null;
  const plotted = ids.filter((id) => !(id === "lr" && constant != null));
  if (!ids.length) {
    return <ChartPlaceholder height={160}>No completed epochs were recorded, so there is no curve to plot.</ChartPlaceholder>;
  }
  return (
    <BalancedRows min={300} gap={8}>
      {plotted.map((id) => (
        <section key={id} className={cx(pilotSurface, "flex h-full flex-col px-3 py-2")}>
          <h3 className="mb-1 text-[13px] font-medium text-[#FAFAFA]/80">{curveLabel(id)}</h3>
          <PilotCurve id={id} session={session} runId={runId} height={height} compact />
        </section>
      ))}
      {constant != null && ids.includes("lr") ? (
        <section key="lr-constant" className={cx(pilotSurface, "flex h-full flex-col px-3 py-2")}>
          <h3 className="text-[13px] font-medium text-[#FAFAFA]/80">Learning rate</h3>
          <p className="mt-2 font-digits text-[22px] font-semibold leading-none tabular-nums text-[#FAFAFA]">{constant.toExponential(2)}</p>
          <p className="mt-1.5 text-[12px] leading-snug text-[#FAFAFA]/50">The same value was recorded at every completed epoch. This does not describe a schedule that was not stored.</p>
          <details className="mt-auto pt-2 text-[12.5px] text-[#FAFAFA]/55">
            <summary className="cursor-pointer text-[#FAFAFA]/70">Curve and CSV</summary>
            <div className="mt-2">
              <PilotCurve id="lr" session={session} runId={runId} height={height} compact />
            </div>
          </details>
        </section>
      ) : null}
    </BalancedRows>
  );
}
