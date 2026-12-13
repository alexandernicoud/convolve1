import type { ReviewRun } from "@/lib/api";

/** Tool keys used in the Overview activity chart (stacked). */
export const ACTIVITY_TOOLS = [
  { key: "training-chart-generator", label: "Generator" },
  { key: "trainer", label: "Trainer" },
  { key: "backtester", label: "Backtester" },
  { key: "analysis", label: "Analysis" },
  { key: "labeling-optimizer", label: "Labeling Optimizer" },
  { key: "testdata", label: "Test Dataset Generator" },
] as const;

export type ActivityToolKey = (typeof ACTIVITY_TOOLS)[number]["key"];

export type ActivityPeriod = 7 | 30 | 90;

export interface ActivityDayRow {
  date: string; // YYYY-MM-DD
  label: string;
  total: number;
  "training-chart-generator": number;
  trainer: number;
  backtester: number;
  analysis: number;
  "labeling-optimizer": number;
  testdata: number;
  other: number;
}

export interface ActivityPeriodStats {
  initiated: number;
  completed: number;
  /** Sum of duration_s for runs that have it; null when none recorded. */
  computeSeconds: number | null;
  /** Succeeded / initiated in period; null when initiated is 0. */
  completionRate: number | null;
  days: ActivityDayRow[];
}

function dayKey(ts: number): string {
  const d = new Date(ts * 1000);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function emptyDay(date: string): ActivityDayRow {
  return {
    date,
    label: date.slice(5),
    total: 0,
    "training-chart-generator": 0,
    trainer: 0,
    backtester: 0,
    analysis: 0,
    "labeling-optimizer": 0,
    testdata: 0,
    other: 0,
  };
}

/** Build daily stacked counts and period stats from persisted run timestamps. */
export function buildActivityStats(runs: ReviewRun[], periodDays: ActivityPeriod, nowMs = Date.now()): ActivityPeriodStats {
  const end = new Date(nowMs);
  end.setHours(23, 59, 59, 999);
  const start = new Date(end);
  start.setDate(start.getDate() - (periodDays - 1));
  start.setHours(0, 0, 0, 0);
  const startSec = start.getTime() / 1000;
  const endSec = end.getTime() / 1000;

  const byDay = new Map<string, ActivityDayRow>();
  for (let i = 0; i < periodDays; i++) {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    const key = dayKey(d.getTime() / 1000);
    byDay.set(key, emptyDay(key));
  }

  let initiated = 0;
  let completed = 0;
  let computeSeconds = 0;
  let hasDuration = false;

  for (const r of runs) {
    const ts = r.created_at;
    if (ts == null || ts < startSec || ts > endSec) continue;
    initiated += 1;
    if (r.status === "succeeded") completed += 1;
    if (typeof r.duration_s === "number" && Number.isFinite(r.duration_s) && r.duration_s >= 0) {
      computeSeconds += r.duration_s;
      hasDuration = true;
    }
    const key = dayKey(ts);
    const row = byDay.get(key);
    if (!row) continue;
    row.total += 1;
    const tool = r.tool;
    if (tool === "training-chart-generator") row["training-chart-generator"] += 1;
    else if (tool === "trainer") row.trainer += 1;
    else if (tool === "backtester") row.backtester += 1;
    else if (tool === "analysis") row.analysis += 1;
    else if (tool === "labeling-optimizer") row["labeling-optimizer"] += 1;
    else if (tool === "testdata") row.testdata += 1;
    else row.other += 1;
  }

  return {
    initiated,
    completed,
    computeSeconds: hasDuration ? computeSeconds : null,
    completionRate: initiated > 0 ? completed / initiated : null,
    days: [...byDay.values()],
  };
}

export function formatComputeTime(seconds: number | null): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds <= 0) return "—";
  if (seconds < 60) return `${Math.round(seconds)}s`;
  if (seconds < 3600) return `${(seconds / 60).toFixed(seconds < 600 ? 1 : 0)}m`;
  const h = seconds / 3600;
  return `${h.toFixed(h < 10 ? 1 : 0)}h`;
}

export function formatBytes(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n) || n <= 0) return "—";
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}
