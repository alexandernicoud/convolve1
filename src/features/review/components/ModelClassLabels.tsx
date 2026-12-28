/**
 * Compact user-defined model classification UI (T0-C2B).
 * Labels are research organisation — not independently verified science.
 */
import { Plus, Tag, X } from "lucide-react";
import { useEffect, useState } from "react";
import type { ModelClassLabel } from "@/lib/api";
import { modelClassLabelsApi } from "@/lib/api";
import { focusRing } from "@/features/workspace";
import { cx } from "./primitives";

const MAX = 5;

export function ModelClassLabelChips({
  labels,
  size = "sm",
  onRemove,
}: {
  labels?: ModelClassLabel[] | null;
  size?: "sm" | "md";
  onRemove?: (id: string) => void;
}) {
  if (!labels?.length) return null;
  return (
    <div className="flex flex-wrap gap-1">
      {labels.map((l) => (
        <span
          key={l.id}
          className={cx(
            "inline-flex max-w-full items-center gap-1 rounded border px-1.5 font-medium",
            size === "sm" ? "h-5 text-[11px]" : "h-6 text-[12px]",
          )}
          style={{
            color: l.color,
            borderColor: `${l.color}55`,
            background: `${l.color}14`,
          }}
          title="User-defined classification — not an independently verified scientific result"
        >
          <span className="truncate">{l.name}</span>
          {onRemove ? (
            <button
              type="button"
              className={cx("shrink-0 opacity-70 hover:opacity-100", focusRing)}
              aria-label={`Remove ${l.name}`}
              onClick={(e) => {
                e.stopPropagation();
                onRemove(l.id);
              }}
            >
              <X className="h-3 w-3" />
            </button>
          ) : null}
        </span>
      ))}
    </div>
  );
}

export function ModelClassLabelEditor({
  modelId,
  assigned,
  onChange,
  disabled,
}: {
  modelId: string;
  assigned: ModelClassLabel[];
  onChange: (next: ModelClassLabel[]) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [catalog, setCatalog] = useState<ModelClassLabel[]>([]);
  const [colors, setColors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [newColor, setNewColor] = useState("#A6ECC8");

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void (async () => {
      try {
        const payload = await modelClassLabelsApi.catalog();
        if (cancelled) return;
        setCatalog(payload.labels);
        setColors(payload.colors?.length ? payload.colors : ["#A6ECC8"]);
        if (payload.colors?.[0]) setNewColor(payload.colors[0]);
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : "Could not load labels");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open]);

  const remaining = MAX - assigned.length;
  const assignedIds = new Set(assigned.map((l) => l.id));

  const run = async (fn: () => Promise<ModelClassLabel[]>) => {
    setBusy(true);
    setError(null);
    try {
      onChange(await fn());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Update failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="relative">
      <div className="flex flex-wrap items-center gap-2">
        <ModelClassLabelChips
          labels={assigned}
          onRemove={
            disabled
              ? undefined
              : (id) => void run(async () => (await modelClassLabelsApi.unassign(modelId, id)).class_labels)
          }
        />
        <button
          type="button"
          disabled={disabled || remaining <= 0}
          onClick={() => setOpen((v) => !v)}
          className={cx(
            "inline-flex h-7 items-center gap-1 rounded-lg border border-[#2E2E2E] px-2 text-[12px] text-[#FAFAFA]/80 hover:border-[#A6ECC8]/40",
            focusRing,
          )}
          title={remaining <= 0 ? `Maximum ${MAX} labels` : "Add classification label"}
        >
          <Tag className="h-3 w-3 text-[#A6ECC8]" />
          {remaining <= 0 ? "Limit reached" : "Add label"}
        </button>
      </div>
      {assigned.length || open ? (
        <p className="mt-1 text-[11px] text-[#FAFAFA]/45" title="User classifications — not independently verified scientific results">
          {assigned.length}/{MAX} labels
        </p>
      ) : null}
      {open ? (
        <div className="absolute left-0 z-30 mt-2 w-[min(100vw-2rem,20rem)] rounded-xl border border-[#2E2E2E] bg-[#0D0D0D] p-3 shadow-[0_16px_48px_rgba(0,0,0,0.55)]">
          <div className="mb-2 flex items-center justify-between gap-2">
            <p className="text-[13px] font-medium text-[#FAFAFA]">Classify model</p>
            <button type="button" className={cx("text-[#FAFAFA]/55 hover:text-[#FAFAFA]", focusRing)} onClick={() => setOpen(false)} aria-label="Close">
              <X className="h-4 w-4" />
            </button>
          </div>
          {error ? <p className="mb-2 text-[12px] text-[#FCA5A5]">{error}</p> : null}
          <ul className="max-h-40 space-y-1 overflow-y-auto">
            {catalog.map((l) => {
              const on = assignedIds.has(l.id);
              return (
                <li key={l.id}>
                  <button
                    type="button"
                    disabled={busy || (on ? false : remaining <= 0)}
                    className={cx(
                      "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[13px] hover:bg-[#141414] disabled:opacity-40",
                      focusRing,
                    )}
                    onClick={() =>
                      void run(async () =>
                        on
                          ? (await modelClassLabelsApi.unassign(modelId, l.id)).class_labels
                          : (await modelClassLabelsApi.assign(modelId, l.id)).class_labels,
                      )
                    }
                  >
                    <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: l.color }} />
                    <span className="min-w-0 flex-1 truncate text-[#FAFAFA]">{l.name}</span>
                    {on ? <span className="text-[11px] text-[#A6ECC8]">Assigned</span> : null}
                  </button>
                </li>
              );
            })}
            {!catalog.length ? <li className="px-2 py-1 text-[12px] text-[#FAFAFA]/55">No labels yet — create one below.</li> : null}
          </ul>
          <div className="mt-3 border-t border-[#2E2E2E] pt-3">
            <p className="mb-1.5 text-[12px] text-[#FAFAFA]/55">New label</p>
            <div className="flex flex-wrap gap-1.5">
              {colors.map((c) => (
                <button
                  key={c}
                  type="button"
                  aria-label={`Colour ${c}`}
                  className={cx("h-6 w-6 rounded-full border", newColor === c ? "border-[#FAFAFA]" : "border-transparent", focusRing)}
                  style={{ background: c }}
                  onClick={() => setNewColor(c)}
                />
              ))}
            </div>
            <div className="mt-2 flex gap-1.5">
              <input
                value={newName}
                maxLength={40}
                placeholder="e.g. Promising"
                onChange={(e) => setNewName(e.target.value)}
                className="h-9 min-w-0 flex-1 rounded-lg border border-[#2E2E2E] bg-[#141414] px-2.5 text-[13px] text-[#FAFAFA] placeholder:text-[#FAFAFA]/35 focus:outline-none focus:ring-1 focus:ring-[#A6ECC8]/45"
              />
              <button
                type="button"
                disabled={busy || !newName.trim() || remaining <= 0}
                className={cx(
                  "inline-flex h-9 items-center gap-1 rounded-lg bg-[#FAFAFA] px-2.5 text-[12.5px] font-semibold text-[#050505] disabled:opacity-40",
                  focusRing,
                )}
                onClick={() =>
                  void run(async () => {
                    const created = await modelClassLabelsApi.create(newName.trim(), newColor);
                    setCatalog((prev) => [...prev, created].sort((a, b) => a.name.localeCompare(b.name)));
                    setNewName("");
                    return (await modelClassLabelsApi.assign(modelId, created.id)).class_labels;
                  })
                }
              >
                <Plus className="h-3.5 w-3.5" />
                Add
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
