import { createContext, useContext, useMemo, type ReactNode } from "react";

type ImproveNav = {
  home: string;
  train: (runId: string) => string;
  trainerHome: string;
};

const CLASSIC: ImproveNav = {
  home: "/archive/tools/improve",
  train: (id) => `/archive/tools/trainer/runs/${encodeURIComponent(id)}`,
  trainerHome: "/archive/tools/trainer",
};

const PROMOTED: ImproveNav = {
  home: "/tools/improve",
  train: (id) => `/tools/trainer/runs/${encodeURIComponent(id)}`,
  trainerHome: "/tools/trainer",
};

const ImproveNavContext = createContext<ImproveNav>(CLASSIC);

export function ImproveNavProvider({ pilot, children }: { pilot: boolean; children: ReactNode }) {
  const value = useMemo<ImproveNav>(
    () =>
      pilot ? PROMOTED : CLASSIC,
    [pilot],
  );
  return <ImproveNavContext.Provider value={value}>{children}</ImproveNavContext.Provider>;
}

export function useImproveNav(): ImproveNav {
  return useContext(ImproveNavContext);
}
