import type { InternalModel } from "@/lib/api";

/** IANA zones for daily run scheduling (same as backend zoneinfo). */
export const IANA_TIMEZONES = [
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Los_Angeles",
  "America/Toronto",
  "Europe/London",
  "Europe/Zurich",
  "Europe/Paris",
  "Asia/Tokyo",
  "Asia/Singapore",
  "Australia/Sydney",
  "UTC",
];

export const TIMEFRAMES = [
  { value: "1d", label: "Daily", bar: "daily bar" },
  { value: "1wk", label: "Weekly", bar: "weekly bar" },
  { value: "1mo", label: "Monthly", bar: "monthly bar" },
] as const;
export type Timeframe = (typeof TIMEFRAMES)[number]["value"];
export const isTimeframe = (v: unknown): v is Timeframe => TIMEFRAMES.some((t) => t.value === v);
export const SPAN_UNITS = ["days", "weeks", "months", "years"];

export const libraryKey = (m: InternalModel) => (m.kind === "trained" && m.training_run_id ? `run:${m.training_run_id}` : `model:${m.model_id}`);

export function libraryLabel(m: InternalModel): string {
  if (m.display_name) return m.display_name;
  const meta = [m.symbols, m.timeframe, m.take_profit_fraction != null ? `TP ${(m.take_profit_fraction * 100).toFixed(1)}%` : null]
    .filter(Boolean)
    .join(" · ");
  const base = m.name || m.model_id;
  return meta ? `${meta} — ${base}` : base;
}

export type Check = { label: string; state: "ok" | "warn" | "unknown"; detail: string };

/** Compares the deployment settings with what the library model recorded at training time. */
export function compatibilityChecks(
  m: InternalModel | null,
  s: { symbol: string; timeframe: string; imgSize: number; horizon: string; tp: string; sl: string },
): Check[] {
  if (!m) return [];
  const pct = (f: number) => +(f * 100).toFixed(2);
  const num = (v: string) => parseFloat(v.replace(",", "."));
  const symbols = (m.symbols ?? "").toUpperCase().split(/[\s,;]+/).filter(Boolean);
  const tf = TIMEFRAMES.find((t) => t.value === m.timeframe)?.label ?? m.timeframe;
  const missing = (label: string): Check => ({ label, state: "unknown", detail: "Not recorded for this model" });
  return [
    symbols.length
      ? symbols.includes(s.symbol)
        ? { label: "Asset", state: "ok", detail: `Trained on ${s.symbol}` }
        : { label: "Asset", state: "warn", detail: `Trained on ${m.symbols}; deploying on ${s.symbol}` }
      : missing("Asset"),
    m.timeframe
      ? m.timeframe === s.timeframe
        ? { label: "Bar size", state: "ok", detail: `${tf}, as trained` }
        : { label: "Bar size", state: "warn", detail: `Trained on ${tf} bars` }
      : missing("Bar size"),
    m.image_dimension
      ? m.image_dimension === s.imgSize
        ? { label: "Image size", state: "ok", detail: `${s.imgSize}px, as trained` }
        : { label: "Image size", state: "warn", detail: `Trained on ${m.image_dimension}px; set to ${s.imgSize}px` }
      : missing("Image size"),
    m.horizon_bars
      ? String(m.horizon_bars) === s.horizon.trim()
        ? { label: "Horizon", state: "ok", detail: `${m.horizon_bars} bars, as labelled` }
        : { label: "Horizon", state: "warn", detail: `Labels used ${m.horizon_bars} bars; set to ${s.horizon}` }
      : missing("Horizon"),
    m.take_profit_fraction && m.stop_loss_fraction
      ? pct(m.take_profit_fraction) === num(s.tp) && pct(m.stop_loss_fraction) === num(s.sl)
        ? { label: "TP / SL", state: "ok", detail: `+${s.tp}% / −${s.sl}%, as labelled` }
        : { label: "TP / SL", state: "warn", detail: `Labels used +${pct(m.take_profit_fraction)}% / −${pct(m.stop_loss_fraction)}%` }
      : missing("TP / SL"),
  ];
}
