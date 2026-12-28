/**
 * BT-03 — Pure descriptive temporal analytics for historical model predictions.
 *
 * Key scientific contracts:
 * - Rolling windows operate strictly over the selected asset's actual historical bars (30 / 60 / 90 bars),
 *   never calendar days or last-N positive signals.
 * - Zero valid positive predictions in a window yields `precision: null` (never 0%).
 * - Local Label 1 base rate uses the exact same trailing bar window and includes BOTH positive and
 *   negative validly labelled eligible predictions.
 * - Purged observations and unresolved/missing outcomes are strictly excluded from precision and base-rate denominators.
 * - Low-sample windows (< LOW_SAMPLE_MIN_SIGNALS valid positive signals) are explicitly flagged.
 * - All metrics are retrospective descriptive analytics; they never alter official backtest results or thresholds.
 */
import type { SignalBar, SignalObservation } from "./api";

export const ROLLING_BAR_WINDOWS = [30, 60, 90] as const;
export type RollingBarWindow = (typeof ROLLING_BAR_WINDOWS)[number];

/** Documented low-sample display threshold for rolling precision windows. */
export const LOW_SAMPLE_MIN_SIGNALS = 10;

export interface RollingTimelinePoint {
  date: string;
  close: number;
  barIndex: number;
  /** True once a full trailing `windowBars` window of asset bars is available. */
  windowComplete: boolean;
  /** Trailing-window counts across eligible (non-purged) observations. */
  eligibleEvaluated: number;
  validLabelled: number;
  actualPositives: number;
  predictedPositives: number;
  validPredictedPositives: number;
  correctPositives: number;
  executedSignals: number;
  skippedSignals: number;
  /** Retrospective precision = correctPositives / validPredictedPositives (null when denominator === 0). */
  rollingPrecision: number | null;
  /** Split series for visual distinction: solid precision when >= LOW_SAMPLE_MIN_SIGNALS, muted when low-sample. */
  rollingPrecisionSufficient: number | null;
  rollingPrecisionLowSample: number | null;
  lowSample: boolean;
  /** Local evaluated Label 1 base rate = actualPositives / validLabelled (null when denominator === 0). */
  localBaseRate: number | null;
  /** Positive prediction rate = predictedPositives / eligibleEvaluated (null when denominator === 0). */
  positiveRate: number | null;
  /** Executed / skipped positive signals specifically on THIS bar date (for stacked daily activity). */
  barExecuted: number;
  barSkipped: number;
  barPositive: number;
}

export function computeRollingSeries(
  bars: SignalBar[],
  observations: SignalObservation[],
  windowBars: RollingBarWindow,
): RollingTimelinePoint[] {
  if (!bars.length) return [];

  const obsByDate = new Map<string, SignalObservation[]>();
  for (const o of observations) {
    if (!o.date) continue;
    const list = obsByDate.get(o.date);
    if (list) list.push(o);
    else obsByDate.set(o.date, [o]);
  }

  // Per-bar additive counters for O(N) sliding window computation.
  const n = bars.length;
  const elig = new Int32Array(n);
  const validLbl = new Int32Array(n);
  const actPos = new Int32Array(n);
  const predPos = new Int32Array(n);
  const validPredPos = new Int32Array(n);
  const corrPos = new Int32Array(n);
  const exec = new Int32Array(n);
  const skip = new Int32Array(n);

  for (let i = 0; i < n; i++) {
    const dayObs = obsByDate.get(bars[i].date);
    if (!dayObs) continue;
    for (const o of dayObs) {
      if (o.purged) continue;
      elig[i] += 1;
      const hasValidLabel = o.actual_label === 0 || o.actual_label === 1;
      if (hasValidLabel) {
        validLbl[i] += 1;
        if (o.actual_label === 1) actPos[i] += 1;
      }
      if (o.predicted_positive) {
        predPos[i] += 1;
        if (hasValidLabel) {
          validPredPos[i] += 1;
          if (o.actual_label === 1) corrPos[i] += 1;
        }
        if (o.execution_status === "executed") exec[i] += 1;
        else if (o.execution_status === "skipped") skip[i] += 1;
      }
    }
  }

  const out: RollingTimelinePoint[] = new Array(n);
  let sElig = 0;
  let sValidLbl = 0;
  let sActPos = 0;
  let sPredPos = 0;
  let sValidPredPos = 0;
  let sCorrPos = 0;
  let sExec = 0;
  let sSkip = 0;

  for (let i = 0; i < n; i++) {
    sElig += elig[i];
    sValidLbl += validLbl[i];
    sActPos += actPos[i];
    sPredPos += predPos[i];
    sValidPredPos += validPredPos[i];
    sCorrPos += corrPos[i];
    sExec += exec[i];
    sSkip += skip[i];

    if (i >= windowBars) {
      const drop = i - windowBars;
      sElig -= elig[drop];
      sValidLbl -= validLbl[drop];
      sActPos -= actPos[drop];
      sPredPos -= predPos[drop];
      sValidPredPos -= validPredPos[drop];
      sCorrPos -= corrPos[drop];
      sExec -= exec[drop];
      sSkip -= skip[drop];
    }

    const windowComplete = i + 1 >= windowBars;
    const precision = windowComplete && sValidPredPos > 0 ? sCorrPos / sValidPredPos : null;
    const lowSample = windowComplete && sValidPredPos > 0 && sValidPredPos < LOW_SAMPLE_MIN_SIGNALS;
    const localBaseRate = windowComplete && sValidLbl > 0 ? sActPos / sValidLbl : null;
    const positiveRate = windowComplete && sElig > 0 ? sPredPos / sElig : null;

    out[i] = {
      date: bars[i].date,
      close: bars[i].close,
      barIndex: i,
      windowComplete,
      eligibleEvaluated: windowComplete ? sElig : 0,
      validLabelled: windowComplete ? sValidLbl : 0,
      actualPositives: windowComplete ? sActPos : 0,
      predictedPositives: windowComplete ? sPredPos : 0,
      validPredictedPositives: windowComplete ? sValidPredPos : 0,
      correctPositives: windowComplete ? sCorrPos : 0,
      executedSignals: windowComplete ? sExec : 0,
      skippedSignals: windowComplete ? sSkip : 0,
      rollingPrecision: precision,
      rollingPrecisionSufficient: precision != null && !lowSample ? precision : null,
      rollingPrecisionLowSample: precision != null && lowSample ? precision : null,
      lowSample,
      localBaseRate,
      positiveRate,
      barExecuted: exec[i],
      barSkipped: skip[i],
      barPositive: predPos[i],
    };
  }

  return out;
}

export interface SignalMarkerFilter {
  dateFrom?: string | null;
  dateTo?: string | null;
  execution: "all" | "executed" | "skipped";
  correctness: "all" | "correct" | "incorrect" | "unresolved";
  /** Optional visual-only score floor; never changes official recorded threshold or metrics. */
  minProb?: number | null;
}

export function inDateRange(date: string | null | undefined, dateFrom?: string | null, dateTo?: string | null): boolean {
  if (!date) return false;
  if (dateFrom && date < dateFrom) return false;
  if (dateTo && date > dateTo) return false;
  return true;
}

/**
 * Filter visible eligible positive signal markers according to UI inspection filters.
 * Purged observations are never included as ordinary positive signals.
 */
export function filterPositiveSignals(
  observations: SignalObservation[],
  filter: SignalMarkerFilter,
): SignalObservation[] {
  return observations.filter((o) => {
    if (o.purged || !o.predicted_positive) return false;
    if (!inDateRange(o.date, filter.dateFrom, filter.dateTo)) return false;
    if (filter.execution !== "all" && o.execution_status !== filter.execution) return false;
    if (filter.correctness !== "all" && o.correctness !== filter.correctness) return false;
    if (filter.minProb != null && Number.isFinite(filter.minProb)) {
      if (o.prob == null || o.prob < filter.minProb) return false;
    }
    return true;
  });
}

export interface PeriodSummary {
  dateFrom: string | null;
  dateTo: string | null;
  evaluatedObservations: number;
  validLabelled: number;
  actualPositives: number;
  positiveSignals: number;
  positiveRate: number | null;
  correctPositives: number;
  falsePositives: number;
  unresolvedPositives: number;
  purgedCount: number;
  precision: number | null;
  lowSample: boolean;
  localBaseRate: number | null;
  executedSignals: number;
  skippedSignals: number;
  skipReasons: { reason: string; count: number }[];
  /** Separate descriptive summary for executed trades triggered within the selected decision-date range. */
  triggeredTrades: {
    total: number;
    closed: number;
    openAtEnd: number;
    netWinners: number;
    winRate: number | null;
    totalNetPnl: number | null;
    meanNetReturn: number | null;
  };
}

export function computePeriodSummary(
  observations: SignalObservation[],
  dateFrom?: string | null,
  dateTo?: string | null,
): PeriodSummary {
  let evaluatedObservations = 0;
  let validLabelled = 0;
  let actualPositives = 0;
  let positiveSignals = 0;
  let correctPositives = 0;
  let falsePositives = 0;
  let unresolvedPositives = 0;
  let purgedCount = 0;
  let executedSignals = 0;
  let skippedSignals = 0;
  const reasonMap = new Map<string, number>();

  let tradesTotal = 0;
  let tradesClosed = 0;
  let tradesOpen = 0;
  let tradesWinners = 0;
  let pnlSum = 0;
  let pnlCount = 0;
  let retSum = 0;
  let retCount = 0;

  let minDate: string | null = null;
  let maxDate: string | null = null;

  for (const o of observations) {
    if (!inDateRange(o.date, dateFrom, dateTo)) continue;
    if (o.date) {
      if (minDate == null || o.date < minDate) minDate = o.date;
      if (maxDate == null || o.date > maxDate) maxDate = o.date;
    }
    if (o.purged) {
      purgedCount += 1;
      continue;
    }
    evaluatedObservations += 1;
    const valid = o.actual_label === 0 || o.actual_label === 1;
    if (valid) {
      validLabelled += 1;
      if (o.actual_label === 1) actualPositives += 1;
    }
    if (o.predicted_positive) {
      positiveSignals += 1;
      if (o.actual_label === 1) correctPositives += 1;
      else if (o.actual_label === 0) falsePositives += 1;
      else unresolvedPositives += 1;

      if (o.execution_status === "executed") {
        executedSignals += 1;
        if (o.trade) {
          tradesTotal += 1;
          if (o.trade.status === "closed") {
            tradesClosed += 1;
            if (typeof o.trade.net_pnl === "number" && Number.isFinite(o.trade.net_pnl)) {
              pnlSum += o.trade.net_pnl;
              pnlCount += 1;
              if (o.trade.net_pnl > 0) tradesWinners += 1;
            }
            if (typeof o.trade.net_return === "number" && Number.isFinite(o.trade.net_return)) {
              retSum += o.trade.net_return;
              retCount += 1;
            }
          } else {
            tradesOpen += 1;
          }
        }
      } else if (o.execution_status === "skipped") {
        skippedSignals += 1;
        const r = o.skip_reason || "unspecified";
        reasonMap.set(r, (reasonMap.get(r) ?? 0) + 1);
      }
    }
  }

  const validPositives = correctPositives + falsePositives;
  const skipReasons = [...reasonMap.entries()]
    .map(([reason, count]) => ({ reason, count }))
    .sort((a, b) => b.count - a.count);

  return {
    dateFrom: dateFrom || minDate,
    dateTo: dateTo || maxDate,
    evaluatedObservations,
    validLabelled,
    actualPositives,
    positiveSignals,
    positiveRate: evaluatedObservations > 0 ? positiveSignals / evaluatedObservations : null,
    correctPositives,
    falsePositives,
    unresolvedPositives,
    purgedCount,
    precision: validPositives > 0 ? correctPositives / validPositives : null,
    lowSample: validPositives > 0 && validPositives < LOW_SAMPLE_MIN_SIGNALS,
    localBaseRate: validLabelled > 0 ? actualPositives / validLabelled : null,
    executedSignals,
    skippedSignals,
    skipReasons,
    triggeredTrades: {
      total: tradesTotal,
      closed: tradesClosed,
      openAtEnd: tradesOpen,
      netWinners: tradesWinners,
      winRate: tradesClosed > 0 ? tradesWinners / tradesClosed : null,
      totalNetPnl: pnlCount > 0 ? pnlSum : null,
      meanNetReturn: retCount > 0 ? retSum / retCount : null,
    },
  };
}

export interface ScoreBinRow {
  label: string;
  lo: number;
  hi: number;
  evaluated: number;
  validLabelled: number;
  observedLabel1: number;
  observedRate: number | null;
  positiveSignals: number;
  executedSignals: number;
}

export interface ConfidenceAnalysis {
  correctPositive: { n: number; min: number | null; median: number | null; max: number | null };
  incorrectPositive: { n: number; min: number | null; median: number | null; max: number | null };
  bins: ScoreBinRow[];
}

function scoreStats(values: number[]): { n: number; min: number | null; median: number | null; max: number | null } {
  if (!values.length) return { n: 0, min: null, median: null, max: null };
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  const median = s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
  return { n: s.length, min: s[0], median, max: s[s.length - 1] };
}

/**
 * Empirical score distribution and score-bin observed frequency (NOT calibrated probability).
 */
export function computeConfidenceAnalysis(
  observations: SignalObservation[],
  dateFrom?: string | null,
  dateTo?: string | null,
): ConfidenceAnalysis {
  const corrScores: number[] = [];
  const incScores: number[] = [];

  const bins: ScoreBinRow[] = Array.from({ length: 10 }, (_, idx) => ({
    label: `${(idx / 10).toFixed(1)}–${((idx + 1) / 10).toFixed(1)}`,
    lo: idx / 10,
    hi: (idx + 1) / 10,
    evaluated: 0,
    validLabelled: 0,
    observedLabel1: 0,
    observedRate: null,
    positiveSignals: 0,
    executedSignals: 0,
  }));

  for (const o of observations) {
    if (o.purged || !inDateRange(o.date, dateFrom, dateTo)) continue;
    if (o.prob == null || !Number.isFinite(o.prob)) continue;
    const p = Math.min(1, Math.max(0, o.prob));
    const idx = Math.min(9, Math.floor(p * 10));
    const b = bins[idx];
    b.evaluated += 1;
    if (o.actual_label === 0 || o.actual_label === 1) {
      b.validLabelled += 1;
      if (o.actual_label === 1) b.observedLabel1 += 1;
    }
    if (o.predicted_positive) {
      b.positiveSignals += 1;
      if (o.execution_status === "executed") b.executedSignals += 1;
      if (o.actual_label === 1) corrScores.push(p);
      else if (o.actual_label === 0) incScores.push(p);
    }
  }

  for (const b of bins) {
    b.observedRate = b.validLabelled > 0 ? b.observedLabel1 / b.validLabelled : null;
  }

  return {
    correctPositive: scoreStats(corrScores),
    incorrectPositive: scoreStats(incScores),
    bins: bins.filter((b) => b.evaluated > 0),
  };
}

export const SKIP_REASON_LABELS: Record<string, string> = {
  symbol_position_open: "Position already open on symbol",
  already_open: "Position already open on symbol",
  max_positions_per_symbol: "Max simultaneous positions on symbol reached",
  max_concurrent_positions: "Max concurrent portfolio positions reached",
  insufficient_cash: "Insufficient available cash",
  max_exposure: "Max portfolio exposure reached",
  drawdown_halt: "Drawdown halt active",
  max_trades_per_day: "Daily trade limit reached",
  purged_by_leakage_audit: "Purged by leakage audit",
  no_entry_bar: "No entry bar available after decision",
};
