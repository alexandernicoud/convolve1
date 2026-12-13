import { useEffect, useRef, useState, type ReactNode } from "react";

import { cn } from "@/lib/utils";

export type NumericEmptyAs = "null" | "nan" | "restore";

export type NumericInputProps = {
  value: number | null | undefined;
  onChange: (value: number | null) => void;
  className?: string;
  label?: ReactNode;
  labelClassName?: string;
  help?: string;
  placeholder?: string;
  disabled?: boolean;
  /** When true, commit rounds to the nearest integer. */
  integer?: boolean;
  min?: number;
  max?: number;
  /** Display = stored * scale; commit = parsed / scale. Use 100 for percent fields stored as fractions. */
  scale?: number;
  /**
   * Empty field on commit:
   * - `null` (default): commit null
   * - `nan`: commit NaN (Generator-style required fields)
   * - `restore`: revert draft to the last committed value
   */
  emptyAs?: NumericEmptyAs;
  id?: string;
  name?: string;
  "aria-invalid"?: boolean | "true" | "false";
  "aria-describedby"?: string;
  "aria-required"?: boolean | "true" | "false";
  onBlur?: () => void;
  onCommitInvalid?: (raw: string) => void;
};

function formatDraft(value: number | null | undefined, scale: number): string {
  if (value == null || (typeof value === "number" && Number.isNaN(value))) return "";
  if (!Number.isFinite(value)) return "";
  const shown = value * scale;
  // Avoid noisy float tails for scaled percent displays.
  if (scale !== 1) {
    const fixed = Number(shown.toFixed(8));
    return String(fixed);
  }
  return String(shown);
}

function parseDraft(raw: string): number | "empty" | "invalid" {
  const cleaned = raw.trim().replace(/,/g, ".");
  if (cleaned === "" || cleaned === "-" || cleaned === "+" || cleaned === "." || cleaned === "-." || cleaned === "+.") {
    return "empty";
  }
  // Allow intermediate scientific notation / trailing exponent markers while typing; treat as invalid only on commit.
  if (/[eE][+-]?$/.test(cleaned)) return "invalid";
  const n = Number(cleaned);
  if (!Number.isFinite(n)) return "invalid";
  return n;
}

/**
 * Draft-string numeric field. Does not parse, clamp or fall back on every keystroke.
 * Commits on blur or Enter. Intermediate states ("", "0.", "1e-") remain editable.
 */
export function NumericInput({
  value,
  onChange,
  className,
  label,
  labelClassName,
  help,
  placeholder,
  disabled,
  integer = false,
  min,
  max,
  scale = 1,
  emptyAs = "null",
  id,
  name,
  onBlur,
  onCommitInvalid,
  ...a11y
}: NumericInputProps) {
  const [text, setText] = useState(() => formatDraft(value, scale));
  const focused = useRef(false);

  useEffect(() => {
    if (focused.current) return;
    setText(formatDraft(value, scale));
  }, [value, scale]);

  const commit = () => {
    const parsed = parseDraft(text);
    if (parsed === "empty") {
      if (emptyAs === "restore") {
        setText(formatDraft(value, scale));
        return;
      }
      onChange(emptyAs === "nan" ? Number.NaN : null);
      setText("");
      return;
    }
    if (parsed === "invalid") {
      onCommitInvalid?.(text);
      setText(formatDraft(value, scale));
      return;
    }
    let next = parsed / scale;
    if (integer) next = Math.round(next);
    // Do not clamp. Out-of-range values stay so form validation can explain them.
    void min;
    void max;
    onChange(next);
    setText(formatDraft(next, scale));
  };

  const input = (
    <input
      id={id}
      name={name}
      type="text"
      inputMode={integer ? "numeric" : "decimal"}
      autoComplete="off"
      spellCheck={false}
      disabled={disabled}
      placeholder={placeholder}
      value={text}
      {...a11y}
      onFocus={() => {
        focused.current = true;
      }}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => {
        focused.current = false;
        commit();
        onBlur?.();
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          focused.current = false;
          commit();
          (e.target as HTMLInputElement).blur();
        }
      }}
      className={cn("font-digits tabular-nums disabled:opacity-50", className)}
    />
  );

  if (label == null) return input;

  return (
    <label className="block" data-help={help}>
      <span className={labelClassName}>{label}</span>
      {input}
    </label>
  );
}
