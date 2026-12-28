import { useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { WelcomeDialog } from "./EntryWelcome";
import type { WelcomeModel } from "./resolveWelcome";

const MODELS: Record<string, WelcomeModel> = {
  empty: { kind: "empty" },
  choose: { kind: "choose" },
  continue: {
    kind: "continue",
    title: "Presentation dataset",
    stage: "Dataset · recorded",
    actionLabel: "Train on this dataset",
    to: "/tools/trainer",
  },
  running: {
    kind: "running",
    tool: "Trainer",
    runId: "presentation-run",
    status: "running",
    progress: null,
    to: "/tools/run-log",
  },
  interrupted: {
    kind: "attention",
    tool: "Trainer",
    runId: "presentation-run",
    status: "interrupted",
    note: "This session was interrupted. No resume checkpoint is recorded.",
    to: "/tools/run-log",
  },
  failed: {
    kind: "attention",
    tool: "Backtester",
    runId: "presentation-run",
    status: "failed",
    note: "This session failed. Opening it does not start it again.",
    to: "/tools/run-log",
  },
  unavailable: { kind: "unavailable" },
  loading: { kind: "loading" },
};

/** Isolated visual check. It does not read or write the research database. */
export default function EntryPreview() {
  const [params] = useSearchParams();
  const variant = params.get("variant") || "empty";
  const [intent, setIntent] = useState(params.get("intent") === "1");
  const [open, setOpen] = useState(true);
  const model = useMemo(() => MODELS[variant] || MODELS.empty, [variant]);
  const hasResearch = variant === "choose" || variant === "continue" || variant === "running" || variant === "interrupted" || variant === "failed";
  return (
    <div className="min-h-[100dvh] bg-[#050505] text-[#FAFAFA]">
      <p className="px-6 pt-8 text-[13px] text-white/55">Overview preview. The dialog uses presentation copy, not an account.</p>
      {open ? (
        <WelcomeDialog
          presentation
          model={model}
          intent={intent}
          hasResearch={hasResearch}
          onIntent={() => setIntent(true)}
          onClose={() => setOpen(false)}
          onRetry={() => undefined}
        />
      ) : (
        <p className="px-6 pt-6 text-[15px]">Welcome dismissed.</p>
      )}
    </div>
  );
}
