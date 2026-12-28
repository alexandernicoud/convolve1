/**
 * Experiment Laboratory direct comparison helpers (E3).
 * Extends Search Hub compare.ts; does not invent a second comparison engine.
 */
import type { ReviewModel, ReviewOverviewResponse, ReviewRun } from "@/lib/api";
import { compareBacktests, compareModels, type Comparison } from "@/features/review/lib/compare";
import {
  assessBacktestComparison,
  assessModelComparison,
  type ComparisonEligibility,
} from "./comparisonEligibility";
import {
  buildExperimentAnalytics,
  formatFraction,
  formatPct,
  selectedBacktest,
  type ExperimentAnalytics,
  type ExperimentFinding,
  type ModelMatrixRow,
  type ScopeMode,
} from "./experimentAnalytics";

export const MAX_COMPARE_MODELS = 4;

export type SavedComparisonPayload = {
  modelIds: string[];
  /** Explicit backtest evaluation per model id. */
  backtestByModel: Record<string, string>;
  scopeMode?: ScopeMode;
  folderIds?: string[];
  /** Optional second group of folder ids for research-group comparison. */
  groupFolderIds?: string[];
  showDifferencesOnly?: boolean;
};

export type ConfigDiffRow = {
  label: string;
  values: string[];
  status: "identical" | "differs" | "partial" | "unknown";
  group: "training" | "evaluation" | "identity";
};

export type ComparisonSubject = {
  modelId: string;
  title: string;
  model: ReviewModel;
  row: ModelMatrixRow;
  available: boolean;
  missingReason?: string;
};

export function buildSubjects(
  analytics: ExperimentAnalytics,
  overview: ReviewOverviewResponse,
  modelIds: string[],
): ComparisonSubject[] {
  return modelIds.map((id) => {
    const row = analytics.models.find((m) => m.modelId === id);
    const model = overview.models.find((m) => m.id === id);
    if (!row || !model) {
      return {
        modelId: id,
        title: id.slice(0, 8),
        model: model as ReviewModel,
        row: row as ModelMatrixRow,
        available: false,
        missingReason: "Model is missing or no longer in this folder scope.",
      };
    }
    return { modelId: id, title: row.title, model, row, available: true };
  });
}

function fmt(v: unknown): string {
  if (v == null || v === "") return "—";
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return String(v);
}

function configStatus(values: string[]): ConfigDiffRow["status"] {
  const known = values.filter((v) => v !== "—");
  if (known.length === 0) return "unknown";
  if (known.length < values.length) return "partial";
  return new Set(known).size <= 1 ? "identical" : "differs";
}

/** Configuration comparison rows — missing ≠ identical. */
export function buildConfigDiff(subjects: ComparisonSubject[]): ConfigDiffRow[] {
  const avail = subjects.filter((s) => s.available);
  if (avail.length < 1) return [];
  const rows: Omit<ConfigDiffRow, "status">[] = [
    { label: "Model name", group: "identity", values: avail.map((s) => s.title) },
    { label: "Symbols", group: "identity", values: avail.map((s) => fmt(s.model.symbols)) },
    { label: "Architecture", group: "training", values: avail.map((s) => fmt(s.row.architecture)) },
    { label: "Training dataset", group: "training", values: avail.map((s) => fmt(s.model.dataset_id ?? s.row.datasetId)) },
    {
      label: "Training period",
      group: "training",
      values: avail.map((s) => {
        const a = s.model.training_period_start;
        const b = s.model.training_period_end;
        return a || b ? `${a ?? "?"} → ${b ?? "?"}` : "—";
      }),
    },
    { label: "Timeframe", group: "training", values: avail.map((s) => fmt(s.model.timeframe)) },
    { label: "Labeling", group: "training", values: avail.map((s) => fmt(s.row.labeling)) },
    { label: "Horizon (bars)", group: "training", values: avail.map((s) => fmt(s.model.horizon_bars)) },
    {
      label: "Take profit",
      group: "training",
      values: avail.map((s) => (s.model.take_profit_fraction != null ? formatFraction(s.model.take_profit_fraction) : "—")),
    },
    {
      label: "Stop loss",
      group: "training",
      values: avail.map((s) => (s.model.stop_loss_fraction != null ? formatFraction(s.model.stop_loss_fraction) : "—")),
    },
    { label: "Image size", group: "training", values: avail.map((s) => fmt(s.model.image_dimension ?? s.model.training?.image_size)) },
    { label: "Learning rate", group: "training", values: avail.map((s) => fmt(s.model.training?.learning_rate)) },
    { label: "Batch size", group: "training", values: avail.map((s) => fmt(s.model.training?.batch_size)) },
    { label: "Epochs (max)", group: "training", values: avail.map((s) => fmt(s.model.training?.epochs)) },
    {
      label: "Optimiser",
      group: "training",
      values: avail.map((s) => {
        const o = s.model.training?.optimizer;
        if (!o) return "—";
        return typeof o === "string" ? o : fmt(o.name);
      }),
    },
    { label: "Random seed", group: "training", values: avail.map((s) => fmt(s.model.training?.random_seed)) },
    { label: "Checkpoint selection", group: "training", values: avail.map((s) => fmt(s.row.selectionMetric)) },
    { label: "Selected checkpoint epoch", group: "training", values: avail.map((s) => fmt(s.row.selectionEpoch)) },
    { label: "Validation source", group: "evaluation", values: avail.map((s) => fmt(s.row.validationSource)) },
    { label: "Validation samples", group: "evaluation", values: avail.map((s) => fmt(s.row.valSamples)) },
    {
      label: "Prediction threshold",
      group: "evaluation",
      values: avail.map((s) => fmt(s.model.training?.prediction_threshold)),
    },
  ];

  // Backtest evaluation assumptions when an evaluation is selected
  const btRows: Omit<ConfigDiffRow, "status">[] = [
    {
      label: "Selected backtest",
      group: "evaluation",
      values: avail.map((s) => {
        const bt = selectedBacktest(s.row);
        return bt ? bt.title : s.row.backtests.length ? `${s.row.backtests.length} available — none selected` : "—";
      }),
    },
    {
      label: "Backtest period",
      group: "evaluation",
      values: avail.map((s) => {
        const bt = selectedBacktest(s.row);
        return bt?.periodStart && bt.periodEnd ? `${bt.periodStart} → ${bt.periodEnd}` : "—";
      }),
    },
    {
      label: "Backtest methodology",
      group: "evaluation",
      values: avail.map((s) => {
        const bt = selectedBacktest(s.row);
        return bt ? [bt.methodologyId, bt.evaluationClass].filter(Boolean).join(" · ") || "—" : "—";
      }),
    },
  ];

  return [...rows, ...btRows].map((r) => ({ ...r, status: configStatus(r.values) }));
}

export function buildComparisonFindings(
  subjects: ComparisonSubject[],
  modelCmp: ComparisonEligibility,
  backtestCmp: ComparisonEligibility,
): ExperimentFinding[] {
  const avail = subjects.filter((s) => s.available);
  const out: ExperimentFinding[] = [];
  if (avail.length < 2) {
    out.push({
      id: "need-two",
      severity: "info",
      headline: avail.length === 1 ? "One model selected" : "No models selected",
      detail: "Select two to four models to form a side-by-side comparison. A single model shows its recorded metrics without ranking.",
      evidence: avail.map((s) => ({ label: "Model", value: s.title })),
      limitation: null,
    });
    return out;
  }

  out.push({
    id: "eligibility",
    severity: modelCmp.comparable ? "positive" : "warning",
    headline: `Statistical setup: ${modelCmp.classification.replace(/_/g, " ")}`,
    detail: modelCmp.warnings[0]?.message ?? "Review configuration differences before treating deltas as controlled evidence.",
    evidence: modelCmp.warnings.slice(0, 4).map((w) => ({ label: w.field, value: w.message })),
    limitation: modelCmp.comparable ? null : "Descriptive comparison only unless setups align.",
  });

  const withBt = avail.filter((s) => selectedBacktest(s.row)?.returnPct != null);
  const withoutBt = avail.filter((s) => !selectedBacktest(s.row));
  if (withoutBt.length) {
    out.push({
      id: "missing-bt",
      severity: "warning",
      headline: `${withoutBt.length} selected model${withoutBt.length === 1 ? "" : "s"} lack a selected completed backtest`,
      detail: "Economic columns stay empty until an evaluation is chosen. Unsuccessful evaluations remain listed.",
      evidence: withoutBt.map((s) => ({ label: "Model", value: s.title })),
      limitation: null,
    });
  }

  if (withBt.length >= 2) {
    const sorted = [...withBt].sort(
      (a, b) => (selectedBacktest(b.row)!.returnPct as number) - (selectedBacktest(a.row)!.returnPct as number),
    );
    const best = sorted[0]!;
    const worstDd = [...withBt].sort(
      (a, b) => (selectedBacktest(b.row)!.maxDrawdownPct ?? -Infinity) - (selectedBacktest(a.row)!.maxDrawdownPct ?? -Infinity),
    )[0]!;
    if (best.modelId !== worstDd.modelId && selectedBacktest(worstDd.row)?.maxDrawdownPct != null) {
      out.push({
        id: "return-vs-dd",
        severity: "info",
        headline: "Highest return and largest drawdown belong to different models",
        detail: "Return and risk tradeoffs are observational — not a recommendation.",
        evidence: [
          { label: "Return", value: `${best.title} · ${formatPct(selectedBacktest(best.row)!.returnPct!)}` },
          {
            label: "Drawdown",
            value: `${worstDd.title} · ${Math.abs(selectedBacktest(worstDd.row)!.maxDrawdownPct!).toFixed(2)}%`,
          },
        ],
        limitation: backtestCmp.comparable ? null : "Backtest setups may not be directly comparable.",
      });
    }
  }

  if (avail.length >= 2) {
    const byAcc = [...avail].filter((s) => s.row.valAccuracy != null).sort((a, b) => (b.row.valAccuracy! - a.row.valAccuracy!));
    const byRet = [...avail]
      .filter((s) => selectedBacktest(s.row)?.returnPct != null)
      .sort((a, b) => (selectedBacktest(b.row)!.returnPct! - selectedBacktest(a.row)!.returnPct!));
    if (byAcc[0] && byRet[0] && byAcc[0].modelId !== byRet[0].modelId) {
      out.push({
        id: "acc-vs-return",
        severity: "info",
        headline: "Highest validation accuracy is not the highest backtest return",
        detail: "Statistical and economic rankings need not coincide.",
        evidence: [
          { label: "Accuracy", value: `${byAcc[0].title} · ${formatFraction(byAcc[0].row.valAccuracy!)}` },
          { label: "Return", value: `${byRet[0].title} · ${formatPct(selectedBacktest(byRet[0].row)!.returnPct!)}` },
        ],
        limitation: "Observational only — not causal.",
      });
    }
  }

  const periods = new Set(
    avail
      .map((s) => selectedBacktest(s.row))
      .filter(Boolean)
      .map((b) => `${b!.periodStart ?? "?"}→${b!.periodEnd ?? "?"}`),
  );
  if (periods.size > 1) {
    out.push({
      id: "periods",
      severity: "warning",
      headline: "Selected backtests use different evaluation periods",
      detail: "Overlaying equity curves does not make mismatched calendars directly comparable.",
      evidence: [...periods].map((p) => ({ label: "Period", value: p })),
      limitation: null,
    });
  }

  const selection = new Set(avail.map((s) => s.row.selectionMetric || "—"));
  if (selection.size > 1) {
    out.push({
      id: "selection-metric",
      severity: "info",
      headline: "Checkpoint selection methodologies differ",
      detail: "Selected-epoch metrics are not interchangeable across selection objectives.",
      evidence: avail.map((s) => ({ label: s.title, value: s.row.selectionMetric || "—" })),
      limitation: null,
    });
  }

  return out.slice(0, 8);
}

export function modelComparisonFromSubjects(subjects: ComparisonSubject[]): Comparison | null {
  const models = subjects.filter((s) => s.available).map((s) => s.model);
  if (models.length < 2) return null;
  return compareModels(models);
}

export function backtestComparisonFromSubjects(
  subjects: ComparisonSubject[],
  overview: ReviewOverviewResponse,
): { comparison: Comparison | null; eligibility: ComparisonEligibility; runs: ReviewRun[] } {
  const runs: ReviewRun[] = [];
  for (const s of subjects) {
    if (!s.available) continue;
    const bt = selectedBacktest(s.row);
    if (!bt) continue;
    const run = overview.runs.find((r) => r.id === bt.runId);
    if (run) runs.push(run);
  }
  const titleFor = (id?: string | null) => {
    if (!id) return "—";
    const m = overview.models.find((x) => x.id === id || x.training_run_id === id);
    if (!m) return id.slice(0, 8);
    return subjects.find((s) => s.modelId === m.id)?.title ?? m.id.slice(0, 8);
  };
  const eligibility = assessBacktestComparison(runs, titleFor);
  return {
    runs,
    eligibility,
    comparison: runs.length >= 2 ? compareBacktests(runs, titleFor) : null,
  };
}

export type GroupSummary = {
  folderId: string;
  name: string;
  scopeMode: ScopeMode;
  modelCount: number;
  evaluationCount: number;
  withStats: number;
  withBacktest: number;
  overlapModelIds: string[];
  leadingAccuracy: { title: string; value: number } | null;
  leadingReturn: { title: string; value: number; evaluationTitle: string } | null;
};

export function summarizeFolderGroup(
  overview: ReviewOverviewResponse,
  folderId: string,
  scopeMode: ScopeMode,
  otherModelIds: Set<string>,
): GroupSummary | null {
  const folder = (overview.experiments ?? []).find((e) => e.id === folderId);
  if (!folder) return null;
  const analytics = buildExperimentAnalytics(overview, folderId, { scopeMode });
  if (!analytics) return null;
  const modelIds = new Set(analytics.models.map((m) => m.modelId));
  const overlap = [...modelIds].filter((id) => otherModelIds.has(id));
  const acc = analytics.statisticalLeaders.find((l) => l.metricId === "val_accuracy");
  const ret = analytics.economicLeaders.find((l) => l.metricId === "return_pct");
  return {
    folderId,
    name: folder.name,
    scopeMode,
    modelCount: analytics.coverageSummary.models,
    evaluationCount: analytics.models.reduce((n, m) => n + m.coverage.completedBacktests, 0),
    withStats: analytics.coverageSummary.withStats,
    withBacktest: analytics.coverageSummary.withBacktest,
    overlapModelIds: overlap,
    leadingAccuracy: acc ? { title: acc.modelTitle, value: acc.value } : null,
    leadingReturn: ret
      ? { title: ret.modelTitle, value: ret.value, evaluationTitle: ret.evaluationTitle }
      : null,
  };
}

export function assessSubjectsEligibility(subjects: ComparisonSubject[]): ComparisonEligibility {
  return assessModelComparison(subjects.filter((s) => s.available).map((s) => s.model));
}
