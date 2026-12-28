/**
 * Shared account quick menu for the header, sidebar, and compact action sheets.
 * Sign out is always visible. Items are real routes or the established sign-out.
 */
import { useState, type CSSProperties, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ChevronDown, LogOut } from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import { initialsFromName } from "@/lib/userProfile";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

const itemClass =
  "flex min-h-11 w-full items-center rounded-lg px-3 text-left text-[13px] text-[#FAFAFA] transition hover:bg-white/[0.06] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/35";

export type AccountMenuDensity = "compact" | "rail" | "wide" | "header" | "sheet";

type Props = {
  triggerClassName?: string;
  triggerStyle?: CSSProperties;
  /** Layout density for the built-in identity trigger. */
  density?: AccountMenuDensity;
  /** Popover side — sidebar uses top so the menu stays above the rail. */
  side?: "top" | "bottom" | "right" | "left";
  align?: "start" | "center" | "end";
  /** Compact trigger without a visible name (prefer density="compact"). */
  iconOnly?: boolean;
  /** Optional trigger override. Prefer density so identity stays consistent. */
  children?: ReactNode;
};

function accountDisplayName(user: NonNullable<ReturnType<typeof useAuth>["user"]>): string {
  const meta = user.user_metadata ?? {};
  for (const key of ["display_name", "full_name", "name"] as const) {
    const value = meta[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  const email = user.email?.trim();
  if (email) {
    const local = email.split("@")[0]?.trim();
    return local || email;
  }
  return "Account";
}

function Avatar({ initials, size }: { initials: string; size: "xs" | "sm" | "md" }) {
  return (
    <span
      aria-hidden
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-full border border-white/20 bg-white/[0.06] font-medium text-white/90",
        size === "xs" && "h-5 w-5 text-[9px] leading-none",
        size === "sm" && "h-7 w-7 text-[10px] leading-none",
        size === "md" && "h-8 w-8 text-[11px] leading-none",
      )}
    >
      {initials}
    </span>
  );
}

export function AccountMenu({
  triggerClassName,
  triggerStyle,
  density: densityProp,
  side = "bottom",
  align = "end",
  iconOnly,
  children,
}: Props) {
  const { user, signOut } = useAuth();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const density = densityProp ?? (iconOnly ? "compact" : "header");
  const email = user?.email?.trim() || null;
  const name = user ? accountDisplayName(user) : "Account";
  const initials = initialsFromName(name);
  const secondary = email && name.toLowerCase() !== email.toLowerCase() ? email : null;

  const leave = async () => {
    setOpen(false);
    await signOut();
    navigate("/login", { replace: true });
  };

  const trigger = children ?? (
    <>
      {density === "compact" ? (
        <>
          <Avatar initials={initials} size="xs" />
          <span className="sr-only">Account menu for {name}</span>
        </>
      ) : null}
      {density === "rail" ? (
        <>
          <Avatar initials={initials} size="xs" />
          <span className="text-center text-[10px] font-semibold uppercase leading-tight tracking-wide text-white/55">Account</span>
          <span className="sr-only">Account menu for {name}</span>
        </>
      ) : null}
      {density === "wide" ? (
        <>
          <Avatar initials={initials} size="sm" />
          <span className="min-w-0 flex-1 text-left">
            <span className="block truncate text-[12.5px] font-medium leading-tight text-white/90">{name}</span>
            {secondary ? <span className="mt-0.5 block truncate text-[10px] leading-tight text-white/45">{secondary}</span> : null}
          </span>
          <ChevronDown
            className={cn("h-3.5 w-3.5 shrink-0 text-white/40 transition duration-150", open && "rotate-180")}
            aria-hidden
          />
        </>
      ) : null}
      {density === "sheet" ? (
        <>
          <Avatar initials={initials} size="md" />
          <span className="min-w-0 flex-1 text-left">
            <span className="block truncate text-[15px] font-medium text-white">{name}</span>
            {secondary ? <span className="block truncate text-[12px] text-white/50">{secondary}</span> : null}
          </span>
          <ChevronDown className={cn("h-4 w-4 shrink-0 text-white/40 transition duration-150", open && "rotate-180")} aria-hidden />
        </>
      ) : null}
      {density === "header" ? (
        <>
          <Avatar initials={initials} size="sm" />
          <span className="hidden max-w-[9rem] truncate sm:inline">{name}</span>
          <ChevronDown
            className={cn("hidden h-3.5 w-3.5 shrink-0 text-white/50 transition duration-150 sm:inline", open && "rotate-180")}
            aria-hidden
          />
        </>
      ) : null}
    </>
  );

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          title={`${name} · Account menu`}
          aria-label={`Account menu for ${name}`}
          aria-haspopup="menu"
          aria-expanded={open}
          style={triggerStyle}
          className={cn(
            density === "header"
              ? "convolve-btn-glow inline-flex items-center gap-2 rounded-lg border border-white/25 bg-white/[0.04] px-3 font-sans font-semibold text-white transition hover:border-white/40 hover:bg-white/[0.08]"
              : "inline-flex items-center gap-2 text-white transition",
            triggerClassName,
          )}
        >
          {trigger}
        </button>
      </PopoverTrigger>
      <PopoverContent
        side={side}
        align={align}
        sideOffset={8}
        collisionPadding={16}
        role="menu"
        onCloseAutoFocus={(event) => event.preventDefault()}
        className="w-64 border-[#2E2E2E] bg-[#141414] p-2 text-[#FAFAFA] shadow-xl"
      >
        <div className="border-b border-[#2E2E2E] px-3 py-2.5">
          <p className="truncate text-[13px] font-medium text-[#FAFAFA]">{name}</p>
          {secondary ? <p className="mt-0.5 truncate text-[12px] text-[#FAFAFA]/55">{secondary}</p> : null}
        </div>
        <div className="mt-1 flex flex-col">
          <Link to="/account?tab=profile" role="menuitem" className={itemClass} onClick={() => setOpen(false)}>
            Account settings
          </Link>
          <Link to="/account?tab=billing" role="menuitem" className={itemClass} onClick={() => setOpen(false)}>
            Credits and billing
          </Link>
          <Link to="/account?tab=preferences" role="menuitem" className={itemClass} onClick={() => setOpen(false)}>
            Preferences
          </Link>
          <Link to="/help" role="menuitem" className={itemClass} onClick={() => setOpen(false)}>
            Help and support
          </Link>
          <button type="button" role="menuitem" className={cn(itemClass, "text-[#FCA5A5]")} onClick={() => void leave()}>
            <LogOut className="mr-2 h-4 w-4" aria-hidden />
            Sign out
          </button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
