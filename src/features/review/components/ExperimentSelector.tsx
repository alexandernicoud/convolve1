import { useEffect, useMemo, useRef, useState } from "react";
import type { ExperimentFolder } from "@/lib/api";
import { reviewApi } from "@/lib/api";
import { folderPathLabel } from "@/features/research/laboratory";
import { cx } from "./primitives";

/**
 * Compact research destination picker for tool launch forms.
 * Pass source refs to auto-suggest inheritance; user can override or leave unassigned.
 * Never silently replaces an originating/explicit destination or overrides an explicit clear.
 */
export function ExperimentSelector({
  value,
  onChange,
  sourceRefs,
  className,
  label = "Research destination",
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
  const userTouchedRef = useRef(false);
  const latestValueRef = useRef(value);
  latestValueRef.current = value;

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
        const current = latestValueRef.current;
        setAmbiguous(!!r.ambiguous && !current);
        if (r.unambiguous_id) {
          if (!current && !userTouchedRef.current) {
            setHint("Inherited from source asset");
            onChange(r.unambiguous_id);
          } else if (current === r.unambiguous_id) {
            setHint("Matches source asset experiment");
          } else if (current) {
            setHint("Source asset comes from another experiment; keeping your current destination");
          } else {
            setHint("Unassigned (source asset belongs to an experiment)");
          }
        } else if (r.ambiguous) {
          setHint(
            current
              ? "Source asset appears in multiple experiments; keeping your current destination"
              : "Source assets belong to multiple experiments — choose a destination or leave unassigned",
          );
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

  const handleUserChange = (next: string) => {
    userTouchedRef.current = true;
    setAmbiguous(false);
    onChange(next);
  };

  const selected = folders.find((f) => f.id === value) ?? null;
  const sorted = useMemo(() => {
    return [...folders].sort((a, b) => folderPathLabel(a).localeCompare(folderPathLabel(b)));
  }, [folders]);

  return (
    <div className={cx("space-y-1.5", className)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[12.5px] text-white/50">{label}</span>
        {value ? (
          <button type="button" className="text-[12.5px] text-white/45 hover:text-white" onClick={() => handleUserChange("")}>
            Remove
          </button>
        ) : null}
      </div>
      {selected ? (
        <p className="truncate text-[13px] text-white/70" title={folderPathLabel(selected)}>
          {folderPathLabel(selected)}
        </p>
      ) : null}
      <select
        value={value}
        onChange={(e) => handleUserChange(e.target.value)}
        aria-label={label}
        className={cx(
          "h-9 w-full rounded-lg border bg-black px-3 text-[13px] text-white/85 focus:outline-none",
          ambiguous ? "border-amber-300/40" : "border-white/12 focus:border-white/30",
        )}
      >
        <option value="">No experiment (unassigned)</option>
        {sorted.map((f) => (
          <option key={f.id} value={f.id}>
            {folderPathLabel(f) || f.name}
          </option>
        ))}
      </select>
      {hint ? <p className="text-[12px] text-white/40">{hint}</p> : null}
    </div>
  );
}
