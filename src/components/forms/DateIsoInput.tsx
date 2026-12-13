import { useEffect, useRef, useState } from "react";

import { isPlausibleIsoDate, parseIsoDate } from "@/lib/generatorDates";
import { cn } from "@/lib/utils";

export type DateIsoInputProps = {
  value: string;
  onChange: (iso: string) => void;
  className?: string;
  id?: string;
  name?: string;
  disabled?: boolean;
  /** Soft hint only — never used to rewrite the paired endpoint. */
  min?: string;
  /** Soft hint only — never used to rewrite the paired endpoint. */
  max?: string;
  "aria-invalid"?: boolean | "true" | "false";
  "aria-describedby"?: string;
  "aria-required"?: boolean | "true" | "false";
  onBlur?: () => void;
};

/**
 * ISO date field (YYYY-MM-DD) that keeps a local draft while focused and does not
 * mutate a paired start/end date. Intermediate browser values with implausible years
 * are kept in the draft but not committed until blur/Enter or a plausible ISO date.
 */
export function DateIsoInput({
  value,
  onChange,
  className,
  id,
  name,
  disabled,
  min,
  max,
  onBlur,
  ...a11y
}: DateIsoInputProps) {
  const [text, setText] = useState(value);
  const focused = useRef(false);

  useEffect(() => {
    if (focused.current) return;
    setText(value);
  }, [value]);

  const commit = (raw: string) => {
    const next = raw.trim();
    if (!next) {
      onChange("");
      setText("");
      return;
    }
    if (!isPlausibleIsoDate(next)) {
      // Keep the user's draft visible; parent validation should block submit.
      setText(next);
      onChange(next);
      return;
    }
    // Normalise only when parse succeeds; never reorder against another endpoint.
    const d = parseIsoDate(next);
    const normalised = d ? next : next;
    onChange(normalised);
    setText(normalised);
  };

  return (
    <input
      id={id}
      name={name}
      type="date"
      disabled={disabled}
      // Keep min/max as browser hints for the picker only. Callers should not pass
      // the opposite endpoint here if that causes mid-edit clamping of typed years.
      min={min}
      max={max}
      value={text}
      {...a11y}
      onFocus={() => {
        focused.current = true;
      }}
      onChange={(e) => {
        const v = e.target.value;
        setText(v);
        // Commit live only for plausible calendar dates so intermediate year
        // keystrokes (0002 → 0020 → 0202) do not rewrite dependent estimates.
        if (isPlausibleIsoDate(v)) onChange(v);
      }}
      onBlur={() => {
        focused.current = false;
        commit(text);
        onBlur?.();
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          focused.current = false;
          commit(text);
          (e.target as HTMLInputElement).blur();
        }
      }}
      className={cn(className)}
    />
  );
}
