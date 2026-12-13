import { createContext, useContext, type ReactNode } from "react";

/** Pilot fleet chrome. Classic dashboard leaves this unset. */
const Skin = createContext(false);

export function FleetWorkspaceSkin({ children }: { children: ReactNode }) {
  return <Skin.Provider value={true}>{children}</Skin.Provider>;
}

export function useFleetWorkspaceSkin(): boolean {
  return useContext(Skin);
}

export const FLEET_MINT = "#A6ECC8";
export const FLEET_PURPLE = "#C4B5FD";
export const FLEET_LOSS = "#FCA5A5";
