/**
 * Presentation read-model for the completed-results pilot.
 * Formats recorded session fields. It does not recompute metrics, selection or health.
 */
import type { PartitionMetrics, TrainingEpoch, TrainingSession } from "@/lib/api";
import { fmtInt, fmtNum, fmtPct, isFiniteNum, MISSING } from "@/lib/viz/format";
import { baselineTag, findings, metricRows, selectionName, type MetricRow } from "@/features/trainer/evaluation";
import { ECONOMIC_SELECTION, ASV_DESCRIPTION, VTR_DESCRIPTION } from "@/features/trainer/options";
import { isProtocol2 } from "@/features/trainer/EvaluationPanels";
import { epochField } from "@/features/trainer/epochFields";

export type Methodology = "ml" | "economic";
export type WeightKind = "metric-selected" | "fallback" | "inferred";

export type EconSummary = {
  training_methodology?: string;
  asv?: {
    enabled?: boolean;
    description?: string;
    unconditional_baseline?: { unconditional_asv?: number };
  };
  vtr?: {
    enabled?: boolean;
    description?: string;
    unconditional_baseline?: { unconditional_vtr?: number };
  };
};

export function sessionMethodology(session: TrainingSession | null | undefined): Methodology {
  const explicit =
    session?.training_methodology ?? (session?.summary as EconSummary | undefined)?.training_methodology;
  if (explicit === "ml" || explicit === "economic") return explicit;
  const sel = session?.selection_metric?.name;
  return sel && ECONOMIC_SELECTION.has(sel as never) ? "economic" : "ml";
}

export function econSummary(session: TrainingSession): EconSummary {
  return (session.summary ?? {}) as EconSummary;
}

export function savedEpochRow(session: TrainingSession, epoch: number | null): TrainingEpoch | undefined {
  if (epoch == null) return session.summary?.saved_weights_metrics;
  return session.history?.find((h) => h.epoch === epoch) ?? session.summary?.saved_weights_metrics;
}

export function finalEpochRow(session: TrainingSession): TrainingEpoch | undefined {
  const rows = [...(session.history ?? [])].filter((h) => typeof h.epoch === "number").sort((a, b) => a.epoch - b.epoch);
  return rows.at(-1);
}

export type CheckpointView = {
  methodology: Methodology;
  protocol2: boolean;
  selectionKey: string;
  selectionLabel: string;
  direction: "min" | "max";
  savedEpoch: number | null;
  completedEpochs: number | null;
  configuredEpochs: number | null;
  stoppedEarly: boolean;
  kind: WeightKind;
  kindLabel: string;
  selectionValue: string;
  selectionNegative: boolean;
  row: TrainingEpoch | undefined;
  finalEpoch: number | null;
  finalIsSaved: boolean;
  zeroSignal: boolean;
  fallbackReason: string | null;
  inferredNote: string | null;
};

export function checkpointView(session: TrainingSession): CheckpointView {
  const s = session.summary ?? {};
  const selection = session.checkpoint_selection;
  const methodology = sessionMethodology(session);
  const fallback =
    Boolean(s.saved_weights_are_fallback) ||
    selection?.status === "no_eligible_checkpoint" ||
    Boolean(selection?.fallback_weights);
  const inferred = Boolean(s.saved_weights_inferred);
  const savedEpoch = fallback
    ? (s.saved_weights_epoch ?? selection?.fallback_epoch ?? null)
    : (s.saved_weights_epoch ?? session.best_epoch ?? null);
  const row = savedEpochRow(session, savedEpoch);
  const final = finalEpochRow(session);
  const selectionKey = session.selection_metric?.name ?? selection?.metric ?? "val_loss";
  const direction = session.selection_metric?.mode ?? (selection?.direction === "max" ? "max" : "min");
  const fromSelection = isFiniteNum(selection?.value) ? selection?.value : undefined;
  const fromRow = row ? epochField(row, selectionKey) : undefined;
  const fromBest =
    selectionKey === "val_loss" && isFiniteNum(session.best_metrics?.val_loss) ? session.best_metrics?.val_loss : undefined;
  const raw = isFiniteNum(fromSelection) ? fromSelection : isFiniteNum(fromRow) ? fromRow : fromBest;
  const selectionNegative = (selectionKey === "val_asv" || selectionKey === "val_vtr") && isFiniteNum(raw) && raw < 0;
  const zeroSignal =
    Boolean(selection?.zero_signal_checkpoint) ||
    Boolean(selection?.zero_trade_checkpoint) ||
    (selectionKey === "val_asv" && row?.val_positive_signals === 0) ||
    (selectionKey === "val_vtr" && row?.val_vtr_executed_trades === 0);
  const completed = s.epochs_trained ?? session.epochs_completed ?? null;
  const configured = s.epochs_configured ?? session.epochs_total ?? session.config?.epochs ?? null;
  const kind: WeightKind = fallback ? "fallback" : inferred ? "inferred" : "metric-selected";
  return {
    methodology,
    protocol2: isProtocol2(session),
    selectionKey,
    selectionLabel: selectionName(session),
    direction,
    savedEpoch,
    completedEpochs: completed,
    configuredEpochs: configured ?? null,
    stoppedEarly: s.stopped_early ?? (configured != null && completed != null && completed < configured),
    kind,
    kindLabel:
      kind === "fallback" ? "Fallback recovery weights" : kind === "inferred" ? "Inferred saved epoch" : "Metric-selected weights",
    selectionValue: fallback && !isFiniteNum(raw) ? MISSING : formatEpochMetric(selectionKey, raw),
    selectionNegative,
    row,
    finalEpoch: final?.epoch ?? null,
    finalIsSaved: savedEpoch != null && final?.epoch === savedEpoch,
    zeroSignal,
    fallbackReason: fallback
      ? selection?.fallback_reason ||
        "No epoch met the checkpoint-selection criterion. These weights are kept for recovery only — they are not a metric-selected checkpoint."
      : null,
    inferredNote: inferred
      ? "This run predates recorded best-epoch tracking. The saved epoch is inferred from its history (Keras restores the best validation-loss weights)."
      : null,
  };
}

/** Same display rules as the classic saved-model figures. Missing stays missing; zero stays zero. */
export function formatEpochMetric(key: string, value: unknown): string {
  if (!isFiniteNum(value)) return MISSING;
  if (key === "val_loss" || key === "loss" || key === "log_loss" || key === "brier") return fmtNum(value, 4);
  if (key === "val_auc" || key === "val_pr_auc" || key === "roc_auc" || key === "pr_auc") return fmtNum(value, 3);
  if (key === "val_asv" || key === "val_vtr") return `${fmtNum(value * 100, 2)}%/yr`;
  if (key === "val_incremental_asv" || key === "val_incremental_vtr") return `${fmtNum(value * 100, 2)} pp`;
  if (
    key.includes("accuracy") ||
    key.includes("precision") ||
    key.includes("recall") ||
    key === "val_f1" ||
    key === "f1" ||
    key === "val_nse" ||
    key === "val_vtr_total_return" ||
    key === "val_vtr_max_drawdown" ||
    key === "val_positive_rate"
  ) {
    return fmtPct(value, key === "val_nse" || key === "val_vtr_total_return" ? 2 : 1);
  }
  if (key.includes("signal") || key.includes("trade") || key.includes("predictions")) return fmtInt(value);
  return fmtNum(value, 4);
}

export type HeadlineTone = "neutral" | "negative";
export type UnavailableKind = "undefined" | "unavailable" | "not-recorded";

export type HeadlineMetric = {
  id: string;
  label: string;
  value: string;
  note?: string;
  emphasis?: boolean;
  tone?: HeadlineTone;
  unavailable?: UnavailableKind;
};

function undefinedReason(session: TrainingSession, metricKey: string): string | undefined {
  const und = session.evaluation?.validation?.undefined;
  if (!und) return undefined;
  const map: Record<string, string> = {
    val_precision: "precision",
    val_recall: "recall",
    val_f1: "f1",
    val_balanced_accuracy: "balanced_accuracy",
    val_auc: "roc_auc",
    val_pr_auc: "pr_auc",
  };
  const k = map[metricKey];
  return k ? und[k] : undefined;
}

function recorded(row: TrainingEpoch | undefined, key: string): unknown {
  if (!row) return undefined;
  return epochField(row, key);
}

function everFinite(session: TrainingSession, key: string): boolean {
  return (session.history ?? []).some((h) => isFiniteNum(epochField(h, key)));
}

function headline(
  session: TrainingSession,
  id: string,
  label: string,
  key: string,
  row: TrainingEpoch | undefined,
  extra?: Partial<HeadlineMetric>,
): HeadlineMetric | null {
  const raw = recorded(row, key);
  const reason = undefinedReason(session, key);
  if (!isFiniteNum(raw) && !reason && !everFinite(session, key)) return null;
  if (!isFiniteNum(raw)) {
    return {
      id,
      label,
      value: reason ? "Undefined" : "Unavailable",
      note: reason ?? "Not recorded at the saved epoch.",
      unavailable: reason ? "undefined" : "unavailable",
      ...extra,
    };
  }
  const negative = (key === "val_asv" || key === "val_vtr" || key === "val_incremental_asv" || key === "val_incremental_vtr") && raw < 0;
  return {
    id,
    label,
    value: formatEpochMetric(key, raw),
    tone: negative ? "negative" : "neutral",
    ...extra,
  };
}

export function headlineMetrics(session: TrainingSession, cp: CheckpointView): HeadlineMetric[] {
  const row = cp.row;
  const selected: HeadlineMetric = {
    id: "selected",
    label: `Selected ${cp.selectionLabel}`,
    value: cp.selectionValue === MISSING ? "Unavailable" : cp.selectionValue,
    note:
      cp.kind === "fallback"
        ? "No eligible checkpoint. This is not the selection score of a chosen model."
        : `${cp.direction === "max" ? "Highest" : "Lowest"} ${cp.selectionLabel} on the validation split.`,
    emphasis: true,
    tone: cp.selectionNegative ? "negative" : "neutral",
    unavailable: cp.selectionValue === MISSING ? "unavailable" : undefined,
  };

  if (cp.methodology === "economic") {
    const summary = econSummary(session);
    const vtr = cp.selectionKey === "val_vtr";
    const baselineRaw = vtr
      ? summary.vtr?.unconditional_baseline?.unconditional_vtr
      : summary.asv?.unconditional_baseline?.unconditional_asv;
    const baseline: HeadlineMetric = {
      id: "baseline",
      label: vtr ? "Unconditional VTR" : "Unconditional ASV",
      value: isFiniteNum(baselineRaw) ? `${fmtNum(baselineRaw * 100, 2)}%/yr` : "Unavailable",
      note: isFiniteNum(baselineRaw) ? "Recorded unconditional baseline on the same validation period." : "No unconditional baseline was recorded.",
      unavailable: isFiniteNum(baselineRaw) ? undefined : "unavailable",
      tone: isFiniteNum(baselineRaw) && baselineRaw < 0 ? "negative" : "neutral",
    };
    const incKey = vtr ? "val_incremental_vtr" : "val_incremental_asv";
    const countKey = vtr ? "val_vtr_executed_trades" : "val_positive_signals";
    const countLabel = vtr ? "Executed trades" : "Positive signals";
    const out: HeadlineMetric[] = [selected, baseline];
    const inc = headline(session, "incremental", vtr ? "Incremental VTR" : "Incremental ASV", incKey, row, {
      note: "Difference from the unconditional baseline, in percentage points per year.",
    });
    if (inc) out.push(inc);
    const precision = headline(session, "precision", "Validation precision", "val_precision", row);
    const count = headline(session, "count", countLabel, countKey, row, {
      note: vtr ? "Capital-constrained fills during validation." : "Positive predictions scored as independent signals.",
    });
    if (precision) out.push(precision);
    if (count) out.push(count);
    if (vtr) {
      const dd = headline(session, "drawdown", "Validation max drawdown", "val_vtr_max_drawdown", row, {
        note: "Peak-to-trough decline of the validation-period simulation.",
      });
      if (dd) out.push(dd);
    }
    return out;
  }

  const companions: [string, string, string][] = [
    ["precision", "Validation precision", "val_precision"],
    ["accuracy", "Validation accuracy", "val_accuracy"],
    ["balanced", "Balanced accuracy", "val_balanced_accuracy"],
    ["auc", "Validation ROC-AUC", "val_auc"],
    ["pr", "Validation PR-AUC", "val_pr_auc"],
    ["loss", "Validation loss", "val_loss"],
  ];
  const out = [selected];
  for (const [id, label, key] of companions) {
    if (key === cp.selectionKey) continue;
    const item = headline(session, id, label, key, row);
    if (item && !item.unavailable) out.push(item);
    else if (item && cp.protocol2 && (key === "val_auc" || key === "val_precision" || key === "val_balanced_accuracy")) out.push(item);
  }
  return out.slice(0, 5);
}

export type Limitation = { id: string; text: string; tone: "warning" | "note" };

export function limitations(session: TrainingSession, cp: CheckpointView): Limitation[] {
  const out: Limitation[] = [];
  const external =
    (session.options as { validation_source?: string } | null)?.validation_source === "external_dataset" ||
    (session.config as { validation_source?: string } | null)?.validation_source === "external_dataset";
  const method = session.config?.validation_method ?? (cp.protocol2 ? "chronological" : "random");
  if (cp.fallbackReason) out.push({ id: "fallback", tone: "warning", text: cp.fallbackReason });
  if (cp.inferredNote) out.push({ id: "inferred", tone: "warning", text: cp.inferredNote });
  if (cp.methodology === "economic") {
    out.push({
      id: "economic-oos",
      tone: "warning",
      text: "This checkpoint was selected using validation-period performance. These results are not independent out-of-sample evidence.",
    });
  }
  if (cp.zeroSignal) {
    out.push({
      id: "zero-signal",
      tone: "warning",
      text:
        session.checkpoint_selection?.economic_note ||
        "The selected checkpoint generated no positive signals or executable trades under the configured threshold and constraints.",
    });
  }
  if (cp.selectionNegative) {
    out.push({
      id: "negative-econ",
      tone: "warning",
      text: `Selected ${cp.selectionLabel} is negative. It was the best eligible checkpoint under the configured objective, not evidence of a profitable model.`,
    });
  }
  const test = session.evaluation?.test;
  if (test?.status === "reserved_not_evaluated") {
    out.push({
      id: "reserved-test",
      tone: "warning",
      text: `${fmtInt(test.n)} charts from the latest period are reserved and were not scored. They were not used for training, epoch selection, or any setting.`,
    });
  }
  out.push({
    id: "split",
    tone: "note",
    text: external
      ? "Validation figures come from a separate chronological validation dataset used for checkpoint selection, not an independent test set."
      : method === "chronological"
        ? "Validation figures come from the most recent period of the dataset, held out from fitting."
        : "Validation figures come from a random sample of the same dataset. Neighbouring charts overlap, so they read higher than they would on a later period.",
  });
  const summary = econSummary(session);
  if (summary.asv?.enabled || cp.selectionKey === "val_asv" || isFiniteNum(cp.row?.val_asv)) {
    out.push({
      id: "asv-def",
      tone: "note",
      text: "ASV is the annualised sum of estimated net returns on positive predictions. Signals may overlap. It is not an annualised portfolio return.",
    });
  }
  if (summary.vtr?.enabled || cp.selectionKey === "val_vtr" || isFiniteNum(cp.row?.val_vtr)) {
    out.push({
      id: "vtr-def",
      tone: "note",
      text: "VTR is simulated portfolio performance during the validation period under the recorded execution constraints. It is not an independent backtest.",
    });
  }
  return out;
}

export function asvDefinition(session: TrainingSession): string {
  return econSummary(session).asv?.description || ASV_DESCRIPTION;
}

export function vtrDefinition(session: TrainingSession): string {
  return econSummary(session).vtr?.description || VTR_DESCRIPTION;
}

export function validationCaveat(session: TrainingSession): string {
  const cp = checkpointView(session);
  const split = limitations(session, cp).find((l) => l.id === "split");
  return `${split?.text ?? ""} They describe classification on that split, not trading performance. Use the Backtester for out-of-sample market tests.`.trim();
}

export type EconFigure = { id: string; label: string; value: string; note?: string; tone?: HeadlineTone };

export function economicFigures(session: TrainingSession, cp: CheckpointView): EconFigure[] {
  const row = cp.row;
  const summary = econSummary(session);
  const has =
    cp.methodology === "economic" ||
    summary.asv?.enabled ||
    summary.vtr?.enabled ||
    isFiniteNum(row?.val_asv) ||
    isFiniteNum(row?.val_vtr);
  if (!has || !row) return [];
  const specs: [string, string, string, string?][] = [
    ["val_asv", "Annualised Signal Value", "Validation-period signal value. Not a portfolio return."],
    ["val_vtr", "Validation Trading Return", "Simulated validation portfolio. Not an independent backtest."],
    ["val_incremental_asv", "Incremental ASV", "Versus the unconditional ASV baseline."],
    ["val_incremental_vtr", "Incremental VTR", "Versus the unconditional VTR baseline."],
    ["val_precision", "Precision", "Label 1, at the recorded threshold."],
    ["val_positive_signals", "Positive signals", "ASV signals. Independent, and they may overlap."],
    ["val_positive_predictions", "Positive predictions", "Charts scored above the threshold."],
    ["val_nse", "Net signal expectancy", "Mean estimated net return of positive signals."],
    ["val_vtr_total_return", "Validation total return", "Portfolio change over the validation period. Not an annualised backtest return."],
    ["val_vtr_max_drawdown", "Validation max drawdown", "Within the validation simulation."],
    ["val_vtr_executed_trades", "Executed trades", "Fills after capital and exposure constraints."],
    ["val_vtr_signals_generated", "Signals generated", ""],
    ["val_vtr_signals_skipped", "Signals skipped", "Skipped by portfolio constraints."],
    ["val_vtr_winning_trades", "Winning trades", ""],
    ["val_vtr_losing_trades", "Losing trades", ""],
    ["val_vtr_profit_factor", "Profit factor", ""],
    ["val_vtr_sharpe", "Sharpe", "Recorded validation-period Sharpe. Not annualised here."],
    ["val_vtr_avg_exposure", "Average exposure", ""],
    ["val_vtr_avg_trade_return", "Average trade return", ""],
    ["val_signal_return_net", "Net signal return", ""],
    ["val_signal_costs", "Signal costs", ""],
  ];
  const out: EconFigure[] = [];
  for (const [key, label, note] of specs) {
    const raw = recorded(row, key);
    if (!isFiniteNum(raw) && raw !== 0) continue;
    if (!isFiniteNum(raw)) continue;
    const sharpe = key === "val_vtr_sharpe" || key === "val_vtr_profit_factor" || key === "val_vtr_avg_exposure" || key === "val_signal_return_net" || key === "val_signal_costs" || key === "val_vtr_avg_trade_return";
    out.push({
      id: key,
      label,
      value: sharpe ? fmtNum(raw, key === "val_signal_costs" || key === "val_signal_return_net" ? 4 : 2) : formatEpochMetric(key, raw),
      note: note || undefined,
      tone: (key === "val_asv" || key === "val_vtr") && raw < 0 ? "negative" : "neutral",
    });
  }
  const uncAsv = summary.asv?.unconditional_baseline?.unconditional_asv;
  const uncVtr = summary.vtr?.unconditional_baseline?.unconditional_vtr;
  if (isFiniteNum(uncAsv) && !out.some((f) => f.id === "unc-asv")) {
    out.splice(1, 0, {
      id: "unc-asv",
      label: "Unconditional ASV",
      value: `${fmtNum(uncAsv * 100, 2)}%/yr`,
      note: "Baseline recorded with the run.",
      tone: uncAsv < 0 ? "negative" : "neutral",
    });
  }
  if (isFiniteNum(uncVtr)) {
    out.splice(Math.min(out.length, 3), 0, {
      id: "unc-vtr",
      label: "Unconditional VTR",
      value: `${fmtNum(uncVtr * 100, 2)}%/yr`,
      note: "Baseline recorded with the run.",
      tone: uncVtr < 0 ? "negative" : "neutral",
    });
  }
  return out;
}

export function fmtMetricCell(r: MetricRow, v: number | null): string {
  if (v == null) return MISSING;
  return r.pct ? fmtPct(v, 1) : fmtNum(v, r.key === "roc_auc" || r.key === "pr_auc" ? 3 : 4);
}

export const METRIC_GROUPS: { id: string; title: string; keys: string[] }[] = [
  { id: "classification", title: "Classification", keys: ["accuracy", "balanced_accuracy", "precision", "recall", "f1"] },
  { id: "ranking", title: "Ranking", keys: ["roc_auc", "pr_auc"] },
  { id: "probability", title: "Probability quality", keys: ["log_loss", "brier"] },
];

export function groupedMetricRows(m: PartitionMetrics): { id: string; title: string; rows: MetricRow[] }[] {
  const rows = metricRows(m);
  return METRIC_GROUPS.map((g) => ({
    id: g.id,
    title: g.title,
    rows: rows.filter((r) => g.keys.includes(r.key)),
  })).filter((g) => g.rows.length);
}

export { baselineTag, findings, metricRows, selectionName };

export function pilotSessionPath(id: string): string {
  return `/tools/trainer/runs/${encodeURIComponent(id)}`;
}

export function classicSessionPath(id: string): string {
  return `/tools/trainer/runs/${encodeURIComponent(id)}`;
}
