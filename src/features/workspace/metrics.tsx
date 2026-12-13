import type { ReactNode } from "react";
import { cx } from "@/features/review/components/primitives";
import { workspaceSurface } from "./layout";

/** A scalar the tool has already measured. The strip does not define what the number means. */
export type WorkspaceMetric = {
  id: string;
  label: string;
  value: string;
  note?: string;
  emphasis?: boolean;
  /** `negative` is for a signed result the tool has already classified. Unavailable values are muted. */
  tone?: "negative" | string;
  /** True, or a tool-specific reason code. Any non-empty value mutes the figure. */
  unavailable?: boolean | string;
};

/**
 * Compact horizontal metric strip. Five or more metrics use five columns from the `md` breakpoint.
 * Fewer use four. The tool supplies names, values and any explanation.
 */
export function MetricStrip({
  metrics,
  info,
  label = "Metrics",
}: {
  metrics: WorkspaceMetric[];
  info?: ReactNode;
  label?: string;
}) {
  return (
    <section className={cx(workspaceSurface, "overflow-hidden")} aria-label={label}>
      <div className="flex items-stretch">
        <div className={cx("grid min-w-0 flex-1", metrics.length >= 5 ? "grid-cols-2 md:grid-cols-5" : "grid-cols-2 md:grid-cols-4")}>
          {metrics.map((m) => (
            <div
              key={m.id}
              className={cx(
                "min-w-0 border-b border-[#2E2E2E] px-3 py-2 md:border-b-0 md:border-r",
                m.emphasis ? "border-t-2 border-t-[#A6ECC8]" : "border-t-2 border-t-transparent",
              )}
            >
              <p className="line-clamp-2 text-[13px] leading-snug text-[#FAFAFA]/55">{m.label}</p>
              <p
                className={cx(
                  "mt-1.5 font-digits text-[26px] font-semibold leading-none tabular-nums tracking-[-0.03em]",
                  m.tone === "negative" ? "text-[#FCA5A5]" : m.unavailable ? "text-[#FAFAFA]/35" : "text-[#FAFAFA]",
                )}
                title={m.unavailable ? m.note : undefined}
              >
                {m.value}
              </p>
              {m.unavailable && m.note ? <p className="mt-1.5 line-clamp-2 text-[12px] leading-snug text-[#FAFAFA]/45">{m.note}</p> : null}
            </div>
          ))}
        </div>
        {info ? <div className="flex items-start px-2 pt-2">{info}</div> : null}
      </div>
    </section>
  );
}
