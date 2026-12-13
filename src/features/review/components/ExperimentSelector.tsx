import { useEffect, useMemo, useState } from "react";
import type { ExperimentFolder } from "@/lib/api";
import { reviewApi } from "@/lib/api";
import { cx } from "./primitives";

/**
 * Compact experiment folder picker for tool launch forms.
 * Pass source refs to auto-suggest inheritance; user can override or leave unassigned.
 */
export function ExperimentSelector({
  value,
  onChange,
  sourceRefs,
  className,
  label = "Experiment",
}: {
  value: string;
  onChange: (experimentFolderId: string) => void;
  sourceRefs?: { kind: string; asset_id: string }[];
  className?: string;
  label?: string;
}) {
  const [folders, setFolders] = useState<ExperimentFolder[]>([]);
  const [hint, setHint] = useState<string | null>(null);
  const [ambiguous, setAmbiguous] = useState(false);

  useEffect(() => {
    let live = true;
    reviewApi
      .listExperiments()
      .then((r) => {
        if (live) setFolders((r.experiments ?? []).filter((e) => !e.archived));
      })
      .catch(() => {
        if (live) setFolders([]);
      });
    return () => {
      live = false;
    };
  }, []);

  const refsKey = useMemo(
    () => (sourceRefs ?? []).map((r) => `${r.kind}:${r.asset_id}`).join("|"),
    [sourceRefs],
  );

  useEffect(() => {
    const refs = (sourceRefs ?? []).filter((r) => r.asset_id);
    if (!refs.length) {
      setHint(null);
      setAmbiguous(false);
      return;
    }
    let live = true;
    reviewApi
      .suggestExperiments(refs)
      .then((r) => {
        if (!live) return;
        setAmbiguous(!!r.ambiguous);
        if (r.unambiguous_id) {
          setHint("Inherited from source asset");
          if (!value) onChange(r.unambiguous_id);
        } else if (r.ambiguous) {
          setHint("Source assets belong to multiple experiments — choose one or leave unassigned");
        } else {
          setHint(null);
        }
      })
      .catch(() => {
        if (live) {
          setHint(null);
          setAmbiguous(false);
        }
      });
    return () => {
      live = false;
    };
    // Intentionally depend on refsKey, not onChange identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refsKey]);

  return (
    <label className={cx("block space-y-1.5", className)}>
      <span className="text-[12.5px] text-white/50">{label}</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={cx(
          "h-9 w-full rounded-lg border bg-black px-3 text-[13px] text-white/85 focus:outline-none",
          ambiguous ? "border-amber-300/40" : "border-white/12 focus:border-white/30",
        )}
      >
        <option value="">No experiment (unassigned)</option>
        {folders.map((f) => (
          <option key={f.id} value={f.id}>
            {f.name}
          </option>
        ))}
      </select>
      {hint ? <p className="text-[12px] text-white/40">{hint}</p> : null}
    </label>
  );
}
