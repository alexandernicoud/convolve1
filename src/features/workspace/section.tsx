import { useId, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { cx } from "@/features/review/components/primitives";

/** Numbered configuration section. Description stays one sentence. Longer explanation goes in `info`. */
export function ConfigSection({
  id,
  index,
  title,
  description,
  info,
  aside,
  help,
  tour,
  prominent,
  children,
}: {
  id?: string;
  index?: string;
  title: string;
  description?: ReactNode;
  info?: ReactNode;
  aside?: ReactNode;
  help?: string;
  tour?: string;
  /** Slightly stronger frame for a section the tool treats as a distinct mode. */
  prominent?: boolean;
  children: ReactNode;
}) {
  const headingId = useId();
  return (
    <section
      id={id}
      aria-labelledby={headingId}
      data-help={help}
      data-tour={tour}
      className={cx(
        "scroll-mt-4 rounded-2xl border bg-[#0D0D0D] px-5 py-5 md:px-6 md:py-6",
        prominent ? "border-[#FAFAFA]/28" : "border-[#2E2E2E]",
      )}
    >
      <header className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5">
            {index ? <span className="font-digits text-[13px] tabular-nums text-[#FAFAFA]/35">{index}</span> : null}
            <h2 id={headingId} className="text-[17px] font-semibold tracking-[-0.01em] text-[#FAFAFA]">
              {title}
            </h2>
            {info}
          </div>
          {description ? <p className="mt-1.5 max-w-2xl text-[13.5px] leading-relaxed text-[#FAFAFA]/55">{description}</p> : null}
        </div>
        {aside ? <div className="shrink-0">{aside}</div> : null}
      </header>
      <div className="space-y-5">{children}</div>
    </section>
  );
}

/** Collapsed group shows the tool's live summary. Opening it does not change the settings. */
export function ConfigGroup({
  title,
  summary,
  changed,
  open,
  onToggle,
  help,
  info,
  children,
}: {
  title: string;
  summary: ReactNode;
  changed?: boolean;
  open: boolean;
  onToggle: () => void;
  help?: string;
  info?: ReactNode;
  children: ReactNode;
}) {
  const panelId = useId();
  return (
    <div className="border-t border-[#2E2E2E] first:border-t-0" data-help={help}>
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          aria-controls={panelId}
          className="group flex min-w-0 flex-1 items-center justify-between gap-4 py-3.5 text-left"
        >
          <span className="min-w-0">
            <span className="flex items-center gap-2 text-[14px] font-medium text-[#FAFAFA]/90 group-hover:text-[#FAFAFA]">
              {title}
              {changed ? (
                <span className="rounded-full border border-[#FAFAFA]/30 px-2 py-px text-[11.5px] font-normal text-[#FAFAFA]/80">
                  Changed
                </span>
              ) : null}
            </span>
            {!open ? <span className="mt-0.5 block truncate text-[13px] text-[#FAFAFA]/45">{summary}</span> : null}
          </span>
          <ChevronDown
            className={cx("h-4 w-4 shrink-0 text-[#FAFAFA]/40 transition-transform", open && "rotate-180")}
            aria-hidden
          />
        </button>
        {info}
      </div>
      {open ? (
        <div id={panelId} className="space-y-4 pb-5">
          {children}
        </div>
      ) : null}
    </div>
  );
}
