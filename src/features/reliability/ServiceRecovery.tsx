/**
 * Compact service recovery for panel-level and page-level failures (U6).
 * Distinct from FrontendRecovery (render failures) and from permanent workflow chrome.
 */
import { useState } from "react";
import { Link } from "react-router-dom";
import { failureUserCopy, type ClassifiedFailure } from "@/lib/serviceFailure";
import { sanitizeText } from "./diagnostics";

type Props = {
  failure: ClassifiedFailure;
  onRetry?: () => void;
  /** Previous same-account data is still shown. */
  stale?: boolean;
  /** Configuration / selection still held in the instrument. */
  configurationPreserved?: boolean;
  /** Last confirmed computation status label when known. */
  lastConfirmedStatus?: string | null;
  /** Epoch ms of last successful retrieval. */
  lastRetrievedAt?: number | null;
  runId?: string | null;
  /** Affected operation label, e.g. "Research inventory". */
  operation?: string | null;
  compact?: boolean;
  className?: string;
};

export function ServiceRecovery({
  failure,
  onRetry,
  stale = false,
  configurationPreserved,
  lastConfirmedStatus,
  lastRetrievedAt,
  runId,
  operation,
  compact = false,
  className,
}: Props) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const copy = failureUserCopy(failure, { stale });
  const showRetry = Boolean(onRetry) && (failure.retryable || stale);

  const meta: { label: string; value: string }[] = [];
  if (operation) meta.push({ label: "Operation", value: operation });
  if (configurationPreserved) meta.push({ label: "Configuration", value: "Preserved" });
  if (lastConfirmedStatus) meta.push({ label: "Last confirmed status", value: lastConfirmedStatus });
  if (lastRetrievedAt != null) {
    meta.push({
      label: "Last successful retrieval",
      value: new Date(lastRetrievedAt).toLocaleString(),
    });
  }
  if (runId) meta.push({ label: "Run", value: runId });
  if (failure.status != null) meta.push({ label: "HTTP", value: String(failure.status) });

  return (
    <section
      role="alert"
      className={`rounded-xl border border-[#2E2E2E] bg-[#0D0D0D] text-[#FAFAFA] ${compact ? "px-3 py-3" : "px-4 py-4"} ${className ?? ""}`}
    >
      <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-[#FCD34D]">
        {stale ? "Could not refresh" : failure.title}
      </p>
      <h2 className={`mt-1.5 font-medium leading-snug ${compact ? "text-[15px]" : "text-[17px]"}`}>{copy.headline}</h2>
      <p className="mt-1.5 text-[13px] leading-relaxed text-[#FAFAFA]/70">{copy.body}</p>
      {meta.length ? (
        <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[12px] text-[#FAFAFA]/55">
          {meta.map((row) => (
            <div key={row.label} className="contents">
              <dt>{row.label}</dt>
              <dd className="m-0 break-words text-[#FAFAFA]/85">{row.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      <div className="mt-3 flex flex-wrap gap-2">
        {showRetry ? (
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex min-h-11 items-center rounded-full bg-[#FAFAFA] px-3.5 text-[13px] font-semibold text-[#050505]"
          >
            Try again
          </button>
        ) : null}
        {failure.requiresSignIn ? (
          <Link
            to="/login"
            className="inline-flex min-h-11 items-center rounded-full border border-[#2E2E2E] px-3.5 text-[13px] text-[#FAFAFA]"
          >
            Sign in
          </Link>
        ) : null}
        <Link
          to="/tools/run-log"
          className="inline-flex min-h-11 items-center rounded-full border border-[#2E2E2E] px-3.5 text-[13px] text-[#FAFAFA]"
        >
          Open Search Hub
        </Link>
      </div>
      <div className="mt-3 border-t border-[#2E2E2E] pt-2">
        <button
          type="button"
          className="text-[12px] text-[#FAFAFA]/60 underline underline-offset-2"
          onClick={() => setOpen((v) => !v)}
        >
          {open ? "Hide technical details" : "Technical details"}
        </button>
        {open ? (
          <pre className="mt-2 max-h-40 overflow-auto rounded-lg border border-[#2E2E2E] bg-[#141414] p-2.5 text-[11px] leading-snug text-[#FAFAFA]/75 whitespace-pre-wrap break-words">
            {sanitizeText(
              [`kind: ${failure.kind}`, failure.status != null ? `status: ${failure.status}` : null, failure.message]
                .filter(Boolean)
                .join("\n"),
              1200,
            )}
          </pre>
        ) : null}
        <button
          type="button"
          className="mt-2 inline-flex min-h-9 items-center rounded-full border border-[#2E2E2E] px-3 text-[12px] text-[#FAFAFA]/70"
          onClick={() => {
            const text = [`kind: ${failure.kind}`, `status: ${failure.status ?? "—"}`, failure.message, runId ? `run: ${runId}` : null]
              .filter(Boolean)
              .join("\n");
            void (async () => {
              try {
                await navigator.clipboard?.writeText(sanitizeText(text, 2000));
                setCopied(true);
                window.setTimeout(() => setCopied(false), 2000);
              } catch {
                setCopied(false);
              }
            })();
          }}
        >
          {copied ? "Copied" : "Copy diagnostics"}
        </button>
      </div>
    </section>
  );
}
