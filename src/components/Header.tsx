import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { ChevronDown, ChevronRight, Menu, X } from "lucide-react";
import { ConvolveMark } from "@/components/brand/ConvolveMark";
import { isCanonicalWorkspacePathname, isCompactHeaderPathname, useHeaderReveal } from "@/context/HeaderRevealContext";
import { useAuth } from "@/context/AuthContext";
import { cn } from "@/lib/utils";
import { isLegalPath } from "@/features/legal/paths";
import { PRODUCT_PIPELINE_ITEMS } from "@/components/products/productPipelineLinks";

function HeaderCta({ isHomeLanding, accountInMenu = false }: { isHomeLanding: boolean; accountInMenu?: boolean }) {
  const { session, loading } = useAuth();
  const primary = cn(
    "convolve-press accent-btn inline-flex shrink-0 items-center justify-center whitespace-nowrap rounded-full border border-transparent px-3 py-1.5 text-xs font-medium transition-all duration-200 sm:px-4 sm:py-2 sm:text-sm",
    !isHomeLanding && "shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]",
  );
  const accountLink = session ? "/account" : `/login?next=${encodeURIComponent("/account")}`;
  const accountClass = cn(
    "accent-secondary whitespace-nowrap text-xs text-white/60 transition-colors hover:text-white sm:text-sm",
    accountInMenu && "hidden md:inline",
  );
  if (loading) {
    return <span className={cn(primary, "opacity-50")}>…</span>;
  }
  if (session) {
    return (
      <div className="flex shrink-0 items-center gap-3 sm:gap-4">
        <Link to={accountLink} className={accountClass}>
          Account
        </Link>
        <Link to="/dashboard" className={primary}>
          Open workspace
        </Link>
      </div>
    );
  }
  return (
    <div className="flex shrink-0 items-center gap-2.5 sm:gap-4">
      <Link to={accountLink} className={accountClass}>
        Account
      </Link>
      <Link to="/login" className={cn(accountClass, "hidden sm:inline")}>
        Sign in
      </Link>
      <Link to="/signup" className={primary}>
        Start building
      </Link>
    </div>
  );
}

/** Collapses the wordmark once the page scrolls; hysteresis keeps it from flickering at the edge. */
function useWordmarkCollapsed() {
  const [collapsed, setCollapsed] = useState(false);
  useEffect(() => {
    let raf = 0;
    const update = () => {
      raf = 0;
      const y = window.scrollY;
      setCollapsed((c) => (c ? y > 12 : y > 64));
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(raf);
    };
  }, []);
  return collapsed;
}

const MOBILE_LINKS: [string, string][] = [
  ["Home", "/"],
  ["Products", "/products"],
  ["About", "/about"],
  ["Contact", "/contact"],
];

/** Below `md` the centre links are hidden; this menu restores them (Homepage V2 only). */
function MobileMenu() {
  const [open, setOpen] = useState(false);
  const { pathname } = useLocation();
  const { session } = useAuth();
  const links: [string, string][] = [
    ...MOBILE_LINKS,
    ["Account", session ? "/account" : `/login?next=${encodeURIComponent("/account")}`],
    ...(session ? ([["Open workspace", "/dashboard"]] as [string, string][]) : ([["Sign in", "/login"]] as [string, string][])),
  ];
  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);
  return (
    <div className="relative md:hidden">
      <button
        type="button"
        aria-label={open ? "Close menu" : "Open menu"}
        aria-expanded={open}
        aria-controls="mobile-site-menu"
        onClick={() => setOpen((v) => !v)}
        className="flex h-9 w-9 items-center justify-center rounded-full border border-white/15 bg-white/[0.05] text-white/80 transition-colors hover:text-white"
      >
        {open ? <X className="h-4 w-4" aria-hidden /> : <Menu className="h-4 w-4" aria-hidden />}
      </button>
      {open ? (
        <nav
          id="mobile-site-menu"
          aria-label="Site"
          className="absolute right-0 top-full z-[100] mt-2 w-56 rounded-2xl border border-white/[0.12] bg-[#0a0b0d] p-2 shadow-[0_24px_60px_rgba(0,0,0,0.7)]"
        >
          {links.map(([label, to]) => (
            <Link key={to} to={to} className="block rounded-xl px-3.5 py-3 text-[15px] text-white/80 transition-colors hover:bg-white/[0.05] hover:text-white">
              {label}
            </Link>
          ))}
        </nav>
      ) : null}
    </div>
  );
}

function MainNav({
  productsOpen,
  setProductsOpen,
}: {
  productsOpen: boolean;
  setProductsOpen: (v: boolean) => void;
}) {
  const location = useLocation();
  const isActive = (path: string) => location.pathname === path;
  const isProductsActive =
    location.pathname === "/products" ||
    location.pathname.startsWith("/products/") ||
    location.pathname.startsWith("/tools/generator") ||
    location.pathname.startsWith("/tools/trainer") ||
    location.pathname.startsWith("/tools/backtester") ||
    location.pathname.startsWith("/tools/deploy") ||
    location.pathname.startsWith("/tools/analysis") ||
    location.pathname.startsWith("/dashboard");
  const isHomeLanding =
    location.pathname === "/" ||
    location.pathname === "/archive/homepage" ||
    location.pathname === "/vision" ||
    location.pathname === "/home3" ||
    location.pathname === "/about" ||
    location.pathname === "/products" ||
    isLegalPath(location.pathname);
  const collapsed = useWordmarkCollapsed();

  return (
    <nav className="flex h-20 w-full items-center justify-between gap-3 md:grid md:grid-cols-[1fr_auto_1fr] md:items-center md:gap-4">
      <div className="flex min-w-0 items-center md:justify-self-start">
        <a
          href="/"
          aria-label="Convolve home"
          className="group -ml-1 flex min-h-11 shrink-0 items-center rounded-full p-1 focus:outline-none focus-visible:ring-2 focus-visible:ring-white/30"
          onClick={(e) => {
            e.preventDefault();
            window.location.assign("/");
          }}
        >
          <ConvolveMark className="h-11 w-11" title="Convolve" />
          <span
            aria-hidden
            data-brand-word
            className={cn(
              "overflow-hidden whitespace-nowrap font-sans text-xl font-bold tracking-tight text-white transition-[max-width,opacity,margin] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",
              collapsed ? "ml-0 max-w-0 opacity-0" : "ml-1.5 max-w-[7.5rem] opacity-100"
            )}
          >
            convolve.
          </span>
        </a>
      </div>

      <div className="hidden min-w-0 md:flex md:justify-center md:justify-self-center">
        <div
          className={cn(
            "flex flex-wrap items-center justify-center gap-x-4 gap-y-1 lg:gap-x-8",
            "rounded-full border border-white/[0.1] bg-white/[0.06] px-4 py-2 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] backdrop-blur-md lg:px-5"
          )}
        >
          <Link
            to="/"
            className={cn(
              "whitespace-nowrap text-sm transition-colors",
              isHomeLanding ?
                isActive("/") || isActive("/vision") ?
                  "text-white"
                : "text-white/55 hover:text-white/90"
              : isActive("/") || isActive("/vision") ?
                "text-foreground"
              : "text-muted-foreground hover:text-foreground"
            )}
          >
            Home
          </Link>

          <div
            className="relative"
            onMouseEnter={() => setProductsOpen(true)}
            onMouseLeave={() => setProductsOpen(false)}
          >
            <div className="flex items-center gap-0.5">
              <Link
                to="/products"
                className={cn(
                  "whitespace-nowrap text-sm transition-colors",
                  isHomeLanding ?
                    isProductsActive ?
                      "text-white"
                    : "text-white/55 hover:text-white/90"
                  : isProductsActive ?
                    "text-foreground"
                  : "text-muted-foreground hover:text-foreground"
                )}
              >
                Products
              </Link>
              <span className={cn(isHomeLanding ? "text-white/40" : "text-muted-foreground/80")} aria-hidden>
                <ChevronDown className={`h-4 w-4 transition-transform ${productsOpen ? "rotate-180" : ""}`} />
              </span>
            </div>

            {productsOpen && (
              <div className="absolute left-1/2 top-full z-[100] w-max max-w-[min(100vw-1rem,17rem)] -translate-x-1/2 pt-2 animate-fade-in">
                <div className="w-max min-w-0 rounded-lg border border-border bg-card py-1.5 shadow-xl">
                  <div className="group/hub relative">
                    <Link
                      to="/products"
                      className="flex items-center justify-between gap-2 whitespace-nowrap rounded-md px-3 py-2 text-sm font-medium text-foreground transition-colors hover:bg-secondary/80"
                    >
                      Product hub
                      <ChevronRight className="h-3.5 w-3.5 shrink-0 opacity-60" aria-hidden />
                    </Link>
                    <div
                      className="pointer-events-none invisible absolute left-[calc(100%-1px)] top-0 z-[110] ml-0 w-max max-w-[min(100vw-1rem,15rem)] rounded-lg border border-border bg-card py-1.5 pl-1.5 pr-1.5 shadow-xl opacity-0 transition-[opacity,visibility] duration-150 before:absolute before:-left-2 before:top-0 before:h-full before:w-2 group-hover/hub:pointer-events-auto group-hover/hub:visible group-hover/hub:opacity-100"
                    >
                      <div className="px-1.5 pb-1 pt-0.5 text-[10px] uppercase tracking-[0.2em] text-muted-foreground/70">
                        Pipeline
                      </div>
                      <div className="flex max-h-[min(60vh,22rem)] flex-col gap-0 overflow-y-auto pb-0.5">
                        {PRODUCT_PIPELINE_ITEMS.map((item) => (
                          <Link
                            key={item.href}
                            to={item.href}
                            className="rounded-md px-1.5 py-1.5 text-left transition-colors hover:bg-secondary/80"
                          >
                            <span className="block text-[11px] font-semibold leading-tight text-foreground">{item.label}</span>
                            <span className="mt-0.5 line-clamp-2 text-[10px] leading-snug text-muted-foreground">
                              {item.description}
                            </span>
                          </Link>
                        ))}
                      </div>
                    </div>
                  </div>
                  <div className="border-t border-border/60">
                    <Link
                      to="/products#pricing"
                      className="block whitespace-nowrap rounded-md px-3 py-2 text-sm font-medium text-foreground transition-colors hover:bg-secondary/80"
                    >
                      Pricing
                    </Link>
                    <Link
                      to="/dashboard"
                      className="block whitespace-nowrap rounded-md px-3 py-2 text-sm font-medium text-foreground transition-colors hover:bg-secondary/80"
                    >
                      Dashboard
                    </Link>
                  </div>
                </div>
              </div>
            )}
          </div>

          <Link
            to="/about"
            className={cn(
              "whitespace-nowrap text-sm transition-colors",
              isHomeLanding ?
                isActive("/about") ?
                  "text-white"
                : "text-white/55 hover:text-white/90"
              : isActive("/about") ?
                "font-medium text-foreground"
              : "text-muted-foreground hover:text-foreground"
            )}
          >
            About
          </Link>
          <Link
            to="/contact"
            className={cn(
              "whitespace-nowrap text-sm transition-colors",
              isHomeLanding ? "text-white/55 hover:text-white/90" : "text-muted-foreground hover:text-foreground"
            )}
          >
            Contact
          </Link>
        </div>
      </div>

      <div className="flex items-center justify-end gap-2 sm:gap-3 md:justify-self-end">
        <HeaderCta isHomeLanding={isHomeLanding} accountInMenu={location.pathname === "/"} />
        {location.pathname === "/" ? <MobileMenu /> : null}
      </div>
    </nav>
  );
}

export default function Header() {
  const [productsOpen, setProductsOpen] = useState(false);
  const location = useLocation();
  const { headerRevealed, setHeaderRevealed, revealMode, headerOverlay } = useHeaderReveal();

  const compact = isCompactHeaderPathname(location.pathname);
  const expanded = !revealMode || headerRevealed;
  const seamlessUnderHeader = location.pathname === "/dashboard";

  // Canonical authenticated workspace routes render TechnicalLayout's DashboardTopBar — never mount the public marketing nav.
  if (isCanonicalWorkspacePathname(location.pathname)) {
    return null;
  }

  const nav = (
    <MainNav productsOpen={productsOpen} setProductsOpen={setProductsOpen} />
  );

  if (compact) {
    return (
      <div className="pointer-events-none fixed left-0 right-0 top-0 z-50 p-2.5">
        <div
          className={cn(
            "pointer-events-auto rounded-2xl border border-transparent bg-transparent shadow-none transition-[height] duration-200 ease-out",
            expanded ? "h-20 overflow-visible" : "h-3 overflow-hidden",
            headerOverlay && expanded && "border-white/[0.1] bg-[#050505] shadow-[0_18px_40px_rgba(0,0,0,0.7)]"
          )}
          onMouseEnter={() => revealMode && setHeaderRevealed(true)}
          onMouseLeave={() => revealMode && setHeaderRevealed(false)}
        >
          <div className="h-20 px-4 sm:px-6 lg:px-8">{nav}</div>
        </div>
      </div>
    );
  }

  return (
    <div
      className={cn(
        "fixed left-0 right-0 top-0 z-50 bg-transparent transition-[height] duration-200 ease-out",
        seamlessUnderHeader ? "border-b-0" : "border-b border-transparent",
        expanded ? "h-20 overflow-visible" : "h-3 overflow-hidden"
      )}
      onMouseEnter={() => revealMode && setHeaderRevealed(true)}
      onMouseLeave={() => revealMode && setHeaderRevealed(false)}
    >
      <div className="container-aligned h-20">{nav}</div>
    </div>
  );
}
