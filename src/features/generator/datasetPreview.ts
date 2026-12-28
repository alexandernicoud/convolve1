/**
 * GEN-01 — Pre-generation dataset distribution state machine, cache keys, and scientific notices.
 *
 * Keeps natural candidate population strictly separate from planned generated output,
 * separates natural-population configuration parameters from sampling-only parameters,
 * and reuses the established scarcity thresholds (< 20% warning, < 5% problem) from health.ts.
 */
import type { BalanceMode, ChartEstimate, NaturalDistribution, Timeframe, VolumeMode } from "./plan";

/** Above this symbol count, preview requires explicit user initiation to avoid heavy silent fetches. */
export const AUTO_PREVIEW_SYMBOL_LIMIT = 8;

export const RARE_WARNING_RATIO = 0.2;
export const RARE_PROBLEM_RATIO = 0.05;

export interface PreviewConfigSnapshot {
  symbols: string[];
  timeframe: Timeframe;
  timespanUnit: string;
  timespanCount: number;
  horizonBars: number;
  takeProfitFraction: number;
  stopLossFraction: number;
  useCandles: boolean;
  volumeMode: VolumeMode;
  effectiveEndIso: string;
  trainingStartIso: string;
  extendHistory: boolean;
  researchFloorIso: string | null;
  chartsPerLabel: number;
  balanceMode: BalanceMode;
}

/**
 * Parameters that determine the eligible natural candidate population.
 * Changing chartsPerLabel, balanceMode, imageDimension, or datasetName does NOT change this key.
 */
export function naturalConfigKey(cfg: PreviewConfigSnapshot): string {
  const syms = cfg.symbols.map((s) => s.trim().toUpperCase()).filter(Boolean).join(",");
  return JSON.stringify([
    syms,
    cfg.timeframe,
    cfg.timespanUnit.toLowerCase(),
    cfg.timespanCount,
    cfg.horizonBars,
    cfg.takeProfitFraction,
    cfg.stopLossFraction,
    cfg.useCandles,
    cfg.volumeMode,
    cfg.effectiveEndIso,
    cfg.volumeMode === "by_period" ? cfg.trainingStartIso : "",
    cfg.volumeMode === "by_period" ? cfg.extendHistory : false,
    cfg.researchFloorIso ?? "",
  ]);
}

/** Parameters that only affect output sampling & balancing, not natural candidate eligibility. */
export function samplingConfigKey(cfg: PreviewConfigSnapshot): string {
  return JSON.stringify([cfg.chartsPerLabel, cfg.balanceMode]);
}

/** Full key covering both natural candidate population and planned output sampling. */
export function fullEstimateKey(cfg: PreviewConfigSnapshot): string {
  return `${naturalConfigKey(cfg)}|${samplingConfigKey(cfg)}`;
}

export type DatasetPreviewStatus =
  | "incomplete"
  | "manual_required"
  | "calculating"
  | "stale"
  | "updating_sampling"
  | "unavailable"
  | "ready";

export interface ResolvedNatural {
  eligible: number;
  label1: number;
  label0: number;
  label1Pct: number | null;
  label0Pct: number | null;
  excludedIncomplete: number;
  excludedInvalid: number;
  excludedTotal: number;
  invalidBars: number;
  decisionBars: number;
  rawBars: number;
  earliestObservation: string | null;
  earliestDecision: string | null;
  latestDecision: string | null;
  isFullPopulation: boolean;
  perSymbol: NaturalDistribution["per_symbol"];
}

export function resolveNaturalDistribution(estimate: ChartEstimate): ResolvedNatural {
  const nat = estimate.natural;
  if (nat) {
    return {
      eligible: nat.eligible_observations,
      label1: nat.label1_count,
      label0: nat.label0_count,
      label1Pct: nat.label1_pct,
      label0Pct: nat.label0_pct,
      excludedIncomplete: nat.excluded_incomplete_horizon,
      excludedInvalid: nat.excluded_invalid_windows,
      excludedTotal: nat.excluded_total,
      invalidBars: nat.invalid_bars,
      decisionBars: nat.decision_bars,
      rawBars: nat.raw_bars,
      earliestObservation: nat.earliest_observation,
      earliestDecision: nat.earliest_decision,
      latestDecision: nat.latest_decision,
      isFullPopulation: true,
      perSymbol: nat.per_symbol ?? [],
    };
  }
  const eligible = estimate.label0_found + estimate.label1_found;
  return {
    eligible,
    label1: estimate.label1_found,
    label0: estimate.label0_found,
    label1Pct: eligible > 0 ? Math.round((10000 * estimate.label1_found) / eligible) / 100 : null,
    label0Pct: eligible > 0 ? Math.round((10000 * estimate.label0_found) / eligible) / 100 : null,
    excludedIncomplete: estimate.incomplete_horizon,
    excludedInvalid: estimate.invalid_windows,
    excludedTotal: estimate.incomplete_horizon + estimate.invalid_windows,
    invalidBars: estimate.invalid_bars,
    decisionBars: estimate.decision_bars,
    rawBars: estimate.raw_bars,
    earliestObservation: estimate.earliest_observation,
    earliestDecision: null,
    latestDecision: null,
    isFullPopulation: false,
    perSymbol: [],
  };
}

export interface PreviewStateInput {
  configValid: boolean;
  symbolCount: number;
  loading: boolean;
  error: string | null;
  estimate: ChartEstimate | null;
  currentNaturalKey: string;
  currentFullKey: string;
  estimateNaturalKey: string | null;
  estimateFullKey: string | null;
  manualRequired: boolean;
}

export interface DerivedPreviewState {
  status: DatasetPreviewStatus;
  naturalCurrent: boolean;
  plannedCurrent: boolean;
  noEligible: boolean;
  noPositive: boolean;
}

export function derivePreviewState(input: PreviewStateInput): DerivedPreviewState {
  if (!input.configValid || input.symbolCount === 0) {
    return { status: "incomplete", naturalCurrent: false, plannedCurrent: false, noEligible: false, noPositive: false };
  }

  const hasEst = Boolean(input.estimate?.ok);
  const naturalCurrent = hasEst && input.estimateNaturalKey === input.currentNaturalKey;
  const plannedCurrent = hasEst && input.estimateFullKey === input.currentFullKey;
  const nat = hasEst && input.estimate ? resolveNaturalDistribution(input.estimate) : null;
  const noEligible = Boolean(naturalCurrent && nat && nat.eligible === 0);
  const noPositive = Boolean(naturalCurrent && nat && nat.eligible > 0 && nat.label1 === 0);

  if (plannedCurrent) {
    return { status: "ready", naturalCurrent: true, plannedCurrent: true, noEligible, noPositive };
  }
  if (input.error && !input.loading) {
    return { status: "unavailable", naturalCurrent: false, plannedCurrent: false, noEligible: false, noPositive: false };
  }
  if (input.manualRequired && !input.loading) {
    return {
      status: hasEst ? "stale" : "manual_required",
      naturalCurrent,
      plannedCurrent: false,
      noEligible,
      noPositive,
    };
  }
  if (naturalCurrent && !plannedCurrent) {
    return { status: "updating_sampling", naturalCurrent: true, plannedCurrent: false, noEligible, noPositive };
  }
  if (hasEst && !naturalCurrent) {
    return { status: "stale", naturalCurrent: false, plannedCurrent: false, noEligible: false, noPositive: false };
  }
  if (input.loading) {
    return { status: "calculating", naturalCurrent: false, plannedCurrent: false, noEligible: false, noPositive: false };
  }
  return { status: "unavailable", naturalCurrent: false, plannedCurrent: false, noEligible: false, noPositive: false };
}

export type PreviewNoticeSeverity = "problem" | "warning" | "info";

export interface PreviewNotice {
  id: string;
  severity: PreviewNoticeSeverity;
  title: string;
  detail: string;
}

export function buildPreviewNotices(estimate: ChartEstimate): PreviewNotice[] {
  const notices: PreviewNotice[] = [];
  const nat = resolveNaturalDistribution(estimate);

  if (estimate.failed_symbols.length > 0) {
    notices.push({
      id: "failed-symbols",
      severity: "problem",
      title: `Market data unavailable for ${estimate.failed_symbols.join(", ")}`,
      detail: "These symbols returned no usable history and contribute no candidate observations.",
    });
  }

  if (nat.eligible === 0) {
    notices.push({
      id: "no-eligible",
      severity: "problem",
      title: "No eligible observations under these settings",
      detail:
        nat.excludedTotal > 0
          ? `${nat.excludedTotal.toLocaleString()} candidate windows were excluded (${nat.excludedIncomplete.toLocaleString()} incomplete horizon, ${nat.excludedInvalid.toLocaleString()} invalid/missing prices).`
          : "No complete lookback + forward horizon windows exist inside the permitted period.",
    });
    return notices;
  }

  if (nat.label1 === 0) {
    notices.push({
      id: "no-label1",
      severity: "problem",
      title: "No eligible Label 1 observations found",
      detail: `Across ${nat.eligible.toLocaleString()} eligible observations, take-profit was never reached before stop-loss within the horizon. Balanced generation will produce 0 Label 1 charts.`,
    });
  } else if (nat.label0 === 0) {
    notices.push({
      id: "no-label0",
      severity: "problem",
      title: "No eligible Label 0 observations found",
      detail: `All ${nat.eligible.toLocaleString()} eligible observations resolved as Label 1. A binary classifier cannot train on a single class.`,
    });
  } else {
    const r1 = nat.label1 / nat.eligible;
    const rare = Math.min(r1, 1 - r1);
    if (rare < RARE_WARNING_RATIO) {
      const rareIs1 = r1 < 0.5;
      const rareLabel = rareIs1 ? "Label 1" : "Label 0";
      const rareCount = rareIs1 ? nat.label1 : nat.label0;
      notices.push({
        id: "scarcity",
        severity: rare < RARE_PROBLEM_RATIO ? "problem" : "warning",
        title: `${rareLabel} is scarce: ${(rare * 100).toFixed(1)}% of eligible history (${rareCount.toLocaleString()} of ${nat.eligible.toLocaleString()})`,
        detail:
          estimate.balance_mode === "match_minority"
            ? `Natural frequency is highly imbalanced. Balanced 50 / 50 mode under-samples the larger class without duplicating observations, limiting output to ${estimate.final_total.toLocaleString()} charts.`
            : `Natural frequency is highly imbalanced. Keep-all mode preserves the skewed natural split (${estimate.final_label1.toLocaleString()} Label 1 / ${estimate.final_label0.toLocaleString()} Label 0).`,
      });
    }
  }

  if (!estimate.fulfilled) {
    notices.push({
      id: "infeasible",
      severity: estimate.final_total < estimate.requested_total * 0.5 ? "problem" : "warning",
      title: `Requested ${estimate.requested_total.toLocaleString()} exceeds feasible ${estimate.final_total.toLocaleString()} charts`,
      detail: `${estimate.limit?.message ?? "Available unique observations in the permitted period cannot fill the requested target."} The generator creates one chart per unique observation and does not sample with replacement.`,
    });
  }

  if (estimate.balance_mode === "match_minority" && estimate.removed_for_balance > 0) {
    notices.push({
      id: "trimming",
      severity: "info",
      title: `${estimate.removed_for_balance.toLocaleString()} majority-class charts trimmed for 50 / 50 balance`,
      detail: `Planned output balances ${estimate.final_label1.toLocaleString()} Label 1 and ${estimate.final_label0.toLocaleString()} Label 0 charts by under-sampling the larger class. This balanced 50 / 50 ratio is a sampling choice, not the natural historical frequency.`,
    });
  }

  // Per-asset scarcity notice for multi-asset configurations
  if (nat.perSymbol.length > 1) {
    const scarceAssets = nat.perSymbol.filter((s) => {
      if (s.eligible_observations <= 0) return true;
      const share1 = s.label1_count / s.eligible_observations;
      return s.label1_count === 0 || Math.min(share1, 1 - share1) < RARE_PROBLEM_RATIO;
    });
    if (scarceAssets.length > 0 && scarceAssets.length < nat.perSymbol.length) {
      const names = scarceAssets
        .slice(0, 4)
        .map((s) => `${s.symbol} (${s.label1_count} L1)`)
        .join(", ");
      notices.push({
        id: "asset-scarcity",
        severity: "warning",
        title: `${scarceAssets.length} of ${nat.perSymbol.length} assets have severe class scarcity`,
        detail: `${names}${scarceAssets.length > 4 ? "…" : ""}. Expand per-asset distribution for symbol-level frequencies.`,
      });
    }
  }

  return notices;
}

export interface PreflightSummarySnapshot {
  recorded_at: string;
  source: "market_data";
  methodology: string;
  end_date: string;
  start_date: string | null;
  natural: {
    eligible_observations: number;
    label1_count: number;
    label0_count: number;
    label1_pct: number | null;
    label0_pct: number | null;
    excluded_incomplete_horizon: number;
    excluded_invalid_windows: number;
  };
  planned: {
    requested_total: number;
    final_total: number;
    final_label0: number;
    final_label1: number;
    removed_for_balance: number;
    balance_mode: BalanceMode;
    fulfilled: boolean;
  };
}

export function buildPreflightSnapshot(estimate: ChartEstimate): PreflightSummarySnapshot {
  const nat = resolveNaturalDistribution(estimate);
  return {
    recorded_at: new Date().toISOString(),
    source: "market_data",
    methodology: estimate.sampling?.methodology ?? "LABEL_METHOD_V2",
    end_date: estimate.end_date,
    start_date: estimate.start_date,
    natural: {
      eligible_observations: nat.eligible,
      label1_count: nat.label1,
      label0_count: nat.label0,
      label1_pct: nat.label1Pct,
      label0_pct: nat.label0Pct,
      excluded_incomplete_horizon: nat.excludedIncomplete,
      excluded_invalid_windows: nat.excludedInvalid,
    },
    planned: {
      requested_total: estimate.requested_total,
      final_total: estimate.final_total,
      final_label0: estimate.final_label0,
      final_label1: estimate.final_label1,
      removed_for_balance: estimate.removed_for_balance,
      balance_mode: estimate.balance_mode,
      fulfilled: estimate.fulfilled,
    },
  };
}

/**
 * Simple bounded LRU cache for frontend estimate responses keyed by fullEstimateKey.
 */
export class EstimateCache {
  private readonly max: number;
  private readonly map = new Map<string, ChartEstimate>();

  constructor(max = 32) {
    this.max = max;
  }

  get(key: string): ChartEstimate | undefined {
    const val = this.map.get(key);
    if (!val) return undefined;
    this.map.delete(key);
    this.map.set(key, val);
    return val;
  }

  set(key: string, value: ChartEstimate): void {
    if (this.map.has(key)) this.map.delete(key);
    else if (this.map.size >= this.max) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }
    this.map.set(key, value);
  }

  clear(): void {
    this.map.clear();
  }
}
