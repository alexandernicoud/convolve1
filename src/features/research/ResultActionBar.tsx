import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, MoreHorizontal } from "lucide-react";

export type ResultAction = {
  id: string;
  label: string;
  to?: string;
  onClick?: () => void;
  icon?: ReactNode;
};

const primaryClass =
  "inline-flex min-h-10 items-center gap-1.5 rounded-full bg-[#FAFAFA] px-4 py-2 text-[13px] font-semibold text-[#050505] hover:bg-white";
const secondaryClass =
  "inline-flex min-h-9 items-center rounded-full border border-[#2E2E2E] px-3 py-1.5 text-[12.5px] text-[#FAFAFA]/80 hover:border-[#FAFAFA]/40 hover:text-[#FAFAFA]";
const menuItemClass = "block w-full px-3 py-2 text-left text-[12.5px] text-[#FAFAFA]/80 hover:bg-[#141414] hover:text-[#FAFAFA]";

function ActionControl({ action, className }: { action: ResultAction; className: string }) {
  if (action.to) {
    return (
      <Link to={action.to} className={className}>
        {action.icon}
        {action.label}
      </Link>
    );
  }
  return (
    <button type="button" onClick={action.onClick} className={className}>
      {action.icon}
      {action.label}
    </button>
  );
}

/** Shared completed-research action hierarchy: one primary continuation, secondary next steps, compact overflow. */
export function ResultActionBar({
  primary,
  secondary = [],
  overflow = [],
  overflowExtra,
  extra,
}: {
  primary?: ResultAction | null;
  secondary?: ResultAction[];
  overflow?: ResultAction[];
  overflowExtra?: ReactNode;
  extra?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const hasOverflow = overflow.length > 0 || Boolean(overflowExtra);
  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {secondary.map((action) => (
        <ActionControl key={action.id} action={action} className={secondaryClass} />
      ))}
      {hasOverflow ? (
        <div className="relative">
          <button
            type="button"
            aria-expanded={open}
            aria-label="More actions"
            onClick={() => setOpen((v) => !v)}
            className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-[#2E2E2E] text-[#FAFAFA]/70 hover:border-[#FAFAFA]/40 hover:text-[#FAFAFA]"
          >
            <MoreHorizontal className="h-4 w-4" aria-hidden />
          </button>
          {open ? (
            <div className="absolute right-0 z-20 mt-1 min-w-[12rem] overflow-hidden rounded-lg border border-[#2E2E2E] bg-[#0D0D0D] py-1 shadow-xl">
              {overflow.map((action) => (
                <ActionControl
                  key={action.id}
                  action={{
                    ...action,
                    onClick: () => {
                      action.onClick?.();
                      setOpen(false);
                    },
                  }}
                  className={menuItemClass}
                />
              ))}
              {overflowExtra ? (
                <div className="border-t border-[#2E2E2E] px-2 py-1 [&_button]:w-full [&_button]:justify-start [&_button]:rounded-none [&_button]:border-0 [&_button]:bg-transparent [&_button]:px-2 [&_button]:py-2 [&_button]:text-[12.5px] [&_button]:font-normal [&_button]:text-[#FAFAFA]/80">
                  {overflowExtra}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
      {extra}
      {primary ? (
        <ActionControl
          action={{ ...primary, icon: primary.icon ?? <ArrowRight className="h-3.5 w-3.5" aria-hidden /> }}
          className={primaryClass}
        />
      ) : null}
    </div>
  );
}
