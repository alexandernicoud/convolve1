import { X } from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import { activateGuidance } from "./focus";
import { GuidanceIllustration } from "./illustrations";
import { guidanceLane, isDismissed } from "./logic";
import { dismissedMap, useGuidanceStore } from "./store";

/** One optional card in the existing guided slot. It does not start a job. */
export function GuidancePrompt() {
  const shown = useGuidanceStore((state) => state.shown);
  const dismiss = useGuidanceStore((state) => state.dismiss);
  const revealTopic = useGuidanceStore((state) => state.revealTopic);
  const items = useGuidanceStore((state) => state.registration?.offer.items ?? []);
  const { user } = useAuth();
  if (!shown || !user) return null;
  const close = () => dismiss(user.id, shown);
  const lane = guidanceLane(shown);
  const dismissed = dismissedMap(user.id);
  const more = lane === "computation"
    ? items.filter((item) => guidanceLane(item) === "computation" && item.runId === shown.runId && item.id !== shown.id && !isDismissed(dismissed, item))
    : [];
  return (
    <article
      data-guidance={shown.id}
      data-guidance-lane={lane}
      className="rounded-lg border border-[#2E2E2E] bg-[#141414] px-3 py-2 text-[#FAFAFA]"
    >
      <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between md:gap-3">
        <div className="flex min-w-0 flex-1 items-start gap-2.5 md:items-center">
          {shown.illustration ? <GuidanceIllustration kind={shown.illustration} /> : null}
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <h2 className="text-[13px] font-medium leading-5 text-[#FAFAFA]">{shown.headline}</h2>
              <p className="text-[12px] leading-5 text-[#FAFAFA]/65">{shown.explanation}</p>
            </div>
            {shown.fixture ? <p className="mt-0.5 text-[11.5px] leading-4 text-[#FAFAFA]/55">Presentation fixture. No computation is running.</p> : null}
            {shown.recorded ? <p className="mt-0.5 text-[12px] leading-4 text-[#FAFAFA]/80">{shown.recorded}</p> : null}
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              activateGuidance(shown.primaryTarget);
              close();
            }}
            className="inline-flex min-h-11 items-center justify-center rounded-lg bg-[#FAFAFA] px-3 text-[12.5px] font-semibold text-[#050505] md:min-h-8 md:px-2.5 md:text-[12px]"
          >
            {shown.primaryLabel}
          </button>
          {more[0] ? (
            <button
              type="button"
              onClick={() => revealTopic(more[0].id)}
              className="inline-flex min-h-11 items-center justify-center rounded-lg border border-[#2E2E2E] px-3 text-[12.5px] text-[#FAFAFA]/80 hover:bg-white/[0.04] md:min-h-8 md:px-2.5 md:text-[12px]"
            >
              Another topic
            </button>
          ) : null}
          <button
            type="button"
            onClick={close}
            className="inline-flex min-h-11 items-center justify-center rounded-lg border border-[#2E2E2E] px-3 text-[12.5px] text-[#FAFAFA]/80 hover:bg-white/[0.04] md:min-h-8 md:px-2.5 md:text-[12px]"
          >
            Not now
          </button>
          <button
            type="button"
            aria-label="Close guidance"
            onClick={close}
            className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-[#FAFAFA]/65 hover:bg-white/[0.06] hover:text-[#FAFAFA] md:h-8 md:w-8"
          >
            <X className="h-3.5 w-3.5" aria-hidden />
          </button>
        </div>
      </div>
    </article>
  );
}
