import { cx } from "@/features/review/components/primitives";

function pct(value: number, digits = 1): string {
  return `${(value * 100).toFixed(digits)}%`;
}

/** Two or more measured shares on the same 0–1 scale. The caller supplies the labels and values. */
export function ComparisonMeter({
  label,
  value,
  tone = "white",
}: {
  label: string;
  value: number;
  tone?: "white" | "mint";
}) {
  const width = `${Math.min(100, Math.max(0, value * 100))}%`;
  return (
    <div>
      <div className="mb-0.5 flex items-baseline justify-between gap-2 text-[11px]">
        <span className="truncate text-[#FAFAFA]/55">{label}</span>
        <span className="font-digits tabular-nums text-[#FAFAFA]/85">{pct(value)}</span>
      </div>
      <div className="h-1 overflow-hidden rounded-full bg-[#2A2A2A]">
        <div className={cx("h-full rounded-full", tone === "mint" ? "bg-[#A6ECC8]" : "bg-[#FAFAFA]/80")} style={{ width }} />
      </div>
    </div>
  );
}

/** Proportional split of two recorded quantities. Widths follow the values, not a fixed example. */
export function AllocationBar({
  left,
  right,
  leftLabel,
  rightLabel,
}: {
  left: number;
  right: number;
  leftLabel: string;
  rightLabel: string;
}) {
  const total = left + right || 1;
  return (
    <div>
      <div className="flex h-1.5 overflow-hidden rounded-full bg-[#2A2A2A]">
        <div className="h-full bg-[#FAFAFA]/75" style={{ width: `${(left / total) * 100}%` }} />
        <div className="h-full bg-[#A6ECC8]" style={{ width: `${(right / total) * 100}%` }} />
      </div>
      <p className="mt-1 flex justify-between gap-2 text-[11px] text-[#FAFAFA]/50">
        <span>{leftLabel}</span>
        <span>{rightLabel}</span>
      </p>
    </div>
  );
}

/**
 * A 0–1 scale with an optional recorded interval and a marker.
 * `reference` is a real baseline such as chance at 0.5. It is not a decorative tick.
 */
export function ReferenceScale({
  value,
  low,
  high,
  reference = 0.5,
  referenceLabel,
  referenceTitle,
}: {
  value: number;
  low?: number | null;
  high?: number | null;
  reference?: number;
  referenceLabel: string;
  referenceTitle?: string;
}) {
  return (
    <div>
      <div className="relative h-2 rounded-full bg-[#2A2A2A]">
        {low != null && high != null && high > low ? (
          <span className="absolute inset-y-0 bg-[#FAFAFA]/20" style={{ left: `${low * 100}%`, width: `${(high - low) * 100}%` }} />
        ) : null}
        <span className="absolute inset-y-[-3px] w-px bg-[#FAFAFA]/45" style={{ left: `${reference * 100}%` }} title={referenceTitle ?? referenceLabel} />
        <span className="absolute top-1/2 h-3 w-1 -translate-x-1/2 -translate-y-1/2 rounded-sm bg-[#A6ECC8]" style={{ left: `${value * 100}%` }} />
      </div>
      <p className="mt-1.5 flex justify-between text-[12px] text-[#FAFAFA]/45">
        <span>0</span>
        <span>{referenceLabel}</span>
        <span>1</span>
      </p>
    </div>
  );
}
