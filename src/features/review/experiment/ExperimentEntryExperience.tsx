/**
 * T0-C3A — empty / early-maturity experiment entry + context-aware CTAs.
 * Slot reserved for T0-C3B guided research plans (no fake plan controls here).
 */
import { Link } from "react-router-dom";
import type { ExperimentFolder } from "@/lib/api";
import {
  maturityLabel,
  recommendExperimentActions,
  resolveExperimentMaturity,
  type ExperimentAnalytics,
  type ExperimentRecommendedAction,
  type ScopeMode,
} from "@/features/research/laboratory";
import { workspaceSurface } from "@/features/workspace";
import { btnSm, cx } from "../components/primitives";

function withDest(dest: (path: string) => string, path: string): string {
  if (path.startsWith("#")) return path;
  return dest(path);
}

export function ExperimentEntryExperience({
  folder,
  analytics,
  scopeMode,
  overviewAvailable,
  dest,
  onEditIdentity,
  onOpenTab,
  onAttachPlan,
  compact = false,
}: {
  folder: ExperimentFolder;
  analytics: ExperimentAnalytics | null;
  scopeMode: ScopeMode;
  overviewAvailable: boolean;
  dest: (path: string) => string;
  onEditIdentity: () => void;
  onOpenTab: (tab: "models" | "performance" | "comparisons" | "inventory" | "notes") => void;
  /** Explicit opt-in to attach a T0-C3B guided research plan to an independent experiment. */
  onAttachPlan?: () => void;
  /** Compact strip when scientific panels already occupy the overview. */
  compact?: boolean;
}) {
  const maturity = resolveExperimentMaturity({
    folder,
    analytics,
    scopeMode,
    overviewAvailable,
  });
  const actions = recommendExperimentActions({ maturity, experimentId: folder.id, analytics });
  const primary = actions.find((a) => a.primary) ?? actions[0];
  const secondary = actions.filter((a) => a !== primary).slice(0, compact ? 3 : 6);

  const handleAction = (action: ExperimentRecommendedAction) => {
    if (action.path === "#edit-identity") {
      onEditIdentity();
      return;
    }
    if (action.path === "#models") {
      onOpenTab("models");
      return;
    }
    if (action.path === "#performance") {
      onOpenTab("performance");
      return;
    }
    if (action.path === "#comparisons") {
      onOpenTab("comparisons");
      return;
    }
    if (action.kind === "associate") {
      onOpenTab("inventory");
    }
  };

  const isEmptyStart = maturity === "empty";
  const localAction =
    primary &&
    (primary.path.startsWith("#") || primary.kind === "associate" || primary.kind === "edit_objective");

  return (
    <section
      className={cx(
        workspaceSurface,
        compact ? "flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3" : "flex flex-col gap-4 p-4 sm:p-5",
      )}
    >
      <div className={cx("min-w-0", compact ? "min-w-[180px] flex-1" : "")}>
        {!compact ? (
          <p className="text-[12px] uppercase tracking-[0.06em] text-[#FAFAFA]/45">Research entry</p>
        ) : null}
        <h2 className={cx("font-medium text-[#FAFAFA]", compact ? "text-[13px]" : "mt-1 text-[16px]")}>
          {isEmptyStart ? "Start research in this experiment" : "Continue research"}
        </h2>
        <p className={cx("leading-snug text-[#FAFAFA]/55", compact ? "mt-0.5 text-[12px]" : "mt-1.5 max-w-2xl text-[13px]")}>
          {maturityLabel(maturity)}
          {!compact && folder.description ? ` · ${folder.description}` : null}
        </p>
        {!compact && isEmptyStart ? (
          <p className="mt-2 max-w-2xl text-[13px] leading-snug text-[#FAFAFA]/55">
            No datasets, models, or runs are associated yet. Start with dataset generation unless a guided plan
            explicitly requires labeling optimisation first. Labeling Optimizer remains available as an optional
            investigation. Nothing starts until you confirm a run.
          </p>
        ) : null}
        {!compact && !isEmptyStart ? (
          <p className="mt-2 max-w-2xl text-[13px] leading-snug text-[#FAFAFA]/55">
            Suggested next step from current membership and recorded evaluations. Recommendations are not workflow locks.
          </p>
        ) : null}
      </div>

      {!compact && isEmptyStart && onAttachPlan ? (
        <div
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#2E2E2E] bg-[#141414]/60 px-3 py-2.5 text-[12px] text-[#FAFAFA]/65"
          data-slot="guided-research-plan"
        >
          <span>Want step-by-step stage guidance from dataset to evaluation?</span>
          <button type="button" className={btnSm} onClick={onAttachPlan}>
            Attach guided plan
          </button>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        {primary ? (
          localAction ? (
            <button
              type="button"
              className="inline-flex min-h-11 items-center rounded-full bg-[#FAFAFA] px-4 text-[13px] font-semibold text-[#050505]"
              onClick={() => handleAction(primary)}
            >
              {primary.label}
            </button>
          ) : (
            <Link
              to={withDest(dest, primary.path)}
              className="inline-flex min-h-11 items-center rounded-full bg-[#FAFAFA] px-4 text-[13px] font-semibold text-[#050505]"
            >
              {primary.label}
            </Link>
          )
        ) : null}
        {secondary.map((action) =>
          action.path.startsWith("#") || action.kind === "associate" || action.kind === "edit_objective" ? (
            <button key={action.kind + action.label} type="button" className={btnSm} onClick={() => handleAction(action)}>
              {action.label}
            </button>
          ) : (
            <Link key={action.kind + action.label} to={withDest(dest, action.path)} className={btnSm}>
              {action.label}
            </Link>
          ),
        )}
        {compact && onAttachPlan ? (
          <button type="button" className={btnSm} onClick={onAttachPlan}>
            Attach guided plan
          </button>
        ) : null}
      </div>
      {!compact && primary?.note ? <p className="text-[12px] leading-snug text-[#FAFAFA]/45]">{primary.note}</p> : null}
    </section>
  );
}
