import { ArrowRight } from "lucide-react";
import { Link, NavLink, Outlet } from "react-router-dom";
import { useAdminAccess } from "@/features/admin/useIsAdmin";
import { FleetDestinationsProvider, PILOT_FLEET_DESTINATIONS } from "@/features/fleet/destinations";
import { FleetAssistance } from "./fleetAssistance";

const VIEWS = [
  ["/tools/deploy/fleet", "Overview"],
  ["/tools/deploy/fleet/bots", "Bots"],
  ["/tools/deploy/fleet/trades", "Trade history"],
  ["/tools/deploy/fleet/activity", "Activity"],
] as const;

function Denied() {
  return (
    <div className="mx-auto max-w-lg py-24 text-center">
      <h1 className="text-[22px] font-semibold text-[#FAFAFA]">Deploy<span className="text-[#A6ECC8]">.</span></h1>
      <p className="mt-3 text-[14px] leading-relaxed text-[#FAFAFA]/55">This fleet workspace is an internal pilot. The dashboard you already use is unchanged.</p>
      <Link to="/dashboard" className="mt-6 inline-flex items-center gap-2 rounded-full bg-[#FAFAFA] px-5 py-2.5 text-[14px] font-semibold text-black">
        Open Dashboard <ArrowRight className="h-4 w-4" />
      </Link>
    </div>
  );
}

export default function FleetPilotPage() {
  return (
    <FleetDestinationsProvider value={PILOT_FLEET_DESTINATIONS}>
      <div className="cv-workspace flex h-full min-h-0 flex-col font-sans text-[#FAFAFA]">
        <div className="mb-2 flex shrink-0 flex-wrap items-center justify-between gap-3">
          <p className="text-[13px] text-[#FAFAFA]/70">
            <span className="mr-2 rounded-md border border-[#FCD34D]/40 px-2 py-0.5 text-[12px] text-[#FCD34D]">Paper execution</span>
            Simulated fills. Not a broker account.
          </p>
          <Link to="/tools/deploy" className="text-[13px] text-[#FAFAFA]/55 hover:text-[#FAFAFA]">New deployment</Link>
        </div>
        <FleetAssistance />
        <div className="mb-2 flex shrink-0 flex-wrap gap-1" role="navigation" aria-label="Fleet views">
          {VIEWS.map(([to, label]) => (
            <NavLink
              key={to}
              to={to}
              end={to === "/tools/deploy/fleet"}
              className={({ isActive }) => `rounded-lg border px-3 py-1.5 text-[13px] ${isActive ? "border-[#FAFAFA]/70 text-[#FAFAFA]" : "border-[#2E2E2E] text-[#FAFAFA]/55 hover:text-[#FAFAFA]"}`}
            >
              {label}
            </NavLink>
          ))}
        </div>
        <div className="min-h-0 flex-1">
          <Outlet />
        </div>
      </div>
    </FleetDestinationsProvider>
  );
}
