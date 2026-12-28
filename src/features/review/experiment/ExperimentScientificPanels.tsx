/**
 * E2 scientific panels for experiment folders — Overview / Models / Performance.
 * Analytics are computed from the existing overview payload; equity series load lazily.
 */
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { reviewApi, type ReviewEquityPoint, type ReviewModel } from "@/lib/api";
import {
  analysisRouteForModel,
  backtestRouteForModel,
  improveRouteForModel,
} from "@/features/review/lib/nodeActions";
import {
  comparabilityLabel,
  formatFraction,
  formatMetricValue,
  formatPct,
  selectedBacktest,
  type ExperimentAnalytics,
  type MetricRef,
  type ModelMatrixRow,
  type ScopeMode,
} from "@/features/research/laboratory";
import { MetricStrip, type WorkspaceMetric, workspaceSurface } from "@/features/workspace";
import { ModelClassLabelChips, ModelClassLabelEditor } from "../components/ModelClassLabels";
import { useReview } from "../ReviewContext";
import { btn, btnSm, Chip, cx, Panel } from "../components/primitives";

const CHART_COLORS = ["#FAFAFA", "#A6ECC8", "#C4B5FD", "#FCD34D", "#93C5FD", "#F9A8D4"];

function isFinished(status: string | null | undefined): boolean {
  const s = (status || "").toLowerCase();
  return s === "succeeded" || s === "completed" || s === "done";
}

function withExperiment(path: string, experimentId: string): string {
  const join = path.includes("?") ? "&" : "?";
  return `${path}${join}experiment=${encodeURIComponent(experimentId)}`;
}

export function CoverageStrip({ analytics }: { analytics: ExperimentAnalytics }) {
  const c = analytics.coverageSummary;
  const metrics: WorkspaceMetric[] = [
    { id: "models", label: "Models", value: String(c.models) },
    { id: "stats", label: "With stats", value: String(c.withStats) },
    { id: "bt", label: "With backtest", value: String(c.withBacktest) },
    { id: "analysis", label: "With analysis", value: String(c.withAnalysis) },
    {
      id: "uneval",
      label: "Unevaluated",
      value: String(c.unevaluated),
      tone: c.unevaluated ? "negative" : undefined,
    },
  ];
  return (
    <div className="space-y-2">
      <MetricStrip metrics={metrics} />
      <p className="text-[12.5px] text-white/45">
        Scope: {analytics.scopeMode === "recursive" ? "recursive" : "direct"} ·{" "}
        {comparabilityLabel(analytics.backtestComparability.classification)}
        {analytics.inventoryNote ? ` · ${analytics.inventoryNote}` : null}
      </p>
    </div>
  );
}

function leaderValueTone(refMetric: MetricRef): string {
  if (refMetric.metricId === "return_pct" || refMetric.metricId === "sharpe_ratio") {
    if (refMetric.value > 0) return "text-[#A6ECC8]";
    if (refMetric.value < 0) return "text-[#FCA5A5]";
  }
  if (refMetric.metricId === "max_drawdown_pct" && refMetric.value !== 0) {
    return "text-[#FCA5A5]";
  }
  return "text-white";
}

function formatLeaderValue(refMetric: MetricRef): string {
  if (refMetric.metricId === "max_drawdown_pct" && refMetric.value > 0) {
    return `−${formatMetricValue(refMetric)}`;
  }
  return formatMetricValue(refMetric);
}

function LeaderCard({
  refMetric,
  onOpen,
  omitModelTitle,
  spanFull,
}: {
  refMetric: MetricRef;
  onOpen: (ref: MetricRef) => void;
  /** Single-model experiments show identity once above the strip. */
  omitModelTitle?: boolean;
  spanFull?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={() => onOpen(refMetric)}
      className={cx(
        workspaceSurface,
        spanFull && "sm:col-span-2",
        "flex h-full w-full flex-col gap-1.5 px-4 py-3 text-left transition hover:border-white/25",
      )}
    >
      <div className="text-[11px] uppercase tracking-[0.08em] text-white/55">{refMetric.label}</div>
      <div className={cx("font-digits text-[22px] font-semibold tabular-nums", leaderValueTone(refMetric))}>
        {formatLeaderValue(refMetric)}
      </div>
      {!omitModelTitle ? (
        <div className="min-w-0 truncate text-[13px] font-medium text-white">{refMetric.modelTitle}</div>
      ) : null}
      <div className="space-y-0.5 text-[12px] leading-snug text-white/55">
        <div className="truncate">{refMetric.evaluationTitle}</div>
        {refMetric.methodology ? <div className="truncate text-white/45">{refMetric.methodology}</div> : null}
      </div>
    </button>
  );
}

export function LeadersSection({
  analytics,
  onOpenMetric,
}: {
  analytics: ExperimentAnalytics;
  onOpenMetric: (ref: MetricRef) => void;
}) {
  const singleModel = analytics.models.length === 1;
  const sole = singleModel ? analytics.models[0] : null;
  return (
    <div className="space-y-4">
      {sole ? (
        <div className={cx(workspaceSurface, "px-4 py-3")}>
          <p className="text-[11px] uppercase tracking-[0.08em] text-[#FAFAFA]/55">Model</p>
          <h2 className="mt-1 truncate text-[16px] font-semibold text-[#FAFAFA]">{sole.title}</h2>
          <p className="mt-1 text-[12.5px] text-[#FAFAFA]/55">
            {[sole.symbols, sole.architecture, sole.labeling].filter(Boolean).join(" · ") || "Recorded checkpoint metrics below — not a multi-model ranking."}
          </p>
          {sole.classLabels?.length ? (
            <div className="mt-2">
              <ModelClassLabelChips labels={sole.classLabels} />
            </div>
          ) : null}
        </div>
      ) : null}
      <div className="grid gap-4 lg:grid-cols-2">
        <section className="space-y-2">
          <h2 className="text-[14px] font-medium text-white">{singleModel ? "Statistical profile" : "Statistical leaders"}</h2>
          {analytics.statisticalLeaders.length === 0 ? (
            <p className={cx(workspaceSurface, "px-4 py-5 text-[13px] text-white/55")}>
              No validation metrics recorded in this scope.
            </p>
          ) : (
            <div className="grid gap-2 sm:grid-cols-2">
              {analytics.statisticalLeaders.map((l, idx) => (
                <LeaderCard
                  key={`${l.metricId}-${l.modelId}`}
                  refMetric={l}
                  onOpen={onOpenMetric}
                  omitModelTitle={singleModel}
                  spanFull={
                    analytics.statisticalLeaders.length % 2 === 1 &&
                    idx === analytics.statisticalLeaders.length - 1
                  }
                />
              ))}
            </div>
          )}
        </section>
        <section className="space-y-2">
          <h2 className="text-[14px] font-medium text-white">{singleModel ? "Economic profile" : "Economic leaders"}</h2>
          <p className="text-[12px] text-white/55">
            Annualised Signal Value (ASV) and Validation Trading Return (VTR) are validation-set scores, not live trading. Backtest Sharpe may be an annualised hint.
          </p>
          {analytics.economicLeaders.length === 0 ? (
            <p className={cx(workspaceSurface, "px-4 py-5 text-[13px] text-white/55")}>
              No economic validation or completed backtests in this scope.
            </p>
          ) : (
            <div className="grid gap-2 sm:grid-cols-2">
              {analytics.economicLeaders.map((l, idx) => (
                <LeaderCard
                  key={`${l.metricId}-${l.evaluationId}`}
                  refMetric={l}
                  onOpen={onOpenMetric}
                  omitModelTitle={singleModel}
                  spanFull={
                    analytics.economicLeaders.length % 2 === 1 &&
                    idx === analytics.economicLeaders.length - 1
                  }
                />
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

export function FindingsSection({ analytics }: { analytics: ExperimentAnalytics }) {
  if (!analytics.findings.length) return null;
  return (
    <Panel title="Scientific findings" description="Deterministic rules over recorded evidence — not an assistant.">
      <ul className="space-y-3">
        {analytics.findings.map((f) => (
          <li key={f.id} className="border-t border-white/[0.06] pt-3 first:border-0 first:pt-0">
            <div className="text-[14px] font-medium text-white">{f.headline}</div>
            <p className="mt-1 text-[13px] leading-relaxed text-white/60">{f.detail}</p>
            {f.evidence.length ? (
              <dl className="mt-2 grid gap-1 text-[12px] text-white/45 sm:grid-cols-2">
                {f.evidence.map((e, i) => (
                  <div key={`${f.id}-${i}`}>
                    <dt className="inline text-white/35">{e.label}: </dt>
                    <dd className="inline text-white/70">{e.value}</dd>
                  </div>
                ))}
              </dl>
            ) : null}
            {f.limitation ? <p className="mt-1 text-[12px] text-amber-200/70">{f.limitation}</p> : null}
          </li>
        ))}
      </ul>
    </Panel>
  );
}

export function DevelopmentSection({ analytics }: { analytics: ExperimentAnalytics }) {
  if (!analytics.development.length) return null;
  return (
    <Panel title="Model development" description="Only recorded Improve parent links.">
      <ul className="space-y-2 text-[13px]">
        {analytics.development.map((d) => (
          <li key={d.childModelId} className="text-white/70">
            <span className="text-white">{d.parentTitle}</span>
            <span className="text-white/35"> → </span>
            <span className="text-white">{d.childTitle}</span>
            {d.deltaSummary ? <span className="mt-0.5 block text-[12.5px] text-white/45">{d.deltaSummary}</span> : null}
            {!d.comparable ? (
              <span className="mt-0.5 block text-[12px] text-amber-200/70">Comparability not established.</span>
            ) : null}
          </li>
        ))}
      </ul>
    </Panel>
  );
}

function cell(v: number | null, kind: "fraction" | "percent" | "raw" = "fraction"): string {
  if (v == null || !Number.isFinite(v)) return "—";
  if (kind === "fraction") return formatFraction(v);
  if (kind === "percent") return formatPct(v);
  return v.toFixed(4);
}

export function ModelsMatrix({
  analytics,
  experimentId,
  onSelectBacktest,
  dest,
  selectedModelIds,
  onToggleModel,
  onOpenComparison,
}: {
  analytics: ExperimentAnalytics;
  experimentId: string;
  onSelectBacktest: (modelId: string, runId: string) => void;
  dest: (path: string) => string;
  selectedModelIds?: string[];
  onToggleModel?: (modelId: string) => void;
  onOpenComparison?: () => void;
}) {
  const { reload } = useReview();
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<{ key: string; dir: "asc" | "desc" }>({ key: "valAccuracy", dir: "desc" });
  const [filter, setFilter] = useState<"all" | "unevaluated" | "backtested">("all");
  const [extra, setExtra] = useState(false);
  const [labelFilter, setLabelFilter] = useState<string[]>([]);
  const [labelMode, setLabelMode] = useState<"any" | "all">("any");

  const labelOptions = useMemo(() => {
    const map = new Map<string, { id: string; name: string; color: string }>();
    for (const r of analytics.models) {
      for (const l of r.classLabels ?? []) map.set(l.id, { id: l.id, name: l.name, color: l.color });
    }
    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [analytics.models]);

  const rows = useMemo(() => {
    const needles = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    let list = analytics.models.filter((r) => {
      if (filter === "unevaluated" && r.coverage.completedBacktests > 0) return false;
      if (filter === "backtested" && r.coverage.completedBacktests === 0) return false;
      if (labelFilter.length) {
        const ids = new Set((r.classLabels ?? []).map((l) => l.id));
        const ok = labelMode === "all" ? labelFilter.every((id) => ids.has(id)) : labelFilter.some((id) => ids.has(id));
        if (!ok) return false;
      }
      if (!needles.length) return true;
      const hay = `${r.title} ${r.symbols ?? ""} ${r.architecture ?? ""} ${r.labeling ?? ""} ${(r.classLabels ?? []).map((l) => l.name).join(" ")}`.toLowerCase();
      return needles.every((n) => hay.includes(n));
    });
    const dir = sort.dir === "asc" ? 1 : -1;
    list = [...list].sort((a, b) => {
      const av = sortValue(a, sort.key);
      const bv = sortValue(b, sort.key);
      if (av == null && bv == null) return a.title.localeCompare(b.title);
      if (av == null) return 1;
      if (bv == null) return -1;
      if (av === bv) return a.title.localeCompare(b.title);
      return av < bv ? -dir : dir;
    });
    return list;
  }, [analytics.models, q, sort, filter, labelFilter, labelMode]);

  const toggleSort = (key: string) =>
    setSort((s) => (s.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: "desc" }));

  const selected = selectedModelIds ?? [];
  const selectable = Boolean(onToggleModel);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search models…"
          className="h-9 min-w-[180px] flex-1 rounded-lg border border-white/12 bg-black px-3 text-[13px] text-white placeholder:text-white/30 focus:border-white/30 focus:outline-none"
        />
        {(
          [
            ["all", "All"],
            ["backtested", "Backtested"],
            ["unevaluated", "Unevaluated"],
          ] as const
        ).map(([id, label]) => (
          <Chip key={id} active={filter === id} onClick={() => setFilter(id)}>
            {label}
          </Chip>
        ))}
        <button type="button" className={btnSm} onClick={() => setExtra((v) => !v)}>
          {extra ? "Fewer columns" : "More metrics"}
        </button>
        {labelOptions.length ? (
          <>
            <select
              aria-label="Filter by model label"
              className="h-9 max-w-[180px] rounded-lg border border-white/12 bg-black px-2 text-[12.5px] text-white"
              value=""
              onChange={(e) => {
                const id = e.target.value;
                if (!id) return;
                setLabelFilter((prev) => (prev.includes(id) ? prev : [...prev, id]));
              }}
            >
              <option value="">Add label filter…</option>
              {labelOptions.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
            {labelFilter.length > 1 ? (
              <Chip active={labelMode === "any"} onClick={() => setLabelMode("any")}>
                Any label
              </Chip>
            ) : null}
            {labelFilter.length > 1 ? (
              <Chip active={labelMode === "all"} onClick={() => setLabelMode("all")}>
                All labels
              </Chip>
            ) : null}
            {labelFilter.map((id) => {
              const l = labelOptions.find((x) => x.id === id);
              return (
                <Chip key={id} active onClick={() => setLabelFilter((prev) => prev.filter((x) => x !== id))}>
                  {l?.name ?? id} ×
                </Chip>
              );
            })}
            {labelFilter.length ? (
              <button type="button" className={btnSm} onClick={() => setLabelFilter([])}>
                Clear labels
              </button>
            ) : null}
          </>
        ) : null}
        {selectable && rows.length ? (
          <button
            type="button"
            className={btnSm}
            onClick={() => {
              const toAdd = rows.map((r) => r.modelId).filter((id) => !selected.includes(id));
              const room = 4 - selected.length; // MAX_COMPARE_MODELS
              toAdd.slice(0, Math.max(0, room)).forEach((id) => onToggleModel?.(id));
            }}
          >
            Select visible
          </button>
        ) : null}
        {selectable && selected.length ? (
          <button
            type="button"
            className={btnSm}
            onClick={() => {
              [...selected].forEach((id) => onToggleModel?.(id));
            }}
          >
            Clear selection
          </button>
        ) : null}
        {onOpenComparison && selected.length >= 1 ? (
          <button type="button" className={btn} onClick={onOpenComparison}>
            Compare ({selected.length})
          </button>
        ) : null}
      </div>
      <p className="text-[12.5px] text-white/40">
        Backtest columns use an explicit evaluation. Multiple backtests never collapse to the highest return silently.
        Comparability: {comparabilityLabel(analytics.modelComparability.classification)}.
      </p>
      <div className={cx(workspaceSurface, "overflow-x-auto")}>
        <table className="w-full min-w-[720px] border-collapse text-left text-[12.5px]">
          <thead>
            <tr className="border-b border-white/10 text-[11px] uppercase tracking-[0.06em] text-white/40">
              {selectable ? <th className="w-8 px-2 py-2" /> : null}
              <Th onClick={() => toggleSort("title")}>Model</Th>
              <Th onClick={() => toggleSort("valAccuracy")}>Val acc</Th>
              <Th onClick={() => toggleSort("valPrecision")}>Val prec</Th>
              <Th onClick={() => toggleSort("valF1")}>F1</Th>
              {extra ? <Th onClick={() => toggleSort("valLoss")}>Val loss</Th> : null}
              {extra ? <Th>ASV</Th> : null}
              {extra ? <Th>VTR</Th> : null}
              <Th onClick={() => toggleSort("return")}>BT return</Th>
              <Th onClick={() => toggleSort("dd")}>Max DD</Th>
              {extra ? <Th>Sharpe</Th> : null}
              <Th>Coverage</Th>
              <Th>Actions</Th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const bt = selectedBacktest(row);
              const modelStub = { id: row.modelId, source: "trained" as const, training_run_id: row.trainingRunId };
              const testIds = analytics.scope.datasets
                .filter((d) => d.logical.kind === "test" && d.logical.preferredDatasetId)
                .map((d) => d.logical.preferredDatasetId as string);
              const testQ = testIds.length === 1 ? `&datasetId=${encodeURIComponent(testIds[0]!)}` : "";
              return (
                <tr key={row.modelId} className="border-b border-white/[0.06] align-top">
                  {selectable ? (
                    <td className="px-2 py-2.5">
                      <input
                        type="checkbox"
                        checked={selected.includes(row.modelId)}
                        onChange={() => onToggleModel?.(row.modelId)}
                        aria-label={`Select ${row.title}`}
                      />
                    </td>
                  ) : null}
                  <td className="px-3 py-2.5">
                    <Link
                      className="block max-w-[240px] font-medium text-[#FAFAFA] underline-offset-2 hover:underline"
                      to={dest(`/tools/run-log?tab=models&inspect=${encodeURIComponent(`model:${row.modelId}`)}`)}
                    >
                      {row.title}
                    </Link>
                    <div className="mt-0.5 text-[11.5px] text-[#FAFAFA]/55">
                      {[row.symbols, row.architecture, row.labeling].filter(Boolean).join(" · ") || "—"}
                    </div>
                    {row.selectionMetric ? (
                      <div className="mt-0.5 text-[11px] text-[#FAFAFA]/40">
                        Selection · {row.selectionMetric}
                        {row.selectionEpoch != null ? ` · e${row.selectionEpoch}` : ""}
                      </div>
                    ) : null}
                    <div className="mt-1.5">
                      <ModelClassLabelEditor
                        modelId={row.modelId}
                        assigned={row.classLabels ?? []}
                        onChange={() => void reload()}
                      />
                    </div>
                  </td>
                  <td className="px-3 py-2.5 font-digits tabular-nums text-white/80">{cell(row.valAccuracy)}</td>
                  <td className="px-3 py-2.5 font-digits tabular-nums text-white/80">{cell(row.valPrecision)}</td>
                  <td className="px-3 py-2.5 font-digits tabular-nums text-white/80">{cell(row.valF1)}</td>
                  {extra ? (
                    <td className="px-3 py-2.5 font-digits tabular-nums text-white/80">{cell(row.valLoss, "raw")}</td>
                  ) : null}
                  {extra ? (
                    <td className="px-3 py-2.5 font-digits tabular-nums text-white/80">{cell(row.valAsv, "raw")}</td>
                  ) : null}
                  {extra ? (
                    <td className="px-3 py-2.5 font-digits tabular-nums text-white/80">{cell(row.valVtr, "raw")}</td>
                  ) : null}
                  <td className="px-3 py-2.5">
                    {row.coverage.completedBacktests === 0 ? (
                      <span className="text-white/35">No completed backtest</span>
                    ) : row.coverage.completedBacktests > 1 && !row.selectedBacktestId ? (
                      <span className="text-amber-200/80">{row.coverage.completedBacktests} evals — select</span>
                    ) : (
                      <span className="font-digits tabular-nums text-white/80">
                        {bt ? cell(bt.returnPct, "percent") : "—"}
                      </span>
                    )}
                    {row.coverage.completedBacktests > 1 ? (
                      <select
                        className="mt-1 block max-w-[160px] rounded border border-white/15 bg-black px-1.5 py-0.5 text-[11px] text-white/70"
                        value={row.selectedBacktestId ?? ""}
                        onChange={(e) => onSelectBacktest(row.modelId, e.target.value)}
                      >
                        <option value="">Choose evaluation…</option>
                        {row.backtests.filter((b) => isFinished(b.status)).map((b) => (
                          <option key={b.runId} value={b.runId}>
                            {b.title}
                            {b.returnPct != null ? ` · ${formatPct(b.returnPct)}` : ""}
                          </option>
                        ))}
                      </select>
                    ) : row.coverage.completedBacktests === 1 ? (
                      <div className="mt-0.5 max-w-[160px] truncate text-[11px] text-white/35">
                        {row.backtests.find((b) => isFinished(b.status))?.title}
                      </div>
                    ) : null}
                  </td>
                  <td className="px-3 py-2.5 font-digits tabular-nums text-white/80">
                    {bt ? cell(bt.maxDrawdownPct, "percent") : "—"}
                  </td>
                  {extra ? (
                    <td className="px-3 py-2.5 font-digits tabular-nums text-white/80">
                      {bt?.sharpe != null ? (
                        <span title={bt.sharpeIsHint ? "Annualized hint" : undefined}>
                          {bt.sharpe.toFixed(2)}
                          {bt.sharpeIsHint ? "*" : ""}
                        </span>
                      ) : (
                        "—"
                      )}
                    </td>
                  ) : null}
                  <td className="px-3 py-2.5 text-[11.5px] text-white/45">
                    {[
                      row.coverage.statisticalValidation ? "stats" : null,
                      row.coverage.completedBacktests ? `bt×${row.coverage.completedBacktests}` : null,
                      row.coverage.analysis ? "analysis" : null,
                      row.coverage.externalValidation ? "ext-val" : null,
                    ]
                      .filter(Boolean)
                      .join(" · ") || "gaps"}
                  </td>
                  <td className="px-3 py-2.5">
                    <div className="flex flex-col gap-1">
                      <Link
                        className="text-white/70 hover:text-white"
                        to={dest(`/tools/run-log?tab=models&inspect=${encodeURIComponent(`model:${row.modelId}`)}`)}
                      >
                        Open model
                      </Link>
                      {row.trainingRunId ? (
                        <Link
                          className="text-white/70 hover:text-white"
                          to={dest(withExperiment(`/tools/trainer/runs/${encodeURIComponent(row.trainingRunId)}`, experimentId))}
                        >
                          Training run
                        </Link>
                      ) : null}
                      <Link
                        className="text-white/70 hover:text-white"
                        to={dest(withExperiment(`${backtestRouteForModel(modelStub as ReviewModel)}${testQ}`, experimentId))}
                      >
                        Configure backtest
                      </Link>
                      <Link
                        className="text-white/70 hover:text-white"
                        to={dest(withExperiment(analysisRouteForModel(modelStub as ReviewModel), experimentId))}
                      >
                        Analysis
                      </Link>
                      <Link
                        className="text-white/70 hover:text-white"
                        to={dest(
                          `/tools/run-log?tab=lineage&focus=${encodeURIComponent(`model:${row.modelId}`)}&experiment=${encodeURIComponent(experimentId)}`,
                        )}
                      >
                        Lineage
                      </Link>
                      {row.trainingRunId ? (
                        <Link
                          className="text-white/70 hover:text-white"
                          to={withExperiment(improveRouteForModel(modelStub as ReviewModel, "experiment", "pilot"), experimentId)}
                        >
                          Improve
                        </Link>
                      ) : null}
                      <Link
                        className="text-white/70 hover:text-white"
                        to={dest(
                          withExperiment(
                            row.trainingRunId
                              ? `/tools/deploy?trainingRunId=${encodeURIComponent(row.trainingRunId)}`
                              : `/tools/deploy?modelId=${encodeURIComponent(row.modelId)}`,
                            experimentId,
                          ),
                        )}
                      >
                        Deploy
                      </Link>
                    </div>
                  </td>
                </tr>
              );
            })}
            {!rows.length ? (
              <tr>
                <td colSpan={(extra ? 12 : 8) + (selectable ? 1 : 0)} className="px-3 py-8 text-center text-white/40">
                  No models match this filter.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Th({ children, onClick }: { children: ReactNode; onClick?: () => void }) {
  return (
    <th className="px-3 py-2 font-medium">
      {onClick ? (
        <button type="button" className="hover:text-white" onClick={onClick}>
          {children}
        </button>
      ) : (
        children
      )}
    </th>
  );
}

function sortValue(row: ModelMatrixRow, key: string): number | string | null {
  const bt = selectedBacktest(row);
  switch (key) {
    case "title":
      return row.title.toLowerCase();
    case "valAccuracy":
      return row.valAccuracy;
    case "valPrecision":
      return row.valPrecision;
    case "valF1":
      return row.valF1;
    case "valLoss":
      return row.valLoss;
    case "return":
      return bt?.returnPct ?? null;
    case "dd":
      return bt?.maxDrawdownPct ?? null;
    default:
      return null;
  }
}

export function PerformancePanel({
  analytics,
  scopeMode,
}: {
  analytics: ExperimentAnalytics;
  scopeMode: ScopeMode;
}) {
  const candidates = useMemo(() => {
    const out: { runId: string; title: string; modelTitle: string }[] = [];
    for (const row of analytics.models) {
      for (const bt of row.backtests) {
        if (!isFinished(bt.status)) continue;
        out.push({ runId: bt.runId, title: bt.title, modelTitle: row.title });
      }
    }
    return out;
  }, [analytics.models]);

  const [selected, setSelected] = useState<string[]>([]);
  const [series, setSeries] = useState<Record<string, ReviewEquityPoint[] | "loading" | "error">>({});
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setSelected([]);
    setSeries({});
    setError(null);
  }, [analytics.experimentId, scopeMode]);

  useEffect(() => {
    if (!candidates.length) return;
    if (selected.length) return;
    setSelected(candidates.slice(0, 3).map((c) => c.runId));
  }, [candidates, selected.length]);

  useEffect(() => {
    let cancelled = false;
    for (const id of selected) {
      if (series[id] && series[id] !== "error") continue;
      setSeries((s) => ({ ...s, [id]: "loading" }));
      void reviewApi
        .getAsset("run", id)
        .then((detail) => {
          if (cancelled) return;
          const eq = detail.backtest?.equity;
          if (!eq?.length) {
            setSeries((s) => ({ ...s, [id]: "error" }));
            return;
          }
          setSeries((s) => ({ ...s, [id]: eq }));
        })
        .catch(() => {
          if (cancelled) return;
          setSeries((s) => ({ ...s, [id]: "error" }));
          setError("Could not load one or more equity series.");
        });
    }
    return () => {
      cancelled = true;
    };
    // intentionally omit series from deps to avoid refetch loops
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected.join("|")]);

  const chartData = useMemo(() => {
    const byDate = new Map<string, Record<string, number | string>>();
    selected.forEach((id, idx) => {
      const pts = series[id];
      if (!pts || pts === "loading" || pts === "error") return;
      const key = `s${idx}`;
      for (const p of pts) {
        const date = p.as_of_date;
        if (!date || !Number.isFinite(p.strategy_indexed ?? p.equity)) continue;
        const row = byDate.get(date) ?? { date };
        const val = Number.isFinite(p.strategy_indexed) ? (p.strategy_indexed as number) : (p.equity as number);
        row[key] = val;
        byDate.set(date, row);
      }
    });
    return [...byDate.values()].sort((a, b) => String(a.date).localeCompare(String(b.date)));
  }, [selected, series]);

  const toggle = (id: string) => {
    setSelected((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= 4) return prev;
      return [...prev, id];
    });
  };

  if (!candidates.length) {
    return (
      <p className={cx(workspaceSurface, "px-4 py-6 text-[13px] text-white/45")}>
        No completed backtests with persisted results in this scope. Equity curves are loaded from recorded run detail —
        they are never reconstructed from final returns.
      </p>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        {candidates.map((c) => {
          const on = selected.includes(c.runId);
          return (
            <button
              key={c.runId}
              type="button"
              className={cx(
                "rounded-lg border px-3 py-1.5 text-[12.5px]",
                on ? "border-white/40 bg-white/[0.06] text-white" : "border-white/12 text-white/55 hover:text-white",
              )}
              onClick={() => toggle(c.runId)}
            >
              {c.modelTitle}
              <span className="mt-0.5 block text-[11px] text-white/40">{c.title}</span>
            </button>
          );
        })}
      </div>
      <p className="text-[12px] text-white/40">
        Indexed strategy equity from each evaluation&apos;s own period. Mismatched calendars are not force-aligned into a
        single comparable window. Select up to four evaluations.
      </p>
      {error ? <p className="text-[13px] text-amber-200/80">{error}</p> : null}
      <div className={cx(workspaceSurface, "h-[320px] px-2 py-3")}>
        {chartData.length < 2 ? (
          <p className="px-3 py-8 text-[13px] text-white/45">
            {selected.some((id) => series[id] === "loading")
              ? "Loading equity series…"
              : "Equity series unavailable for the selected evaluations."}
          </p>
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={chartData} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
              <CartesianGrid stroke="rgba(255,255,255,0.06)" vertical={false} />
              <XAxis dataKey="date" tick={{ fill: "rgba(250,250,250,0.45)", fontSize: 11 }} minTickGap={32} />
              <YAxis tick={{ fill: "rgba(250,250,250,0.45)", fontSize: 11 }} width={48} />
              <Tooltip
                contentStyle={{ background: "#141414", border: "1px solid #2E2E2E", fontSize: 12 }}
                labelStyle={{ color: "rgba(250,250,250,0.7)" }}
              />
              <Legend wrapperStyle={{ fontSize: 12 }} />
              {selected.map((id, idx) => {
                const c = candidates.find((x) => x.runId === id);
                return (
                  <Line
                    key={id}
                    type="monotone"
                    dataKey={`s${idx}`}
                    name={c?.modelTitle ?? id.slice(0, 8)}
                    stroke={CHART_COLORS[idx % CHART_COLORS.length]}
                    dot={false}
                    strokeWidth={1.75}
                    connectNulls={false}
                  />
                );
              })}
            </LineChart>
          </ResponsiveContainer>
        )}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[520px] text-left text-[12.5px]">
          <thead>
            <tr className="text-[11px] uppercase tracking-[0.06em] text-white/40">
              <th className="px-2 py-1">Evaluation</th>
              <th className="px-2 py-1">Return</th>
              <th className="px-2 py-1">Max DD</th>
              <th className="px-2 py-1">Period</th>
            </tr>
          </thead>
          <tbody>
            {analytics.models.flatMap((row) =>
              row.backtests
                .filter((b) => isFinished(b.status))
                .map((b) => (
                  <tr key={b.runId} className="border-t border-white/[0.06] text-white/75">
                    <td className="px-2 py-1.5">
                      <Link
                        className="text-white underline-offset-2 hover:underline"
                        to={`/tools/run-log?tab=models&inspect=${encodeURIComponent(`model:${row.modelId}`)}`}
                      >
                        {row.title}
                      </Link>
                      <div className="text-[11px] text-white/40">{b.title}</div>
                    </td>
                    <td className="px-2 py-1.5 font-digits tabular-nums">
                      {b.returnPct != null ? formatPct(b.returnPct) : "—"}
                    </td>
                    <td className="px-2 py-1.5 font-digits tabular-nums">
                      {b.maxDrawdownPct != null ? formatPct(b.maxDrawdownPct) : "—"}
                    </td>
                    <td className="px-2 py-1.5 text-white/45">
                      {b.periodStart && b.periodEnd ? `${b.periodStart} → ${b.periodEnd}` : "—"}
                    </td>
                  </tr>
                )),
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function CompactPerformance({
  analytics,
  onOpenPerformance,
}: {
  analytics: ExperimentAnalytics;
  onOpenPerformance: () => void;
}) {
  const completed = analytics.models.flatMap((m) =>
    m.backtests.filter((b) => isFinished(b.status) && b.returnPct != null).map((b) => ({ ...b, model: m.title })),
  );
  if (!completed.length) {
    return (
      <p className="text-[13px] text-white/45">
        No completed backtest returns in this scope.{" "}
        <button type="button" className="text-white/70 underline" onClick={onOpenPerformance}>
          Performance
        </button>{" "}
        loads equity only when evaluations exist.
      </p>
    );
  }
  const top = [...completed].sort((a, b) => (b.returnPct as number) - (a.returnPct as number)).slice(0, 4);
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-[13px] font-medium text-white/70">Backtest returns (descriptive)</h2>
        <button type="button" className={btnSm} onClick={onOpenPerformance}>
          Equity charts
        </button>
      </div>
      <ul className="grid gap-2 sm:grid-cols-2">
        {top.map((b) => (
          <li key={b.runId} className={cx(workspaceSurface, "px-3 py-2")}>
            <div className="truncate text-[13px] text-white">{b.model}</div>
            <div className="font-digits text-[18px] tabular-nums text-white">{formatPct(b.returnPct as number)}</div>
            <div className="truncate text-[11.5px] text-white/40">{b.title}</div>
          </li>
        ))}
      </ul>
      <p className="text-[12px] text-white/40">
        Extrema across evaluations — not a controlled ranking unless comparability is established (
        {comparabilityLabel(analytics.backtestComparability.classification)}).
      </p>
    </div>
  );
}

export function ContinueResearch({
  analytics,
  experimentId,
  dest,
}: {
  analytics: ExperimentAnalytics;
  experimentId: string;
  dest: (path: string) => string;
}) {
  const uneval = analytics.models.filter((m) => m.coverage.trained && m.coverage.completedBacktests === 0);
  const primaryUneval = uneval[0];
  const testIds = analytics.scope.datasets
    .filter((d) => d.logical.kind === "test" && d.logical.preferredDatasetId)
    .map((d) => d.logical.preferredDatasetId as string);
  const trainingIds = analytics.scope.datasets
    .filter((d) => d.logical.kind === "training" && d.logical.preferredDatasetId)
    .map((d) => d.logical.preferredDatasetId as string);
  const testQ = testIds.length === 1 ? `&datasetId=${encodeURIComponent(testIds[0]!)}` : "";
  const primary = primaryUneval
    ? {
        label: `Configure backtest · ${primaryUneval.title}`,
        to: dest(
          withExperiment(
            `${backtestRouteForModel({
              id: primaryUneval.modelId,
              source: "trained",
              training_run_id: primaryUneval.trainingRunId,
            } as ReviewModel)}${testQ}`,
            experimentId,
          ),
        ),
      }
    : {
        label: "Train in this folder",
        to: dest(
          trainingIds.length === 1
            ? `/tools/trainer?experiment=${encodeURIComponent(experimentId)}&datasetId=${encodeURIComponent(trainingIds[0]!)}&new=1`
            : `/tools/trainer?experiment=${encodeURIComponent(experimentId)}`,
        ),
      };

  return (
    <div className={cx(workspaceSurface, "flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3")}>
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-medium text-white">Continue research</p>
        <p className="mt-0.5 text-[12px] text-white/55">
          Opens a configuration route. Nothing starts until you confirm a run.
        </p>
      </div>
      <Link
        to={primary.to}
        className="inline-flex min-h-11 items-center rounded-full bg-white px-4 text-[13px] font-semibold text-[#050505]"
      >
        {primary.label}
      </Link>
      <Link className={btnSm} to={dest(`/tools/backtester?experiment=${encodeURIComponent(experimentId)}${testQ}`)}>
        Backtest
      </Link>
      <Link className={btnSm} to={dest(`/tools/generator?experiment=${encodeURIComponent(experimentId)}`)}>
        Generate
      </Link>
      <Link
        className={btnSm}
        to={dest(
          `/tools/run-log?tab=lineage&experiment=${encodeURIComponent(experimentId)}${
            primaryUneval
              ? `&focus=${encodeURIComponent(`model:${primaryUneval.modelId}`)}`
              : analytics.models.length === 1
                ? `&focus=${encodeURIComponent(`model:${analytics.models[0]!.modelId}`)}`
                : ""
          }`,
        )}
      >
        Lineage
      </Link>
      {uneval.length > 1 ? (
        <span className="text-[12px] text-white/45">{uneval.length - 1} other unevaluated model{uneval.length > 2 ? "s" : ""}</span>
      ) : null}
    </div>
  );
}
