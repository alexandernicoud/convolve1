import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { cx } from "@/features/review/components/primitives";
import { focusRing, workspaceSurface } from "./layout";

/** A scalar the tool has already measured. The strip does not define what the number means. */
export type WorkspaceMetric = {
  id: string;
  label: string;
  value: string;
  note?: string;
  emphasis?: boolean;
  /** `negative` is for a signed result the tool has already classified. Unavailable values are muted. */
  tone?: "negative" | "positive" | string;
  /** True, or a tool-specific reason code. Any non-empty value mutes the figure. */
  unavailable?: boolean | string;
  /** Optional navigation when the metric is actionable. */
  to?: string;
  /** Prefer over `to` for in-app tab switches that are not routes. */
  onClick?: () => void;
};

function metricGridClass(n: number): string {
  if (n >= 8) return "grid-cols-2 sm:grid-cols-4 xl:grid-cols-8";
  if (n >= 7) return "grid-cols-2 sm:grid-cols-4 xl:grid-cols-7";
  if (n >= 6) return "grid-cols-2 sm:grid-cols-3 xl:grid-cols-6";
  if (n >= 5) return "grid-cols-2 md:grid-cols-5";
  return "grid-cols-2 md:grid-cols-4";
}

/**
 * Compact horizontal metric strip. Six to eight metrics use wider desktop columns.
 * Fewer use four or five. The tool supplies names, values and any explanation.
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
        <div className={cx("grid min-w-0 flex-1", metricGridClass(metrics.length))}>
          {metrics.map((m) => {
            const valueClass = cx(
              "mt-1.5 font-digits text-[22px] font-semibold leading-none tabular-nums tracking-[-0.03em] xl:text-[24px]",
              m.tone === "negative" ? "text-[#FCA5A5]" : m.tone === "positive" ? "text-[#6EE7B7]" : m.unavailable ? "text-[#FAFAFA]/35" : "text-[#FAFAFA]",
            );
            const body = (
              <>
                <p className="line-clamp-2 text-[12px] leading-snug text-[#FAFAFA]/55">{m.label}</p>
                <p className={valueClass} title={m.unavailable ? m.note : undefined}>
                  {m.value}
                </p>
                {m.unavailable && m.note ? <p className="mt-1.5 line-clamp-2 text-[11.5px] leading-snug text-[#FAFAFA]/45">{m.note}</p> : null}
              </>
            );
            const shell = cx(
              "min-w-0 border-b border-[#2E2E2E] px-3 py-2 sm:border-b-0 sm:border-r",
              m.emphasis ? "border-t-2 border-t-[#A6ECC8]" : "border-t-2 border-t-transparent",
            );
            if (m.onClick && !m.unavailable) {
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={m.onClick}
                  className={cx(shell, "block w-full text-left transition hover:bg-[#141414]", focusRing)}
                >
                  {body}
                </button>
              );
            }
            if (m.to && !m.unavailable) {
              return (
                <Link key={m.id} to={m.to} className={cx(shell, "block transition hover:bg-[#141414]", focusRing)}>
                  {body}
                </Link>
              );
            }
            return (
              <div key={m.id} className={shell}>
                {body}
              </div>
            );
          })}
        </div>
        {info ? <div className="flex items-start px-2 pt-2">{info}</div> : null}
      </div>
    </section>
  );
}
