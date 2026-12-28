/**
 * Human-readable, metadata-derived names for research artifacts.
 *
 * Display-name priority: user-defined display_name → meaningful given/auto name →
 * metadata-derived title → neutral fallback. Internal ids are never the primary
 * title when meaningful metadata exists; they remain secondary identifiers only.
 * Instrument pickers must use these helpers (see `src/features/research/`).
 */
import type { DatasetListItem, InternalModel, ReviewDataset, ReviewModel, ReviewRun } from "@/lib/api";
import { fracLabel, shortId } from "./format";

export const TOOL_LABELS: Record<string, string> = {
  backtester: "Backtest",
  "labeling-optimizer": "Label search",
  "training-chart-generator": "Generator",
  testdata: "Test set",
  trainer: "Training",
  analysis: "Analysis",
};

const OPAQUE_PATTERNS = [
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  /^[0-9a-f]{6,}$/i,
  /^model_\d{8}_\d{6}_[0-9a-f]+(\.keras)?$/i,
  /^dataset_\d{8}_\d{6}_[0-9a-f]+$/i,
  /^\d{8}_\d{6}_[0-9a-f]+$/i,
  /^lab_\d{8}_\d{6}_[0-9a-f]+$/i,
  /^training-dataset-.+\.zip$/i,
  /^generator run /i,
  /^generated:/i,
  /^\d+\s*imgs?$/i,
  /^(test|val|testset)_[a-z0-9._\-^]+_\d{4}-\d{2}-\d{2}$/i,
  /^testset_[0-9a-f]{6,}$/i,
];

export function isOpaqueName(name?: string | null): boolean {
  if (!name) return true;
  const n = name.trim();
  return OPAQUE_PATTERNS.some((re) => re.test(n));
}

export function formatSymbols(symbols?: string | null, max = 3): string | null {
  if (!symbols) return null;
  const list = String(symbols)
    .split(/[,\s]+/)
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);
  if (list.length === 0) return null;
  return list.length > max ? `${list.slice(0, max).join(",")}+${list.length - max}` : list.join(",");
}

export function labelingTag(tp?: number | null, sl?: number | null, horizon?: number | null): string | null {
  const t = fracLabel(tp);
  const s = fracLabel(sl);
  const parts: string[] = [];
  if (t != null || s != null) parts.push(`TP${t ?? "?"}/SL${s ?? "?"}`);
  if (horizon != null) parts.push(`H${horizon}`);
  return parts.length ? parts.join(" · ") : null;
}

const stripExt = (n: string) => n.replace(/\.(keras|h5|zip)$/i, "");

export interface AssetName {
  /** Primary label (user name, else metadata-derived, else cleaned machine name). */
  title: string;
  /** Metadata-derived label regardless of user rename, used as secondary line when renamed. */
  derived: string;
  /** True when no meaningful metadata exists and the title is an identifier fallback. */
  opaque: boolean;
}

function compose(parts: (string | null | undefined)[]): string {
  return parts.filter((p): p is string => !!p && p.trim().length > 0).join(" · ");
}

export function modelName(m: ReviewModel): AssetName {
  const meta = compose([
    formatSymbols(m.symbols),
    m.timeframe ? m.timeframe.toUpperCase() : null,
    labelingTag(m.take_profit_fraction, m.stop_loss_fraction, m.horizon_bars),
  ]);
  const machine = m.auto_name ?? (m.display_name ? null : m.name) ?? null;
  const cleanMachine = machine && !isOpaqueName(machine) ? stripExt(machine) : null;
  const kind = m.source === "uploaded" ? "Uploaded CNN" : "CNN";
  const derived = meta
    ? compose([meta, cleanMachine && cleanMachine.toLowerCase() !== "model" ? cleanMachine : kind])
    : cleanMachine
      ? compose([cleanMachine, kind])
      : `${kind} ${shortId(m.id)}`;
  return { title: m.display_name || derived, derived, opaque: !meta && !cleanMachine };
}

export function datasetName(d: ReviewDataset): AssetName {
  const display = d.display_name?.trim() || null;
  const userGiven = d.auto_name ?? (display ? null : d.name) ?? null;
  const given = userGiven && !isOpaqueName(userGiven) && userGiven !== d.dataset_id ? userGiven.trim() : null;
  const meta = compose([
    formatSymbols(d.symbols),
    d.timeframe ? d.timeframe.toUpperCase() : null,
    labelingTag(d.take_profit_fraction, d.stop_loss_fraction, d.horizon_bars),
  ]);
  const kind = d.kind === "test" ? "Test set" : d.kind === "training" ? "Training set" : "Dataset";
  const form = d.representation === "archive" ? "archive" : null;
  const derived = meta
    ? compose([meta, form ? `${kind} ${form}` : kind])
    : compose([kind, form, shortId(d.dataset_id || d.generator_run_id || d.id)]);
  const title = display || given || derived;
  return { title, derived, opaque: !display && !given && !meta };
}

function str(v: unknown): string | null {
  return typeof v === "string" && v ? v : v != null && typeof v !== "object" ? String(v) : null;
}

export function runName(r: ReviewRun, modelTitles?: Map<string, string>): AssetName {
  const tool = TOOL_LABELS[r.tool] || r.tool;
  const d = r.details || {};
  let ctx: string | null = null;
  if (r.tool === "backtester") {
    const model = r.links?.trainer_run_id || r.links?.model_id;
    const modelTitle = model ? modelTitles?.get(model) ?? `model ${shortId(model)}` : null;
    const symbol = r.backtest?.symbol ?? null;
    ctx = compose([
      symbol && modelTitle && modelTitle.toUpperCase().includes(String(symbol).toUpperCase()) ? null : symbol,
      modelTitle,
    ]);
  } else if (r.tool === "labeling-optimizer") {
    const c = r.optimizer?.config || {};
    ctx = compose([str(c.symbol), str(c.timeframe)?.toUpperCase(), c.start ? `${String(c.start).slice(0, 7)}→${String(c.end ?? "").slice(0, 7)}` : null]);
  } else if (r.tool === "training-chart-generator") {
    const c = r.generator?.config || {};
    ctx = compose([
      formatSymbols(str(c.symbols)),
      str(c.timeframe)?.toUpperCase(),
      labelingTag(c.takeProfitFraction as number, c.stopLossFraction as number, c.horizonBars as number),
    ]);
  } else if (r.tool === "trainer") {
    const mt = modelTitles?.get(r.id);
    ctx = mt ?? (str(d.model_name) ? stripExt(String(d.model_name)) : null);
  } else if (r.tool === "testdata") {
    ctx = compose([str(d.dataset_name), formatSymbols(str(d.symbols))]);
  } else if (r.tool === "analysis") {
    const model = r.links?.model_id || r.links?.trainer_run_id;
    ctx = model ? modelTitles?.get(model) ?? `model ${shortId(model)}` : null;
  }
  const derived = ctx ? `${tool} · ${ctx}` : `${tool} ${shortId(r.id)}`;
  const original = r.auto_name && !isOpaqueName(r.auto_name) ? r.auto_name : null;
  return { title: r.display_name || original || derived, derived, opaque: !ctx && !original };
}

/**
 * Picker label for a workspace model: user name, else original/auto name, else market + kind.
 * Immutable ids stay out of the primary label; callers may append them in titles.
 */
export function modelListLabel(
  m: Pick<
    InternalModel,
    | "display_name"
    | "auto_name"
    | "name"
    | "model_id"
    | "symbols"
    | "timeframe"
    | "kind"
    | "take_profit_fraction"
    | "stop_loss_fraction"
    | "horizon_bars"
  >,
): string {
  const named = [m.display_name, m.auto_name, m.name].find((n) => n && !isOpaqueName(stripExt(n)));
  const head = (m.display_name || named || (m.kind === "uploaded" ? "Uploaded CNN" : "CNN")).replace(/\.keras$/i, "");
  const market = [formatSymbols(m.symbols), m.timeframe ? m.timeframe.toUpperCase() : null].filter(Boolean).join(" ");
  const labels = labelingTag(m.take_profit_fraction, m.stop_loss_fraction, m.horizon_bars);
  return [head, head === market ? null : market || null, labels].filter(Boolean).join(" · ");
}

/**
 * Picker label for a dataset folder: name or market, period, size and kind. The id is left out;
 * callers put it in the option's title or a details view.
 */
export function datasetListLabel(d: Pick<DatasetListItem, "name" | "display_name" | "auto_name" | "symbols" | "timeframe" | "period_start" | "period_end" | "total_images" | "kind">): string {
  const market = [formatSymbols(d.symbols), d.timeframe].filter(Boolean).join(" ");
  const named = [d.display_name, d.auto_name, d.name].find((n) => n && !isOpaqueName(n));
  const head = d.display_name || named || market || "Chart dataset";
  const period = d.period_start && d.period_end ? `${String(d.period_start).slice(0, 10)} → ${String(d.period_end).slice(0, 10)}` : null;
  const size = d.total_images ? `${d.total_images.toLocaleString("en-US")} charts` : null;
  const kind = d.kind === "test" ? "test set" : d.kind === "training" ? "training set" : null;
  return [head, head === market ? null : market || null, period, size, kind].filter(Boolean).join(" · ");
}

/**
 * Append a stable short-id suffix to titles shared by more than one asset so no two
 * rows read identically. Ordinals are avoided: they would imply a version order.
 */
export function disambiguate<T extends { id: string }>(items: T[], title: (t: T) => string): Map<string, string> {
  const groups = new Map<string, T[]>();
  for (const it of items) {
    const t = title(it);
    const g = groups.get(t);
    if (g) g.push(it);
    else groups.set(t, [it]);
  }
  const out = new Map<string, string>();
  for (const [t, group] of groups) {
    if (group.length === 1) out.set(group[0].id, t);
    else for (const it of group) out.set(it.id, `${t} · ${shortId(it.id, 4)}`);
  }
  return out;
}
