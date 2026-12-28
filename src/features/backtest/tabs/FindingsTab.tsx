import { Link } from "react-router-dom";
import { ArrowRight } from "lucide-react";
import { btnSm, cx, EmptyState } from "@/features/review/components/primitives";
import { fmtInt } from "@/lib/viz/format";
import { SEMANTIC } from "@/lib/viz/tokens";
import { workspaceSurface } from "@/features/workspace/layout";
import { WorkspaceInfo } from "@/features/workspace/info";
import type { Finding } from "../api";
import { useWorkspace } from "../BacktestWorkspace";
import { findingActionLink } from "../findingActions";
import { scopedPath } from "@/features/research/pilotRoutes";
import { pairedHeadline } from "../verdict";
import { findingTab, groupFindings, tabLabel } from "../pilot/analysisPresentation";

const SEVERITY: Record<Finding["severity"], { label: string; color: string }> = {
  negative: { label: "Against the strategy", color: SEMANTIC.negative },
  caution: { label: "Caution", color: SEMANTIC.warning },
  neutral: { label: "Context", color: "rgba(255,255,255,0.55)" },
  positive: { label: "In favour", color: SEMANTIC.positive },
};

export default function FindingsTab() {
  const { summary, runId, pilot, goTab } = useWorkspace();
  const actionCtx = {
    runId,
    trainerRunId: summary.model.trainer_run_id ?? summary.model.training_run_id ?? null,
    modelId: summary.model.model_id ?? null,
    datasetId: summary.dataset.dataset_id ?? null,
  };
  const groups = groupFindings(summary.findings);
  const headline = summary.incremental && summary.incremental.verdict.id !== "invalid" ? pairedHeadline(summary.incremental, summary.evaluation_class === "independent_test") : null;
  if (!summary.findings.length) return <EmptyState title="No findings" body="No rule produced a finding for this run." />;
  return (
    <div className="space-y-3" data-help="bt-findings">
      {headline?.tone === "negative" ? (
        <p className={cx(workspaceSurface, "p-3 text-[14px] font-medium")} style={{ borderLeft: `2px solid ${SEMANTIC.negative}`, color: SEMANTIC.negative }}>
          {headline.text}{" "}
          <button type="button" className="font-normal text-white/55 underline-offset-2 hover:underline" onClick={() => goTab("baselines")}>
            See Baselines for the intervals.
          </button>
        </p>
      ) : null}
      <div className="flex items-center gap-1.5">
        <p className="text-[13px] text-white/55">Stored rule measurements, grouped by analytical relevance.</p>
        <WorkspaceInfo label="How findings are produced">
          <p>Each finding is produced by a fixed rule from the stored results. Measurements are quoted exactly; nothing here is generated free text.</p>
        </WorkspaceInfo>
      </div>
      {groups.map((group) => (
        <section key={group.id} className={`${workspaceSurface} p-3`} aria-label={group.label}>
          <h2 className="text-[13px] font-medium text-[#FAFAFA]">{group.label}</h2>
          <ul className="mt-1 divide-y divide-white/[0.06]">
            {group.items.map((finding) => (
              <FindingRow key={finding.id} finding={finding} actionCtx={actionCtx} pilot={pilot} goTab={goTab} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function FindingRow({
  finding,
  actionCtx,
  pilot,
  goTab,
}: {
  finding: Finding;
  actionCtx: { runId: string; trainerRunId: string | null; modelId: string | null; datasetId: string | null };
  pilot: boolean;
  goTab: (tab: string) => void;
}) {
  const severity = SEVERITY[finding.severity] ?? SEVERITY.neutral;
  const action = findingActionLink(finding.action, actionCtx);
  const to = action ? scopedPath(pilot, action.to) : undefined;
  const tab = findingTab(finding.id);
  const uncertainty = [
    finding.baseline ? `Baseline: ${finding.baseline}` : null,
    finding.ci95 ? `95% CI [${finding.ci95[0].toFixed(3)}, ${finding.ci95[1].toFixed(3)}]` : null,
    finding.sample_size != null ? `n=${fmtInt(finding.sample_size)}` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <li className="py-2.5">
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
        <div className="min-w-0 flex-1">
          <p className="text-[13.5px] font-medium text-white">{finding.title}</p>
          <p className="mt-0.5 text-[13px] leading-snug" style={{ color: severity.color }}>
            {finding.measurement}
          </p>
          <p className="mt-1 text-[12.5px] leading-snug text-white/65">{finding.interpretation}</p>
          {uncertainty ? <p className="mt-1 text-[12px] text-white/45">{uncertainty}</p> : null}
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          <span className="text-[11.5px]" style={{ color: severity.color }}>
            {severity.label}
          </span>
          {tab ? (
            <button type="button" className="text-[12px] text-white/55 underline-offset-2 hover:text-white hover:underline" onClick={() => goTab(tab)}>
              {tabLabel(tab)}
            </button>
          ) : null}
        </div>
      </div>
      <details className="mt-1.5 text-[12px] text-white/45">
        <summary className="cursor-pointer text-white/60">Evidence and limits</summary>
        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
          {finding.sample_size != null ? (
            <>
              <dt>Sample</dt>
              <dd className="font-digits text-white/60">{fmtInt(finding.sample_size)}</dd>
            </>
          ) : null}
          {finding.baseline ? (
            <>
              <dt>Baseline</dt>
              <dd className="text-white/60">{finding.baseline}</dd>
            </>
          ) : null}
          {finding.ci95 ? (
            <>
              <dt>95% CI</dt>
              <dd className="font-digits text-white/60">
                [{finding.ci95[0].toFixed(3)}, {finding.ci95[1].toFixed(3)}]
              </dd>
            </>
          ) : null}
          {finding.assumptions ? (
            <>
              <dt>Assumes</dt>
              <dd>{finding.assumptions}</dd>
            </>
          ) : null}
          {finding.limitations ? (
            <>
              <dt>Limits</dt>
              <dd>{finding.limitations}</dd>
            </>
          ) : null}
        </dl>
      </details>
      {action && to ? (
        <Link to={to} className={cx(btnSm, "mt-2 inline-flex items-center gap-1.5")}>
          {action.label}
          <ArrowRight className="h-3.5 w-3.5" aria-hidden />
        </Link>
      ) : null}
    </li>
  );
}
