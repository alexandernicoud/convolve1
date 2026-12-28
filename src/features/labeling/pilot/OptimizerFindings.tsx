import { useState, type ReactNode } from "react";
import { BalancedRows, focusRing, MetricStrip, workspaceSurface, type WorkspaceMetric } from "@/features/workspace";
import { WorkspaceInfo } from "@/features/workspace/info";
import { cx } from "@/features/review/components/primitives";
import {
  cellProfile,
  fmtFrac,
  fmtPct,
  formatScore,
  LEGACY_SCORE,
  nearestIndex,
  REGION_COPY,
  type Audit,
  type ConclusionItem,
  type Neighbourhood,
  type ScoreMeta,
  type Surface,
  type Tone,
} from "../lib";
import { Disclosure } from "../ui";
import { useResults, type Metrics } from "../state";

const DOT: Record<Tone, string> = {
  bad: "bg-[#FCA5A5]",
  warn: "bg-[#FCD34D]",
  neutral: "bg-[#FAFAFA]/35",
  good: "bg-[#A6ECC8]",
};

const TONE_INK: Record<Tone, string> = {
  bad: "text-[#FCA5A5]",
  warn: "text-[#FCD34D]",
  neutral: "text-[#FAFAFA]/70",
  good: "text-[#A6ECC8]",
};

const FIELD_LABEL: Record<string, string> = {
  timeframe: "Timeframe",
  tp_min_pct: "Take-profit minimum",
  tp_max_pct: "Take-profit maximum",
  sl_min_pct: "Stop-loss minimum",
  sl_max_pct: "Stop-loss maximum",
  horizon_min: "Horizon minimum",
  horizon_max: "Horizon maximum",
  grid_tp_steps: "Take-profit steps",
  grid_sl_steps: "Stop-loss steps",
  fee_rate_pct: "Fee per side",
  min_trades: "Minimum trades",
  objective: "Objective",
};

type Pictured = {
  id: string;
  title: string;
  tone: Tone;
  value: string;
  kicker?: string;
  caption: string;
  visual?: ReactNode;
  evidence?: ReactNode;
};

function finite(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function recorded(v: unknown): number | null {
  return finite(v) ? v : null;
}

function scoreMeta(audit: Audit): ScoreMeta {
  const kind = audit.objective.kind;
  const unit = audit.objective.unit;
  if ((kind === "cagr" || kind === "sharpe" || kind === "win_rate" || kind === "drawdown") && (unit === "percent" || unit === "ratio" || unit === "fraction")) {
    return { label: audit.objective.short ?? audit.objective.label, unit, kind, lower_is_better: audit.objective.direction === "ascending", definition: audit.objective.definition };
  }
  return LEGACY_SCORE;
}

function objectiveFigure(audit: Audit | null, metrics: Metrics | null): { text: string; negative: boolean } {
  const best = audit?.best ?? null;
  const legacy = !audit?.engine_version;
  const cagr = best?.cagr_pct ?? recorded(metrics?.best_cagr);
  if (audit && !legacy && best && best.objective_value != null) {
    const meta = scoreMeta(audit);
    const negative = (meta.kind === "cagr" || meta.kind === "sharpe") && best.objective_value < 0;
    return { text: formatScore(meta, best.objective_value), negative };
  }
  if (finite(cagr)) return { text: fmtPct(cagr, 1, true), negative: cagr < 0 };
  return { text: "—", negative: false };
}

function fmtConfig(field: string, v: unknown): string {
  if (v == null || v === "") return "—";
  if (typeof v === "number") {
    if (!Number.isFinite(v)) return "—";
    const text = Number.isInteger(v) ? String(v) : v.toFixed(4).replace(/0+$/, "").replace(/\.$/, "");
    return field.endsWith("_pct") ? `${text}%` : text;
  }
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

function itemOf(items: ConclusionItem[], key: string): ConclusionItem | undefined {
  return items.find((it) => it.key === key);
}

function stepTarget(step: string): string {
  if (step.startsWith("Use these") || step.startsWith("Treat the CAGR")) return "assumptions";
  if (step.startsWith("Backtest")) return "comparison";
  if (step.startsWith("If exploring")) return "stability";
  if (step.startsWith("Confirm")) return "holdout";
  if (step.startsWith("Note:")) return "configuration";
  if (step.startsWith("Lower the minimum")) return "parameters";
  return "conclusion";
}

function SignedCompare({ rows }: { rows: { label: string; value: number | null; tone: "mint" | "purple" | "white" }[] }) {
  const nums = rows.flatMap((r) => (finite(r.value) ? [r.value] : []));
  if (nums.length < 2) return null;
  const max = Math.max(...nums.map((v) => Math.abs(v)), 1e-9);
  return (
    <div className="space-y-2">
      {rows.map((r) => {
        if (!finite(r.value)) {
          return (
            <div key={r.label} className="flex items-baseline justify-between gap-2 text-[13px]">
              <span className="text-[#FAFAFA]/70">{r.label}</span>
              <span className="font-digits tabular-nums text-[#FAFAFA]/45">—</span>
            </div>
          );
        }
        const neg = r.value < 0;
        const width = (Math.abs(r.value) / max) * 50;
        const color = neg ? "#FCA5A5" : r.tone === "mint" ? "#A6ECC8" : r.tone === "purple" ? "#C4B5FD" : "#FAFAFA";
        return (
          <div key={r.label}>
            <div className="mb-0.5 flex items-baseline justify-between gap-2 text-[13px]">
              <span className="text-[#FAFAFA]/70">{r.label}</span>
              <span className="font-digits tabular-nums" style={{ color }}>
                {fmtPct(r.value, 1, true)}
              </span>
            </div>
            <div className="relative h-1.5 rounded-full bg-[#2A2A2A]">
              <span className="absolute inset-y-0 left-1/2 w-px bg-[#FAFAFA]/35" />
              <span className="absolute inset-y-0 rounded-full" style={{ background: color, width: `${width}%`, left: neg ? `${50 - width}%` : "50%" }} />
            </div>
          </div>
        );
      })}
    </div>
  );
}

function Split({ parts }: { parts: { label: string; value: number; color: string }[] }) {
  const usable = parts.filter((p) => finite(p.value) && p.value > 0);
  const total = usable.reduce((sum, p) => sum + p.value, 0);
  if (total <= 0) return null;
  return (
    <div>
      <div className="flex h-1.5 overflow-hidden rounded-full bg-[#2A2A2A]">
        {usable.map((p) => (
          <div key={p.label} className="h-full" style={{ width: `${(p.value / total) * 100}%`, background: p.color }} />
        ))}
      </div>
      <p className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-[13px] leading-snug text-[#FAFAFA]/70">
        {parts.map((p) => (
          <span key={p.label}>{p.label}</span>
        ))}
      </p>
    </div>
  );
}

function Meter({ label, value }: { label: string; value: number }) {
  const width = `${Math.min(100, Math.max(0, value * 100))}%`;
  return (
    <div>
      <div className="mb-0.5 flex items-baseline justify-between gap-2 text-[13px]">
        <span className="text-[#FAFAFA]/70">{label}</span>
        <span className="font-digits tabular-nums text-[#FAFAFA]">{`${(value * 100).toFixed(0)}%`}</span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-[#2A2A2A]">
        <div className="h-full rounded-full bg-[#A6ECC8]" style={{ width }} />
      </div>
    </div>
  );
}

function AxisMarks({
  label,
  min,
  max,
  marks,
  mint,
  format,
}: {
  label: string;
  min: number;
  max: number;
  marks: number[];
  mint?: boolean;
  format: (n: number) => string;
}) {
  if (!(max > min) || !marks.length) return null;
  const place = (v: number) => `${Math.min(100, Math.max(0, ((v - min) / (max - min)) * 100))}%`;
  return (
    <div>
      <div className="mb-1 flex items-baseline justify-between gap-2 text-[13px]">
        <span className="text-[#FAFAFA]/70">{label}</span>
        <span className="font-digits tabular-nums text-[#FAFAFA]">{marks.length > 1 ? `${marks.length} values` : format(marks[0]!)}</span>
      </div>
      <div className="relative h-2 rounded-full bg-[#2A2A2A]">
        {marks.map((v, i) => (
          <span
            key={`${v}-${i}`}
            className={cx("absolute top-1/2 h-3 w-1 -translate-x-1/2 -translate-y-1/2 rounded-sm", mint || marks.length === 1 ? "bg-[#A6ECC8]" : "bg-[#C4B5FD]")}
            style={{ left: place(v) }}
          />
        ))}
      </div>
      <p className="mt-1 flex justify-between text-[12px] text-[#FAFAFA]/55">
        <span>{format(min)}</span>
        <span>{format(max)}</span>
      </p>
    </div>
  );
}

function HorizonProfile({ surface, si, ti }: { surface: Surface; si: number; ti: number }) {
  const horizons = surface.horizons;
  const label = cellProfile(surface, "label", si, ti);
  const mtm = surface.score.kind === "cagr" && surface.mtm ? cellProfile(surface, "mtm", si, ti) : [];
  const series = [
    { name: surface.score.label, values: label, color: mtm.some(finite) ? "#C4B5FD" : "#A6ECC8" },
    ...(mtm.some(finite) ? [{ name: "Market-valued", values: mtm, color: "#A6ECC8" }] : []),
  ];
  const ys = series.flatMap((s) => s.values.filter(finite));
  if (horizons.length < 2 || ys.length < 2) return null;
  const lo = Math.min(...ys, 0);
  const hi = Math.max(...ys, 0);
  const span = hi - lo || 1;
  const x0 = horizons[0]!;
  const x1 = horizons[horizons.length - 1]!;
  const xAt = (i: number) => (x1 === x0 ? 8 : 4 + ((horizons[i]! - x0) / (x1 - x0)) * 92);
  const yAt = (v: number) => 32 - ((v - lo) / span) * 28;
  const strokes = series.map((s) => {
    const parts: string[] = [];
    let run: string[] = [];
    const flush = () => {
      if (run.length >= 2) parts.push(run.join(" "));
      run = [];
    };
    s.values.forEach((v, i) => {
      if (!finite(v)) {
        flush();
        return;
      }
      run.push(`${run.length ? "L" : "M"}${xAt(i).toFixed(2)},${yAt(v).toFixed(2)}`);
    });
    flush();
    return { ...s, parts };
  });
  if (!strokes.some((s) => s.parts.length)) return null;
  return (
    <div>
      <svg viewBox="0 0 100 36" className="h-11 w-full" preserveAspectRatio="none" role="img" aria-label="Recorded score of the selected parameters across horizons">
        <line x1="4" x2="96" y1={yAt(0)} y2={yAt(0)} stroke="rgba(250,250,250,0.28)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
        {strokes.map((s) => s.parts.map((d) => <path key={d} d={d} fill="none" stroke={s.color} strokeWidth="1.6" vectorEffect="non-scaling-stroke" />))}
      </svg>
      <p className="mt-1 flex flex-wrap gap-x-3 text-[13px] text-[#FAFAFA]/70">
        {strokes.filter((s) => s.parts.length).map((s) => (
          <span key={s.name} className="inline-flex items-center gap-1.5">
            <span className="h-1.5 w-3 rounded-sm" style={{ background: s.color }} />
            {s.name}
          </span>
        ))}
      </p>
    </div>
  );
}

function PercentileScale({ percentile }: { percentile: number }) {
  const value = Math.min(100, Math.max(0, percentile));
  return (
    <div>
      <div className="relative h-2 rounded-full bg-[#2A2A2A]">
        <span className="absolute inset-y-[-3px] w-px bg-[#FAFAFA]/45" style={{ left: "50%" }} title="Half of the cells on the test window" />
        <span className="absolute top-1/2 h-3 w-1 -translate-x-1/2 -translate-y-1/2 rounded-sm bg-[#A6ECC8]" style={{ left: `${value}%` }} />
      </div>
      <p className="mt-1.5 flex justify-between text-[12px] text-[#FAFAFA]/55">
        <span>0</span>
        <span>Half of cells</span>
        <span>100</span>
      </p>
    </div>
  );
}

function Fact({ k, v }: { k: string; v: string }) {
  return (
    <div className="contents">
      <dt className="text-[#FAFAFA]/55">{k}</dt>
      <dd className="text-right font-digits tabular-nums text-[#FAFAFA]">{v}</dd>
    </div>
  );
}

function Facts({ rows }: { rows: [string, string][] }) {
  if (!rows.length) return null;
  return (
    <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1 text-[13px]">
      {rows.map(([k, v]) => (
        <Fact key={k} k={k} v={v} />
      ))}
    </dl>
  );
}

function nbFacts(title: string, nb: Neighbourhood | null): [string, string][] {
  if (!nb) return [];
  return [
    [`${title} peak`, fmtPct(nb.best, 1)],
    [`${title} neighbour median`, fmtPct(nb.median, 1)],
    [`${title} median / peak`, nb.best > 0 && finite(nb.median_ratio) ? `${Math.round(nb.median_ratio * 100)}%` : "—"],
    [`${title} within 25%`, `${Math.round(nb.share_within_25pct * 100)}% of ${nb.count}`],
    [`${title} within 50%`, `${Math.round(nb.share_within_50pct * 100)}% of ${nb.count}`],
    [`${title} range`, `${fmtPct(nb.min, 1)} … ${fmtPct(nb.max, 1)}`],
  ];
}

function isFigure(value: string): boolean {
  return value.length <= 14 && (value === "—" || value === "None" || value === "Match" || /[0-9]/.test(value));
}

function FindingCard({ card, open, onToggle }: { card: Pictured; open: boolean; onToggle: () => void }) {
  const figure = isFigure(card.value);
  return (
    <article id={`finding-${card.id}`} className={cx(workspaceSurface, "flex h-full scroll-mt-4 flex-col px-3 py-2.5")}>
      <h3 className="flex min-w-0 items-center gap-1.5 text-[13px] font-medium leading-tight text-[#FAFAFA]">
        <span className={cx("h-1.5 w-1.5 shrink-0 rounded-full", DOT[card.tone])} aria-hidden />
        <span>{card.title}</span>
      </h3>
      <p
        className={cx(
          "mt-1.5 font-semibold tracking-[-0.03em]",
          figure ? "font-digits text-[26px] leading-none tabular-nums" : "text-[18px] leading-snug",
          figure && card.value.trim().startsWith("-") ? "text-[#FCA5A5]" : "text-[#FAFAFA]",
        )}
      >
        {card.value}
      </p>
      {card.kicker ? <p className={cx("mt-1.5 text-[13px] leading-snug", TONE_INK[card.tone])}>{card.kicker}</p> : null}
      <div className="mt-2 flex flex-1 flex-col">
        {card.visual ? <div className="mb-2">{card.visual}</div> : null}
        <p className="text-[13px] leading-snug text-[#FAFAFA]/70">{card.caption}</p>
      </div>
      {card.evidence ? (
        <button type="button" onClick={onToggle} className={cx(focusRing, "mt-2 self-start rounded-sm text-[13px] text-[#FAFAFA]/70 hover:text-[#FAFAFA]")} aria-expanded={open}>
          {open ? "Hide evidence" : "Evidence"}
        </button>
      ) : null}
    </article>
  );
}

export default function OptimizerFindings() {
  const { conclusion: c, audit, artifacts, metrics, surface } = useResults();
  const [openId, setOpenId] = useState<string | null>(null);
  const objective = itemOf(c.items, "objective");
  const params = itemOf(c.items, "params");
  const evaluation = itemOf(c.items, "evaluation");
  const stability = itemOf(c.items, "stability");
  const assumptions = itemOf(c.items, "assumptions");
  const recommendation = itemOf(c.items, "recommendation");
  const scored = objectiveFigure(audit, metrics);
  const best = audit?.best ?? null;
  const labelCagr = best?.cagr_pct ?? recorded(metrics?.best_cagr);
  const mtmCagr = audit?.mark_to_market.cagr_pct ?? null;
  const assetCagr = audit?.asset.cagr_pct ?? recorded(metrics?.asset_annual_cagr_pct);
  const nb = audit?.robustness.label_model ?? null;
  const ratio = nb && nb.best > 0 && finite(nb.median_ratio) ? nb.median_ratio : null;
  const wf = audit?.walk_forward;
  const holdoutOn = wf && wf.available ? wf : null;
  const profileAt = surface?.best && finite(surface.best.tp) ? { si: nearestIndex(surface.sl, surface.best.sl), ti: nearestIndex(surface.tp, surface.best.tp) } : null;
  const expiryDefect = audit?.defects.some((d) => d.id === "expiry_zero") ?? false;
  const exits = audit?.exits;
  const exitTotal = exits ? exits.tp_hits + exits.sl_hits + exits.expiries : 0;
  const config = audit?.configuration ?? [];
  const appliedRows = config.filter((r) => r.match);
  const ignoredRows = config.filter((r) => !r.match);

  const cards: Pictured[] = [];

  if (objective) {
    cards.push({
      id: "objective",
      title: "Best objective",
      tone: scored.negative ? "bad" : "neutral",
      value: scored.text === "—" ? objective.value : scored.text,
      caption: objective.value,
      visual: surface && profileAt ? <HorizonProfile surface={surface} si={profileAt.si} ti={profileAt.ti} /> : undefined,
      evidence: (
        <div className="space-y-2">
          {objective.detail ? <p>{objective.detail}</p> : null}
          {audit ? (
            <Facts
              rows={[
                ["Entry", audit.payoff_model.entry],
                ["Sizing", audit.payoff_model.sizing],
                ["Exits", audit.payoff_model.exits],
                ["Expiry", audit.payoff_model.expiry],
                ["Costs", audit.payoff_model.costs_round_trip_pct != null ? `${audit.payoff_model.costs_round_trip_pct}% round trip` : "—"],
                ["Market-valued audit", audit.mark_to_market.description],
              ]}
            />
          ) : null}
        </div>
      ),
    });
  }

  if (params) {
    const tieSl = best?.tie_sl_values?.filter(finite) ?? [];
    const tieTp = best?.tie_tp_values?.filter(finite) ?? [];
    const tieH = best?.tie_horizons?.filter(finite) ?? [];
    const slMarks = tieSl.length > 1 ? tieSl : best ? [best.sl] : [];
    const tpMarks = tieTp.length > 1 ? tieTp : best ? [best.tp] : [];
    const axes =
      surface && (slMarks.length || tpMarks.length) ? (
        <div className="space-y-2.5">
          <AxisMarks label="Take profit" min={Math.min(...surface.tp)} max={Math.max(...surface.tp)} marks={tpMarks} mint={tpMarks.length < 2} format={fmtFrac} />
          <AxisMarks label="Stop loss" min={Math.min(...surface.sl)} max={Math.max(...surface.sl)} marks={slMarks} mint={slMarks.length < 2} format={fmtFrac} />
          {best ? (
            <AxisMarks label="Horizon" min={Math.min(...surface.horizons)} max={Math.max(...surface.horizons)} marks={tieH.length > 1 ? tieH : [best.h]} mint={tieH.length < 2} format={(n) => `${n}`} />
          ) : null}
        </div>
      ) : null;
    cards.push({
      id: "parameters",
      title: "Parameter combinations",
      tone: params.tone,
      value: best && best.ties > 1 ? String(best.ties) : params.value,
      kicker: best && best.ties > 1 ? params.value : undefined,
      caption: params.detail ?? "Recorded take-profit, stop and horizon.",
      visual: axes ?? undefined,
      evidence: (
        <div className="space-y-2">
          <p>{params.value}</p>
          {params.detail ? <p>{params.detail}</p> : null}
          {tieSl.length > 1 || tieTp.length > 1 || tieH.length > 1 ? (
            <Facts
              rows={[
                ...(tieTp.length > 1 ? [["Tied take-profits", tieTp.map((v) => fmtFrac(v)).join(", ")] as [string, string]] : []),
                ...(tieSl.length > 1 ? [["Tied stops", tieSl.map((v) => fmtFrac(v)).join(", ")] as [string, string]] : []),
                ...(tieH.length > 1 ? [["Tied horizons", tieH.map((v) => `${v} bars`).join(", ")] as [string, string]] : []),
              ]}
            />
          ) : null}
        </div>
      ),
    });
  }

  if (stability) {
    const region = audit?.robustness.region;
    const within10 = audit && audit.robustness.cells_within_10pct_of_best != null && audit.robustness.grid_cells > 0
      ? audit.robustness.cells_within_10pct_of_best / audit.robustness.grid_cells
      : null;
    cards.push({
      id: "stability",
      title: "Parameter stability",
      tone: stability.tone,
      value: ratio != null ? `${Math.round(ratio * 100)}%` : stability.value,
      kicker: ratio != null ? stability.value : undefined,
      caption: region ? REGION_COPY[region].detail : stability.detail ?? "Neighbouring scores were not recorded.",
      visual:
        nb || within10 != null ? (
          <div className="space-y-2.5">
            {nb ? (
              <Split
                parts={[
                  { label: `Below half ${100 - Math.round(nb.share_within_50pct * 100)}%`, value: 1 - nb.share_within_50pct, color: "rgba(250,250,250,0.8)" },
                  { label: `At least half ${Math.round(nb.share_within_50pct * 100)}%`, value: nb.share_within_50pct, color: "#A6ECC8" },
                ]}
              />
            ) : null}
            {within10 != null ? <Meter label="Grid within 10% of the peak" value={within10} /> : null}
          </div>
        ) : undefined,
      evidence: (
        <div className="space-y-2">
          {stability.detail ? <p>{stability.detail}</p> : null}
          <Facts
            rows={[
              ...nbFacts("Label payoff", nb),
              ...nbFacts("Market-valued", audit?.robustness.mark_to_market ?? null),
              ...(audit?.robustness.cells_within_10pct_of_best != null
                ? [["Within 10% of the peak", `${audit.robustness.cells_within_10pct_of_best} of ${audit.robustness.grid_cells.toLocaleString("en-US")}`] as [string, string]]
                : []),
            ]}
          />
        </div>
      ),
    });
  }

  if (finite(labelCagr) || finite(mtmCagr) || finite(assetCagr) || audit?.mark_to_market) {
    const comparable = [labelCagr, mtmCagr, assetCagr].filter(finite).length >= 2;
    const alt = audit?.mark_to_market.best_under_mtm;
    cards.push({
      id: "comparison",
      title: "Label payoff vs market",
      tone: finite(mtmCagr) && mtmCagr < 0 ? "bad" : "neutral",
      value: finite(mtmCagr) ? fmtPct(mtmCagr, 1, true) : finite(labelCagr) ? fmtPct(labelCagr, 1, true) : "—",
      caption: comparable
        ? "Recorded CAGRs of the selected cell. The bars share a zero line."
        : finite(mtmCagr)
          ? "Market-valued CAGR of the selected cell."
          : "Market-valued CAGR was not recorded for this run.",
      visual: comparable ? (
        <SignedCompare
          rows={[
            { label: "Label payoff", value: labelCagr, tone: "purple" },
            { label: "Market-valued", value: mtmCagr, tone: "mint" },
            { label: "Buy & hold", value: assetCagr, tone: "white" },
          ]}
        />
      ) : undefined,
      evidence: (
        <div className="space-y-2">
          {audit?.mark_to_market.description ? <p>{audit.mark_to_market.description}</p> : null}
          <Facts
            rows={[
              ["Label-payoff CAGR", fmtPct(labelCagr, 1, true)],
              ["Market-valued CAGR", fmtPct(mtmCagr, 1, true)],
              ["Buy & hold CAGR", fmtPct(assetCagr, 1, true)],
              ...(alt
                ? [[`Highest market-valued cell`, `${fmtFrac(alt.tp)} · ${fmtFrac(alt.sl)} · ${alt.h} bars · ${fmtPct(alt.cagr_pct, 1, true)}`] as [string, string]]
                : []),
            ]}
          />
        </div>
      ),
    });
  }

  if (evaluation) {
    const test = holdoutOn?.test;
    cards.push({
      id: "holdout",
      title: "Holdout evaluation",
      tone: evaluation.tone,
      value: test && finite(test.mark_to_market_return_pct) ? fmtPct(test.mark_to_market_return_pct, 1, true) : evaluation.value,
      kicker: test ? evaluation.value : undefined,
      caption: holdoutOn
        ? `Chosen on ${holdoutOn.train.start} → ${holdoutOn.train.end}, measured on ${holdoutOn.test.start} → ${holdoutOn.test.end}.`
        : wf?.available === false
          ? wf.reason
          : evaluation.detail ?? evaluation.value,
      visual: test ? (
        <div className="space-y-2.5">
          <Split
            parts={[
              { label: `Train ${holdoutOn!.train.bars} bars`, value: holdoutOn!.train.bars, color: "rgba(250,250,250,0.8)" },
              { label: `Test ${test.bars} bars`, value: test.bars, color: "#A6ECC8" },
            ]}
          />
          <SignedCompare
            rows={[
              { label: "Train, label payoff", value: holdoutOn!.train.in_sample_return_pct, tone: "white" },
              { label: "Test, label payoff", value: test.label_model_return_pct, tone: "purple" },
              { label: "Test, market-valued", value: test.mark_to_market_return_pct, tone: "mint" },
              { label: "Test, buy & hold", value: test.buy_and_hold_return_pct, tone: "white" },
            ]}
          />
          {finite(holdoutOn!.test_percentile_label_model) ? <PercentileScale percentile={holdoutOn!.test_percentile_label_model} /> : null}
        </div>
      ) : undefined,
      evidence: (
        <div className="space-y-2">
          {evaluation.detail ? <p>{evaluation.detail}</p> : null}
          {holdoutOn && test ? (
            <Facts
              rows={[
                ["Train window", `${holdoutOn.train.start} → ${holdoutOn.train.end}`],
                ["Train bars", String(holdoutOn.train.bars)],
                ["Train selection", `${fmtFrac(holdoutOn.train.selected.tp)} · ${fmtFrac(holdoutOn.train.selected.sl)} · ${holdoutOn.train.selected.h} bars`],
                ["Train label-payoff return", fmtPct(holdoutOn.train.in_sample_return_pct, 1, true)],
                ["Test window", `${test.start} → ${test.end}`],
                ["Test bars", String(test.bars)],
                ["Test label-payoff return", fmtPct(test.label_model_return_pct, 1, true)],
                ["Test market-valued return", fmtPct(test.mark_to_market_return_pct, 1, true)],
                ["Test buy & hold", fmtPct(test.buy_and_hold_return_pct, 1, true)],
                ["Test exits", `${test.tp_hits} TP · ${test.sl_hits} SL · ${test.expiries} expired`],
                ["Test percentile", finite(holdoutOn.test_percentile_label_model) ? `${fmtPct(holdoutOn.test_percentile_label_model, 1)} of cells` : "—"],
              ]}
            />
          ) : wf?.available === false ? (
            <p>{wf.reason}</p>
          ) : null}
        </div>
      ),
    });
  }

  if (assumptions) {
    cards.push({
      id: "assumptions",
      title: "Assumptions",
      tone: assumptions.tone,
      value: assumptions.value,
      caption: exitTotal > 0 ? "Take-profit, stop and expiry counts on the selected cell." : "Recorded payoff assumptions for this run.",
      visual:
        exitTotal > 0 && exits ? (
          <Split
            parts={[
              { label: `Take profit ${exits.tp_hits}`, value: exits.tp_hits, color: "#A6ECC8" },
              { label: `Stop ${exits.sl_hits}`, value: exits.sl_hits, color: "rgba(250,250,250,0.8)" },
              { label: `Expired ${exits.expiries}`, value: exits.expiries, color: expiryDefect ? "#FCD34D" : "#C4B5FD" },
            ]}
          />
        ) : undefined,
      evidence: assumptions.detail ? <p>{assumptions.detail}</p> : undefined,
    });
  }

  if (audit?.defects.length) {
    const worst: Tone = audit.defects.some((d) => d.severity === "critical") ? "bad" : audit.defects.some((d) => d.severity === "high") ? "warn" : "neutral";
    cards.push({
      id: "defects",
      title: "Methodology defects",
      tone: worst,
      value: String(audit.defects.length),
      caption: "Found in the optimizer as it ran. The mathematics were not changed.",
      visual: (
        <ul className="space-y-1.5">
          {audit.defects.map((d) => (
            <li key={d.id} className="flex items-start gap-2 text-[13px] leading-snug text-[#FAFAFA]/80">
              <span className={cx("mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full", d.severity === "critical" ? "bg-[#FCA5A5]" : d.severity === "high" ? "bg-[#FCD34D]" : "bg-[#FAFAFA]/40")} />
              <span>
                <span className="text-[#FAFAFA]">{d.title}</span>
              </span>
            </li>
          ))}
        </ul>
      ),
      evidence: (
        <div className="space-y-3">
          {audit.defects.map((d) => (
            <div key={d.id}>
              <p className="text-[#FAFAFA]">
                {d.title} <span className="text-[#FAFAFA]/45">· {d.severity}</span>
              </p>
              <p className="mt-1 text-[#FAFAFA]/70">{d.detail}</p>
            </div>
          ))}
        </div>
      ),
    });
  }

  if (config.length) {
    cards.push({
      id: "configuration",
      title: "Requested vs applied",
      tone: ignoredRows.length ? "warn" : "neutral",
      value: ignoredRows.length ? String(ignoredRows.length) : "Match",
      kicker: ignoredRows.length ? "Not applied" : undefined,
      caption: ignoredRows.length ? `${appliedRows.length} settings were applied. ${ignoredRows.length} requested settings were not.` : "Every requested setting matches the value this run used.",
      visual: (
        <Split
          parts={[
            { label: `${appliedRows.length} applied`, value: appliedRows.length, color: "#A6ECC8" },
            { label: `${ignoredRows.length} not applied`, value: ignoredRows.length, color: ignoredRows.length ? "#FCD34D" : "rgba(250,250,250,0.2)" },
          ]}
        />
      ),
      evidence: ignoredRows.length ? (
        <Facts rows={ignoredRows.map((r) => [FIELD_LABEL[r.field] ?? r.field, `${fmtConfig(r.field, r.configured)} requested · ${fmtConfig(r.field, r.applied)} used${r.note ? ` · ${r.note}` : ""}`])} />
      ) : (
        <p>The configuration audit below lists every field.</p>
      ),
    });
  }

  const open = cards.find((card) => card.id === openId) ?? null;
  const ratioNote = ratio != null ? `${Math.round(ratio * 100)}% of the peak` : undefined;
  const metricsRow: WorkspaceMetric[] = [
    {
      id: "objective",
      label: objective?.value ?? "Best objective",
      value: scored.text,
      tone: scored.negative ? "negative" : undefined,
      unavailable: scored.text === "—",
      note: scored.text === "—" ? "No eligible score was recorded." : undefined,
      emphasis: !finite(mtmCagr),
    },
    {
      id: "mtm",
      label: "Market-valued CAGR",
      value: finite(mtmCagr) ? fmtPct(mtmCagr, 1, true) : "—",
      tone: finite(mtmCagr) && mtmCagr < 0 ? "negative" : undefined,
      unavailable: !finite(mtmCagr),
      note: finite(mtmCagr) ? undefined : "Not recorded for this run.",
      emphasis: finite(mtmCagr),
    },
    {
      id: "stability",
      label: "Neighbour median",
      value: ratio != null ? `${Math.round(ratio * 100)}%` : "—",
      unavailable: ratio == null,
      note: ratioNote ? undefined : "Neighbouring scores were not recorded.",
    },
    {
      id: "holdout",
      label: "Holdout at market",
      value: holdoutOn && finite(holdoutOn.test.mark_to_market_return_pct) ? fmtPct(holdoutOn.test.mark_to_market_return_pct, 1, true) : "—",
      tone: holdoutOn && finite(holdoutOn.test.mark_to_market_return_pct) && holdoutOn.test.mark_to_market_return_pct < 0 ? "negative" : undefined,
      unavailable: !(holdoutOn && finite(holdoutOn.test.mark_to_market_return_pct)),
      note: holdoutOn ? "Total return on the test window." : wf?.available === false ? wf.reason : "No chronological holdout was recorded.",
    },
  ];

  const show = (id: string) => {
    setOpenId(id);
    requestAnimationFrame(() => document.getElementById(id === "conclusion" ? "finding-conclusion" : `finding-${id}`)?.scrollIntoView({ block: "nearest" }));
  };

  return (
    <div className="flex flex-col gap-2">
      <section id="finding-conclusion" className={cx(workspaceSurface, "overflow-hidden")}>
        <div className="flex items-start justify-between gap-3 px-4 py-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <p className={cx("text-[13px] font-medium", TONE_INK[c.status.tone])}>{c.status.label}</p>
              {recommendation ? <p className={cx("text-[14px]", TONE_INK[recommendation.tone])}>{recommendation.value}</p> : null}
            </div>
            <h2 className="mt-1.5 text-[18px] font-semibold leading-snug tracking-[-0.02em] text-[#FAFAFA]">{c.headline}</h2>
          </div>
          <WorkspaceInfo label="How this conclusion is produced">
            <p>The verdict uses the recorded audit: the ranking objective, market-valued re-score, neighbour stability, and chronological holdout. It is not a new score.</p>
            {audit?.verdict.evidence ? <p>{audit.verdict.evidence}</p> : null}
            {recommendation?.detail ? <p>{recommendation.detail}</p> : null}
          </WorkspaceInfo>
        </div>
        <Disclosure title="Full recorded conclusion" meta={`${c.items.length} findings`}>
          <p className="text-[14px] leading-relaxed text-[#FAFAFA]/80">{c.summary}</p>
          <dl className="mt-3 space-y-2.5">
            {c.items.map((it) => (
              <div key={it.key}>
                <dt className="text-[13px] text-[#FAFAFA]/55">{it.label}</dt>
                <dd className={cx("text-[14px]", TONE_INK[it.tone])}>{it.value}</dd>
                {it.detail ? <dd className="mt-0.5 text-[13px] leading-relaxed text-[#FAFAFA]/70">{it.detail}</dd> : null}
              </div>
            ))}
          </dl>
        </Disclosure>
      </section>

      <MetricStrip label="Recorded evidence" metrics={metricsRow} />

      <BalancedRows min={240} max={4} gap={8}>
        {cards.map((card) => (
          <FindingCard key={card.id} card={card} open={openId === card.id} onToggle={() => setOpenId((current) => (current === card.id ? null : card.id))} />
        ))}
      </BalancedRows>

      {open?.evidence ? (
        <div className={cx(workspaceSurface, "px-4 py-3 text-[14px] leading-relaxed text-[#FAFAFA]/80")}>
          <p className="text-[13px] font-medium text-[#FAFAFA]">{open.title}</p>
          <div className="mt-2">{open.evidence}</div>
        </div>
      ) : null}

      {config.length ? (
        <section className={cx("grid gap-2", appliedRows.length > 0 && ignoredRows.length > 0 && "lg:grid-cols-2")} aria-label="Configuration audit">
          {[
            ["Applied", appliedRows],
            ["Not applied", ignoredRows],
          ]
            .filter(([, rows]) => (rows as typeof config).length)
            .map(([title, rows]) => (
              <div key={title as string} className={cx(workspaceSurface, "h-full px-4 py-3")}>
                <h3 className="text-[14px] font-medium text-[#FAFAFA]">{title as string}</h3>
                <p className="mt-1 text-[13px] leading-snug text-[#FAFAFA]/70">
                  {title === "Applied" ? "Settings this run used." : "Requested settings that were not applied."}
                </p>
                <div className="mt-2 divide-y divide-[#2E2E2E]">
                  {(rows as typeof config).map((r) => (
                    <div key={r.field} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 py-2 text-[13px]">
                      <div className="min-w-0">
                        <p className="text-[#FAFAFA]/80" title={r.field}>
                          {FIELD_LABEL[r.field] ?? r.field}
                        </p>
                        {r.note ? <p className={cx("mt-0.5 leading-snug", r.match ? "text-[#FAFAFA]/55" : "text-[#FCD34D]")}>{r.note}</p> : null}
                      </div>
                      <div className="text-right font-digits tabular-nums">
                        <p className="text-[#FAFAFA]/55">
                          <span className="mr-2 font-sans text-[#FAFAFA]/40">Requested</span>
                          {fmtConfig(r.field, r.configured)}
                        </p>
                        <p className={r.match ? "text-[#FAFAFA]" : "text-[#FCD34D]"}>
                          <span className="mr-2 font-sans text-[#FAFAFA]/40">Used</span>
                          {fmtConfig(r.field, r.applied)}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
        </section>
      ) : null}

      <section className={cx(workspaceSurface, "px-4 py-3")} aria-label="Recommended next steps">
        <h3 className="text-[14px] font-medium text-[#FAFAFA]">Next steps</h3>
        <ol className="mt-2 space-y-2.5">
          {c.nextSteps.map((step, i) => {
            const target = stepTarget(step);
            const linked = target === "conclusion" || cards.some((card) => card.id === target) || target === "configuration";
            return (
              <li key={step} className="flex gap-3">
                <span className="mt-0.5 font-digits text-[14px] tabular-nums text-[#FAFAFA]/40">{i + 1}</span>
                <div className="min-w-0">
                  {linked ? (
                    <button type="button" onClick={() => show(target)} className={cx(focusRing, "rounded-sm text-[13px] text-[#FAFAFA] hover:underline")}>
                      {target === "conclusion" ? "Conclusion" : cards.find((card) => card.id === target)?.title ?? "Configuration"}
                    </button>
                  ) : null}
                  <p className="text-[14px] leading-snug text-[#FAFAFA]/85">{step}</p>
                </div>
              </li>
            );
          })}
        </ol>
      </section>

      <div className={cx(workspaceSurface, "overflow-hidden")}>
        <Disclosure title="Charts from the previous results page that are not shown" meta="2 items">
          <ul className="space-y-2 text-[14px] leading-relaxed text-[#FAFAFA]/70">
            <li>
              <span className="text-[#FAFAFA]">Best CAGR vs benchmarks.</span> It compared an in-sample maximum over the full grid against index CAGRs from different, unmatched windows; the comparison is not meaningful. Buy &amp; hold over the same window is shown instead.
            </li>
            <li>
              <span className="text-[#FAFAFA]">Histogram of annual linear P/L.</span> Replaced by the distribution of the recorded ranking score on the Search space tab. Market-valued CAGR is drawn on that same axis only when the ranking score is itself a CAGR.
            </li>
          </ul>
        </Disclosure>
        <Disclosure title="Exported files" meta={`${artifacts.length} artifacts · included in Export ZIP`}>
          <ul className="grid gap-x-6 gap-y-1 font-mono text-[13px] text-[#FAFAFA]/55 sm:grid-cols-2 lg:grid-cols-3">
            {artifacts.map((a) => (
              <li key={a} className="truncate" title={a}>
                {a}
              </li>
            ))}
          </ul>
        </Disclosure>
      </div>
    </div>
  );
}
