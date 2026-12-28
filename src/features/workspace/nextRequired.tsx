import { createContext, useContext, useMemo, type ReactNode } from "react";

/** Mint outline for the single next unresolved essential configuration input. */
export const nextRequiredClass = "rounded-xl outline outline-2 outline-offset-2 outline-[#A6ECC8]";

type NextRequiredState = { active: string };

const NextRequiredContext = createContext<NextRequiredState>({ active: "cta" });

export type NextRequiredStep = { id: string; done: boolean; pending?: boolean };

export function NextRequiredProvider({
  steps,
  children,
}: {
  steps: NextRequiredStep[];
  children: ReactNode;
}) {
  const active = useMemo(() => {
    if (steps.some((step) => step.pending)) return "";
    return steps.find((step) => !step.done)?.id ?? "cta";
  }, [steps]);
  return <NextRequiredContext.Provider value={{ active }}>{children}</NextRequiredContext.Provider>;
}

export function useNextRequiredId(): string {
  return useContext(NextRequiredContext).active;
}

export function NextRequiredTarget({
  id,
  children,
  className = "",
}: {
  id: string;
  children: ReactNode;
  className?: string;
}) {
  const active = useNextRequiredId();
  const on = active === id;
  return (
    <div
      data-next-required={on ? id : undefined}
      aria-current={on ? "step" : undefined}
      className={`${className}${on ? ` ${nextRequiredClass}` : ""}`.trim()}
    >
      {children}
    </div>
  );
}
