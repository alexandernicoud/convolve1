/**
 * BT-03 — Historical Prediction Timeline & Temporal Model Performance ("Signals" tab).
 *
 * Lazily loads persisted predictions, stored OHLCV bars, trades, and skipped entries for one
 * selected symbol at a time. Strictly distinguishes model predictions from portfolio execution,
 * computes rolling precision and local Label 1 base rate over trailing actual asset bars, and
 * surfaces retrospective descriptive diagnostics without modifying official backtest results.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ChevronDown, ChevronLeft, ChevronRight, Download, ExternalLink, RefreshCw } from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ComposedChart,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { btnSm, Chip, cx, Panel } from "@/features/review/components/primitives";
import { ChartFrame, ChartLoading, axisProps, gridProps } from "@/components/viz/chartKit";
import { MetricStrip, type WorkspaceMetric } from "@/features/workspace/metrics";
import { workspaceSurface } from "@/features/workspace/layout";
import { useAuthedObjectUrl } from "@/features/lab/maps";
import { fmtInt, fmtNum, fmtPct, niceScale, paddedDomain } from "@/lib/viz/format";
import { VIZ } from "@/lib/viz/tokens";
import {
  backtestApi,
  type SignalObservation,
  type SignalsPayload,
  type V2Summary,
} from "../api";
import {
  LOW_SAMPLE_MIN_SIGNALS,
  ROLLING_BAR_WINDOWS,
  SKIP_REASON_LABELS,
  computeConfidenceAnalysis,
  computePeriodSummary,
  computeRollingSeries,
  filterPositiveSignals,
  inDateRange,
  type RollingBarWindow,
  type RollingTimelinePoint,
  type SignalMarkerFilter,
} from "../signalsAnalytics";
import { useWorkspace } from "../BacktestWorkspace";
import { fmtDay, fmtMoney, fmtSignedPct, monthTick, pctTick } from "../ui";
import { labLink } from "./TradesTab";

const SYNC_ID = "bt03-signals";
const MINT = "#A6ECC8";
const RED = "#F87171";
const GREY = "#9CA3AF";
const BASE_LINE = "rgba(250,250,250,0.52)";
const LOW_SAMPLE_STROKE = "rgba(252,211,77,0.8)";
const LOG_PAGE_SIZE = 25;
/** Above this visible marker count, chart markers aggregate into chronological time clusters for rendering scalability. */
const MAX_INDIVIDUAL_MARKERS = 150;
const TARGET_CLUSTER_BUCKETS = 56;
/** Max bars rendered directly on synchronized rolling/activity charts before stride subsampling for SVG scalability. */
const MAX_ROLLING_CHART_BARS = 160;

interface SignalCluster {
  id: string;
  anchorDate: string;
  startDate: string;
  endDate: string;
  signals: SignalObservation[];
  correctCount: number;
  incorrectCount: number;
  unresolvedCount: number;
  executedCount: number;
  skippedCount: number;
}

interface ChartBarRow {
  date: string;
  close: number;
  /** Y-anchor for either an exact bar marker or a visual time-bucket cluster. */
  signalPrice: number | null;
  /** All visible positive signals recorded on this exact bar (preserves multi-signal bars). */
  signals: SignalObservation[];
  /** Primary signal when plotting exact individual markers. */
  signal: SignalObservation | null;
  /** Visual aggregation cluster anchored on this bar when visibleSignals exceeds MAX_INDIVIDUAL_MARKERS. */
  cluster: SignalCluster | null;
  signalCount: number;
}

function markerColor(correctness: SignalObservation["correctness"]): string {
  if (correctness === "correct") return MINT;
  if (correctness === "incorrect") return RED;
  return GREY;
}

function clusterColor(cluster: SignalCluster): string {
  if (cluster.correctCount > cluster.incorrectCount) return MINT;
  if (cluster.incorrectCount > cluster.correctCount) return RED;
  if (cluster.correctCount > 0 && cluster.correctCount === cluster.incorrectCount) return "#FCD34D";
  return GREY;
}

function subsampleRollingSeries(rows: RollingTimelinePoint[], maxPoints: number): {
  points: RollingTimelinePoint[];
  stride: number;
} {
  if (rows.length <= maxPoints) return { points: rows, stride: 1 };
  const stride = Math.ceil(rows.length / maxPoints);
  const points: RollingTimelinePoint[] = [];
  for (let i = 0; i < rows.length; i += stride) {
    points.push(rows[i]);
  }
  const last = rows[rows.length - 1];
  if (points[points.length - 1] !== last) points.push(last);
  return { points, stride };
}

function CollapsibleSection({
  title,
  meta,
  children,
}: {
  title: string;
  meta?: string;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <section className={cx(workspaceSurface, "overflow-hidden")}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition hover:bg-white/[0.02]"
      >
        <span className="text-[13px] font-medium text-[#FAFAFA]">{title}</span>
        <span className="inline-flex items-center gap-2 text-[12px] text-[#FAFAFA]/50">
          {meta ? <span className="font-digits tabular-nums">{meta}</span> : null}
          <ChevronDown className={cx("h-4 w-4 transition-transform", open && "rotate-180")} aria-hidden />
        </span>
      </button>
      {open ? <div className="border-t border-[#262626] px-4 py-3.5">{children}</div> : null}
    </section>
  );
}

/** Custom SVG marker encoding correctness by colour, execution status by shape/fill, and visual clusters cleanly. */
function SignalMarkerDot(props: {
  cx?: number;
  cy?: number;
  payload?: ChartBarRow;
  selectedId: string | null;
  onSelect: (obs: SignalObservation) => void;
  onSelectCluster: (cluster: SignalCluster) => void;
}) {
  const { cx: x, cy: y, payload, selectedId, onSelect, onSelectCluster } = props;
  if (!payload || x == null || y == null || !Number.isFinite(x) || !Number.isFinite(y)) return null;

  // Aggregated visual cluster marker when visible signals exceed MAX_INDIVIDUAL_MARKERS.
  if (payload.cluster) {
    const cluster = payload.cluster;
    const count = cluster.signals.length;
    const color = clusterColor(cluster);
    const hasExecuted = cluster.executedCount > 0;
    const containsSelected = selectedId != null && cluster.signals.some((s) => s.sample_id === selectedId);
    const r = Math.min(12.5, 7 + Math.log2(Math.max(2, count)) * 1.35);

    return (
      <g
        className="cursor-pointer"
        onClick={(e) => {
          e.stopPropagation();
          onSelectCluster(cluster);
        }}
        role="button"
        tabIndex={-1}
        aria-label={`Cluster of ${count} signals (${cluster.startDate} to ${cluster.endDate}): ${cluster.correctCount} correct, ${cluster.incorrectCount} incorrect, ${cluster.executedCount} executed`}
      >
        {containsSelected ? (
          <circle cx={x} cy={y} r={r + 3.5} fill="none" stroke="#FAFAFA" strokeWidth={1.6} />
        ) : null}
        <circle
          cx={x}
          cy={y}
          r={r}
          fill={hasExecuted ? "#111111" : "#0A0A0A"}
          stroke={color}
          strokeWidth={hasExecuted ? 2 : 1.5}
          strokeDasharray={hasExecuted ? undefined : "2.5 2"}
        />
        <text
          x={x}
          y={y + 3.2}
          textAnchor="middle"
          fill="#FAFAFA"
          fontSize={count >= 100 ? 8.5 : 9.5}
          fontWeight={600}
          style={{ pointerEvents: "none", userSelect: "none" }}
        >
          {count}
        </text>
      </g>
    );
  }

  const sig = payload.signal;
  if (!sig) return null;

  const barSignals = payload.signals;
  const multiOnBar = barSignals.length > 1;
  const activeBarSig =
    (selectedId ? barSignals.find((s) => s.sample_id === selectedId) : undefined) ?? sig;
  const color = markerColor(activeBarSig.correctness);
  const isExecuted = barSignals.some((s) => s.execution_status === "executed");
  const isSelected = selectedId != null && barSignals.some((s) => s.sample_id === selectedId);

  return (
    <g
      className="cursor-pointer"
      onClick={(e) => {
        e.stopPropagation();
        onSelect(activeBarSig);
      }}
      role="button"
      tabIndex={-1}
      aria-label={
        multiOnBar
          ? `${barSignals.length} signals on ${sig.date ?? ""}`
          : `${sig.symbol} ${sig.date ?? ""} ${sig.correctness} ${sig.execution_status}`
      }
    >
      {isSelected ? (
        <circle cx={x} cy={y} r={8.5} fill="none" stroke="#FAFAFA" strokeWidth={1.6} />
      ) : null}
      {isExecuted ? (
        <circle
          cx={x}
          cy={y}
          r={isSelected ? 5 : 4}
          fill={color}
          stroke="#050505"
          strokeWidth={1}
        />
      ) : (
        <polygon
          points={`${x},${y - 5} ${x + 5},${y} ${x},${y + 5} ${x - 5},${y}`}
          fill="#0D0D0D"
          stroke={color}
          strokeWidth={1.8}
        />
      )}
      {multiOnBar ? (
        <g transform={`translate(${x + 7}, ${y - 7})`} style={{ pointerEvents: "none" }}>
          <circle r={6} fill="#141414" stroke="#FAFAFA" strokeWidth={1} />
          <text
            y={3}
            textAnchor="middle"
            fill="#FAFAFA"
            fontSize={8.5}
            fontWeight={600}
          >
            {barSignals.length}
          </text>
        </g>
      ) : null}
    </g>
  );
}

function PriceTooltip({ active, payload }: { active?: boolean; payload?: { payload?: ChartBarRow }[] }) {
  if (!active || !payload?.length) return null;
  const row = payload[0]?.payload;
  if (!row) return null;
  const cluster = row.cluster;
  const barSignals = row.signals;
  const sig = row.signal;
  return (
    <div className="rounded-lg border border-[#2E2E2E] bg-[#0D0D0D]/95 px-3 py-2 text-[12px] shadow-xl">
      <p className="font-medium text-[#FAFAFA]">{fmtDay(row.date)}</p>
      <p className="mt-0.5 font-digits tabular-nums text-[#FAFAFA]/75">Close: {fmtNum(row.close, 2)}</p>
      {cluster ? (
        <div className="mt-1.5 space-y-1 border-t border-[#262626] pt-1.5">
          <p className="font-medium text-[#FAFAFA]">
            Cluster · {cluster.signals.length} signals ({fmtDay(cluster.startDate)} → {fmtDay(cluster.endDate)})
          </p>
          <p className="font-digits tabular-nums text-[11.5px] text-[#FAFAFA]/75">
            <span className="text-[#A6ECC8]">{cluster.correctCount} correct</span> ·{" "}
            <span className="text-[#F87171]">{cluster.incorrectCount} incorrect</span>
            {cluster.unresolvedCount > 0 ? ` · ${cluster.unresolvedCount} unresolved` : ""}
          </p>
          <p className="font-digits tabular-nums text-[11.5px] text-[#FAFAFA]/65">
            {cluster.executedCount} executed · {cluster.skippedCount} skipped
          </p>
          <p className="text-[11px] text-[#FAFAFA]/45">Click marker to inspect or zoom into this window.</p>
        </div>
      ) : barSignals.length > 1 ? (
        <div className="mt-1.5 space-y-1 border-t border-[#262626] pt-1.5">
          <p className="font-medium text-[#FAFAFA]">{barSignals.length} signals recorded on this bar</p>
          {barSignals.slice(0, 4).map((s) => (
            <p key={s.sample_id} className="font-digits text-[11.5px] tabular-nums text-[#FAFAFA]/75">
              <span style={{ color: markerColor(s.correctness) }}>●</span>{" "}
              Score {fmtNum(s.prob, 3)} · {s.execution_status === "executed" ? "Executed" : "Skipped"}
            </p>
          ))}
          {barSignals.length > 4 ? (
            <p className="text-[11px] text-[#FAFAFA]/45">+{barSignals.length - 4} more in inspector</p>
          ) : null}
        </div>
      ) : sig ? (
        <div className="mt-1.5 space-y-0.5 border-t border-[#262626] pt-1.5">
          <p className="font-medium" style={{ color: markerColor(sig.correctness) }}>
            {sig.correctness === "correct"
              ? "Correct positive (Actual Label 1)"
              : sig.correctness === "incorrect"
                ? "False positive (Actual Label 0)"
                : "Positive signal (Unresolved label)"}
          </p>
          <p className="text-[#FAFAFA]/75">
            {sig.execution_status === "executed"
              ? `Executed${sig.trade?.position_id ? ` · ${sig.trade.position_id}` : ""}`
              : `Skipped · ${SKIP_REASON_LABELS[sig.skip_reason ?? ""] ?? sig.skip_reason ?? "constraint"}`}
          </p>
          <p className="font-digits tabular-nums text-[#FAFAFA]/60">
            Score {fmtNum(sig.prob, 3)} {sig.threshold != null ? `vs thr ${fmtNum(sig.threshold, 2)}` : ""}
          </p>
        </div>
      ) : null}
    </div>
  );
}

function RollingTooltip({
  active,
  payload,
  windowBars,
  baseRateLabel,
}: {
  active?: boolean;
  payload?: { payload?: RollingTimelinePoint }[];
  windowBars: RollingBarWindow;
  baseRateLabel: string;
}) {
  if (!active || !payload?.length) return null;
  const pt = payload[0]?.payload;
  if (!pt) return null;
  return (
    <div className="rounded-lg border border-[#2E2E2E] bg-[#0D0D0D]/95 px-3 py-2 text-[12px] shadow-xl">
      <p className="font-medium text-[#FAFAFA]">
        {fmtDay(pt.date)} <span className="font-normal text-[#FAFAFA]/45">· trailing {windowBars} bars</span>
      </p>
      {!pt.windowComplete ? (
        <p className="mt-1 text-[#FAFAFA]/55">Fewer than {windowBars} prior asset bars available.</p>
      ) : (
        <div className="mt-1.5 space-y-1 font-digits tabular-nums">
          <div className="flex items-baseline justify-between gap-4">
            <span className="font-sans text-[#A6ECC8]">Rolling precision</span>
            <span className="text-[#FAFAFA]">
              {pt.rollingPrecision != null
                ? `${fmtPct(pt.rollingPrecision, 1)} (${pt.correctPositives}/${pt.validPredictedPositives})`
                : "Unavailable (0 signals)"}
            </span>
          </div>
          {pt.lowSample ? (
            <p className="font-sans text-[11px] text-[#FCD34D]">
              Low sample: only {pt.validPredictedPositives} valid positive signal{pt.validPredictedPositives === 1 ? "" : "s"} (&lt; {LOW_SAMPLE_MIN_SIGNALS})
            </p>
          ) : null}
          <div className="flex items-baseline justify-between gap-4">
            <span className="font-sans text-[#FAFAFA]/65">{baseRateLabel}</span>
            <span className="text-[#FAFAFA]/85">
              {pt.localBaseRate != null
                ? `${fmtPct(pt.localBaseRate, 1)} (${pt.actualPositives}/${pt.validLabelled})`
                : "Unavailable"}
            </span>
          </div>
          <div className="flex items-baseline justify-between gap-4 border-t border-[#262626] pt-1 text-[11.5px] text-[#FAFAFA]/60">
            <span className="font-sans">Signals in window</span>
            <span>
              {pt.predictedPositives} pos ({pt.executedSignals} exec · {pt.skippedSignals} skip) / {pt.eligibleEvaluated} eval
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

function ActivityTooltip({
  active,
  payload,
  windowBars,
}: {
  active?: boolean;
  payload?: { payload?: RollingTimelinePoint }[];
  windowBars: RollingBarWindow;
}) {
  if (!active || !payload?.length) return null;
  const pt = payload[0]?.payload;
  if (!pt) return null;
  return (
    <div className="rounded-lg border border-[#2E2E2E] bg-[#0D0D0D]/95 px-3 py-2 text-[12px] shadow-xl">
      <p className="font-medium text-[#FAFAFA]">
        {fmtDay(pt.date)} <span className="font-normal text-[#FAFAFA]/45">· trailing {windowBars} bars</span>
      </p>
      <div className="mt-1 space-y-0.5 font-digits tabular-nums text-[11.5px] text-[#FAFAFA]/75">
        <p>Evaluated observations: {pt.eligibleEvaluated}</p>
        <p>
          Positive signals: {pt.predictedPositives}{" "}
          {pt.positiveRate != null ? `(${fmtPct(pt.positiveRate, 1)} of evaluated)` : ""}
        </p>
        <p className="text-[#A6ECC8]">Executed: {pt.executedSignals}</p>
        <p className="text-[#FAFAFA]/55">Skipped: {pt.skippedSignals}</p>
      </div>
    </div>
  );
}

function SignalInspector({
  runId,
  summary,
  signal,
  index,
  total,
  sameBarSignals,
  activeCluster,
  thresholdSource,
  onSelectSignal,
  onZoomCluster,
  onPrev,
  onNext,
}: {
  runId: string;
  summary: V2Summary;
  signal: SignalObservation | null;
  index: number;
  total: number;
  sameBarSignals: SignalObservation[];
  activeCluster: SignalCluster | null;
  thresholdSource: string | null;
  onSelectSignal: (sampleId: string) => void;
  onZoomCluster: (cluster: SignalCluster) => void;
  onPrev: () => void;
  onNext: () => void;
}) {
  const imageUrl = useAuthedObjectUrl(
    signal && signal.has_image ? backtestApi.imagePath(runId, signal.sample_id) : null,
  );
  const labHref = signal ? labLink(summary, signal.sample_id) : null;

  if (!signal) {
    return (
      <aside className={cx(workspaceSurface, "flex flex-col justify-between p-4")} aria-label="Signal inspector">
        <div>
          <h3 className="text-[13px] font-semibold text-[#FAFAFA]">Signal inspection</h3>
          <p className="mt-2 text-[12.5px] leading-relaxed text-[#FAFAFA]/55">
            Select any signal marker or cluster on the historical price chart to inspect its recorded model score, effective threshold, actual outcome, execution status, and chart image.
          </p>
        </div>
        <p className="mt-4 text-[11.5px] text-[#FAFAFA]/40">
          Filled circle = executed signal · Hollow diamond = skipped signal · Numbered circle = aggregated cluster.
        </p>
      </aside>
    );
  }

  const corrBadge =
    signal.correctness === "correct"
      ? { text: "Correct · Actual Label 1", cls: "border-[#A6ECC8]/35 bg-[#A6ECC8]/10 text-[#A6ECC8]" }
      : signal.correctness === "incorrect"
        ? { text: "False positive · Actual Label 0", cls: "border-[#F87171]/35 bg-[#F87171]/10 text-[#F87171]" }
        : { text: "Outcome unresolved", cls: "border-[#2E2E2E] bg-[#141414] text-[#FAFAFA]/65" };

  return (
    <aside className={cx(workspaceSurface, "flex flex-col gap-3 p-4")} aria-label="Signal inspector">
      {activeCluster ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#2E2E2E] bg-[#111111] px-2.5 py-2 text-[11.5px]">
          <div className="min-w-0">
            <p className="font-medium text-[#FAFAFA]">
              Cluster · {activeCluster.signals.length} signals
            </p>
            <p className="font-digits tabular-nums text-[#FAFAFA]/55">
              {fmtDay(activeCluster.startDate)} → {fmtDay(activeCluster.endDate)} ·{" "}
              <span className="text-[#A6ECC8]">{activeCluster.correctCount} L1</span> /{" "}
              <span className="text-[#F87171]">{activeCluster.incorrectCount} L0</span>
            </p>
          </div>
          <button
            type="button"
            onClick={() => onZoomCluster(activeCluster)}
            className="shrink-0 rounded-md border border-white/20 bg-white/[0.08] px-2 py-1 text-[11px] font-medium text-[#FAFAFA] transition hover:bg-white/[0.16]"
          >
            Zoom to signals
          </button>
        </div>
      ) : null}

      {sameBarSignals.length > 1 ? (
        <div className="rounded-lg border border-[#2E2E2E] bg-[#111111] p-2">
          <p className="mb-1.5 text-[11px] font-medium text-[#FAFAFA]/75">
            {sameBarSignals.length} signals on {fmtDay(signal.date)} — select to inspect:
          </p>
          <div className="flex flex-wrap gap-1">
            {sameBarSignals.map((s, i) => {
              const active = s.sample_id === signal.sample_id;
              return (
                <button
                  key={s.sample_id}
                  type="button"
                  onClick={() => onSelectSignal(s.sample_id)}
                  className={cx(
                    "inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-digits text-[11px] tabular-nums transition",
                    active
                      ? "border-[#FAFAFA]/45 bg-white/[0.12] text-[#FAFAFA]"
                      : "border-[#2E2E2E] bg-[#0D0D0D] text-[#FAFAFA]/65 hover:border-white/20 hover:text-[#FAFAFA]",
                  )}
                >
                  <span
                    className="inline-block h-1.5 w-1.5 rounded-full"
                    style={{ backgroundColor: markerColor(s.correctness) }}
                  />
                  #{i + 1} · {fmtNum(s.prob, 2)}
                  {s.execution_status === "executed" ? " · Exec" : ""}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}

      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="text-[13px] font-semibold text-[#FAFAFA]">
            {signal.symbol} · {fmtDay(signal.decision_ts)}
          </p>
          <p className="truncate font-mono text-[11px] text-[#FAFAFA]/45" title={signal.sample_id}>
            {signal.sample_id}
          </p>
        </div>
        {total > 1 ? (
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={onPrev}
              disabled={index <= 0}
              className="rounded-md border border-[#2E2E2E] p-1 text-[#FAFAFA]/70 hover:text-[#FAFAFA] disabled:opacity-30"
              aria-label="Previous signal"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
            <span className="font-digits text-[11px] tabular-nums text-[#FAFAFA]/55">
              {index + 1}/{total}
            </span>
            <button
              type="button"
              onClick={onNext}
              disabled={index >= total - 1}
              className="rounded-md border border-[#2E2E2E] p-1 text-[#FAFAFA]/70 hover:text-[#FAFAFA] disabled:opacity-30"
              aria-label="Next signal"
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : null}
      </div>

      <div className="flex flex-wrap gap-1.5">
        <span className={cx("rounded-full border px-2 py-0.5 text-[11px] font-medium", corrBadge.cls)}>
          {corrBadge.text}
        </span>
        <span
          className={cx(
            "rounded-full border px-2 py-0.5 text-[11px] font-medium",
            signal.execution_status === "executed"
              ? "border-[#FAFAFA]/25 bg-white/[0.06] text-[#FAFAFA]"
              : "border-[#FCD34D]/30 bg-[#FCD34D]/[0.07] text-[#FCD34D]",
          )}
        >
          {signal.execution_status === "executed" ? "Executed trade" : "Skipped signal"}
        </span>
      </div>

      <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 border-t border-[#262626] pt-2.5 text-[12px]">
        <dt className="text-[#FAFAFA]/50">Model score</dt>
        <dd className="text-right font-digits tabular-nums text-[#FAFAFA]">{fmtNum(signal.prob, 4)}</dd>
        <dt className="text-[#FAFAFA]/50">Recorded threshold</dt>
        <dd className="text-right font-digits tabular-nums text-[#FAFAFA]/85">
          {signal.threshold != null ? fmtNum(signal.threshold, 2) : "—"}
          {thresholdSource ? (
            <span className="ml-1 font-sans text-[10.5px] text-[#FAFAFA]/45">
              ({thresholdSource === "validation_locked" ? "val-locked" : "fixed"})
            </span>
          ) : null}
        </dd>
        <dt className="text-[#FAFAFA]/50">Decision close</dt>
        <dd className="text-right font-digits tabular-nums text-[#FAFAFA]/85">
          {signal.price_at_decision != null ? fmtNum(signal.price_at_decision, 2) : "—"}
        </dd>
        <dt className="text-[#FAFAFA]/50">Actual label</dt>
        <dd className="text-right font-digits tabular-nums text-[#FAFAFA]/85">
          {signal.actual_label === 1 ? "Label 1" : signal.actual_label === 0 ? "Label 0" : "Unresolved"}
        </dd>
      </dl>

      {/* Execution section: strictly separates executed trade lot vs skipped constraint */}
      {signal.execution_status === "executed" && signal.trade ? (
        <div className="rounded-lg border border-[#262626] bg-[#111111] p-2.5">
          <div className="flex items-center justify-between gap-2 text-[11.5px]">
            <span className="font-medium text-[#FAFAFA]/85">Executed trade lot</span>
            {signal.trade.position_id ? (
              <span className="font-mono text-[10.5px] text-[#FAFAFA]/50">{signal.trade.position_id}</span>
            ) : null}
          </div>
          <dl className="mt-1.5 grid grid-cols-2 gap-x-2 gap-y-1 text-[11.5px]">
            <dt className="text-[#FAFAFA]/50">Entry</dt>
            <dd className="text-right font-digits tabular-nums text-[#FAFAFA]/85">
              {fmtDay(signal.trade.entry_ts)} @ {fmtNum(signal.trade.entry_fill, 2)}
            </dd>
            <dt className="text-[#FAFAFA]/50">Exit</dt>
            <dd className="text-right font-digits tabular-nums text-[#FAFAFA]/85">
              {signal.trade.status === "open_at_end"
                ? "Open at end"
                : `${fmtDay(signal.trade.exit_ts)} · ${String(signal.trade.exit_reason ?? "—").toUpperCase()}`}
            </dd>
            <dt className="text-[#FAFAFA]/50">Realised result</dt>
            <dd
              className={cx(
                "text-right font-digits font-medium tabular-nums",
                typeof signal.trade.net_pnl === "number"
                  ? signal.trade.net_pnl > 0
                    ? "text-[#A6ECC8]"
                    : "text-[#F87171]"
                  : "text-[#FAFAFA]/60",
              )}
            >
              {signal.trade.status === "closed"
                ? `${fmtSignedPct(signal.trade.net_return, 2)} (${fmtMoney(signal.trade.net_pnl, 2)})`
                : "Mark-to-market open"}
            </dd>
          </dl>
          <p className="mt-1.5 text-[10.5px] text-[#FAFAFA]/40">
            Prediction correctness (Label 1) and executed net P&amp;L are distinct due to fill slippage, fees, and execution rules.
          </p>
        </div>
      ) : (
        <div className="rounded-lg border border-[#262626] bg-[#111111] p-2.5 text-[12px]">
          <p className="font-medium text-[#FCD34D]">Not executed in portfolio simulation</p>
          <p className="mt-0.5 text-[11.5px] text-[#FAFAFA]/70">
            {SKIP_REASON_LABELS[signal.skip_reason ?? ""] ?? signal.skip_reason ?? "Blocked by portfolio execution constraint."}
          </p>
          {signal.skip_detail ? (
            <p className="mt-0.5 text-[11px] text-[#FAFAFA]/45">{signal.skip_detail}</p>
          ) : null}
        </div>
      )}

      {/* Historical input chart image (lazy loaded when present) */}
      {signal.has_image ? (
        <div className="border-t border-[#262626] pt-2.5">
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <span className="text-[11.5px] font-medium text-[#FAFAFA]/70">Chart input</span>
            {labHref ? (
              <Link
                to={labHref}
                className="inline-flex items-center gap-1 text-[11.5px] text-[#FAFAFA]/60 hover:text-[#FAFAFA]"
              >
                Analysis Lab <ExternalLink className="h-3 w-3" aria-hidden />
              </Link>
            ) : null}
          </div>
          {imageUrl ? (
            <div className="flex justify-center rounded-lg border border-[#262626] bg-[#050505] p-2">
              <img
                src={imageUrl}
                alt={`Model input chart for ${signal.symbol} on ${signal.date ?? ""}`}
                className="max-h-[160px] w-auto rounded object-contain"
              />
            </div>
          ) : (
            <div className="flex h-[120px] items-center justify-center rounded-lg border border-[#262626] bg-[#111111] text-[11.5px] text-[#FAFAFA]/45">
              Loading chart image…
            </div>
          )}
        </div>
      ) : null}
    </aside>
  );
}

export default function SignalsTab() {
  const { runId, summary } = useWorkspace();
  const [symbol, setSymbol] = useState<string>(() => summary.dataset.symbols[0] ?? "");
  const [payload, setPayload] = useState<SignalsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const cacheRef = useRef<Map<string, SignalsPayload>>(new Map());

  const [windowBars, setWindowBars] = useState<RollingBarWindow>(30);
  const [dateFrom, setDateFrom] = useState<string>("");
  const [dateTo, setDateTo] = useState<string>("");
  const [execFilter, setExecFilter] = useState<SignalMarkerFilter["execution"]>("all");
  const [corrFilter, setCorrFilter] = useState<SignalMarkerFilter["correctness"]>("all");
  const [minProbInput, setMinProbInput] = useState<string>("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [logPage, setLogPage] = useState(0);

  // Reset cache when runId changes.
  useEffect(() => {
    cacheRef.current.clear();
    setSymbol(summary.dataset.symbols[0] ?? "");
    setDateFrom("");
    setDateTo("");
    setSelectedId(null);
  }, [runId, summary.dataset.symbols]);

  // Lazy load signals for the selected symbol only.
  useEffect(() => {
    let alive = true;
    const key = `${runId}:${symbol}`;
    const cached = retryNonce === 0 ? cacheRef.current.get(key) : undefined;
    if (cached) {
      setPayload(cached);
      setLoading(false);
      setErr(null);
      return;
    }
    setLoading(true);
    setErr(null);
    backtestApi
      .signals(runId, symbol || undefined)
      .then((res) => {
        if (!alive) return;
        cacheRef.current.set(`${runId}:${res.selected_symbol ?? symbol}`, res);
        setPayload(res);
        if (res.selected_symbol && res.selected_symbol !== symbol) {
          setSymbol(res.selected_symbol);
        }
      })
      .catch((e: unknown) => {
        if (!alive) return;
        setErr(e instanceof Error ? e.message : "Could not load historical prediction timeline.");
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [runId, symbol, retryNonce]);

  const minProb = useMemo(() => {
    const t = minProbInput.trim();
    if (!t) return null;
    const n = Number(t);
    return Number.isFinite(n) && n >= 0 && n <= 1 ? n : null;
  }, [minProbInput]);

  const filtersActive = execFilter !== "all" || corrFilter !== "all" || minProb != null;

  const observations = payload?.observations ?? [];
  const bars = payload?.bars ?? [];

  const fullBounds = useMemo(() => {
    const dates = observations.map((o) => o.date).filter((d): d is string => Boolean(d));
    if (!dates.length) return { min: "", max: "", mid: "" };
    const sorted = [...dates].sort();
    return {
      min: sorted[0],
      max: sorted[sorted.length - 1],
      mid: sorted[Math.floor(sorted.length / 2)],
    };
  }, [observations]);

  const periodSummary = useMemo(
    () => computePeriodSummary(observations, dateFrom || null, dateTo || null),
    [observations, dateFrom, dateTo],
  );

  const visibleSignals = useMemo(
    () =>
      filterPositiveSignals(observations, {
        dateFrom: dateFrom || null,
        dateTo: dateTo || null,
        execution: execFilter,
        correctness: corrFilter,
        minProb,
      }),
    [observations, dateFrom, dateTo, execFilter, corrFilter, minProb],
  );

  // Keep selected signal valid within visibleSignals (auto-select latest visible signal on first load).
  useEffect(() => {
    setLogPage(0);
    if (!visibleSignals.length) {
      setSelectedId(null);
      return;
    }
    if (!selectedId || !visibleSignals.some((s) => s.sample_id === selectedId)) {
      setSelectedId(visibleSignals[visibleSignals.length - 1].sample_id);
    }
  }, [visibleSignals, selectedId]);

  const selectedIndex = useMemo(
    () => (selectedId ? visibleSignals.findIndex((s) => s.sample_id === selectedId) : -1),
    [visibleSignals, selectedId],
  );
  const selectedSignal = selectedIndex >= 0 ? visibleSignals[selectedIndex] : null;

  // Rolling series computed on ALL asset bars, then sliced to the selected date range so trailing
  // windows at the start of a sub-period still use true preceding asset bars!
  const rollingFull = useMemo(
    () => computeRollingSeries(bars, observations, windowBars),
    [bars, observations, windowBars],
  );

  const rollingVisible = useMemo(
    () => rollingFull.filter((pt) => inDateRange(pt.date, dateFrom || null, dateTo || null)),
    [rollingFull, dateFrom, dateTo],
  );

  const rollingChart = useMemo(
    () => subsampleRollingSeries(rollingVisible, MAX_ROLLING_CHART_BARS),
    [rollingVisible],
  );

  const { priceRows, isClustered, clusterCount, clustersByAnchor } = useMemo(() => {
    const sigByDate = new Map<string, SignalObservation[]>();
    for (const s of visibleSignals) {
      if (!s.date) continue;
      const list = sigByDate.get(s.date);
      if (list) list.push(s);
      else sigByDate.set(s.date, [s]);
    }
    const filteredBars = bars.filter((b) => inDateRange(b.date, dateFrom || null, dateTo || null));
    const shouldCluster = visibleSignals.length > MAX_INDIVIDUAL_MARKERS && filteredBars.length > 0;

    if (!shouldCluster) {
      const rows: ChartBarRow[] = filteredBars.map((b) => {
        const list = sigByDate.get(b.date) ?? [];
        const primary = list[0] ?? null;
        return {
          date: b.date,
          close: b.close,
          signalPrice: primary ? b.close : null,
          signals: list,
          signal: primary,
          cluster: null,
          signalCount: list.length,
        };
      });
      return {
        priceRows: rows,
        isClustered: false,
        clusterCount: 0,
        clustersByAnchor: new Map<string, SignalCluster>(),
      };
    }

    // Visual aggregation: bucket bars into <= TARGET_CLUSTER_BUCKETS contiguous windows while keeping every signal intact.
    const bucketSize = Math.max(1, Math.ceil(filteredBars.length / TARGET_CLUSTER_BUCKETS));
    const anchorMap = new Map<string, SignalCluster>();
    for (let start = 0; start < filteredBars.length; start += bucketSize) {
      const slice = filteredBars.slice(start, start + bucketSize);
      const bucketSignals: SignalObservation[] = [];
      for (const bar of slice) {
        const list = sigByDate.get(bar.date);
        if (list?.length) bucketSignals.push(...list);
      }
      if (!bucketSignals.length) continue;
      const midBar = slice[Math.floor(slice.length / 2)];
      let correctCount = 0;
      let incorrectCount = 0;
      let unresolvedCount = 0;
      let executedCount = 0;
      let skippedCount = 0;
      for (const s of bucketSignals) {
        if (s.correctness === "correct") correctCount += 1;
        else if (s.correctness === "incorrect") incorrectCount += 1;
        else unresolvedCount += 1;
        if (s.execution_status === "executed") executedCount += 1;
        else skippedCount += 1;
      }
      const cluster: SignalCluster = {
        id: `${slice[0].date}_${slice[slice.length - 1].date}`,
        anchorDate: midBar.date,
        startDate: slice[0].date,
        endDate: slice[slice.length - 1].date,
        signals: bucketSignals,
        correctCount,
        incorrectCount,
        unresolvedCount,
        executedCount,
        skippedCount,
      };
      anchorMap.set(midBar.date, cluster);
    }

    const rows: ChartBarRow[] = filteredBars.map((b) => {
      const list = sigByDate.get(b.date) ?? [];
      const cluster = anchorMap.get(b.date) ?? null;
      return {
        date: b.date,
        close: b.close,
        signalPrice: cluster ? b.close : null,
        signals: list,
        signal: null,
        cluster,
        signalCount: list.length,
      };
    });

    return {
      priceRows: rows,
      isClustered: true,
      clusterCount: anchorMap.size,
      clustersByAnchor: anchorMap,
    };
  }, [bars, visibleSignals, dateFrom, dateTo]);

  const sameBarSignals = useMemo(() => {
    if (!selectedSignal?.date) return [];
    return visibleSignals.filter((s) => s.date === selectedSignal.date);
  }, [visibleSignals, selectedSignal]);

  const activeCluster = useMemo(() => {
    if (!isClustered || !selectedId) return null;
    for (const c of clustersByAnchor.values()) {
      if (c.signals.some((s) => s.sample_id === selectedId)) return c;
    }
    return null;
  }, [isClustered, clustersByAnchor, selectedId]);

  const priceScale = useMemo(() => {
    const vals = priceRows.map((r) => r.close);
    return vals.length ? niceScale(paddedDomain(vals, { pad: 0.06 }), 5) : undefined;
  }, [priceRows]);

  const confidence = useMemo(
    () => computeConfidenceAnalysis(observations, dateFrom || null, dateTo || null),
    [observations, dateFrom, dateTo],
  );

  if (loading && !payload) {
    return <ChartLoading height={360} label="Loading historical prediction timeline…" />;
  }

  if (err) {
    return (
      <section className={cx(workspaceSurface, "space-y-3 p-5")} role="alert">
        <h3 className="text-[14px] font-semibold text-[#FAFAFA]">Signals timeline temporarily unavailable</h3>
        <p className="text-[13px] text-[#FAFAFA]/65">{err}</p>
        <button type="button" className={btnSm} onClick={() => setRetryNonce((n) => n + 1)}>
          <RefreshCw className="h-3.5 w-3.5" /> Retry loading signals
        </button>
      </section>
    );
  }

  if (!payload || !payload.available) {
    return (
      <section className={cx(workspaceSurface, "space-y-2 p-5")}>
        <h3 className="text-[14px] font-semibold text-[#FAFAFA]">Historical prediction timeline unavailable</h3>
        <p className="text-[13px] leading-relaxed text-[#FAFAFA]/65">
          {payload?.unavailable_reason ||
            "This backtest did not persist per-sample prediction records (predictions.csv). Positive signals are not reconstructed from executed trades."}
        </p>
      </section>
    );
  }

  const baseRateLabel = payload.coverage?.base_rate_scope_label ?? "Local evaluated Label 1 base rate";
  const metrics: WorkspaceMetric[] = [
    {
      id: "evaluated",
      label: "Evaluated observations",
      value: fmtInt(periodSummary.evaluatedObservations),
      note: periodSummary.purgedCount > 0 ? `${periodSummary.purgedCount} purged excluded` : `${payload.selected_symbol ?? ""}`,
    },
    {
      id: "positives",
      label: "Positive signals",
      value: fmtInt(periodSummary.positiveSignals),
      note: periodSummary.positiveRate != null ? `${fmtPct(periodSummary.positiveRate, 1)} of evaluated` : "No evaluated bars",
    },
    {
      id: "precision",
      label: "Precision (retrospective)",
      value: periodSummary.precision != null ? fmtPct(periodSummary.precision, 1) : "—",
      note:
        periodSummary.precision != null
          ? `${periodSummary.correctPositives}/${periodSummary.correctPositives + periodSummary.falsePositives}${periodSummary.lowSample ? " · low sample" : ""}`
          : "No validly labelled signals",
      emphasis: periodSummary.precision != null && !periodSummary.lowSample,
      unavailable: periodSummary.precision == null ? "missing" : undefined,
    },
    {
      id: "baserate",
      label: payload.coverage?.is_partial_subset ? "Sample Label 1 rate" : "Local Label 1 base rate",
      value: periodSummary.localBaseRate != null ? fmtPct(periodSummary.localBaseRate, 1) : "—",
      note:
        periodSummary.localBaseRate != null
          ? `${periodSummary.actualPositives}/${periodSummary.validLabelled} validly labelled`
          : "No valid labels",
      unavailable: periodSummary.localBaseRate == null ? "missing" : undefined,
    },
    {
      id: "exec-split",
      label: "Executed / Skipped",
      value: `${periodSummary.executedSignals} / ${periodSummary.skippedSignals}`,
      note:
        payload.position_policy === "multiple_positions_per_symbol"
          ? "Multi-position policy"
          : "Single position / symbol",
    },
  ];

  const logStart = logPage * LOG_PAGE_SIZE;
  const logSlice = visibleSignals.slice(logStart, logStart + LOG_PAGE_SIZE);
  const logPages = Math.max(1, Math.ceil(visibleSignals.length / LOG_PAGE_SIZE));

  return (
    <div className="space-y-4">
      {/* 1. Compact selected-period metrics */}
      <MetricStrip label="Selected-period signal metrics" metrics={metrics} />

      {/* 2. Symbol, date range, rolling window, and marker filters */}
      <section className={cx(workspaceSurface, "p-3.5")} aria-label="Signals controls">
        <div className="flex flex-wrap items-end gap-3">
          {payload.symbols.length > 1 ? (
            <label className="flex flex-col gap-1">
              <span className="text-[11px] text-[#FAFAFA]/50">Asset</span>
              <select
                value={symbol}
                onChange={(e) => setSymbol(e.target.value)}
                className="h-8 rounded-lg border border-[#2E2E2E] bg-[#141414] px-2.5 text-[12.5px] text-[#FAFAFA]"
              >
                {payload.symbols.map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
            </label>
          ) : null}

          <label className="flex flex-col gap-1">
            <span className="text-[11px] text-[#FAFAFA]/50">From</span>
            <input
              type="date"
              value={dateFrom}
              min={fullBounds.min || undefined}
              max={dateTo || fullBounds.max || undefined}
              onChange={(e) => setDateFrom(e.target.value)}
              className="h-8 rounded-lg border border-[#2E2E2E] bg-[#141414] px-2 text-[12px] text-[#FAFAFA]"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[11px] text-[#FAFAFA]/50">To</span>
            <input
              type="date"
              value={dateTo}
              min={dateFrom || fullBounds.min || undefined}
              max={fullBounds.max || undefined}
              onChange={(e) => setDateTo(e.target.value)}
              className="h-8 rounded-lg border border-[#2E2E2E] bg-[#141414] px-2 text-[12px] text-[#FAFAFA]"
            />
          </label>

          <div className="flex items-center gap-1">
            <Chip active={!dateFrom && !dateTo} onClick={() => { setDateFrom(""); setDateTo(""); }}>
              Full test
            </Chip>
            {fullBounds.mid ? (
              <>
                <Chip active={dateFrom === fullBounds.min && dateTo === fullBounds.mid} onClick={() => { setDateFrom(fullBounds.min); setDateTo(fullBounds.mid); }}>
                  1st half
                </Chip>
                <Chip active={dateFrom === fullBounds.mid && dateTo === fullBounds.max} onClick={() => { setDateFrom(fullBounds.mid); setDateTo(fullBounds.max); }}>
                  2nd half
                </Chip>
              </>
            ) : null}
          </div>

          <div className="ml-auto flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1" role="group" aria-label="Rolling bar window">
              <span className="mr-1 text-[11px] text-[#FAFAFA]/45">Window</span>
              {ROLLING_BAR_WINDOWS.map((w) => (
                <Chip key={w} active={windowBars === w} onClick={() => setWindowBars(w)}>
                  {w}b
                </Chip>
              ))}
            </div>
            <button
              type="button"
              className={btnSm}
              onClick={() => void backtestApi.downloadArtifact(runId, "predictions")}
            >
              <Download className="h-3.5 w-3.5" /> Predictions CSV
            </button>
          </div>
        </div>

        {/* Visual marker visibility controls */}
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-[#262626] pt-2.5 text-[12px]">
          <div className="flex items-center gap-1">
            <span className="text-[11px] text-[#FAFAFA]/45">Execution:</span>
            {(["all", "executed", "skipped"] as const).map((v) => (
              <Chip key={v} active={execFilter === v} onClick={() => setExecFilter(v)}>
                {v === "all" ? "All" : v === "executed" ? "Executed" : "Skipped"}
              </Chip>
            ))}
          </div>
          <div className="flex items-center gap-1">
            <span className="text-[11px] text-[#FAFAFA]/45">Outcome:</span>
            {(["all", "correct", "incorrect", "unresolved"] as const).map((v) => (
              <Chip key={v} active={corrFilter === v} onClick={() => setCorrFilter(v)}>
                {v === "all" ? "All" : v === "correct" ? "Correct (L1)" : v === "incorrect" ? "Incorrect (L0)" : "Unresolved"}
              </Chip>
            ))}
          </div>
          <label className="flex items-center gap-1.5">
            <span className="text-[11px] text-[#FAFAFA]/45">Visual score ≥</span>
            <input
              type="number"
              min={0}
              max={1}
              step={0.01}
              placeholder={payload.threshold.value != null ? fmtNum(payload.threshold.value, 2) : "0.50"}
              value={minProbInput}
              onChange={(e) => setMinProbInput(e.target.value)}
              className="h-7 w-16 rounded-md border border-[#2E2E2E] bg-[#141414] px-2 font-digits text-[12px] text-[#FAFAFA]"
            />
          </label>
          <span className="ml-auto font-digits text-[11.5px] tabular-nums text-[#FAFAFA]/55">
            Showing {visibleSignals.length.toLocaleString()} of {periodSummary.positiveSignals.toLocaleString()} positive signals
          </span>
        </div>

        {filtersActive ? (
          <p className="mt-2 text-[11.5px] text-[#FCD34D]/85">
            Visual marker filter active — official recorded threshold ({payload.threshold.value != null ? fmtNum(payload.threshold.value, 2) : "—"}) and backtest metrics remain unchanged.
          </p>
        ) : null}
      </section>

      {/* 3. Main Historical Price Chart + Signal Inspector */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
        <Panel>
          {isClustered ? (
            <div
              className="mb-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/[0.08] bg-[#141414] px-3 py-1.5 text-[11.5px] text-[#FAFAFA]/70"
              data-testid="signals-aggregation-notice"
            >
              <span>
                Visual aggregation: <strong className="font-medium text-[#FAFAFA]">{visibleSignals.length.toLocaleString()}</strong> signals grouped into{" "}
                <strong className="font-medium text-[#FAFAFA]">{clusterCount}</strong> time buckets for smooth rendering. Click any numbered cluster to inspect or zoom to individual markers; all predictions remain in the log below.
              </span>
              {activeCluster ? (
                <button
                  type="button"
                  onClick={() => {
                    setDateFrom(activeCluster.startDate);
                    setDateTo(activeCluster.endDate);
                  }}
                  className="shrink-0 rounded-md border border-white/15 bg-white/[0.07] px-2 py-0.5 text-[11px] font-medium text-[#FAFAFA] transition hover:bg-white/[0.15]"
                >
                  Zoom selected bucket
                </button>
              ) : null}
            </div>
          ) : null}
          <ChartFrame
            title={`${payload.selected_symbol ?? "Asset"} price & positive predictions`}
            note={`Markers sit at recorded decision timestamps (thr ${payload.threshold.value != null ? fmtNum(payload.threshold.value, 2) : "—"}${payload.threshold.source === "validation_locked" ? ", validation-locked" : ""}). Retrospective labels use future outcomes.`}
            height={340}
            aside={
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[#FAFAFA]/65">
                <span className="inline-flex items-center gap-1">
                  <span className="inline-block h-2 w-2 rounded-full bg-[#A6ECC8]" /> Correct (L1)
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="inline-block h-2 w-2 rounded-full bg-[#F87171]" /> Incorrect (L0)
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="inline-block h-2 w-2 rounded-full bg-[#FAFAFA]" /> Executed
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="inline-block h-2 w-2 rotate-45 border border-[#FAFAFA]" /> Skipped
                </span>
              </div>
            }
          >
            {payload.price_source === "unavailable" || !priceRows.length ? (
              <div className="flex h-full flex-col items-center justify-center px-6 text-center text-[13px] text-[#FAFAFA]/60">
                <p className="font-medium text-[#FAFAFA]/85">Stored asset price history unavailable</p>
                <p className="mt-1 max-w-md text-[12px] text-[#FAFAFA]/55">
                  {payload.price_unavailable_reason ||
                    "Stored OHLCV bars were not found for this symbol. Contemporary external prices are not fetched to reconstruct historical backtests."}
                </p>
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart
                  data={priceRows}
                  syncId={SYNC_ID}
                  margin={{ top: 10, right: 12, bottom: 4, left: 4 }}
                  onClick={(state) => {
                    const activeLabel = state?.activeLabel;
                    if (typeof activeLabel !== "string") return;
                    const row = priceRows.find((r) => r.date === activeLabel);
                    if (row?.cluster?.signals[0]) {
                      setSelectedId(row.cluster.signals[0].sample_id);
                    } else if (row?.signals[0]) {
                      setSelectedId(row.signals[0].sample_id);
                    }
                  }}
                >
                  <CartesianGrid {...gridProps} />
                  <XAxis dataKey="date" {...axisProps} tickFormatter={monthTick} minTickGap={48} />
                  <YAxis
                    {...axisProps}
                    width={54}
                    domain={priceScale?.domain}
                    ticks={priceScale?.ticks}
                    tickFormatter={(v) => fmtNum(Number(v), 0)}
                  />
                  <Tooltip content={<PriceTooltip />} />
                  <Line
                    type="linear"
                    dataKey="close"
                    name="Close"
                    stroke="rgba(250,250,250,0.78)"
                    strokeWidth={VIZ.stroke.secondary}
                    dot={false}
                    activeDot={{ r: 3.5, fill: "#FAFAFA", stroke: "#050505" }}
                    isAnimationActive={false}
                  />
                  <Line
                    type="linear"
                    dataKey="signalPrice"
                    name="Positive signal"
                    stroke="none"
                    connectNulls={false}
                    isAnimationActive={false}
                    activeDot={false}
                    dot={(dotProps: Record<string, unknown>) => (
                      <SignalMarkerDot
                        key={String((dotProps.payload as ChartBarRow | undefined)?.date ?? dotProps.index)}
                        cx={dotProps.cx as number | undefined}
                        cy={dotProps.cy as number | undefined}
                        payload={dotProps.payload as ChartBarRow | undefined}
                        selectedId={selectedId}
                        onSelect={(s) => setSelectedId(s.sample_id)}
                        onSelectCluster={(cluster) => {
                          if (cluster.signals[0]) setSelectedId(cluster.signals[0].sample_id);
                        }}
                      />
                    )}
                  />
                </ComposedChart>
              </ResponsiveContainer>
            )}
          </ChartFrame>
        </Panel>

        <SignalInspector
          runId={runId}
          summary={summary}
          signal={selectedSignal}
          index={selectedIndex}
          total={visibleSignals.length}
          sameBarSignals={sameBarSignals}
          activeCluster={activeCluster}
          thresholdSource={payload.threshold.source}
          onSelectSignal={(sampleId) => setSelectedId(sampleId)}
          onZoomCluster={(cluster) => {
            setDateFrom(cluster.startDate);
            setDateTo(cluster.endDate);
          }}
          onPrev={() => selectedIndex > 0 && setSelectedId(visibleSignals[selectedIndex - 1].sample_id)}
          onNext={() => selectedIndex >= 0 && selectedIndex < visibleSignals.length - 1 && setSelectedId(visibleSignals[selectedIndex + 1].sample_id)}
        />
      </div>

      {/* 4. Synchronized Rolling Precision vs Local Label 1 Base Rate */}
      {rollingChart.points.length > 0 ? (
        <Panel>
          <ChartFrame
            title={`Trailing ${windowBars}-bar precision vs. ${baseRateLabel.toLowerCase()}`}
            note={`Retrospective descriptive comparison across ${payload.selected_symbol ?? "asset"}'s actual bars${rollingChart.stride > 1 ? ` (plotted every ${rollingChart.stride} bars for display scalability)` : ""}. Gaps indicate 0 valid positive signals; dashed amber indicates < ${LOW_SAMPLE_MIN_SIGNALS} signals (low sample).`}
            height={210}
            aside={
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[#FAFAFA]/65">
                <span className="inline-flex items-center gap-1.5">
                  <span className="inline-block h-0.5 w-3 bg-[#A6ECC8]" /> Precision (≥ {LOW_SAMPLE_MIN_SIGNALS})
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="inline-block h-0.5 w-3 border-t border-dashed border-[#FCD34D]" /> Low sample (&lt; {LOW_SAMPLE_MIN_SIGNALS})
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="inline-block h-0.5 w-3 border-t border-dashed border-[#FAFAFA]/60" /> Local L1 base rate
                </span>
              </div>
            }
          >
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={rollingChart.points} syncId={SYNC_ID} margin={{ top: 8, right: 12, bottom: 4, left: 4 }}>
                <CartesianGrid {...gridProps} />
                <XAxis dataKey="date" {...axisProps} tickFormatter={monthTick} minTickGap={48} />
                <YAxis {...axisProps} width={54} domain={[0, 1]} ticks={[0, 0.25, 0.5, 0.75, 1]} tickFormatter={pctTick} />
                <ReferenceLine y={0.5} stroke="rgba(255,255,255,0.12)" strokeDasharray="2 4" />
                <Tooltip content={<RollingTooltip windowBars={windowBars} baseRateLabel={baseRateLabel} />} />
                <Line
                  type="linear"
                  dataKey="localBaseRate"
                  name={baseRateLabel}
                  stroke={BASE_LINE}
                  strokeDasharray="4 3"
                  strokeWidth={1.4}
                  dot={false}
                  connectNulls={false}
                  isAnimationActive={false}
                />
                <Line
                  type="linear"
                  dataKey="rollingPrecisionSufficient"
                  name={`Rolling precision (≥ ${LOW_SAMPLE_MIN_SIGNALS})`}
                  stroke={MINT}
                  strokeWidth={2}
                  dot={false}
                  connectNulls={false}
                  isAnimationActive={false}
                />
                <Line
                  type="linear"
                  dataKey="rollingPrecisionLowSample"
                  name={`Rolling precision (< ${LOW_SAMPLE_MIN_SIGNALS})`}
                  stroke={LOW_SAMPLE_STROKE}
                  strokeDasharray="2 3"
                  strokeWidth={1.6}
                  dot={false}
                  connectNulls={false}
                  isAnimationActive={false}
                />
              </LineChart>
            </ResponsiveContainer>
          </ChartFrame>
        </Panel>
      ) : null}

      {/* 5. Compact Synchronized Signal Activity */}
      {rollingChart.points.length > 0 ? (
        <Panel>
          <ChartFrame
            title={`Trailing ${windowBars}-bar signal activity`}
            note={`Executed vs. skipped positive signals in each trailing asset-bar window${rollingChart.stride > 1 ? ` (sampled every ${rollingChart.stride} bars; exact counts unchanged in log)` : ""}.`}
            height={130}
            aside={
              <div className="flex items-center gap-3 text-[11px] text-[#FAFAFA]/65">
                <span className="inline-flex items-center gap-1">
                  <span className="inline-block h-2 w-2 rounded-sm bg-[#A6ECC8]/75" /> Executed
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="inline-block h-2 w-2 rounded-sm bg-[#FAFAFA]/30" /> Skipped
                </span>
              </div>
            }
          >
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={rollingChart.points} syncId={SYNC_ID} margin={{ top: 6, right: 12, bottom: 4, left: 4 }}>
                <CartesianGrid {...gridProps} />
                <XAxis dataKey="date" {...axisProps} tickFormatter={monthTick} minTickGap={48} />
                <YAxis {...axisProps} width={54} allowDecimals={false} />
                <Tooltip content={<ActivityTooltip windowBars={windowBars} />} />
                <Bar dataKey="executedSignals" stackId="sig" name="Executed" fill="rgba(166,236,200,0.72)" isAnimationActive={false} />
                <Bar dataKey="skippedSignals" stackId="sig" name="Skipped" fill="rgba(250,250,250,0.28)" isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          </ChartFrame>
        </Panel>
      ) : null}

      {/* 6. Expandable Secondary Research Details (collapsed by default) */}
      <div className="space-y-2.5">
        <CollapsibleSection
          title="Confidence & empirical score-bin behavior"
          meta={`${confidence.bins.length} populated bins`}
        >
          <p className="mb-3 text-[12px] text-[#FAFAFA]/55">
            Empirical observed Label 1 frequency per score bin in the selected period. Model scores are raw outputs and are not guaranteed to be calibrated probabilities.
          </p>
          <div className="mb-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div className="rounded-lg border border-[#262626] bg-[#111111] px-3 py-2 text-[12px]">
              <p className="text-[#A6ECC8]">Correct positives (n = {confidence.correctPositive.n})</p>
              <p className="mt-0.5 font-digits tabular-nums text-[#FAFAFA]/80">
                Median {fmtNum(confidence.correctPositive.median, 3)} · Range {fmtNum(confidence.correctPositive.min, 3)}–{fmtNum(confidence.correctPositive.max, 3)}
              </p>
            </div>
            <div className="rounded-lg border border-[#262626] bg-[#111111] px-3 py-2 text-[12px]">
              <p className="text-[#F87171]">False positives (n = {confidence.incorrectPositive.n})</p>
              <p className="mt-0.5 font-digits tabular-nums text-[#FAFAFA]/80">
                Median {fmtNum(confidence.incorrectPositive.median, 3)} · Range {fmtNum(confidence.incorrectPositive.min, 3)}–{fmtNum(confidence.incorrectPositive.max, 3)}
              </p>
            </div>
          </div>
          {confidence.bins.length > 0 ? (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[520px] text-left text-[12px]">
                <thead className="border-b border-[#262626] text-[#FAFAFA]/45">
                  <tr>
                    <th className="py-1.5 pr-3 font-medium">Score bin</th>
                    <th className="py-1.5 px-3 text-right font-medium">Evaluated</th>
                    <th className="py-1.5 px-3 text-right font-medium">Observed L1 freq.</th>
                    <th className="py-1.5 px-3 text-right font-medium">Positive signals</th>
                    <th className="py-1.5 pl-3 text-right font-medium">Executed</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1E1E1E] font-digits tabular-nums">
                  {confidence.bins.map((b) => (
                    <tr key={b.label}>
                      <td className="py-1.5 pr-3 text-[#FAFAFA]/85">{b.label}</td>
                      <td className="py-1.5 px-3 text-right text-[#FAFAFA]/70">{b.evaluated.toLocaleString()}</td>
                      <td className="py-1.5 px-3 text-right text-[#A6ECC8]">
                        {b.observedRate != null ? `${fmtPct(b.observedRate, 1)} (${b.observedLabel1}/${b.validLabelled})` : "—"}
                      </td>
                      <td className="py-1.5 px-3 text-right text-[#FAFAFA]/75">{b.positiveSignals.toLocaleString()}</td>
                      <td className="py-1.5 pl-3 text-right text-[#FAFAFA]/75">{b.executedSignals.toLocaleString()}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-[12px] text-[#FAFAFA]/50">No recorded score bins available for this selection.</p>
          )}
        </CollapsibleSection>

        <CollapsibleSection
          title="Selected-period execution & coverage breakdown"
          meta={`${periodSummary.triggeredTrades.total} triggered trades · ${periodSummary.skippedSignals} skipped`}
        >
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div>
              <p className="text-[12px] font-medium text-[#FAFAFA]/85">Trades triggered in selected decision range</p>
              <p className="mt-0.5 text-[11.5px] text-[#FAFAFA]/45">
                Summarises realised results of executed trades whose decision timestamp falls inside the selected interval (distinct from interval mark-to-market equity changes; does not rerun portfolio simulation).
              </p>
              <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-[12px]">
                <dt className="text-[#FAFAFA]/55">Closed / open lots</dt>
                <dd className="text-right font-digits tabular-nums text-[#FAFAFA]">
                  {periodSummary.triggeredTrades.closed} / {periodSummary.triggeredTrades.openAtEnd}
                </dd>
                <dt className="text-[#FAFAFA]/55">Closed net win rate</dt>
                <dd className="text-right font-digits tabular-nums text-[#FAFAFA]">
                  {periodSummary.triggeredTrades.winRate != null
                    ? `${fmtPct(periodSummary.triggeredTrades.winRate, 1)} (${periodSummary.triggeredTrades.netWinners}/${periodSummary.triggeredTrades.closed})`
                    : "—"}
                </dd>
                <dt className="text-[#FAFAFA]/55">Sum of closed net P&amp;L</dt>
                <dd className="text-right font-digits tabular-nums text-[#FAFAFA]">
                  {periodSummary.triggeredTrades.totalNetPnl != null
                    ? fmtMoney(periodSummary.triggeredTrades.totalNetPnl, 2)
                    : "—"}
                </dd>
                <dt className="text-[#FAFAFA]/55">Mean closed net return</dt>
                <dd className="text-right font-digits tabular-nums text-[#FAFAFA]">
                  {periodSummary.triggeredTrades.meanNetReturn != null
                    ? fmtSignedPct(periodSummary.triggeredTrades.meanNetReturn, 2)
                    : "—"}
                </dd>
              </dl>
            </div>
            <div>
              <p className="text-[12px] font-medium text-[#FAFAFA]/85">Skipped signals &amp; exclusions</p>
              {periodSummary.skipReasons.length > 0 ? (
                <ul className="mt-2 space-y-1 text-[12px]">
                  {periodSummary.skipReasons.map((r) => (
                    <li key={r.reason} className="flex justify-between gap-2">
                      <span className="text-[#FAFAFA]/65">{SKIP_REASON_LABELS[r.reason] ?? r.reason}</span>
                      <span className="font-digits tabular-nums text-[#FAFAFA]">{r.count.toLocaleString()}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-2 text-[12px] text-[#FAFAFA]/50">No positive signals were skipped in this interval.</p>
              )}
              <div className="mt-3 border-t border-[#262626] pt-2 text-[11.5px] text-[#FAFAFA]/50">
                Purged by leakage audit: <span className="font-digits text-[#FAFAFA]/80">{periodSummary.purgedCount}</span> · Unresolved labels:{" "}
                <span className="font-digits text-[#FAFAFA]/80">{periodSummary.unresolvedPositives}</span>
                {payload.coverage?.coverage_ratio != null
                  ? ` · Evaluated dates cover ${(payload.coverage.coverage_ratio * 100).toFixed(0)}% of test-span bars.`
                  : ""}
              </div>
            </div>
          </div>
        </CollapsibleSection>

        {payload.multi_asset_summary.length > 1 ? (
          <CollapsibleSection
            title="Multi-asset signal summary"
            meta={`${payload.multi_asset_summary.length} symbols`}
          >
            <p className="mb-2 text-[11.5px] text-[#FAFAFA]/50">
              Each asset keeps its own price axis above. Click any symbol row below to inspect its historical timeline.
            </p>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[620px] text-left text-[12px]">
                <thead className="border-b border-[#262626] text-[#FAFAFA]/45">
                  <tr>
                    <th className="py-1.5 pr-3 font-medium">Symbol</th>
                    <th className="py-1.5 px-3 text-right font-medium">Eligible</th>
                    <th className="py-1.5 px-3 text-right font-medium">Positive</th>
                    <th className="py-1.5 px-3 text-right font-medium">Precision</th>
                    <th className="py-1.5 px-3 text-right font-medium">Base rate</th>
                    <th className="py-1.5 pl-3 text-right font-medium">Exec / Skip</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1E1E1E] font-digits tabular-nums">
                  {payload.multi_asset_summary.map((row) => (
                    <tr
                      key={row.symbol}
                      onClick={() => setSymbol(row.symbol)}
                      className={cx(
                        "cursor-pointer transition hover:bg-white/[0.03]",
                        row.symbol === payload.selected_symbol && "bg-white/[0.05]",
                      )}
                    >
                      <td className="py-1.5 pr-3 font-sans font-medium text-[#FAFAFA]">{row.symbol}</td>
                      <td className="py-1.5 px-3 text-right text-[#FAFAFA]/75">{row.eligible_observations.toLocaleString()}</td>
                      <td className="py-1.5 px-3 text-right text-[#FAFAFA]/85">{row.positive_signals.toLocaleString()}</td>
                      <td className="py-1.5 px-3 text-right text-[#A6ECC8]">
                        {row.precision != null ? fmtPct(row.precision, 1) : "—"}
                      </td>
                      <td className="py-1.5 px-3 text-right text-[#FAFAFA]/70">
                        {row.base_rate != null ? fmtPct(row.base_rate, 1) : "—"}
                      </td>
                      <td className="py-1.5 pl-3 text-right text-[#FAFAFA]/75">
                        {row.executed_signals} / {row.skipped_signals}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CollapsibleSection>
        ) : null}

        <CollapsibleSection
          title="Positive signal log"
          meta={`${visibleSignals.length.toLocaleString()} matching signals`}
        >
          {visibleSignals.length === 0 ? (
            <p className="text-[12px] text-[#FAFAFA]/50">No positive signals match the current filters.</p>
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[680px] text-left text-[12px]">
                  <thead className="border-b border-[#262626] text-[#FAFAFA]/45">
                    <tr>
                      <th className="py-1.5 pr-3 font-medium">Decision date</th>
                      <th className="py-1.5 px-3 text-right font-medium">Score</th>
                      <th className="py-1.5 px-3 font-medium">Outcome</th>
                      <th className="py-1.5 px-3 font-medium">Execution</th>
                      <th className="py-1.5 px-3 font-medium">Lot / Skip reason</th>
                      <th className="py-1.5 pl-3 text-right font-medium">Net return</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1E1E1E] font-digits tabular-nums">
                    {logSlice.map((s) => (
                      <tr
                        key={s.sample_id}
                        onClick={() => setSelectedId(s.sample_id)}
                        className={cx(
                          "cursor-pointer transition hover:bg-white/[0.03]",
                          selectedId === s.sample_id && "bg-white/[0.05]",
                        )}
                      >
                        <td className="py-1.5 pr-3 text-[#FAFAFA]/85">{fmtDay(s.decision_ts)}</td>
                        <td className="py-1.5 px-3 text-right text-[#FAFAFA]/80">{fmtNum(s.prob, 3)}</td>
                        <td className="py-1.5 px-3 font-sans" style={{ color: markerColor(s.correctness) }}>
                          {s.correctness === "correct" ? "Label 1" : s.correctness === "incorrect" ? "Label 0" : "Unresolved"}
                        </td>
                        <td className="py-1.5 px-3 font-sans text-[#FAFAFA]/75">
                          {s.execution_status === "executed" ? "Executed" : "Skipped"}
                        </td>
                        <td className="py-1.5 px-3 font-sans text-[#FAFAFA]/55">
                          {s.execution_status === "executed"
                            ? s.trade?.position_id || s.trade?.exit_reason?.toUpperCase() || "Executed"
                            : SKIP_REASON_LABELS[s.skip_reason ?? ""] ?? s.skip_reason ?? "—"}
                        </td>
                        <td className="py-1.5 pl-3 text-right text-[#FAFAFA]/80">
                          {s.trade?.status === "closed" ? fmtSignedPct(s.trade.net_return, 2) : "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {logPages > 1 ? (
                <div className="mt-2.5 flex items-center justify-between text-[12px] text-[#FAFAFA]/55">
                  <span>
                    Page {logPage + 1} of {logPages}
                  </span>
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      disabled={logPage <= 0}
                      onClick={() => setLogPage((p) => Math.max(0, p - 1))}
                      className={btnSm}
                    >
                      Prev
                    </button>
                    <button
                      type="button"
                      disabled={logPage >= logPages - 1}
                      onClick={() => setLogPage((p) => Math.min(logPages - 1, p + 1))}
                      className={btnSm}
                    >
                      Next
                    </button>
                  </div>
                </div>
              ) : null}
            </>
          )}
        </CollapsibleSection>
      </div>
    </div>
  );
}
