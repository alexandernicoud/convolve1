import { useState } from "react";
import { createPortal } from "react-dom";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { Gift, HelpCircle, LogOut, Menu, User } from "lucide-react";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { useAuth } from "@/context/AuthContext";
import { useIsAdmin } from "@/features/admin/useIsAdmin";
import { InstallSideLink } from "@/features/pwa/InstallUI";
import { MOBILE_NAV_HEIGHT } from "@/features/workspace/responsive";
import { cn } from "@/lib/utils";
import { nav, sidebarLinkActive } from "./DashboardSidebar";

const TAB_PATHS = ["/dashboard", "/tools/generator", "/tools/trainer", "/tools/deploy/fleet"] as const;
const tabClass =
  "flex min-h-11 w-[4.5rem] shrink-0 flex-col items-center justify-center gap-0.5 px-1 text-center text-[12px] font-medium leading-tight";
const TABS = TAB_PATHS.map((to) => nav.find((item) => item.to === to)).filter((item): item is (typeof nav)[number] => item != null);

const GROUP_ORDER = ["research", "execution", "library"] as const;
const GROUP_TITLE: Record<(typeof GROUP_ORDER)[number], string> = {
  research: "Research",
  execution: "Execution",
  library: "Library",
};

/** Phone layout: a bottom tab bar replaces the sidebar. The remaining tools open from More. */
export function MobileNav() {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const { signOut } = useAuth();
  const [open, setOpen] = useState(false);
  const admin = useIsAdmin();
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
            className={cn(
              tabClass,
              pathname.startsWith("/account") || pathname === "/help" || pathname.startsWith("/dashboard/admin")
                ? "text-white"
                : "text-white/70",
            )}
          >
            <Menu className="h-5 w-5" aria-hidden />
            More
          </button>
        </div>
      </nav>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="bottom" className="max-h-[85dvh] overflow-y-auto rounded-t-2xl border-white/10 bg-[#0a0a0a] px-3 pb-[calc(1rem+env(safe-area-inset-bottom))] pt-14 text-white">
          <SheetTitle className="px-3 pb-2 text-[14px] font-semibold text-white">Workspace</SheetTitle>
          {GROUP_ORDER.map((group) => {
            const items = nav.filter((item) => item.group === group);
            if (!items.length) return null;
            return (
              <div key={group} className="mb-3">
                <p className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-wide text-white/45">{GROUP_TITLE[group]}</p>
                <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
                  {items.map(({ to, label, icon: Icon }) => (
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
              </div>
            );
          })}
          <div className="mt-2 border-t border-white/15 pt-2">
            {admin ? (
              <Link to="/dashboard/admin" onClick={() => setOpen(false)} className="flex min-h-11 items-center gap-3 rounded-xl px-3 text-[15px] text-white/85">
                Admin console
              </Link>
            ) : null}
            <Link
              to="/account?tab=earn"
              onClick={() => setOpen(false)}
              className={cn(
                "flex min-h-11 items-center gap-3 rounded-xl px-3 text-[15px]",
                pathname === "/account" && /tab=earn/.test(search) ? "bg-white/10 text-white" : "text-white/85",
              )}
            >
              <Gift className="h-5 w-5 shrink-0 text-white/70" aria-hidden />
              Earn credits
            </Link>
            <Link
              to="/account?tab=billing"
              onClick={() => setOpen(false)}
              className={cn(
                "flex min-h-11 items-center gap-3 rounded-xl px-3 text-[15px]",
                pathname === "/account" && /tab=(usage|billing|plan)/.test(search) ? "bg-white/10 text-white" : "text-white/85",
              )}
            >
              Credits and billing
            </Link>
            <Link
              to="/help"
              onClick={() => setOpen(false)}
              className={cn(
                "flex min-h-11 items-center gap-3 rounded-xl px-3 text-[15px]",
                pathname === "/help" ? "bg-white/10 text-white" : "text-white/85",
              )}
            >
              <HelpCircle className="h-5 w-5 shrink-0 text-white/70" aria-hidden />
              Help and support
            </Link>
            <Link
              to="/account?tab=profile"
              onClick={() => setOpen(false)}
              className={cn(
                "flex min-h-11 items-center gap-3 rounded-xl px-3 text-[15px]",
                pathname === "/account" && !/tab=(usage|billing|plan|earn)/.test(search) ? "bg-white/10 text-white" : "text-white/85",
              )}
            >
              <User className="h-5 w-5 shrink-0 text-white/70" aria-hidden />
              Account settings
            </Link>
            <InstallSideLink variant="row" />
            <button
              type="button"
              className="flex min-h-11 w-full items-center gap-3 rounded-xl px-3 text-left text-[15px] text-[#FCA5A5]"
              onClick={() => {
                setOpen(false);
                void signOut().then(() => navigate("/login", { replace: true }));
              }}
            >
              <LogOut className="h-5 w-5 shrink-0" aria-hidden />
              Sign out
            </button>
          </div>
        </SheetContent>
      </Sheet>
    </>,
    document.body,
  );
}
