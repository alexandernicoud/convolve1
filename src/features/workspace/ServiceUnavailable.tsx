/**
 * Branded unavailable state for essential backend reads.
 * Try again must only retry the failed GET. It must not POST a computation.
 */
import { Link } from "react-router-dom";
import { ConvolveMark } from "@/components/brand/ConvolveMark";
import { failureUserCopy, type ClassifiedFailure } from "@/lib/serviceFailure";

type Props = {
  failure: ClassifiedFailure;
  onRetry?: () => void;
  /** Localized notice when previous same-account data is still shown. */
  stale?: boolean;
  className?: string;
};

export function ServiceUnavailable({ failure, onRetry, stale = false, className }: Props) {
  const text = failureUserCopy(failure, { stale });
  const showRetry = Boolean(onRetry) && (failure.retryable || stale);
  return (
    <section
      className={`mx-auto flex w-full max-w-xl flex-col items-start gap-4 rounded-2xl border border-[#2E2E2E] bg-[#0D0D0D] px-5 py-6 text-[#FAFAFA] ${className ?? ""}`}
      role="alert"
    >
      <ConvolveMark className="h-8 w-8 text-[#FAFAFA]" title="Convolve" />
      <div>
        <p className="text-[12px] font-medium uppercase tracking-wide text-[#FCD34D]">
          {stale ? "Could not refresh" : failure.title}
        </p>
        <h2 className="mt-2 text-[20px] font-medium leading-tight tracking-tight">{text.headline}</h2>
        <p className="mt-2 text-[14px] leading-relaxed text-[#FAFAFA]/70">{text.body}</p>
        {failure.status != null ? (
          <p className="mt-2 text-[12px] text-[#FAFAFA]/45">Status {failure.status}</p>
        ) : null}
      </div>
      <div className="flex flex-wrap gap-2">
        {showRetry ? (
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex min-h-11 items-center rounded-full bg-[#FAFAFA] px-4 text-[13px] font-semibold text-[#050505]"
          >
            Try again
          </button>
        ) : null}
        {failure.requiresSignIn ? (
          <Link
            to="/login"
            className="inline-flex min-h-11 items-center rounded-full border border-[#2E2E2E] px-4 text-[13px] text-[#FAFAFA]"
          >
            Sign in
          </Link>
        ) : null}
        <Link
          to="/"
          className="inline-flex min-h-11 items-center rounded-full border border-[#2E2E2E] px-4 text-[13px] text-[#FAFAFA]"
        >
          Return home
        </Link>
      </div>
    </section>
  );
}
