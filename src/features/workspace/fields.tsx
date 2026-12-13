import type { ReactNode } from "react";
import { AlertTriangle } from "lucide-react";
import { NumericInput } from "@/components/forms/NumericInput";
import { cx } from "@/features/review/components/primitives";

/** Class fragments for the approved configuration surface. */
export const fieldLabel = "block text-[13px] font-medium text-[#FAFAFA]/70";
export const fieldClass =
  "mt-1.5 h-11 w-full min-w-0 rounded-lg border border-[#2E2E2E] bg-[#141414] px-3 text-base text-[#FAFAFA] placeholder-[#FAFAFA]/35 transition focus:border-[#FAFAFA]/45 focus:outline-none focus:ring-1 focus:ring-[#FAFAFA]/25 disabled:cursor-not-allowed disabled:opacity-45 lg:text-[13.5px]";
export const fieldHint = "mt-1.5 text-[13px] leading-relaxed text-[#FAFAFA]/45";
export const fieldSubtle =
  "inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-[#2E2E2E] bg-[#141414] px-3 py-1.5 text-[13px] text-[#FAFAFA]/75 transition hover:border-[#FAFAFA]/30 hover:text-[#FAFAFA] disabled:cursor-not-allowed disabled:opacity-40";

/** Number field. Draft editing and commit behaviour come from the existing NumericInput. */
export function NumberField({
  label,
  value,
  onChange,
  min,
  max,
  step,
  placeholder,
  disabled,
  help,
  integer,
  emptyAs = "restore",
}: {
  label: string;
  value: number | null | undefined;
  onChange: (v: number | null) => void;
  min?: number;
  max?: number;
  step?: number | "any";
  placeholder?: string;
  disabled?: boolean;
  help?: string;
  integer?: boolean;
  emptyAs?: "null" | "nan" | "restore";
}) {
  return (
    <NumericInput
      label={label}
      labelClassName={fieldLabel}
      help={help}
      value={value}
      onChange={onChange}
      min={min}
      max={max}
      placeholder={placeholder}
      disabled={disabled}
      integer={integer ?? step === 1}
      emptyAs={emptyAs}
      className={fieldClass}
    />
  );
}

/** Selectable option. White outline when selected. The tool owns the value and the rule. */
export function OptionCard({
  type,
  name,
  checked,
  disabled,
  onChange,
  title,
  detail,
  help,
}: {
  type: "radio" | "checkbox";
  name?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
  title: ReactNode;
  detail?: ReactNode;
  help?: string;
}) {
  return (
    <label
      data-help={help}
      className={cx(
        "flex gap-3 rounded-lg border px-3.5 py-3 transition",
        disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer",
        checked ? "border-[#FAFAFA]/70 bg-[#FAFAFA]/[0.04]" : "border-[#2E2E2E] hover:border-[#FAFAFA]/25",
      )}
    >
      <input
        type={type}
        name={name}
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-0.5 h-4 w-4 shrink-0 accent-[#FAFAFA]"
      />
      <span className="min-w-0">
        <span className="block text-[14px] text-[#FAFAFA]/90">{title}</span>
        {detail ? <span className="mt-0.5 block text-[13px] leading-relaxed text-[#FAFAFA]/50">{detail}</span> : null}
      </span>
    </label>
  );
}

/** Compact key/value groups. Long technical tables should use a real table instead. */
export function KeyValueGrid({ rows, cols = 3 }: { rows: [string, ReactNode][]; cols?: 2 | 3 }) {
  return (
    <dl className={cx("grid grid-cols-2 gap-x-5 gap-y-3", cols === 3 ? "sm:grid-cols-3" : "sm:grid-cols-2")}>
      {rows.map(([k, v]) => (
        <div key={k} className="min-w-0">
          <dt className="text-[12px] text-[#FAFAFA]/45">{k}</dt>
          <dd className="mt-0.5 break-words font-digits text-[13.5px] tabular-nums text-[#FAFAFA]/85">
            {v}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** Material warning. Stays visible. Do not hide a blocking condition inside a popover. */
export function WarningNote({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <p
      role="status"
      className={cx(
        "flex items-start gap-2 rounded-lg border border-amber-300/25 bg-amber-300/[0.05] px-3 py-2 text-[13px] leading-relaxed text-amber-100/90",
        className,
      )}
    >
      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-200/80" aria-hidden />
      <span>{children}</span>
    </p>
  );
}

/** Small enumeration. Not a substitute for a labelled select when the options need explanation. */
export function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
}: {
  value: T;
  options: readonly (readonly [T, string])[];
  onChange: (v: T) => void;
  ariaLabel: string;
}) {
  return (
    <div role="radiogroup" aria-label={ariaLabel} className="mt-1.5 inline-flex rounded-lg border border-[#2E2E2E] bg-[#141414] p-0.5">
      {options.map(([v, label]) => (
        <button
          key={v}
          type="button"
          role="radio"
          aria-checked={value === v}
          onClick={() => onChange(v)}
          className={cx(
            "rounded-md px-3 py-1.5 text-[13px] transition",
            value === v ? "bg-[#FAFAFA] font-medium text-[#050505]" : "text-[#FAFAFA]/55 hover:text-[#FAFAFA]/85",
          )}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
