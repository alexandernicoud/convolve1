import { useEffect, type ReactNode } from "react";
import { create } from "zustand";
import { registerSessionReset } from "@/session/lifecycle";
import type { AssistanceContext } from "./types";

type EvidenceFor = (healthId: string) => ReactNode;

type AssistanceStore = {
  open: boolean;
  focusId: string | null;
  context: AssistanceContext | null;
  evidenceFor: EvidenceFor | null;
  setOpen: (open: boolean) => void;
  toggle: () => void;
  openFinding: (id: string) => void;
  register: (context: AssistanceContext) => void;
  setEvidenceFor: (fn: EvidenceFor | null) => void;
  clear: () => void;
};

export const useAssistance = create<AssistanceStore>((set) => ({
  open: false,
  focusId: null,
  context: null,
  evidenceFor: null,
  setOpen: (open) => set({ open, focusId: null }),
  toggle: () => set((s) => ({ open: !s.open, focusId: null })),
  openFinding: (id) => set({ open: true, focusId: id }),
  register: (context) => set({ context }),
  setEvidenceFor: (fn) => set({ evidenceFor: fn }),
  clear: () => set({ context: null, open: false, focusId: null, evidenceFor: null }),
}));

registerSessionReset("assistance", () => {
  useAssistance.getState().clear();
});

/** Publish the current page context. Cleared when the page unmounts. */
export function useAssistanceContext(context: AssistanceContext) {
  const register = useAssistance((s) => s.register);
  const clear = useAssistance((s) => s.clear);
  useEffect(() => {
    register(context);
  }, [context, register]);
  useEffect(() => () => clear(), [clear]);
}
