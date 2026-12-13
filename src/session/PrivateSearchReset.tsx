import { useLayoutEffect, useRef } from "react";
import { useSearchParams } from "react-router-dom";
import { useSessionGeneration } from "./useSession";

const PRIVATE_KEYS = ["inspect", "compare", "focus"];

/** Close review inspectors and comparisons when the signed-in account changes. */
export function PrivateSearchReset() {
  const generation = useSessionGeneration();
  const [params, setParams] = useSearchParams();
  const seen = useRef(generation);

  useLayoutEffect(() => {
    if (seen.current === generation) return;
    seen.current = generation;
    const next = new URLSearchParams(params);
    let changed = false;
    for (const key of PRIVATE_KEYS) {
      if (next.has(key)) {
        next.delete(key);
        changed = true;
      }
    }
    if (changed) setParams(next, { replace: true });
  }, [generation, params, setParams]);

  return null;
}
