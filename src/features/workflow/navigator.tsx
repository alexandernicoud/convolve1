/**
 * The one workflow navigator. Desktop strip and phone sheet both read the provider.
 * A finished computation is a recorded artifact, not a scientific result.
 */
import { useId, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import type { ArtifactState, ResolvedWorkflow, StageView, WorkflowAction, WorkflowInstrument, WorkflowStage } from "./types";
import { useWorkflow } from "./snapshot";

const STAGES: WorkflowStage[] = ["define", "generate", "train", "analyse", "evaluate", "deploy"];

const STAGE_LABEL: Record<WorkflowStage | "improve", string> = {
  define: "Define",
  generate: "Generate",
  train: "Train",
  analyse: "Analyse",
  evaluate: "Evaluate",
  deploy: "Deploy",
  improve: "Improve",
};

const PURPOSE: Record<WorkflowStage | "improve", string> = {
  define: "Choose the label the dataset will teach.",
  generate: "Build the labelled charts.",
  train: "Fit a model on a recorded dataset.",
  analyse: "Inspect a recorded model.",
  evaluate: "Test a model on held-out charts.",
  deploy: "Configure a paper deployment.",
  improve: "An optional branch from a trained model. It is not a required stage.",
};

const INSTRUMENT_LABEL: Record<WorkflowInstrument, string> = {
  define: "Optimizer",
  generate: "Generator",
  train: "Trainer",
  analyse: "Analysis",
  evaluate: "Backtester",
  deploy: "Deploy",
  improve: "Improve",
  overview: "Overview",
  search: "Search",
  fleet: "Fleet",
};

function statusLine(stage: StageView): string {
  if (stage.artifact === "running") return "Running.";
  if (stage.artifact === "interrupted") return "Interrupted.";
  if (stage.artifact === "attention") return "Needs attention.";
  if (stage.artifact === "unknown") return "The link is incomplete.";
  if (stage.artifact === "completed") return "A record exists. That is not a scientific result.";
  if (stage.availability === "unavailable") return "Not available for this context.";
  if (stage.workspace) return "This instrument is open. Nothing is recorded yet.";
  return "Nothing is recorded for this context.";
}

function artifactMark(artifact: ArtifactState): string {
  if (artifact === "completed") return "bg-[#A6ECC8]";
  if (artifact === "running") return "bg-[#A6ECC8] animate-pulse";
  if (artifact === "interrupted" || artifact === "attention") return "bg-[#FCD34D]";
  if (artifact === "unknown") return "bg-[#FAFAFA]/40";
  return "bg-transparent";
}

function Icon({ stage }: { stage: WorkflowStage | "improve" }) {
  const common = { width: 14, height: 14, viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", strokeWidth: 1.4, "aria-hidden": true as const };
  if (stage === "define") return <svg {...common}><path d="M3 12.5 8 3.5 13 12.5" /><path d="M5 9.5h6" /></svg>;
  if (stage === "generate") return <svg {...common}><rect x="2.5" y="2.5" width="11" height="11" rx="1.5" /><path d="M5 8h6M8 5v6" /></svg>;
  if (stage === "train") return <svg {...common}><circle cx="4" cy="8" r="1.6" /><circle cx="12" cy="4.5" r="1.6" /><circle cx="12" cy="11.5" r="1.6" /><path d="M5.6 8H8m0 0 2.4-2.8M8 8l2.4 2.8" /></svg>;
  if (stage === "analyse") return <svg {...common}><circle cx="7" cy="7" r="3.2" /><path d="M9.4 9.4 13 13" /></svg>;
  if (stage === "evaluate") return <svg {...common}><path d="M2.5 12.5 6 8l2.2 2.2L13.5 4" /></svg>;
  if (stage === "deploy") return <svg {...common}><path d="M8 2.5v7" /><path d="M5.5 6.5 8 9.5l2.5-3" /><path d="M3.5 13.5h9" /></svg>;
  return <svg {...common}><path d="M3 11.5c2.5-5 7.5-5 10 0" /><path d="M10.5 4.5 13 6.5 11 8" /></svg>;
}

function identity(workflow: ResolvedWorkflow): { title: string; detail: string } {
  const tool = workflow.instrument ? INSTRUMENT_LABEL[workflow.instrument] : "Research";
  if (workflow.context.selection === "none" || !workflow.context.asset) {
    const formNote = workflow.limitations.find((item) => item.includes("form"));
    const need = workflow.primary?.kind === "configure" ? workflow.primary.label : formNote || "No asset selected.";
    return { title: tool, detail: need };
  }
  const name = workflow.context.title || "Recorded research";
  const membership = workflow.context.membership === "assigned"
    ? workflow.context.experimentName || "In an experiment"
    : workflow.context.membership === "unassigned"
      ? "Not assigned to an experiment"
      : workflow.context.selection === "suggestion"
        ? "Suggested. Not a selected context."
        : "Selected research context.";
  return { title: name, detail: `${tool} · ${membership}` };
}

function actionFor(workflow: ResolvedWorkflow, stage: WorkflowStage | "improve"): WorkflowAction | null {
  return workflow.actions.find((item) => item.stage === stage && item.to) ?? null;
}

function here(to: string, pathname: string, search: string): boolean {
  const query = to.indexOf("?");
  const path = query >= 0 ? to.slice(0, query) : to;
  const suffix = query >= 0 ? to.slice(query) : "";
  return path === pathname && (suffix === "" || suffix === search);
}

export function WorkflowCue({ active, children }: { active: boolean; children: string }) {
  if (!active) return null;
  return (
    <p data-workflow-cue className="mb-3 border-l-2 border-[#A6ECC8] pl-3 text-[13px] leading-snug text-[#FAFAFA]">
      {children}
    </p>
  );
}

function Node({
  stage,
  view,
  current,
  action,
  pathname,
  search,
  muted = false,
}: {
  stage: WorkflowStage | "improve";
  view?: StageView;
  current: boolean;
  action: WorkflowAction | null;
  pathname: string;
  search: string;
  muted?: boolean;
}) {
  const unavailable = muted || (view ? view.availability === "unavailable" : false);
  const label = (
    <span className="flex min-w-[3.75rem] flex-col items-center gap-1">
      <span className={`relative flex h-7 w-7 items-center justify-center rounded-full border text-[#FAFAFA] ${current ? "border-[#FAFAFA]" : unavailable ? "border-[#2E2E2E] text-[#FAFAFA]/35" : "border-[#2E2E2E]"}`}>
        <Icon stage={stage} />
        {view && view.artifact !== "none" ? <span className={`absolute -right-0.5 -top-0.5 h-1.5 w-1.5 rounded-full ${artifactMark(view.artifact)}`} /> : null}
      </span>
      <span className={`text-[11px] leading-none ${current ? "border-b border-[#A6ECC8] pb-0.5 text-[#FAFAFA]" : unavailable ? "text-[#FAFAFA]/35" : "text-[#FAFAFA]/70"}`}>
        {STAGE_LABEL[stage]}
      </span>
    </span>
  );
  if (!action || unavailable || here(action.to, pathname, search)) return label;
  return (
    <Link to={action.to} className="rounded-md focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#FAFAFA]/40">
      {label}
    </Link>
  );
}

function StageDetail({ workflow, pathname, search, heading = true }: { workflow: ResolvedWorkflow; pathname: string; search: string; heading?: boolean }) {
  const who = identity(workflow);
  return (
    <div className="border-t border-[#2E2E2E] px-1 py-2">
      {heading ? (
        <>
          <p className="text-[13px] text-[#FAFAFA]">{who.title}</p>
          <p className="mt-0.5 text-[12px] text-[#FAFAFA]/55">{who.detail}</p>
        </>
      ) : null}
      <ul className="mt-2 space-y-2">
        {workflow.stages.map((stage) => {
          const action = actionFor(workflow, stage.stage);
          return (
            <li key={stage.stage} className="grid grid-cols-[1.5rem_minmax(0,1fr)] gap-2">
              <span className="mt-0.5 text-[#FAFAFA]/70"><Icon stage={stage.stage} /></span>
              <div className="min-w-0">
                <p className="text-[13px] text-[#FAFAFA]">{STAGE_LABEL[stage.stage]}{stage.workspace ? " · open" : ""}</p>
                <p className="text-[12px] leading-snug text-[#FAFAFA]/55">{PURPOSE[stage.stage]} {statusLine(stage)}</p>
                {action && !here(action.to, pathname, search) ? (
                  <Link to={action.to} className="mt-0.5 inline-flex min-h-11 items-center text-[13px] text-[#FAFAFA] underline underline-offset-2">{action.label}</Link>
                ) : null}
              </div>
            </li>
          );
        })}
        <li className="grid grid-cols-[1.5rem_minmax(0,1fr)] gap-2">
          <span className="mt-0.5 text-[#FAFAFA]/70"><Icon stage="improve" /></span>
          <div>
            <p className="text-[13px] text-[#FAFAFA]">Improve · branch</p>
            <p className="text-[12px] leading-snug text-[#FAFAFA]/55">{PURPOSE.improve} {workflow.improve.availability === "optional" ? "A trained model is recorded." : "No trained model is recorded for this context."}</p>
            {workflow.improve.availability === "optional" && actionFor(workflow, "improve") ? (
              <Link to={actionFor(workflow, "improve")!.to} className="inline-flex min-h-11 items-center text-[13px] text-[#FAFAFA] underline underline-offset-2">Branch an improvement</Link>
            ) : null}
          </div>
        </li>
      </ul>
      {workflow.limitations.length ? (
        <ul className="mt-2 space-y-1">
          {workflow.limitations.map((item) => <li key={item} className="text-[12px] leading-snug text-[#FCD34D]">{item}</li>)}
        </ul>
      ) : null}
    </div>
  );
}

export function WorkflowStrip() {
  const workflow = useWorkflow();
  const { pathname, search } = useLocation();
  const [open, setOpen] = useState(false);
  const panelId = useId();
  if (!workflow.active) return null;
  const who = identity(workflow);
  const improveAction = actionFor(workflow, "improve");
  return (
    <div className="w-full min-w-0">
      <div className="flex min-h-11 min-w-0 flex-col gap-2 xl:flex-row xl:items-end xl:gap-3">
        <div className="min-w-0 max-w-[14rem] shrink-0">
          <p className="truncate text-[13px] leading-none text-[#FAFAFA]">{who.title}</p>
          <p className="mt-1 truncate text-[11px] leading-none text-[#FAFAFA]/55">{who.detail}</p>
        </div>
        <div className="flex min-w-0 flex-1 items-end gap-2">
          <div className="flex min-w-0 flex-1 items-end gap-1">
            {workflow.stages.map((stage, index) => (
              <div key={stage.stage} className="flex items-end">
                {index > 0 ? <span className="mb-3 h-px w-3 shrink-0 bg-[#2E2E2E]" aria-hidden /> : null}
                <Node stage={stage.stage} view={stage} current={stage.workspace} action={actionFor(workflow, stage.stage)} pathname={pathname} search={search} />
              </div>
            ))}
            <span className="mb-3 ml-1 h-px w-3 shrink-0 bg-[#2E2E2E]" aria-hidden />
            <span className="mb-4 text-[11px] text-[#FAFAFA]/35" aria-hidden>↳</span>
            <Node
              stage="improve"
              current={workflow.improve.workspace}
              muted={workflow.improve.availability !== "optional"}
              action={workflow.improve.availability === "optional" ? improveAction : null}
              pathname={pathname}
              search={search}
            />
          </div>
          <button
            type="button"
            className="shrink-0 rounded-full border border-[#2E2E2E] px-3 text-[12px] text-[#FAFAFA]/80 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#FAFAFA]/40 min-h-11"
            aria-expanded={open}
            aria-controls={panelId}
            onClick={() => setOpen((value) => !value)}
          >
            {open ? "Close" : "Stages"}
          </button>
        </div>
      </div>
      {open ? <div id={panelId}><StageDetail workflow={workflow} pathname={pathname} search={search} /></div> : null}
    </div>
  );
}

export function WorkflowPhone() {
  const workflow = useWorkflow();
  const { pathname, search } = useLocation();
  const [open, setOpen] = useState(false);
  if (!workflow.active) return null;
  const who = identity(workflow);
  const current = workflow.stages.find((stage) => stage.workspace);
  const stageName = workflow.instrument === "improve" ? "Improve" : current ? STAGE_LABEL[current.stage] : who.title;
  return (
    <>
      <button
        type="button"
        className="flex h-11 w-full min-w-0 items-center justify-between gap-3 rounded-full border border-[#2E2E2E] bg-[#0D0D0D] px-3 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#FAFAFA]/40"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
      >
        <span className="min-w-0">
          <span className="block truncate text-[13px] text-[#FAFAFA]">{stageName}{current?.workspace ? "" : ""}</span>
          <span className="block truncate text-[11px] text-[#FAFAFA]/55">{who.title === stageName ? who.detail : who.title}</span>
        </span>
        <span className="shrink-0 text-[12px] text-[#FAFAFA]/70">Workflow</span>
      </button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent
          side="bottom"
          className="max-h-[85dvh] overflow-y-auto border-[#2E2E2E] bg-[#0D0D0D] pb-[max(1.5rem,env(safe-area-inset-bottom))] text-[#FAFAFA]"
        >
          <SheetHeader>
            <SheetTitle className="text-[#FAFAFA]">{who.title}</SheetTitle>
            <SheetDescription className="text-[#FAFAFA]/70">{who.detail}</SheetDescription>
          </SheetHeader>
          <div className="mt-4 flex flex-wrap gap-3 pb-2">
            {workflow.stages.map((stage) => (
              <Node key={stage.stage} stage={stage.stage} view={stage} current={stage.workspace} action={actionFor(workflow, stage.stage)} pathname={pathname} search={search} />
            ))}
            <Node stage="improve" current={workflow.improve.workspace} muted={workflow.improve.availability !== "optional"} action={workflow.improve.availability === "optional" ? actionFor(workflow, "improve") : null} pathname={pathname} search={search} />
          </div>
          <StageDetail workflow={workflow} pathname={pathname} search={search} heading={false} />
          {workflow.primary && !here(workflow.primary.to, pathname, search) ? (
            <Link to={workflow.primary.to} onClick={() => setOpen(false)} className="mt-3 inline-flex min-h-11 items-center rounded-full bg-[#FAFAFA] px-4 text-[14px] font-semibold text-[#050505]">
              {workflow.primary.label}
            </Link>
          ) : null}
        </SheetContent>
      </Sheet>
    </>
  );
}

export function WorkflowNext() {
  const workflow = useWorkflow();
  const { pathname, search } = useLocation();
  const primary = workflow.primary;
  if (!workflow.active || !primary || primary.kind === "configure") return null;
  if (workflow.instrument === "overview") return null;
  if (here(primary.to, pathname, search)) return null;
  return (
    <div className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 border-t border-[#2E2E2E] px-3 py-1 sm:px-5 md:px-8 lg:px-10">
      <Link to={primary.to} className="inline-flex min-h-11 items-center rounded-full bg-[#FAFAFA] px-4 text-[13px] font-semibold text-[#050505]">
        {primary.label}
      </Link>
      {primary.limitation ? <p className="text-[12px] leading-snug text-[#FCD34D]">{primary.limitation}</p> : null}
    </div>
  );
}
