import { Loader2 } from "lucide-react";

export function InheritedArtifactStatus({
  loading,
  error,
  loadingText,
  detail,
  onRetry,
  onChooseAnother,
}: {
  loading: boolean;
  error?: string | null;
  loadingText: string;
  detail?: string | null;
  onRetry?: () => void;
  onChooseAnother?: () => void;
}) {
  if (loading) {
    return (
      <div className="flex items-start gap-2.5 rounded-xl border border-[#2E2E2E] bg-[#141414] px-3.5 py-3" role="status" aria-live="polite">
        <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-[#A6ECC8]" aria-hidden />
        <div className="min-w-0">
          <p className="text-[13.5px] text-[#FAFAFA]">{loadingText}</p>
          {detail ? <p className="mt-0.5 truncate text-[12px] text-[#FAFAFA]/55">{detail}</p> : null}
        </div>
      </div>
    );
  }
  if (!error) return null;
  return (
    <div className="rounded-xl border border-[#2E2E2E] bg-[#141414] px-3.5 py-3">
      <p className="text-[13px] text-[#FCA5A5]">{error}</p>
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
