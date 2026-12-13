import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { getSessionSnapshot } from "@/session/lifecycle";
import { useSessionPhase, useSessionUserId } from "@/session/useSession";
import {
  ACCENT_HEX,
  CHART_ACCENT_HEX,
  applyAccentToDocument,
  readAccountAccent,
  writeAccountAccent,
  type AccentId,
} from "./model";

type AccentCtx = {
  accent: AccentId;
  setAccent: (id: AccentId) => void;
  accentHex: string;
  chartAccentHex: string;
  isDefault: boolean;
};

const Ctx = createContext<AccentCtx | null>(null);

function accentFor(phase: string, userId: string | null): AccentId {
  if (phase !== "authenticated" || !userId) return "default";
  return readAccountAccent(userId);
}

export function AccentProvider({ children }: { children: ReactNode }) {
  const phase = useSessionPhase();
  const userId = useSessionUserId();
  const owner = phase === "authenticated" ? userId : null;
  const [accent, setAccentState] = useState<AccentId>(() => {
    const snap = getSessionSnapshot();
    return accentFor(snap.phase, snap.userId);
  });
  const seen = useRef(owner);
  if (seen.current !== owner) {
    seen.current = owner;
    setAccentState(accentFor(phase, userId));
  }

  useLayoutEffect(() => {
    applyAccentToDocument(accent);
  }, [accent]);

  const setAccent = useCallback(
    (id: AccentId) => {
      setAccentState(id);
      if (owner) writeAccountAccent(owner, id);
    },
    [owner],
  );

  const value = useMemo(
    () => ({
      accent,
      setAccent,
      accentHex: ACCENT_HEX[accent],
      chartAccentHex: CHART_ACCENT_HEX[accent],
      isDefault: accent === "default",
    }),
    [accent, setAccent],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAccent(): AccentCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error("useAccent requires AccentProvider");
  return v;
}

export function useAccentHex(): string {
  const v = useContext(Ctx);
  return v?.chartAccentHex ?? CHART_ACCENT_HEX.default;
}

export function useBrandAccentHex(): string {
  const v = useContext(Ctx);
  return v?.accentHex ?? ACCENT_HEX.default;
}
