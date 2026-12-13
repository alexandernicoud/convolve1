import type { ReactNode } from "react";
import { findingBadge, type Finding } from "@/features/research/findings";
import { AllocationBar } from "@/features/workspace/evidence";
import { BalancedRows, focusRing, workspaceSurface } from "@/features/workspace/layout";

const DOT: Record<Finding["severity"], string> = {
  problem: "bg-[#FCA5A5]",
  warning: "bg-[#FCD34D]",
  info: "bg-[#FAFAFA]/40",
  ok: "bg-[#FAFAFA]/25",
};

function picture(finding: Finding): ReactNode {
  const measured = finding.measured ?? [];
  const left = measured.find((row) => /label 0/i.test(row.label));
  const right = measured.find((row) => /label 1/i.test(row.label));
  if (!left || !right) return null;
  const a = Number(left.value.replace(/,/g, ""));
  const b = Number(right.value.replace(/,/g, ""));
  if (!Number.isFinite(a) || !Number.isFinite(b) || a + b <= 0) return null;
  return <AllocationBar left={a} right={b} leftLabel={`${left.label} ${left.value}`} rightLabel={`${right.label} ${right.value}`} />;
}

/** Comparable finding cards. Ok findings stay out of the grid. */
export function FindingCards({
  findings,
  onAction,
  maxColumns = 3,
}: {
  findings: Finding[];
  onAction?: (target: string) => void;
  maxColumns?: number;
}) {
  const shown = findings.filter((finding) => finding.severity !== "ok");
  if (!shown.length) return null;
  return (
    <BalancedRows minCard={240} gap={8} maxColumns={maxColumns}>
      {shown.map((finding) => {
        const visual = picture(finding);
        return (
          <article key={finding.id} className={`${workspaceSurface} flex h-full flex-col p-3.5`}>
            <header className="flex items-start justify-between gap-3">
              <h3 className="text-[13.5px] font-medium leading-snug text-[#FAFAFA]">{finding.title}</h3>
              <span className={`mt-1 h-1.5 w-1.5 shrink-0 rounded-full ${DOT[finding.severity]}`} title={findingBadge(finding) ?? finding.severity} />
            </header>
            {visual ? <div className="mt-3">{visual}</div> : null}
            {finding.measured && !visual ? (
              <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1">
                {finding.measured.slice(0, 4).map((row) => (
                  <div key={row.label} className="min-w-0">
                    <dt className="truncate text-[11px] text-[#FAFAFA]/45">{row.label}</dt>
                    <dd className="truncate font-digits text-[13px] tabular-nums text-[#FAFAFA]">{row.value}</dd>
                  </div>
                ))}
              </dl>
            ) : null}
            <p className="mt-2 text-[13px] leading-relaxed text-[#FAFAFA]/70">{finding.detail}</p>
            {finding.action ? (
              <button
                type="button"
                className={`mt-auto pt-3 text-left text-[13px] text-[#FAFAFA] underline-offset-2 hover:underline ${focusRing}`}
                onClick={() => (finding.action?.target ? onAction?.(finding.action.target) : undefined)}
              >
                {finding.action.label}
              </button>
            ) : (
              <span className="mt-auto" />
            )}
          </article>
        );
      })}
    </BalancedRows>
  );
}
