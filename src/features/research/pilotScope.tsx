import { createContext, useContext, type ReactNode } from "react";

const ResearchPilotContext = createContext(false);

/** Opt-in flag for Search Hub and Improve pilots. Classic pages stay false. */
export function ResearchPilotScope({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  return <ResearchPilotContext.Provider value={enabled}>{children}</ResearchPilotContext.Provider>;
}

export function useResearchPilot(): boolean {
  return useContext(ResearchPilotContext);
}
