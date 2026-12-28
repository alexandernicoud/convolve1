import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { ConvolveMark } from "@/components/brand/ConvolveMark";
import { useAuth } from "@/context/AuthContext";
import { asset, trace } from "@/features/marketing2/data";
import { refreshOverview, useOverviewRecord } from "@/features/workflow/overviewCache";
import { readStoredContext } from "@/features/workflow/persistence";
import { terminalMap, useGuidanceStore } from "@/features/workflow/guidance/store";
import { useWorkflow } from "@/features/workflow/snapshot";
import type { StageView } from "@/features/workflow/types";
import { useRunsStore } from "@/state/runsStore";
import { cn } from "@/lib/utils";
import {
  claimWelcome,
  dismissWelcome,
  getEntryToken,
  setEntryOverlayOpen,
  subscribeEntry,
} from "./pending";
import { resolveWelcome, type WelcomeExplicit, type WelcomeModel, type WelcomeRun } from "./resolveWelcome";

const STAGE: Record<string, string> = {
  define: "Labeling",
  generate: "Dataset",
  train: "Training",
  analyse: "Analysis",
  evaluate: "Evaluation",
  deploy: "Paper deployment",
};

function recordedStage(stages: StageView[]): string | null {
  const hit = [...stages].reverse().find((stage) =>
    stage.artifact === "completed" || stage.artifact === "interrupted" || stage.artifact === "attention" || stage.artifact === "running",
  );
  if (!hit) return null;
  const state = hit.artifact === "completed" ? "recorded" : hit.artifact === "running" ? "in progress" : hit.artifact === "interrupted" ? "interrupted" : "needs attention";
  return `${STAGE[hit.stage] || hit.stage} · ${state}`;
}

function asRun(run: {
  id: string;
  tool?: string | null;
  status?: string | null;
  progress?: number | null;
  route?: string | null;
  updated_at?: number | null;
  recovery?: WelcomeRun["recovery"];
} | null | undefined): WelcomeRun | null {
  if (!run?.id) return null;
  return {
    id: run.id,
    tool: run.tool || "unknown",
    status: run.status || "unknown",
    progress: run.progress,
    route: run.route,
    updated_at: run.updated_at,
    recovery: run.recovery,
  };
}

export function EntryWelcomeGate() {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const { user } = useAuth();
  const accountId = user?.id ?? null;
  const entryToken = useSyncExternalStore(subscribeEntry, getEntryToken, () => 0);
  const [eventId, setEventId] = useState<string | null>(null);
  const preview = import.meta.env.DEV ? new URLSearchParams(search).get("welcomePreview") : null;

  useEffect(() => {
    setEventId(claimWelcome(accountId));
  }, [accountId, entryToken]);

  const open = pathname === "/dashboard" && (eventId != null || preview != null);
  useEffect(() => {
    setEntryOverlayOpen(open);
    return () => setEntryOverlayOpen(false);
  }, [open]);

  if (!open || !accountId || (eventId == null && preview == null)) return null;
  return (
    <EntryWelcome
      accountId={accountId}
      preview={preview}
      onDone={() => {
        if (eventId) dismissWelcome(accountId);
        setEventId(null);
        if (preview) navigate("/dashboard", { replace: true });
      }}
    />
  );
}

function EntryWelcome({ accountId, onDone, preview }: { accountId: string; onDone: () => void; preview?: string | null }) {
  const record = useOverviewRecord();
  const workflow = useWorkflow();
  const runsById = useRunsStore((state) => state.runsById);
  const [intent, setIntent] = useState(false);
  const same = record.accountId === accountId;
  const data = same ? record.data : null;
  const overview: "loading" | "unavailable" | "ready" = data ? "ready" : same && record.error ? "unavailable" : "loading";

  const returns = useGuidanceStore((state) => state.terminalQueue);
  const explicit = useMemo<WelcomeExplicit | null>(() => {
    if (workflow.accountId !== accountId) return null;
    if (workflow.context.selection !== "explicit" || !workflow.context.asset || !workflow.primary) return null;
    if (workflow.primary.id === "deploy-model" || workflow.primary.id === "begin-generate") return null;
    if (!workflow.primary.to.startsWith("/")) return null;
    const assetId = workflow.context.asset.id;
    const stored = readStoredContext(accountId);
    const destination = stored?.asset?.kind === workflow.context.asset.kind && stored.asset.id === assetId ? stored.destination : null;
    const overviewRun = data?.runs.find((run) => run.id === assetId) ?? null;
    return {
      title: workflow.context.title,
      stage: recordedStage(workflow.stages),
      actionLabel: workflow.primary.label,
      to: destination || workflow.primary.to,
      run: asRun(overviewRun),
    };
  }, [accountId, data, workflow]);
  const review = useMemo(() => {
    if (overview !== "ready") return null;
    const acknowledged = terminalMap(accountId);
    const events = returns.filter((event) => event.draft.returned && !(event.id in acknowledged) && event.primary?.href.startsWith("/tools/"));
    const event = events[0];
    if (!event?.primary) return null;
    return { title: event.draft.identity, to: event.primary.href, eventId: event.id, extra: Math.max(0, events.length - 1) };
  }, [accountId, overview, returns]);

  const resolved = resolveWelcome({
    overview,
    counts: {
      datasets: data?.datasets.length ?? 0,
      models: data?.models.length ?? 0,
      runs: data?.runs.length ?? 0,
      bots: data?.bots.length ?? 0,
      experiments: data?.experiments?.length ?? 0,
    },
    live: Object.values(runsById).map((run) => asRun(run)).filter((run): run is WelcomeRun => run != null),
    explicit,
    review,
  });
  const model = previewWelcome(preview, explicit) ?? resolved;
  const dismissTerminal = useGuidanceStore((state) => state.dismissTerminal);
  const holdReturnDialogs = useGuidanceStore((state) => state.holdReturnDialogs);

  return (
    <WelcomeDialog
      model={model}
      intent={intent}
      hasResearch={model.kind === "choose" || model.kind === "continue" || model.kind === "attention" || model.kind === "running" || model.kind === "review"}
      presentation={Boolean(preview)}
      onIntent={() => setIntent(true)}
      onClose={onDone}
      onAcknowledge={model.kind === "review" && model.eventId !== "preview" ? () => { dismissTerminal(accountId, model.eventId); holdReturnDialogs(); } : undefined}
      onRetry={() => { void refreshOverview(accountId); }}
    />
  );
}

function previewWelcome(preview: string | null | undefined, explicit: WelcomeExplicit | null): WelcomeModel | null {
  if (!preview || !import.meta.env.DEV) return null;
  const to = explicit?.to.startsWith("/tools/") ? explicit.to : "/tools/run-log";
  if (preview === "continue") {
    return { kind: "continue", title: explicit?.title || "Selected research", stage: explicit?.stage ?? null, actionLabel: explicit?.actionLabel || "Continue researching", to };
  }
  if (preview === "review") return { kind: "review", title: explicit?.title || "Selected research", to, eventId: "preview", extra: 0 };
  if (preview === "milestones") return { kind: "review", title: explicit?.title || "Selected research", to, eventId: "preview", extra: 2 };
  if (preview === "interrupted") {
    return {
      kind: "attention",
      tool: "Research",
      runId: "preview",
      status: "interrupted",
      note: "Development preview. No checkpoint is invented for this preview. Opening a real interrupted session does not resume it.",
      to,
    };
  }
  if (preview === "unavailable") return { kind: "unavailable" };
  if (preview === "choose") return { kind: "choose" };
  if (preview === "empty") return { kind: "empty" };
  if (preview === "running") return { kind: "running", tool: "Research", runId: "preview", status: "running", progress: null, to };
  return null;
}

const primaryClass = "inline-flex min-h-11 w-full items-center justify-center rounded-full bg-[#FAFAFA] px-5 text-[15px] font-semibold text-[#050505] transition hover:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-[#A6ECC8]/70";
const secondaryClass = "inline-flex min-h-11 w-full items-center justify-center rounded-full border border-[#2E2E2E] px-5 text-[15px] font-medium text-[#FAFAFA]/80 transition hover:border-white/30 hover:text-[#FAFAFA] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#A6ECC8]/70";

export function WelcomeDialog({
  model,
  intent,
  hasResearch,
  presentation = false,
  onIntent,
  onClose,
  onRetry,
  onAcknowledge,
}: {
  model: WelcomeModel;
  intent: boolean;
  hasResearch: boolean;
  presentation?: boolean;
  onIntent: () => void;
  onClose: () => void;
  onRetry?: () => void;
  onAcknowledge?: () => void;
}) {
  const navigate = useNavigate();
  const chart = asset(trace.input);
  const attention = asset(trace.gradcam);
  const finish = () => {
    onAcknowledge?.();
    onClose();
  };
  const go = (to: string) => {
    finish();
    navigate(to);
  };

  return (
    <Dialog.Root open onOpenChange={(next) => { if (!next) finish(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[200] bg-black/75" />
        <Dialog.Content
          aria-describedby="entry-welcome-copy"
          className="fixed inset-0 z-[200] flex h-[100dvh] w-full max-w-none flex-col overflow-hidden border-[#2E2E2E] bg-[#0D0D0D] text-[#FAFAFA] outline-none sm:inset-auto sm:left-1/2 sm:top-1/2 sm:h-auto sm:max-h-[min(860px,calc(100dvh-3rem))] sm:w-[min(960px,calc(100vw-3rem))] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-2xl sm:border sm:shadow-[0_40px_120px_rgba(0,0,0,0.65)]"
          onCloseAutoFocus={(event) => {
            const heading = document.querySelector("h1");
            if (heading instanceof HTMLElement) {
              event.preventDefault();
              heading.setAttribute("tabindex", "-1");
              heading.focus();
            }
          }}
        >
          <div className="flex min-h-0 flex-1 flex-col sm:grid sm:grid-cols-[minmax(0,0.86fr)_minmax(0,1.14fr)]">
            <figure className="relative h-[140px] shrink-0 overflow-hidden border-b border-[#2E2E2E] bg-[#050505] sm:h-auto sm:min-h-[420px] sm:border-b-0 sm:border-r">
              {attention ? (
                <img src={attention} alt="Recorded attention map from a Convolve analysis of a candlestick chart" className="h-full w-full object-cover" />
              ) : (
                <div className="h-full w-full bg-[#141414]" />
              )}
              {chart ? (
                <img
                  src={chart}
                  alt="The candlestick chart used as the input for that analysis"
                  className="absolute bottom-3 left-3 h-16 w-16 rounded-md border border-[#2E2E2E] object-cover shadow-[0_12px_30px_rgba(0,0,0,0.55)] sm:bottom-5 sm:left-5 sm:h-24 sm:w-24"
                />
              ) : null}
              <figcaption className="absolute inset-x-0 top-0 bg-gradient-to-b from-[#050505] via-[#050505]/75 to-transparent px-4 pb-8 pt-3 text-[11px] leading-snug text-white/70 sm:px-5 sm:pt-4">
                Recorded Convolve analysis. Not this account&apos;s research.
              </figcaption>
            </figure>
            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-[max(1rem,env(safe-area-inset-top))] sm:px-8 sm:py-8">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <ConvolveMark className="h-7 w-7" title="Convolve" />
                  <span className="text-[15px] font-semibold tracking-tight">convolve.</span>
                </div>
                <Dialog.Close className="flex h-11 w-11 items-center justify-center rounded-full text-white/70 hover:bg-white/10 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-[#A6ECC8]/70" aria-label="Close">
                  <X className="h-4 w-4" />
                </Dialog.Close>
              </div>
              {presentation ? (
                <p className="mt-4 text-[11px] uppercase tracking-[0.16em] text-[#A6ECC8]">Presentation preview</p>
              ) : null}
              {intent ? (
                <IntentBody hasResearch={hasResearch} onClose={onClose} onGo={go} />
              ) : (
                <WelcomeBody model={model} onIntent={onIntent} onClose={finish} onRetry={onRetry} onGo={go} />
              )}
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function WelcomeBody({
  model,
  onIntent,
  onClose,
  onRetry,
  onGo,
}: {
  model: WelcomeModel;
  onIntent: () => void;
  onClose: () => void;
  onRetry?: () => void;
  onGo: (to: string) => void;
}) {
  if (model.kind === "loading") {
    return (
      <Copy
        title="Welcome."
        copy="Research details are still loading. You can enter the workspace now. This does not mean the account has no research."
        primary="Explore the workspace first"
        onPrimary={onClose}
      />
    );
  }
  if (model.kind === "unavailable") {
    return (
      <Copy
        title="Research details are unavailable."
        copy="The research record could not be loaded, so this account is not shown as empty. You can retry, or enter the workspace and come back to Overview."
        primary="Retry"
        onPrimary={() => onRetry?.()}
        secondary="Explore the workspace first"
        onSecondary={onClose}
      />
    );
  }
  if (model.kind === "running") {
    return (
      <Copy
        title="Research is running."
        copy="A computation this account is tracking is still in progress. Opening it does not start another one."
        detail={[
          model.tool,
          model.status === "queued" ? "Queued" : "Running",
          model.runId,
          model.progress,
        ].filter(Boolean).join(" · ")}
        primary="View research progress"
        onPrimary={() => onGo(model.to)}
        secondary="Explore the workspace first"
        onSecondary={onClose}
      />
    );
  }
  if (model.kind === "attention") {
    const title = model.status === "failed" ? "A research session failed." : model.status === "cancelled" ? "A research session was cancelled." : "A research session was interrupted.";
    return (
      <Copy
        title={title}
        copy={model.note}
        detail={[model.tool, model.status === "interrupted" ? "Interrupted" : model.status === "failed" ? "Failed" : "Cancelled", model.runId].join(" · ")}
        primary="Inspect research session"
        onPrimary={() => onGo(model.to)}
        secondary="Explore the workspace first"
        onSecondary={onClose}
      />
    );
  }
  if (model.kind === "review") {
    const extra = model.extra > 0 ? `${model.extra} other recorded completion${model.extra === 1 ? "" : "s"} stay in Recent research.` : null;
    return (
      <Copy
        title="A recorded result is ready to review."
        copy="A computation you had open is now recorded as finished. Convolve was not monitoring it while this browser was closed. Opening it does not start another computation."
        detail={[model.title, extra].filter(Boolean).join(" · ")}
        primary="Review your results"
        onPrimary={() => onGo(model.to)}
        secondary="Explore the workspace first"
        onSecondary={onClose}
      />
    );
  }
  if (model.kind === "continue") {
    return (
      <Copy
        title="Welcome back."
        copy="Your last selected research is still available. Continuing opens that record. It does not launch a new computation."
        detail={[model.title, model.stage].filter(Boolean).join(" · ")}
        primary="Continue researching"
        onPrimary={() => onGo(model.to)}
        secondary="Start new research"
        onSecondary={onIntent}
      />
    );
  }
  if (model.kind === "choose") {
    return (
      <Copy
        title="Welcome back."
        copy="This account has research, and no single continuation is selected. Choose an existing dataset, model, or result, or start something new."
        primary="Choose research"
        onPrimary={() => onGo("/tools/run-log")}
        secondary="Start new research"
        onSecondary={onIntent}
      />
    );
  }
  return (
    <Copy
      title="Your research starts here."
      copy="Build neural networks, understand what they learn and investigate their behaviour in financial markets."
      primary="Start researching"
      onPrimary={onIntent}
      secondary="Explore the workspace first"
      onSecondary={onClose}
    />
  );
}

function Copy({
  title,
  copy,
  detail,
  primary,
  onPrimary,
  secondary,
  onSecondary,
}: {
  title: string;
  copy: string;
  detail?: string;
  primary: string;
  onPrimary: () => void;
  secondary?: string;
  onSecondary?: () => void;
}) {
  return (
    <div className="mt-6 flex min-h-0 flex-1 flex-col sm:mt-8">
      <Dialog.Title className="max-w-md text-[clamp(1.7rem,4vw,2.35rem)] font-semibold leading-[1.05] tracking-tight text-[#FAFAFA]">
        {title}
      </Dialog.Title>
      <Dialog.Description id="entry-welcome-copy" className="mt-3 max-w-md text-[15px] leading-relaxed text-white/70">
        {copy}
      </Dialog.Description>
      {detail ? <p className="mt-4 max-w-md text-[13px] leading-relaxed text-white/55">{detail}</p> : null}
      <div className="mt-auto flex flex-col gap-2 pt-6">
        <button type="button" className={primaryClass} onClick={onPrimary}>{primary}</button>
        {secondary && onSecondary ? (
          <button type="button" className={secondaryClass} onClick={onSecondary}>{secondary}</button>
        ) : null}
      </div>
    </div>
  );
}

function IntentBody({ hasResearch, onClose, onGo }: { hasResearch: boolean; onClose: () => void; onGo: (to: string) => void }) {
  const options: { title: string; copy: string; to?: string; dismiss?: boolean }[] = [
    {
      title: "Build my first AI",
      copy: "Create compatible training data, train a neural network, understand its behaviour, and evaluate its results. Generator is the first instrument. Nothing is created until you configure it.",
      to: "/tools/generator",
    },
    {
      title: "Investigate labeling methods",
      copy: "Labeling Optimizer compares candidate labeling configurations on past prices. The search is in-sample. It does not establish profitability.",
      to: "/tools/optimizer",
    },
    {
      title: "Create a training dataset",
      copy: "Generator builds a labelled chart dataset. Every scientific setting stays available. The method is not changed for you.",
      to: "/tools/generator",
    },
  ];
  if (hasResearch) {
    options.push({
      title: "Continue existing research",
      copy: "Open Search Hub and choose a dataset, model, or result already on this account.",
      to: "/tools/run-log",
    });
  }
  options.push({
    title: "Explore instruments",
    copy: "Leave guided entry and use the workspace directly. Every instrument stays available.",
    dismiss: true,
  });
  return (
    <div className="mt-6 flex min-h-0 flex-1 flex-col">
      <Dialog.Title className="text-[clamp(1.55rem,3.5vw,2rem)] font-semibold leading-tight tracking-tight">Where should this research begin?</Dialog.Title>
      <Dialog.Description id="entry-welcome-copy" className="mt-2 text-[14px] leading-relaxed text-white/70">
        Choose an instrument. Nothing runs, and no credits are spent, until you start it yourself.
      </Dialog.Description>
      <ul className="mt-4 flex flex-col gap-2">
        {options.map((option) => (
          <li key={option.title}>
            <button
              type="button"
              className={cn(
                "w-full rounded-xl border border-[#2E2E2E] bg-[#141414] px-4 py-3 text-left transition hover:border-white/25 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#A6ECC8]/70",
                option.dismiss && "bg-transparent",
              )}
              onClick={() => (option.dismiss || !option.to ? onClose() : onGo(option.to))}
            >
              <span className="block text-[14px] font-semibold text-[#FAFAFA]">{option.title}</span>
              <span className="mt-1 block text-[13px] leading-snug text-white/60">{option.copy}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
