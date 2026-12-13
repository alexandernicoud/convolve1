import { createContext, useContext, type ReactNode } from "react";

/** Where fleet chrome sends the user. Classic dashboard is the default. */
export type FleetDestinations = {
  bot: (id: string) => string;
  bots: string;
  trades: string;
  deploy: string;
  portfolio: string;
};

export const CLASSIC_FLEET_DESTINATIONS: FleetDestinations = {
  bot: (id) => `/archive/dashboard/bots/${encodeURIComponent(id)}`,
  bots: "/archive/dashboard/bots",
  trades: "/archive/dashboard/trade-history",
  deploy: "/archive/tools/deploy",
  portfolio: "/dashboard/portfolio",
};

export const PILOT_FLEET_DESTINATIONS: FleetDestinations = {
  bot: (id) => `/tools/deploy/bots/${encodeURIComponent(id)}`,
  bots: "/tools/deploy/fleet/bots",
  trades: "/tools/deploy/fleet/trades",
  deploy: "/tools/deploy",
  portfolio: "/dashboard/portfolio",
};

const Ctx = createContext<FleetDestinations>(CLASSIC_FLEET_DESTINATIONS);

export function FleetDestinationsProvider({ value, children }: { value: FleetDestinations; children: ReactNode }) {
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useFleetDestinations(): FleetDestinations {
  return useContext(Ctx);
}
