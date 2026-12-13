/** Planning arithmetic shared by the configuration form. The backend repeats these checks and is authoritative. */

export const MAX_COMBINATIONS = 125_000;
export const SPREAD_PCT = 0.01;
export const AXIS_DECIMALS = 10;

export type ObjectiveKey = "max_cagr" | "max_sharpe" | "max_winrate" | "min_drawdown";

export const OBJECTIVE_COPY: Record<ObjectiveKey, { label: string; direction: string; detail: string }> = {
  max_cagr: {
    label: "Compounded CAGR",
    direction: "Maximise",
    detail: "Compounded annual growth of label-payoff equity. Expiries contribute a barrier return of 0. Not a mark-to-market return.",
  },
  max_sharpe: {
    label: "Trade-level Sharpe",
    direction: "Maximise",
    detail: "Mean of counted-exit returns divided by their standard deviation, times the square root of counted trades per calendar year. Not a daily portfolio Sharpe, and not scaled by the square root of 252. Expiries are excluded.",
  },
  max_winrate: {
    label: "Take-profit share",
    direction: "Maximise",
    detail: "Take-profit exits divided by take-profit and stop exits. Expiries are not included.",
  },
  min_drawdown: {
    label: "Realised linear drawdown",
    direction: "Minimise",
    detail: "Deepest drop of realised linear equity. Not a compounded mark-to-market drawdown.",
  },
};

export function horizonCount(min: number, max: number): number {
  if (!Number.isInteger(min) || !Number.isInteger(max) || max < min) return 0;
  return max - min + 1;
}

export function combinationCount(tpSteps: number, slSteps: number, horizonMin: number, horizonMax: number): number {
  if (!Number.isInteger(tpSteps) || !Number.isInteger(slSteps) || tpSteps < 1 || slSteps < 1) return 0;
  return tpSteps * slSteps * horizonCount(horizonMin, horizonMax);
}

export function roundTripPct(feePerSidePct: number): number {
  return 2 * feePerSidePct + SPREAD_PCT;
}

/** Mirrors numpy.linspace endpoint inclusion and the backend duplicate check. */
export function axisIsDistinct(minPct: number, maxPct: number, steps: number): boolean {
  if (!(minPct > 0) || !(maxPct > minPct) || !Number.isInteger(steps) || steps < 2) return false;
  const lo = minPct / 100;
  const hi = maxPct / 100;
  const seen = new Set<number>();
  for (let i = 0; i < steps; i++) {
    const value = lo + ((hi - lo) * i) / (steps - 1);
    seen.add(Math.round(value * 10 ** AXIS_DECIMALS) / 10 ** AXIS_DECIMALS);
  }
  return seen.size === steps;
}

export function searchSizeMessage(count: number): string | null {
  if (count > MAX_COMBINATIONS) {
    return `This search has ${count.toLocaleString("en-US")} combinations. The maximum is ${MAX_COMBINATIONS.toLocaleString("en-US")}. Reduce the step counts or the horizon range. The ranges are not reduced automatically.`;
  }
  return null;
}
