import type { AnalyticsPeriod } from "@/lib/api";

const CCY_KEY = "convolve.fleet.currency";
const PERIOD_KEY = "convolve.fleet.period";
const PERIODS: AnalyticsPeriod[] = ["7D", "30D", "90D", "ALL"];

export function readFleetCurrency(): string | null {
  try {
    return sessionStorage.getItem(CCY_KEY);
  } catch {
    return null;
  }
}

export function writeFleetCurrency(currency: string | null): void {
  try {
    if (currency) sessionStorage.setItem(CCY_KEY, currency);
  } catch {
    /* private mode */
  }
}

export function readFleetPeriod(): AnalyticsPeriod {
  try {
    const raw = sessionStorage.getItem(PERIOD_KEY);
    return PERIODS.includes(raw as AnalyticsPeriod) ? (raw as AnalyticsPeriod) : "ALL";
  } catch {
    return "ALL";
  }
}

export function writeFleetPeriod(period: AnalyticsPeriod): void {
  try {
    sessionStorage.setItem(PERIOD_KEY, period);
  } catch {
    /* private mode */
  }
}

export function fleetHref(currency?: string | null, period?: AnalyticsPeriod | null): string {
  const q = new URLSearchParams();
  if (currency) q.set("currency", currency);
  if (period) q.set("period", period);
  const qs = q.toString();
  return qs ? `/tools/deploy/fleet?${qs}` : "/tools/deploy/fleet";
}
