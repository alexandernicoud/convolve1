import { useState } from "react";
import { createPortal } from "react-dom";
import { Link, useLocation } from "react-router-dom";
import { Gift, HelpCircle, Menu, ShieldCheck, User, Wallet } from "lucide-react";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { useIsAdmin } from "@/features/admin/useIsAdmin";
import { InstallSideLink } from "@/features/pwa/InstallUI";
import { MOBILE_NAV_HEIGHT } from "@/features/workspace/responsive";
import { cn } from "@/lib/utils";
import { nav, sidebarLinkActive } from "./DashboardSidebar";

const TAB_PATHS = ["/dashboard", "/tools/run-log", "/tools/generator", "/tools/trainer", "/tools/deploy/fleet"] as const;
const tabClass =
  "flex min-h-11 w-[4.5rem] shrink-0 flex-col items-center justify-center gap-0.5 px-1 text-center text-[12px] font-medium leading-tight";
const TABS = TAB_PATHS.map((to) => nav.find((item) => item.to === to)).filter((item): item is (typeof nav)[number] => item != null);

/** Phone layout: a bottom tab bar replaces the sidebar. The remaining tools open from More. */
export function MobileNav() {
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  const admin = useIsAdmin();
  const extra = [
    ...(admin ? [{ to: "/dashboard/admin", label: "Admin console", icon: ShieldCheck }] : []),
    { to: "/account?tab=earn", label: "Earn credits", icon: Gift },
    { to: "/account?tab=usage", label: "Usage and credits", icon: Wallet },
    { to: "/help", label: "Help and guided tour", icon: HelpCircle },
    { to: "/account", label: "Account and settings", icon: User },
  ];
  if (typeof document === "undefined") return null;
  return createPortal(
    <>
      <nav
        aria-label="Workspace"
        className="fixed inset-x-0 bottom-0 z-[45] border-t border-white/25 bg-black/95 px-1 pt-1 backdrop-blur-xl md:hidden"
        style={{ paddingBottom: "env(safe-area-inset-bottom)", minHeight: `calc(${MOBILE_NAV_HEIGHT} + env(safe-area-inset-bottom))` }}
      >
        <div className="flex items-stretch overflow-x-auto overscroll-x-contain" style={{ minHeight: MOBILE_NAV_HEIGHT }}>
          {TABS.map(({ to, label, tag, icon: Icon }) => {
            const active = sidebarLinkActive(pathname, to);
            return (
              <Link
                key={to}
                to={to}
                aria-current={active ? "page" : undefined}
                aria-label={label}
                className={cn(tabClass, active ? "text-white" : "text-white/70")}
              >
                <Icon className="h-5 w-5" aria-hidden />
                {tag}
              </Link>
            );
          })}
          <button
            type="button"
            onClick={() => setOpen(true)}
            aria-expanded={open}
            aria-label="More workspace tools"
            className={cn(tabClass, "text-white/70")}
          >
            <Menu className="h-5 w-5" aria-hidden />
            More
          </button>
        </div>
      </nav>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="bottom" className="max-h-[85dvh] overflow-y-auto rounded-t-2xl border-white/10 bg-[#0a0a0a] px-3 pb-[calc(1rem+env(safe-area-inset-bottom))] pt-14 text-white">
          <SheetTitle className="px-3 pb-2 text-[14px] font-semibold text-white">Workspace</SheetTitle>
          <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
            {nav.map(({ to, label, icon: Icon }) => (
              <Link
                key={to}
                to={to}
                onClick={() => setOpen(false)}
                className={cn(
                  "flex min-h-11 items-center gap-3 rounded-xl px-3 text-[15px]",
                  sidebarLinkActive(pathname, to) ? "bg-white/10 text-white" : "text-white/85",
                )}
              >
                <Icon className="h-5 w-5 shrink-0 text-white/70" aria-hidden />
                {label}
              </Link>
            ))}
          </div>
          <div className="mt-3 grid grid-cols-1 gap-1 border-t border-white/[0.08] pt-3 sm:grid-cols-2">
            {extra.map(({ to, label, icon: Icon }) => (
              <Link key={to} to={to} onClick={() => setOpen(false)} className="flex min-h-11 items-center gap-3 rounded-xl px-3 text-[15px] text-white/85">
                <Icon className="h-5 w-5 shrink-0 text-white/70" aria-hidden />
                {label}
              </Link>
            ))}
            <InstallSideLink variant="row" />
          </div>
        </SheetContent>
      </Sheet>
    </>,
    document.body,
  );
}
