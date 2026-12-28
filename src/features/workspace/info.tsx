import type { ReactNode } from "react";
import { ChartInfo } from "@/components/viz/ChartInfo";

/**
 * On-demand explanation. Uses the existing ChartInfo popover: click, focus, Enter or Space opens it,
 * and Escape dismisses it. Material warnings do not belong here.
 */
export function WorkspaceInfo({
  label,
  title,
  children,
}: {
  label?: string;
  /** Alias used by several instrument forms; prefer `label`. */
  title?: string;
  children: ReactNode;
}) {
  const text = label ?? title ?? "Details";
  return (
    <ChartInfo label={text} className="h-11 w-11 border-[#2E2E2E] text-[#FAFAFA]/50 lg:h-8 lg:w-8">
      <div className="space-y-2 text-[13px] leading-relaxed text-[#FAFAFA]/80">{children}</div>
    </ChartInfo>
  );
}
