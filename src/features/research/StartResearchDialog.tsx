import { ArrowRight, Compass, FolderOpen, Layers, Sparkles, Wrench } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type RefObject } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { reviewApi, type ExperimentFolder } from "@/lib/api";
import { displayCounts } from "@/features/research/laboratory/folderHierarchy";
import { useOverviewRecord } from "@/features/workflow/overviewCache";
import { formatRelative } from "@/features/review/lib/format";

const INSTRUMENT_PREFIXES = [
  "/tools/generator",
  "/tools/trainer",
  "/tools/analysis",
  "/tools/backtester",
  "/tools/improve",
  "/tools/labeling-optimizer",
];

const STANDALONE_INSTRUMENTS = [
  { label: "Generator", to: "/tools/generator", detail: "Generate labelled chart datasets" },
  { label: "Trainer", to: "/tools/trainer", detail: "Train a visual CNN model" },
  { label: "Analysis", to: "/tools/analysis", detail: "Inspect Grad-CAM & behaviour" },
  { label: "Backtester", to: "/tools/backtester", detail: "Evaluate on independent data" },
  { label: "Improve", to: "/tools/improve", detail: "Run controlled iterations" },
] as const;

export function StartResearchDialog({
  open,
  onOpenChange,
  returnFocusRef,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  returnFocusRef?: RefObject<HTMLElement | null>;
}) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const overviewRecord = useOverviewRecord();
  const cachedExperiments = overviewRecord.data?.experiments ?? null;

  const [fallbackExperiments, setFallbackExperiments] = useState<ExperimentFolder[] | null>(null);
  const [fallbackLoading, setFallbackLoading] = useState(false);
  const [fallbackError, setFallbackError] = useState<string | null>(null);

  const fetchLightweightExperiments = useCallback(async () => {
    setFallbackLoading(true);
    setFallbackError(null);
    try {
      const res = await reviewApi.listExperiments();
      setFallbackExperiments(res.experiments ?? []);
    } catch (err) {
      setFallbackError(err instanceof Error ? err.message : "Could not load experiments");
    } finally {
      setFallbackLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open || cachedExperiments) return;
    void fetchLightweightExperiments();
  }, [open, cachedExperiments, fetchLightweightExperiments]);

  const experimentsSource = cachedExperiments ?? fallbackExperiments;
  const loadingExperiments = !experimentsSource && (fallbackLoading || (open && !fallbackError));
  const experimentsError = !experimentsSource ? fallbackError : null;

  const onInstrumentPage = INSTRUMENT_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));

  const recentExperiments = useMemo(() => {
    const folders = (experimentsSource ?? []).filter((e) => !e.archived);
    return [...folders]
      .sort((a, b) => (b.last_activity_at ?? b.updated_at ?? 0) - (a.last_activity_at ?? a.updated_at ?? 0))
      .slice(0, 4);
  }, [experimentsSource]);

  const totalActiveExperiments = useMemo(
    () => (experimentsSource ?? []).filter((e) => !e.archived).length,
    [experimentsSource],
  );

  const go = (to: string) => {
    onOpenChange(false);
    navigate(to);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        onCloseAutoFocus={(e) => {
          if (returnFocusRef?.current) {
            e.preventDefault();
            returnFocusRef.current.focus();
          }
        }}
        className="flex max-h-[min(88dvh,760px)] max-w-2xl flex-col gap-0 overflow-hidden border-[#2E2E2E] bg-[#0D0D0D] p-0 text-[#FAFAFA] sm:rounded-2xl"
      >
        <DialogHeader className="shrink-0 space-y-1 border-b border-[#2E2E2E] px-5 py-4 pr-12">
          <DialogTitle className="text-[17px] font-semibold tracking-tight text-[#FAFAFA]">
            Start research
          </DialogTitle>
          <DialogDescription className="text-[13px] text-[#FAFAFA]/60">
            Organise work inside an Experiment Laboratory, resume an existing experiment, or open a standalone instrument.
          </DialogDescription>
          {onInstrumentPage ? (
            <p className="pt-1 text-[12px] text-[#A6ECC8]/85">
              Opening this menu does not change your current instrument settings, experiment association, or selected research.
            </p>
          ) : null}
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain px-5 py-4">
          {/* 1. Primary path: Start a new experiment */}
          <section className="space-y-2.5" aria-label="Create a new experiment">
            <div className="flex items-baseline justify-between gap-2">
              <h3 className="text-[12px] font-semibold uppercase tracking-[0.12em] text-[#FAFAFA]/50">
                New experiment
              </h3>
              <span className="text-[11.5px] text-[#FAFAFA]/45">
                Next computations belong to this experiment
              </span>
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => go("/tools/run-log?tab=experiments&create=guided")}
                className="group flex flex-col justify-between rounded-xl border border-[#A6ECC8]/45 bg-[#A6ECC8]/[0.07] p-4 text-left transition hover:border-[#A6ECC8]/75 hover:bg-[#A6ECC8]/[0.11]"
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[14px] font-semibold text-[#FAFAFA]">
                      <Compass className="h-4 w-4 text-[#A6ECC8]" aria-hidden />
                      Guided experiment
                    </span>
                    <span className="rounded-full bg-[#A6ECC8]/15 px-2 py-0.5 text-[10.5px] font-medium text-[#A6ECC8]">
                      Recommended
                    </span>
                  </div>
                  <p className="mt-1.5 text-[12.5px] leading-relaxed text-[#FAFAFA]/70">
                    A structured research plan with evidence-based progress and recommended next actions.
                  </p>
                </div>
                <span className="mt-3 inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-[#FAFAFA]">
                  Set up guided experiment
                  <ArrowRight className="h-3.5 w-3.5 transition group-hover:translate-x-0.5" aria-hidden />
                </span>
              </button>

              <button
                type="button"
                onClick={() => go("/tools/run-log?tab=experiments&create=independent")}
                className="group flex flex-col justify-between rounded-xl border border-[#2E2E2E] bg-[#141414] p-4 text-left transition hover:border-white/30 hover:bg-[#191919]"
              >
                <div>
                  <span className="inline-flex items-center gap-1.5 text-[14px] font-semibold text-[#FAFAFA]">
                    <Layers className="h-4 w-4 text-[#FAFAFA]/70" aria-hidden />
                    Independent experiment
                  </span>
                  <p className="mt-1.5 text-[12.5px] leading-relaxed text-[#FAFAFA]/60">
                    A research workspace whose organisation and progression are controlled directly by you.
                  </p>
                </div>
                <span className="mt-3 inline-flex items-center gap-1.5 text-[12.5px] font-medium text-[#FAFAFA]/85">
                  Create independent workspace
                  <ArrowRight className="h-3.5 w-3.5 transition group-hover:translate-x-0.5" aria-hidden />
                </span>
              </button>
            </div>
          </section>

          {/* 2. Continue an existing experiment */}
          <section className="space-y-2.5 border-t border-[#2E2E2E]/80 pt-4" aria-label="Continue existing experiment">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[12px] font-semibold uppercase tracking-[0.12em] text-[#FAFAFA]/50">
                Continue existing experiment
                {totalActiveExperiments > 0 ? ` · ${totalActiveExperiments}` : ""}
              </h3>
              <button
                type="button"
                onClick={() => go("/tools/run-log?tab=experiments")}
                className="text-[12px] text-[#FAFAFA]/65 underline-offset-2 hover:text-[#FAFAFA] hover:underline"
              >
                Browse all experiments
              </button>
            </div>

            {recentExperiments.length > 0 ? (
              <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {recentExperiments.map((exp) => {
                  const counts = displayCounts(exp, "direct");
                  const isGuided = Boolean(exp.guided_plan?.template_id);
                  return (
                    <li key={exp.id}>
                      <button
                        type="button"
                        onClick={() => go(`/tools/run-log?tab=experiments&experiment=${encodeURIComponent(exp.id)}`)}
                        className="group flex w-full items-center justify-between gap-3 rounded-xl border border-[#2E2E2E] bg-[#141414] px-3.5 py-2.5 text-left transition hover:border-white/25 hover:bg-[#191919]"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[#FAFAFA]/55" aria-hidden />
                            <span className="truncate text-[13.5px] font-medium text-[#FAFAFA]">{exp.name}</span>
                            {isGuided ? (
                              <span className="shrink-0 rounded border border-[#A6ECC8]/30 bg-[#A6ECC8]/10 px-1.5 py-0.5 text-[10px] font-medium text-[#A6ECC8]">
                                Guided
                              </span>
                            ) : null}
                          </div>
                          <p className="mt-0.5 truncate text-[11.5px] text-[#FAFAFA]/50">
                            {counts.datasets} {counts.datasets === 1 ? "dataset" : "datasets"} · {counts.models}{" "}
                            {counts.models === 1 ? "model" : "models"} · {counts.runs}{" "}
                            {counts.runs === 1 ? "run" : "runs"}
                            {exp.last_activity_at || exp.updated_at
                              ? ` · ${formatRelative(exp.last_activity_at ?? exp.updated_at)}`
                              : ""}
                          </p>
                        </div>
                        <ArrowRight
                          className="h-4 w-4 shrink-0 text-[#FAFAFA]/35 transition group-hover:translate-x-0.5 group-hover:text-[#FAFAFA]"
                          aria-hidden
                        />
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : loadingExperiments ? (
              <p className="rounded-xl border border-[#2E2E2E] bg-[#141414]/60 px-3.5 py-3 text-[12.5px] text-[#FAFAFA]/55">
                Loading your experiments…
              </p>
            ) : experimentsError ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#2E2E2E] bg-[#141414]/60 px-3.5 py-3 text-[12.5px] text-[#FAFAFA]/65">
                <span>Could not load your experiments ({experimentsError}).</span>
                <button
                  type="button"
                  onClick={() => void fetchLightweightExperiments()}
                  className="rounded-lg border border-white/20 px-2.5 py-1 text-[12px] font-medium text-[#FAFAFA] hover:border-white/35"
                >
                  Try again
                </button>
              </div>
            ) : (
              <p className="rounded-xl border border-[#2E2E2E] bg-[#141414]/60 px-3.5 py-3 text-[12.5px] text-[#FAFAFA]/55">
                No active experiments yet. Start a guided or independent experiment above.
              </p>
            )}
          </section>

          {/* 3. Explicit standalone instrument access */}
          <section className="space-y-2.5 border-t border-[#2E2E2E]/80 pt-4" aria-label="Open standalone instrument">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="inline-flex items-center gap-1.5 text-[12px] font-semibold uppercase tracking-[0.12em] text-[#FAFAFA]/50">
                <Wrench className="h-3.5 w-3.5" aria-hidden />
                Standalone instrument
              </h3>
              <span className="text-[11.5px] text-[#FAFAFA]/45">
                Unassigned — runs won&apos;t belong to an experiment unless you assign them
              </span>
            </div>

            <div className="flex flex-wrap gap-2">
              {STANDALONE_INSTRUMENTS.map((inst) => (
                <button
                  key={inst.to}
                  type="button"
                  title={inst.detail}
                  onClick={() => go(inst.to)}
                  className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-[#2E2E2E] bg-[#141414] px-3 py-1.5 text-[12.5px] font-medium text-[#FAFAFA]/80 transition hover:border-white/30 hover:text-[#FAFAFA]"
                >
                  <Sparkles className="h-3 w-3 text-[#FAFAFA]/45" aria-hidden />
                  {inst.label}
                </button>
              ))}
            </div>
          </section>
        </div>

        <div className="shrink-0 border-t border-[#2E2E2E] bg-[#090909] px-5 py-2.5 text-[11.5px] text-[#FAFAFA]/45">
          Choosing an option only navigates — nothing is created or computed until you confirm.
        </div>
      </DialogContent>
    </Dialog>
  );
}
