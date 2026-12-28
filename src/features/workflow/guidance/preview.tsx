import { useMemo } from "react";
import { useLocation } from "react-router-dom";
import type { GuidanceOffer } from "./logic";
import { previewOffer } from "./topics";
import type { TerminalDraft, TerminalStatus } from "./terminal";

const RECOVERY = new Set(["failed", "interrupted", "resume", "cancelled"]);

/** Development completion preview. Production builds ignore the query. */
export function terminalPreviewActive(search: string, instrument: string): boolean {
  if (!import.meta.env.DEV) return false;
  const which = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search).get("terminalPreview");
  if (!which) return false;
  return which === instrument || (instrument === "trainer" && RECOVERY.has(which));
}

/** Development presentation. Production builds ignore the query, and the 60s gate is unchanged. */
export function usePreviewOffer(instrument: string): GuidanceOffer | null {
  const { search } = useLocation();
  return useMemo(() => {
    if (!import.meta.env.DEV) return null;
    const which = new URLSearchParams(search).get("waitingPreview");
    if (which !== instrument) return null;
    return previewOffer(instrument);
  }, [instrument, search]);
}

function structuralDraft(which: string): TerminalDraft {
  const recovery: Record<string, { status: TerminalStatus; recoverable?: boolean; headlineInstrument: TerminalDraft["instrument"] }> = {
    failed: { status: "failed", headlineInstrument: "train" },
    interrupted: { status: "interrupted", headlineInstrument: "train" },
    resume: { status: "interrupted", recoverable: true, headlineInstrument: "train" },
    cancelled: { status: "cancelled", headlineInstrument: "train" },
  };
  const known = recovery[which];
  const instrument = known?.headlineInstrument
    ?? (which === "optimizer" ? "define"
      : which === "generator" ? "generate"
      : which === "trainer" ? "train"
      : which === "analysis" ? "analyse"
      : which === "backtester" ? "evaluate"
      : which === "improve" ? "improve"
      : "deploy");
  const status = known?.status ?? "succeeded";
  const inspect = { label: "Stay on this page", href: typeof window === "undefined" ? "/" : window.location.pathname, kind: "inspect" as const };
  return {
    runId: `preview:${which}`,
    instrument,
    status,
    identity: "No recorded result is loaded for this preview.",
    artifactReady: status === "succeeded",
    facts: [],
    detail: status === "failed" ? "No error text is loaded for this preview." : null,
    recoverable: known?.recoverable,
    preview: true,
    primary: status === "succeeded" && instrument === "generate"
      ? { label: "Configure training", href: "/tools/trainer", kind: "continue" }
      : status === "succeeded" && instrument === "train"
        ? { label: "Configure analysis", href: "/tools/analysis", kind: "continue" }
        : status === "succeeded" && instrument === "define"
          ? { label: "Inspect labeling candidates", href: "/tools/optimizer", kind: "inspect" }
          : status === "succeeded" && instrument === "analyse"
            ? { label: "Inspect analysis findings", href: "/tools/analysis", kind: "inspect" }
            : status === "succeeded" && instrument === "evaluate"
              ? { label: "Inspect evaluation results", href: "/tools/backtester", kind: "inspect" }
              : status === "succeeded" && instrument === "improve"
                ? { label: "Compare research variants", href: "/tools/improve", kind: "inspect" }
                : status === "succeeded" && instrument === "deploy"
                  ? { label: "Open bot monitoring", href: "/tools/deploy/fleet", kind: "inspect" }
                  : status === "interrupted" && known?.recoverable
                    ? { label: "Inspect recovery options", href: "/tools/trainer", kind: "inspect" }
                    : inspect,
    secondary: [],
  };
}

/** Development presentation of a terminal dialog. It does not publish a run status. */
export function useTerminalPreview(instrument: string): GuidanceOffer | null {
  const { search } = useLocation();
  return useMemo(() => {
    if (!terminalPreviewActive(search, instrument)) return null;
    const which = new URLSearchParams(search).get("terminalPreview") || instrument;
    const draft = structuralDraft(which);
    return {
      active: false,
      items: [],
      computation: { runId: draft.runId, status: draft.status, fixture: true },
      terminal: draft,
    };
  }, [instrument, search]);
}

/** Layout stand-in so the card can be inspected against a progress region. It does not represent a job. */
export function FixtureMonitor() {
  return (
    <section data-computation-progress className="mb-8 scroll-mb-16 rounded-xl border border-[#2E2E2E] bg-[#0D0D0D] px-3 py-3">
      <p className="text-[11px] uppercase tracking-[0.06em] text-[#FAFAFA]/45">Presentation fixture</p>
      <p className="mt-1 text-[14px] text-[#FAFAFA]">No computation is running.</p>
      <p className="mt-1 text-[12.5px] leading-5 text-[#FAFAFA]/60">The bar below is not progress. The button does not cancel anything.</p>
      <div className="mt-3 h-1.5 rounded-full bg-[#2A2A2A]" />
      <button type="button" disabled className="mt-3 inline-flex min-h-11 items-center rounded-full border border-[#2E2E2E] px-3 text-[13px] text-[#FAFAFA]/55">
        Cancel (stand-in)
      </button>
    </section>
  );
}
