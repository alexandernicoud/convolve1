/**
 * Research Intelligence panels for Workspace Overview (T0-C2D):
 *   1. Evaluation coverage — proportion of eligible trained models with a qualifying succeeded backtest.
 *   2. Research composition — execution distribution across canonical instruments.
 *
 * Replaces the duplicated weekly research-activity chart (which belongs in Search Hub).
 */
import { Link } from "react-router-dom";
import { ArrowUpRight } from "lucide-react";
import { toResearchPilot } from "@/features/research/pilotRoutes";
import { focusRing, workspaceSurface } from "@/features/workspace/layout";
import { WorkspaceInfo } from "@/features/workspace/info";
import type { EvaluationCoverage, InstrumentCompositionBucket } from "./overviewAnalytics";

export function EvaluationCoveragePanel({
  coverage,
  loading,
}: {
  coverage: EvaluationCoverage | null;
  loading: boolean;
}) {
  const total = coverage?.totalTrained ?? 0;
  const evaluated = coverage?.evaluated ?? 0;
  const unevaluated = coverage?.unevaluated ?? 0;
  const pct = coverage?.coveragePct ?? null;

  return (
    <section
      aria-label="Evaluation coverage"
      className={`${workspaceSurface} flex min-w-0 flex-col justify-between p-3.5`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <h2 className="text-[13.5px] font-medium tracking-[-0.01em] text-[#FAFAFA]">Evaluation coverage</h2>
          <WorkspaceInfo label="How evaluation coverage is computed">
            <p>
              Measures the share of eligible non-archived trained models on this account that have at least one succeeded backtest recorded in the loaded overview.
            </p>
            <p className="mt-1.5">
              Numerator and denominator come from the same canonical trained-model population. Coverage tracks testing completion only — it does not imply profitability, statistical validity, or deployment readiness.
            </p>
          </WorkspaceInfo>
        </div>
        <div className="flex items-baseline gap-1.5 text-right">
          <span className="font-digits text-[22px] font-semibold leading-none tabular-nums tracking-[-0.03em] text-[#FAFAFA]">
            {loading && !coverage ? "…" : pct == null ? "—" : `${pct}%`}
          </span>
          {coverage && total > 0 ? (
            <span className="font-digits text-[11.5px] tabular-nums text-[#FAFAFA]/45">
              {evaluated}/{total}
            </span>
          ) : null}
        </div>
      </div>

      {/* Geometric coverage bar */}
      <div className="mt-2.5">
        <div
          className="flex h-2 w-full overflow-hidden rounded-full bg-[#222222]"
          role="img"
          aria-label={
            total > 0
              ? `${evaluated} of ${total} eligible trained models evaluated (${pct}%)`
              : "No eligible trained models yet"
          }
        >
          {total > 0 && evaluated > 0 ? (
            <div
              className="h-full bg-[#A6ECC8] transition-[width] duration-300"
              style={{ width: `${(evaluated / total) * 100}%` }}
            />
          ) : null}
        </div>
      </div>

      {/* Interactive population breakdown */}
      <div className="mt-2.5 grid grid-cols-3 gap-1.5">
        <CoverageCell
          label="Eligible trained"
          value={coverage ? String(total) : "—"}
          to={toResearchPilot("/tools/run-log?tab=models&source=trained")}
          disabled={!coverage}
        />
        <CoverageCell
          label="Evaluated"
          value={coverage ? String(evaluated) : "—"}
          to={toResearchPilot("/tools/run-log?tab=models&source=trained&evaluated=yes")}
          accent={evaluated > 0 ? "mint" : undefined}
          disabled={!coverage}
        />
        <CoverageCell
          label="Unevaluated"
          value={coverage ? String(unevaluated) : "—"}
          to={toResearchPilot("/tools/run-log?tab=models&source=trained&evaluated=no")}
          accent={unevaluated > 0 ? "muted" : undefined}
          disabled={!coverage}
        />
      </div>
    </section>
  );
}

function CoverageCell({
  label,
  value,
  to,
  accent,
  disabled,
}: {
  label: string;
  value: string;
  to: string;
  accent?: "mint" | "muted";
  disabled?: boolean;
}) {
  const valueClass =
    accent === "mint"
      ? "text-[#A6ECC8]"
      : accent === "muted"
        ? "text-[#FAFAFA]/80"
        : "text-[#FAFAFA]";

  const inner = (
    <>
      <span className="flex items-center justify-between gap-1 text-[11px] leading-tight text-[#FAFAFA]/50">
        <span className="truncate">{label}</span>
        {!disabled ? (
          <ArrowUpRight className="h-3 w-3 shrink-0 text-[#FAFAFA]/30 transition group-hover:text-[#FAFAFA]/75" aria-hidden />
        ) : null}
      </span>
      <span className={`mt-1 block font-digits text-[16px] font-semibold leading-none tabular-nums ${valueClass}`}>
        {value}
      </span>
    </>
  );

  if (disabled) {
    return (
      <div className="rounded-lg border border-white/[0.06] bg-[#0A0A0A] px-2.5 py-2">
        {inner}
      </div>
    );
  }

  return (
    <Link
      to={to}
      className={`${focusRing} group block rounded-lg border border-white/[0.06] bg-[#0A0A0A] px-2.5 py-2 transition hover:border-white/[0.18] hover:bg-[#141414]`}
    >
      {inner}
    </Link>
  );
}

export function ResearchCompositionPanel({
  buckets,
  totalExecutions,
  loading,
}: {
  buckets: InstrumentCompositionBucket[];
  totalExecutions: number;
  loading: boolean;
}) {
  const maxCount = Math.max(1, ...buckets.map((b) => b.count));

  return (
    <section
      aria-label="Research composition"
      className={`${workspaceSurface} flex min-h-0 flex-1 flex-col justify-between p-3.5`}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <h2 className="text-[13.5px] font-medium tracking-[-0.01em] text-[#FAFAFA]">Research composition</h2>
          <WorkspaceInfo label="How research composition is counted">
            <p>
              Distribution of recorded job executions across Convolve instruments in the loaded overview.
            </p>
            <p className="mt-1.5">
              Execution counts reflect runs performed (including retries or exploratory jobs) and are distinct from unique stored models or datasets. Clicking any instrument opens its filtered run list.
            </p>
          </WorkspaceInfo>
        </div>
        <span className="font-digits text-[11.5px] tabular-nums text-[#FAFAFA]/45">
          {loading && totalExecutions === 0 ? "…" : `${totalExecutions} execution${totalExecutions === 1 ? "" : "s"}`}
        </span>
      </div>

      {totalExecutions === 0 && !loading ? (
        <div className="mt-2.5 flex flex-1 items-center justify-center rounded-lg border border-dashed border-[#2E2E2E] px-3 py-4 text-center text-[12px] text-[#FAFAFA]/50">
          No recorded instrument executions yet.
        </div>
      ) : (
        <ul className="mt-2 space-y-1">
          {buckets.slice(0, 5).map((bucket) => {
            const widthPct = bucket.count > 0 ? Math.max(4, Math.round((bucket.count / maxCount) * 100)) : 0;
            return (
              <li key={bucket.id}>
                <Link
                  to={toResearchPilot(bucket.href)}
                  className={`${focusRing} group grid grid-cols-[6.75rem_minmax(0,1fr)_4.75rem] items-center gap-2.5 rounded-md px-1.5 py-1 transition hover:bg-[#141414]`}
                >
                  <span className="truncate text-[12px] text-[#FAFAFA]/75 transition group-hover:text-[#FAFAFA]">
                    {bucket.label}
                  </span>
                  <span className="relative flex h-2 w-full overflow-hidden rounded-full bg-[#1C1C1C]">
                    <span
                      className="h-full rounded-full bg-[#FAFAFA]/35 transition-colors group-hover:bg-[#A6ECC8]"
                      style={{ width: `${widthPct}%` }}
                    />
                  </span>
                  <span className="flex items-center justify-end gap-1.5 font-digits text-[12px] tabular-nums">
                    <span className="font-medium text-[#FAFAFA]">{bucket.count}</span>
                    <span className="w-7 text-right text-[11px] text-[#FAFAFA]/40">{bucket.sharePct}%</span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
