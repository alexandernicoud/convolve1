import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";

const RESOLVE_TIMEOUT_MS = 20_000;

function looksLikeInternalId(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(trimmed)) return true;
  if (/^(trained|uploaded|dataset|run):/i.test(trimmed)) return true;
  return /^[0-9a-f]{16,}$/i.test(trimmed);
}

export function InheritedArtifactStatus({
  loading,
  error,
  loadingText,
  detail,
  instrument,
  name,
  onRetry,
  onChooseAnother,
}: {
  loading: boolean;
  error?: string | null;
  loadingText: string;
  detail?: string | null;
  instrument?: string | null;
  name?: string | null;
  onRetry?: () => void;
  onChooseAnother?: () => void;
}) {
  const [timedOut, setTimedOut] = useState(false);

  useEffect(() => {
    if (!loading) {
      setTimedOut(false);
      return;
    }
    const timer = window.setTimeout(() => setTimedOut(true), RESOLVE_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [loading]);

  const knownName = [instrument, name].filter((part) => part && !looksLikeInternalId(part)).join(" · ");
  const shownDetail = knownName || (detail && !looksLikeInternalId(detail) ? detail : null);
  const failed = Boolean(error) || timedOut;
  const message = error || (timedOut ? "The selected artifact could not be retrieved in time." : null);

  if (loading && !failed) {
    return (
      <div className="flex items-start gap-2.5 rounded-xl border border-[#2E2E2E] bg-[#141414] px-3.5 py-3" role="status" aria-live="polite">
        <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-[#A6ECC8]" aria-hidden />
        <div className="min-w-0">
          <p className="text-[13.5px] text-[#FAFAFA]">{loadingText}</p>
          {shownDetail ? <p className="mt-0.5 truncate text-[12px] text-[#FAFAFA]/55">{shownDetail}</p> : null}
          {onChooseAnother ? (
            <button type="button" className="mt-2 text-[12.5px] text-[#FAFAFA]/70 underline underline-offset-2" onClick={onChooseAnother}>
              Choose another
            </button>
          ) : null}
        </div>
      </div>
    );
  }
  if (!failed) return null;
  return (
    <div className="rounded-xl border border-[#2E2E2E] bg-[#141414] px-3.5 py-3">
      <p className="text-[13px] text-[#FCA5A5]">{message}</p>
      <div className="mt-2 flex flex-wrap gap-3">
        {onRetry ? (
          <button type="button" className="text-[12.5px] text-[#FAFAFA]/85 underline underline-offset-2" onClick={onRetry}>
            Try again
          </button>
        ) : null}
        {onChooseAnother ? (
          <button type="button" className="text-[12.5px] text-[#FAFAFA]/70 underline underline-offset-2" onClick={onChooseAnother}>
            Choose another
          </button>
        ) : null}
      </div>
    </div>
  );
}
