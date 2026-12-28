/**
 * UX-13 — Always-discoverable Resume Tour control rendered inside DashboardTopBar
 * (both desktop header and compact mobile menu) ONLY when the guided tour is paused.
 */
import type { CSSProperties } from "react";
import { Play, X } from "lucide-react";
import { useLocation, useNavigate } from "react-router-dom";
import { cn } from "@/lib/utils";
import { isTourPaused } from "./model";
import { TOUR_STEPS } from "./steps";
import { useOnboardingStore } from "./store";

export function ResumeTourControl({
  variant = "header",
  style,
  onAction,
}: {
  variant?: "header" | "sheet";
  style?: CSSProperties;
  onAction?: () => void;
}) {
  const server = useOnboardingStore((s) => s.server);
  const view = useOnboardingStore((s) => s.view);
  const resume = useOnboardingStore((s) => s.resume);
  const exit = useOnboardingStore((s) => s.exit);
  const { pathname } = useLocation();
  const navigate = useNavigate();

  // Only show when explicitly paused (never when active, completed, dismissed, or new).
  if (view === "tour" || !isTourPaused(server)) return null;

  const stepIdx = Math.min(Math.max(0, server?.step ?? 0), TOUR_STEPS.length - 1);
  const step = TOUR_STEPS[stepIdx];
  const onStepRoute = pathname === step.route || pathname.startsWith(`${step.route}/`);

  const handleResume = () => {
    const target = resume();
    onAction?.();
    if (!onStepRoute) {
      navigate(target.route);
    }
  };

  const handleDismiss = () => {
    exit();
    onAction?.();
  };

  if (variant === "sheet") {
    return (
      <div className="mb-1 rounded-xl border border-[#A6ECC8]/35 bg-[#A6ECC8]/[0.07] p-2.5">
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={handleResume}
            className="flex min-h-10 flex-1 items-center gap-2 text-left text-[14px] font-medium text-[#FAFAFA]"
          >
            <Play className="h-4 w-4 shrink-0 fill-[#A6ECC8] text-[#A6ECC8]" aria-hidden />
            <span className="min-w-0">
              <span className="block leading-tight">Resume tour</span>
              <span className="block text-[11.5px] font-normal text-[#FAFAFA]/60">
                Paused at {step.label}
                {!onStepRoute ? ` · opens ${step.page}` : ""}
              </span>
            </span>
          </button>
          <button
            type="button"
            onClick={handleDismiss}
            aria-label="Dismiss paused tour"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[#FAFAFA]/50 hover:bg-white/10 hover:text-[#FAFAFA]"
          >
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      className={cn(
        "inline-flex items-center overflow-hidden rounded-lg border border-[#A6ECC8]/45 bg-[#A6ECC8]/[0.09] text-[#FAFAFA]",
      )}
      style={style}
      data-tour-resume
    >
      <button
        type="button"
        onClick={handleResume}
        title={
          onStepRoute
            ? `Resume guided tour at ${step.label}`
            : `Resume guided tour at ${step.label} (navigates to ${step.page})`
        }
        className="inline-flex h-full items-center gap-1.5 px-2.5 font-sans font-semibold text-[#FAFAFA] transition hover:bg-[#A6ECC8]/15"
      >
        <Play className="h-3 w-3 shrink-0 fill-[#A6ECC8] text-[#A6ECC8]" aria-hidden />
        <span className="whitespace-nowrap">Resume tour</span>
        <span className="hidden 2xl:inline text-[11px] font-normal text-[#A6ECC8]/90">· {step.label}</span>
      </button>
      <button
        type="button"
        onClick={handleDismiss}
        aria-label="Exit paused tour"
        title="Exit tour"
        className="inline-flex h-full items-center border-l border-[#A6ECC8]/25 px-1.5 text-[#FAFAFA]/55 transition hover:bg-white/10 hover:text-[#FAFAFA]"
      >
        <X className="h-3 w-3" aria-hidden />
      </button>
    </div>
  );
}
