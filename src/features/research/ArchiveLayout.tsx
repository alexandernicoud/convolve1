import type { ReactNode } from "react";
import { Link, Outlet } from "react-router-dom";
import { useArchiveAccess } from "@/features/admin/useIsAdmin";
import Home2Page from "@/features/marketing2/Home2Page";

const ENTRIES: [string, string][] = [
  ["/archive/homepage", "Homepage"],
  ["/archive/dashboard", "Dashboard"],
  ["/archive/dashboard/bots", "Bot directory"],
  ["/archive/dashboard/trade-history", "Trade history"],
  ["/archive/dashboard/demo", "Dashboard demo"],
  ["/archive/tools/generator", "Generator"],
  ["/archive/tools/trainer", "Trainer"],
  ["/archive/tools/analysis", "Analysis"],
  ["/archive/tools/analysis/legacy", "Analysis (legacy)"],
  ["/archive/tools/backtester", "Backtester"],
  ["/archive/products/labeling-optimizer/technical", "Labeling optimizer"],
  ["/archive/tools/improve", "Improve"],
  ["/archive/tools/run-log", "Search Hub"],
  ["/archive/tools/deploy", "Deploy"],
];

export function ArchiveIndex() {
  return (
    <div className="mx-auto max-w-xl py-10 text-[#FAFAFA]">
      <h1 className="text-[22px] font-semibold">Archive</h1>
      <p className="mt-2 text-[14px] leading-relaxed text-white/60">
        Earlier interfaces, kept for internal reference. They are not part of the main application.
      </p>
      <ul className="mt-6 space-y-2">
        {ENTRIES.map(([to, label]) => (
          <li key={to}>
            <Link to={to} className="text-[14px] text-white/80 underline-offset-2 hover:underline">{label}</Link>
            <span className="ml-2 font-digits text-[12px] text-white/35">{to}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ArchiveGate({ children, closed }: { children: ReactNode; closed: ReactNode }) {
  const access = useArchiveAccess();
  if (access === "loading") return <p className="py-24 text-center text-[14px] text-white/50">Checking access…</p>;
  if (access === "unavailable") {
    return <p className="py-24 text-center text-[14px] text-white/55">Archive access could not be checked. Refresh and try again.</p>;
  }
  if (access === "closed") return closed;
  return children;
}

export function ArchiveHomepage() {
  return (
    <ArchiveGate
      closed={
        <div className="mx-auto max-w-lg py-24 text-center text-[#FAFAFA]">
          <h1 className="text-[22px] font-semibold">Archive</h1>
          <p className="mt-3 text-[14px] text-white/55">The earlier homepage is limited to internal access.</p>
          <Link to="/" className="mt-6 inline-flex rounded-full bg-[#FAFAFA] px-5 py-2.5 text-[14px] font-semibold text-black">Open homepage</Link>
        </div>
      }
    >
      <Home2Page />
    </ArchiveGate>
  );
}

export function ArchiveLayout() {
  return (
    <ArchiveGate
      closed={
        <div className="mx-auto max-w-lg py-24 text-center text-[#FAFAFA]">
          <h1 className="text-[22px] font-semibold">Archive</h1>
          <p className="mt-3 text-[14px] text-white/55">These earlier interfaces are limited to internal access.</p>
          <Link to="/dashboard" className="mt-6 inline-flex rounded-full bg-[#FAFAFA] px-5 py-2.5 text-[14px] font-semibold text-black">Open Overview</Link>
        </div>
      }
    >
      <Outlet />
    </ArchiveGate>
  );
}
