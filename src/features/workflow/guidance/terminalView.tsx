import { Link } from "react-router-dom";
import type { GuidedDialog } from "@/features/workspace/guided";
import type { TerminalEvent, TerminalFact } from "./terminal";

const primaryClass = "inline-flex min-h-11 w-full items-center justify-center rounded-full bg-[#FAFAFA] px-4 text-[14px] font-medium text-[#050505] sm:w-auto";
const secondaryClass = "inline-flex min-h-11 w-full items-center justify-center rounded-full border border-[#2E2E2E] px-4 text-[14px] text-[#FAFAFA] sm:w-auto";

function factTone(fact: TerminalFact): string {
  if (fact.tone === "negative") return "text-[#FCA5A5]";
  if (fact.tone === "positive") return "text-[#6EE7B7]";
  return "text-[#FAFAFA]";
}

/** The shared dialog slot. Dismissal acknowledges the event and leaves the result in place. */
export function terminalDialog(event: TerminalEvent, onDismiss: () => void): GuidedDialog {
  const { draft } = event;
  const statusLabel = draft.status === "succeeded" ? "Completed" : draft.status === "failed" ? "Did not finish" : draft.status === "cancelled" ? "Cancelled" : "Interrupted";
  const statusClass = draft.status === "succeeded" ? "text-[#A6ECC8]" : draft.status === "failed" ? "text-[#FCA5A5]" : "text-[#FAFAFA]/55";
  return {
    title: event.headline,
    description: draft.identity,
    descriptionClassName: "text-[13px] text-[#FAFAFA]/70",
    contentClassName: "flex max-h-[min(70dvh,calc(100dvh-var(--cv-mobile-nav,4.5rem)-env(safe-area-inset-bottom)-1.5rem))] flex-col overflow-hidden border-[#2E2E2E] bg-[#141414] text-[#FAFAFA] sm:max-w-xl",
    bodyClassName: "min-h-0 flex-1 overflow-y-auto",
    footerClassName: "shrink-0 bg-[#141414] pt-2",
    onDismiss,
    body: (
      <div className="space-y-3">
        <p className="text-[12px] text-[#FAFAFA]/55">Convolve</p>
        <p className={`text-[12px] font-medium ${statusClass}`}>{statusLabel}</p>
        {draft.facts.length ? (
          <dl className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {draft.facts.map((fact) => (
              <div key={fact.label} className="rounded-lg border border-[#2E2E2E] bg-[#0D0D0D] px-3 py-2">
                <dt className="text-[11px] text-[#FAFAFA]/55">{fact.label}</dt>
                <dd className={`mt-1 font-digits text-[16px] tabular-nums ${factTone(fact)}`}>{fact.value}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <p className="rounded-lg border border-[#2E2E2E] bg-[#0D0D0D] px-3 py-2 text-[13px] text-[#FAFAFA]/55">No result figures are loaded for this dialog.</p>
        )}
        <p className="text-[13px] leading-5 text-[#FAFAFA]/70">{event.context}</p>
        {draft.observation ? (
          <div className="space-y-1">
            <p className="text-[14px] leading-5 text-[#FAFAFA]">{draft.observation.headline}</p>
            <p className="text-[13px] leading-5 text-[#FAFAFA]/70">{draft.observation.interpretation}</p>
            {draft.observation.limitation ? <p className="text-[12px] leading-5 text-[#FAFAFA]/55">{draft.observation.limitation}</p> : null}
            {draft.observation.evidence ? <p className="text-[12px] leading-5 text-[#FAFAFA]/55">{draft.observation.evidence}</p> : null}
          </div>
        ) : null}
        {draft.detail ? <p className="text-[13px] leading-5 text-[#FAFAFA]/80">{draft.detail}</p> : null}
      </div>
    ),
    actions: (
      <div className="flex w-full flex-col gap-2 sm:flex-row sm:flex-wrap sm:justify-end">
        <button type="button" onClick={onDismiss} className={secondaryClass}>Close</button>
        {event.secondary.map((link) => (
          <Link key={link.href + link.label} to={link.href} onClick={onDismiss} className={secondaryClass}>{link.label}</Link>
        ))}
        {draft.observation?.action && draft.observation.action.href !== event.primary?.href ? (
          <Link to={draft.observation.action.href} onClick={onDismiss} className={secondaryClass}>{draft.observation.action.label}</Link>
        ) : null}
        {event.primary ? (
          <Link to={event.primary.href} onClick={onDismiss} className={primaryClass}>{event.primary.label}</Link>
        ) : null}
      </div>
    ),
  };
}
