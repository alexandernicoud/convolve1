import type { ReactNode } from "react";

/** Canonical tools are open to the signed-in workspace. This is not an administrator gate. */
export function PilotAccess({ children }: { children: ReactNode }) {
  return children;
}
