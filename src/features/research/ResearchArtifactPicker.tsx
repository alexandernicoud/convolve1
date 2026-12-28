/**
 * Compact research library picker for instrument configuration.
 * Categories stay generic; eligibility filters are supplied by the caller.
 */
import { Check, Folder, Search, Star } from "lucide-react";
import { SkeletonPickerRows } from "@/components/skeleton/Skeleton";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { ExperimentFolder } from "@/lib/api";
import {
  choiceMatchesExperiment,
  datasetRoleInfo,
  formatChoiceCreated,
  isTestDatasetChoice,
  technicalIdLabel,
  type ResearchArtifactChoice,
  type ResearchCategory,
  type ResearchDatasetChoice,
} from "./artifactIdentity";
import { displayCounts, folderPathLabel } from "./laboratory/folderHierarchy";
import { ModelClassLabelChips } from "@/features/review/components/ModelClassLabels";
import { useResearchInventory } from "./useResearchInventory";

export type ArtifactEligibility = {
  /** When false, the row is listed but not selectable. */
  ok: boolean;
  reason?: string;
};

type BrowseMode = "all" | "favorites" | "experiments";

export type ArtifactCompatibilityBadge = {
  status: "compatible" | "incompatible" | "insufficient_metadata";
  label: string;
  detail?: string;
};

export type DatasetSelectionIntent = "training" | "evaluation" | "any";

export type ResearchArtifactPickerProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  category: ResearchCategory;
  /**
   * Scientific role intent when selecting a dataset:
   * - "training": surfaces verified training sets, flags unknown-role datasets honestly, and marks test sets ineligible.
   * - "evaluation": prioritizes designated test sets while preserving caller compatibility/eligibility warnings.
   * - "any": shows all datasets with explicit role indicators.
   */
  datasetIntent?: DatasetSelectionIntent;
  title: string;
  description?: string;
  selectedKey?: string | null;
  /** Extra keys that match the current selection (e.g. generatorRun and datasetId). */
  selectedKeys?: string[];
  /** Optional experiment folder id to offer direct context when browsing from an experiment. */
  initialExperimentId?: string | null;
  filter?: (item: ResearchArtifactChoice) => boolean;
  eligibility?: (item: ResearchArtifactChoice) => ArtifactEligibility;
  compatibilityBadge?: (item: ResearchArtifactChoice) => ArtifactCompatibilityBadge | null;
  onSelect: (item: ResearchArtifactChoice) => void;
  emptyLabel?: string;
  /** Optional ref to restore keyboard focus to when the dialog closes. */
  returnFocusRef?: RefObject<HTMLElement | null>;
};

function matchesSearch(item: ResearchArtifactChoice, q: string): boolean {
  if (!q) return true;
  return item.searchText.includes(q);
}

function DatasetMeta({ item }: { item: ResearchDatasetChoice }) {
  const [open, setOpen] = useState(false);
  const role = datasetRoleInfo(item);
  const rows: [string, string][] = [
    ["Role", role.label],
    ["Experiments", item.experimentNames.length ? item.experimentNames.join(", ") : "Unassigned"],
    ["Asset", item.symbols || "—"],
    ["Timeframe", item.timeframe ? String(item.timeframe).toUpperCase() : "—"],
    ["Charts", item.totalImages != null ? item.totalImages.toLocaleString("en-US") : "—"],
    [
      "Period",
      item.periodStart && item.periodEnd
        ? `${String(item.periodStart).slice(0, 10)} → ${String(item.periodEnd).slice(0, 10)}`
        : "—",
    ],
    [
      "Labels",
      item.takeProfit != null || item.stopLoss != null || item.horizonBars != null
        ? `TP ${item.takeProfit ?? "?"} / SL ${item.stopLoss ?? "?"} · H ${item.horizonBars ?? "?"}`
        : "—",
    ],
    ["Created", formatChoiceCreated(item) ?? "—"],
    ["Id", technicalIdLabel(item)],
    [
      "Form",
      item.representation === "linked"
        ? "Archive + extracted"
        : item.representation === "archive"
          ? "Archive only"
          : "Extracted",
    ],
  ];
  return (
    <div className="mt-1.5">
      <button
        type="button"
        className="text-[12px] text-[#FAFAFA]/45 underline-offset-2 hover:text-[#FAFAFA]/70 hover:underline"
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
      >
        {open ? "Hide details" : "Details"}
      </button>
      {open ? (
        <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-[12px]">
          {rows.map(([k, v]) => (
            <div key={k} className="min-w-0">
              <dt className="text-[#FAFAFA]/40">{k}</dt>
              <dd className="truncate text-[#FAFAFA]/75" title={v}>
                {v}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
    </div>
  );
}

function ArtifactRow({
  item,
  selected,
  eligibility,
  badge,
  onSelect,
}: {
  item: ResearchArtifactChoice;
  selected: boolean;
  eligibility: ArtifactEligibility;
  badge?: ArtifactCompatibilityBadge | null;
  onSelect: () => void;
}) {
  const disabled = !eligibility.ok;
  const badgeTone =
    badge?.status === "compatible"
      ? "border-[#A6ECC8]/35 bg-[#A6ECC8]/10 text-[#A6ECC8]"
      : badge?.status === "incompatible"
        ? "border-[#EF4444]/40 bg-[#EF4444]/10 text-[#FCA5A5]"
        : "border-[#2E2E2E] bg-[#0D0D0D] text-[#FAFAFA]/60";
  const roleInfo = item.category === "dataset" ? datasetRoleInfo(item) : null;
  const roleTone =
    roleInfo?.role === "training"
      ? "border-[#A6ECC8]/30 bg-[#A6ECC8]/[0.08] text-[#A6ECC8]"
      : roleInfo?.role === "test"
        ? "border-white/20 bg-white/[0.06] text-[#FAFAFA]/80"
        : "border-[#FCD34D]/35 bg-[#FCD34D]/[0.08] text-[#FCD34D]";
  const expNames = item.experimentNames ?? [];
  return (
    <li>
      <button
        type="button"
        disabled={disabled}
        onClick={onSelect}
        aria-current={selected ? "true" : undefined}
        className={`w-full rounded-xl border px-3.5 py-3 text-left transition ${
          selected
            ? "border-[#A6ECC8]/50 bg-[#A6ECC8]/10"
            : disabled
              ? "border-[#2E2E2E] bg-[#0D0D0D] opacity-55"
              : "border-[#2E2E2E] bg-[#141414] hover:border-[#FAFAFA]/25"
        }`}
      >
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <p className="min-w-0 truncate text-[14px] font-medium text-[#FAFAFA]">{item.title}</p>
              {item.favorite ? <Star className="h-3.5 w-3.5 shrink-0 fill-[#A6ECC8] text-[#A6ECC8]" aria-label="Favorite" /> : null}
              {roleInfo ? (
                <span className={`inline-flex shrink-0 items-center rounded-md border px-1.5 py-0.5 text-[10.5px] font-medium ${roleTone}`}>
                  {roleInfo.label}
                </span>
              ) : null}
              {expNames.slice(0, 2).map((name) => (
                <span
                  key={name}
                  className="inline-flex max-w-[10rem] shrink-0 items-center gap-1 truncate rounded-md border border-[#2E2E2E] bg-[#0D0D0D] px-1.5 py-0.5 text-[10.5px] text-[#FAFAFA]/65"
                  title={`Experiment: ${name}`}
                >
                  <Folder className="h-2.5 w-2.5 shrink-0 text-[#FAFAFA]/45" aria-hidden />
                  <span className="truncate">{name}</span>
                </span>
              ))}
              {expNames.length > 2 ? (
                <span className="text-[10.5px] text-[#FAFAFA]/45">+{expNames.length - 2}</span>
              ) : null}
              {badge ? (
                <span className={`inline-flex shrink-0 items-center rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${badgeTone}`}>
                  {badge.label}
                </span>
              ) : null}
              {selected ? <Check className="h-3.5 w-3.5 shrink-0 text-[#A6ECC8]" aria-hidden /> : null}
            </div>
            {item.subtitle ? <p className="mt-0.5 truncate text-[12.5px] text-[#FAFAFA]/55">{item.subtitle}</p> : null}
            {item.category === "model" && item.classLabels?.length ? (
              <div className="mt-1.5">
                <ModelClassLabelChips labels={item.classLabels} />
              </div>
            ) : null}
            {badge?.detail && badge.status === "incompatible" ? (
              <p className="mt-1 text-[12px] text-[#FCA5A5]">{badge.detail}</p>
            ) : null}
            {eligibility.reason ? (
              <p className={`mt-1 text-[12px] ${disabled ? "text-[#FCD34D]" : "text-[#FAFAFA]/45"}`}>{eligibility.reason}</p>
            ) : null}
            {item.category === "dataset" ? <DatasetMeta item={item} /> : null}
            {item.category === "model" ? <ModelMeta item={item} /> : null}
          </div>
        </div>
      </button>
    </li>
  );
}

function ModelMeta({ item }: { item: Extract<ResearchArtifactChoice, { category: "model" }> }) {
  const [open, setOpen] = useState(false);
  const rows: [string, string][] = [
    ["Asset", item.symbols || "—"],
    ["Timeframe", item.timeframe ? String(item.timeframe).toUpperCase() : "—"],
    ["Architecture", item.architecture || "—"],
    ["Selection", item.selectionMetric || (item.trainingMethodology === "economic" ? "economic" : "—")],
    ["Input", item.imageDimension != null ? `${item.imageDimension} px` : "—"],
    ["Training run", item.trainingRunId || "—"],
    ["Created", formatChoiceCreated(item) ?? "—"],
    ["Id", technicalIdLabel(item)],
  ];
  return (
    <div className="mt-1.5">
      <button
        type="button"
        className="text-[12px] text-[#FAFAFA]/45 underline-offset-2 hover:text-[#FAFAFA]/70 hover:underline"
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
      >
        {open ? "Hide details" : "Details"}
      </button>
      {open ? (
        <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-[12px]">
          {rows.map(([k, v]) => (
            <div key={k} className="min-w-0">
              <dt className="text-[#FAFAFA]/40">{k}</dt>
              <dd className="truncate text-[#FAFAFA]/75" title={v}>
                {v}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
    </div>
  );
}

export function ResearchArtifactPicker({
  open,
  onOpenChange,
  category,
  datasetIntent = "any",
  title,
  description,
  selectedKey,
  selectedKeys = [],
  initialExperimentId = null,
  filter,
  eligibility,
  compatibilityBadge,
  onSelect,
  emptyLabel = "No matching research in this view.",
  returnFocusRef,
}: ResearchArtifactPickerProps) {
  const inventory = useResearchInventory(open);
  const [mode, setMode] = useState<BrowseMode>("all");
  const [query, setQuery] = useState("");
  const [experimentId, setExperimentId] = useState<string | null>(null);
  const [labelFilter, setLabelFilter] = useState<string[]>([]);
  const [showIneligibleTestSets, setShowIneligibleTestSets] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    if (initialExperimentId) {
      setMode("experiments");
      setExperimentId(initialExperimentId);
    } else {
      setMode("all");
      setExperimentId(null);
    }
    setQuery("");
    setLabelFilter([]);
    setShowIneligibleTestSets(false);
  }, [open, initialExperimentId]);

  const selectedSet = useMemo(() => {
    const s = new Set<string>();
    if (selectedKey) s.add(selectedKey);
    for (const k of selectedKeys) if (k) s.add(k);
    return s;
  }, [selectedKey, selectedKeys]);

  const baseItems = category === "dataset" ? inventory.datasets : inventory.models;

  const hiddenTestCount = useMemo(() => {
    if (category !== "dataset" || datasetIntent !== "training") return 0;
    return inventory.datasets.filter((d) => isTestDatasetChoice(d)).length;
  }, [category, datasetIntent, inventory.datasets]);

  // Intent-level pool before search/favorites/experiment narrowing.
  const intentPool = useMemo(() => {
    const pool = baseItems.filter((item) => {
      if (category === "dataset" && item.category === "dataset" && datasetIntent === "training") {
        if (isTestDatasetChoice(item) && !showIneligibleTestSets) return false;
      }
      if (filter) {
        if (category === "dataset" && item.category === "dataset" && datasetIntent === "training" && showIneligibleTestSets && isTestDatasetChoice(item)) {
          return true;
        }
        if (!filter(item)) return false;
      }
      return true;
    });

    if (category !== "dataset" || datasetIntent === "any") return pool;

    return [...pool].sort((a, b) => {
      if (a.category !== "dataset" || b.category !== "dataset") return 0;
      if (datasetIntent === "training") {
        const rank = (d: ResearchDatasetChoice) => (isTestDatasetChoice(d) ? 2 : d.kind === "training" ? 0 : 1);
        const diff = rank(a) - rank(b);
        if (diff !== 0) return diff;
      } else if (datasetIntent === "evaluation") {
        const rank = (d: ResearchDatasetChoice) => (isTestDatasetChoice(d) ? 0 : d.kind === "unknown" ? 1 : 2);
        const diff = rank(a) - rank(b);
        if (diff !== 0) return diff;
      }
      return (b.createdAt ?? 0) - (a.createdAt ?? 0);
    });
  }, [baseItems, category, datasetIntent, filter, showIneligibleTestSets]);

  const labelOptions = useMemo(() => {
    if (category !== "model") return [] as { id: string; name: string; color: string }[];
    const map = new Map<string, { id: string; name: string; color: string }>();
    for (const item of inventory.models) {
      for (const l of item.classLabels ?? []) map.set(l.id, { id: l.id, name: l.name, color: l.color });
    }
    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [category, inventory.models]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return intentPool.filter((item) => {
      if (!matchesSearch(item, q)) return false;
      if (mode === "favorites" && !item.favorite) return false;
      if (labelFilter.length && item.category === "model") {
        const ids = new Set((item.classLabels ?? []).map((l) => l.id));
        if (!labelFilter.some((id) => ids.has(id))) return false;
      }
      return true;
    });
  }, [intentPool, mode, query, labelFilter]);

  const activeExperiment: ExperimentFolder | null = useMemo(
    () => inventory.experiments.find((e) => e.id === experimentId) ?? null,
    [inventory.experiments, experimentId],
  );

  const rootExperiments = useMemo(
    () =>
      inventory.experiments.filter(
        (f) => !f.archived && (!f.parent_id || !inventory.experiments.some((x) => x.id === f.parent_id)),
      ),
    [inventory.experiments],
  );

  const childExperiments = useMemo(
    () => inventory.experiments.filter((f) => !f.archived && f.parent_id === experimentId),
    [inventory.experiments, experimentId],
  );

  const experimentItems = useMemo(() => {
    if (!activeExperiment) return [];
    const scopeIds = new Set(activeExperiment.scope_folder_ids?.length ? activeExperiment.scope_folder_ids : [activeExperiment.id]);
    const scopeFolders = inventory.experiments.filter((f) => scopeIds.has(f.id));
    return filtered.filter((item) => scopeFolders.some((folder) => choiceMatchesExperiment(item, folder)));
  }, [activeExperiment, filtered, inventory.experiments]);

  const list = mode === "experiments" ? (experimentId ? experimentItems : []) : filtered;

  const resolveEligibility = (item: ResearchArtifactChoice): ArtifactEligibility => {
    if (category === "dataset" && item.category === "dataset" && datasetIntent === "training") {
      if (isTestDatasetChoice(item)) {
        return {
          ok: false,
          reason: "Designated test set — reserved for independent backtesting, not training.",
        };
      }
    }
    const baseRes = eligibility ? eligibility(item) : { ok: true };
    if (
      baseRes.ok &&
      !baseRes.reason &&
      category === "dataset" &&
      item.category === "dataset" &&
      datasetIntent === "training" &&
      item.kind !== "training"
    ) {
      return {
        ok: true,
        reason: "Role metadata incomplete — verify this is not a held-out test set before training.",
      };
    }
    return baseRes;
  };

  const isSelected = (item: ResearchArtifactChoice) => {
    if (selectedSet.has(item.key)) return true;
    if (item.category === "dataset") {
      if (item.datasetId && selectedSet.has(item.datasetId)) return true;
      if (item.generatorRunId && selectedSet.has(item.generatorRunId)) return true;
      if (item.generatorRunId && selectedSet.has(`generated:${item.generatorRunId}`)) return true;
    }
    return false;
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          searchRef.current?.focus();
        }}
        onCloseAutoFocus={(e) => {
          if (returnFocusRef?.current) {
            e.preventDefault();
            returnFocusRef.current.focus();
          }
        }}
        className="flex max-h-[min(85dvh,720px)] max-w-xl flex-col gap-0 overflow-hidden border-[#2E2E2E] bg-[#0D0D0D] p-0 text-[#FAFAFA] sm:rounded-2xl"
      >
        <DialogHeader className="shrink-0 space-y-1 border-b border-[#2E2E2E] px-4 py-4 pr-12 sm:px-5">
          <DialogTitle className="text-[16px] text-[#FAFAFA]">{title}</DialogTitle>
          {description ? <DialogDescription className="text-[13px] text-[#FAFAFA]/55">{description}</DialogDescription> : null}
        </DialogHeader>

        <div className="shrink-0 space-y-3 border-b border-[#2E2E2E] px-4 py-3 sm:px-5">
          <label className="relative block">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#FAFAFA]/40" aria-hidden />
            <input
              ref={searchRef}
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search by name, asset, experiment, or metadata…"
              className="h-11 w-full rounded-xl border border-[#2E2E2E] bg-[#141414] pl-10 pr-3 text-[14px] text-[#FAFAFA] placeholder:text-[#FAFAFA]/35 focus:outline-none focus:ring-2 focus:ring-[#A6ECC8]/40"
              aria-label="Search research"
            />
          </label>
          <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Browse">
            {(
              [
                ["all", "All"],
                ["favorites", "Favorites"],
                ["experiments", "Experiments"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={mode === id}
                onClick={() => {
                  setMode(id);
                  if (id !== "experiments") setExperimentId(null);
                }}
                className={`min-h-9 rounded-lg px-3 text-[13px] transition ${
                  mode === id ? "bg-[#FAFAFA] text-[#050505]" : "border border-[#2E2E2E] text-[#FAFAFA]/70 hover:text-[#FAFAFA]"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          {category === "dataset" && datasetIntent === "training" && inventory.overview ? (
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[#FAFAFA]/55">
              <span>
                Training-eligible datasets shown first. Independent test sets remain reserved for Backtester.
              </span>
              {hiddenTestCount > 0 ? (
                <button
                  type="button"
                  onClick={() => setShowIneligibleTestSets((v) => !v)}
                  className="shrink-0 text-[#FAFAFA]/70 underline-offset-2 hover:text-[#FAFAFA] hover:underline"
                >
                  {showIneligibleTestSets
                    ? "Hide test sets"
                    : `Show ${hiddenTestCount} test ${hiddenTestCount === 1 ? "set" : "sets"} (ineligible)`}
                </button>
              ) : null}
            </div>
          ) : null}
          {category === "dataset" && datasetIntent === "evaluation" && inventory.overview ? (
            <p className="text-[11.5px] text-[#FAFAFA]/55">
              Designated independent test sets are listed first. Training datasets are flagged before use.
            </p>
          ) : null}
          {category === "model" && labelOptions.length ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] text-[#FAFAFA]/45" title="User classifications — not verified science">
                Labels
              </span>
              {labelOptions.map((l) => {
                const on = labelFilter.includes(l.id);
                return (
                  <button
                    key={l.id}
                    type="button"
                    onClick={() => setLabelFilter((prev) => (on ? prev.filter((id) => id !== l.id) : [...prev, l.id]))}
                    className={`inline-flex min-h-8 items-center gap-1 rounded-lg border px-2 text-[12px] ${
                      on ? "border-[#A6ECC8]/45 bg-[#A6ECC8]/10 text-[#FAFAFA]" : "border-[#2E2E2E] text-[#FAFAFA]/70"
                    }`}
                  >
                    <span className="h-2 w-2 rounded-full" style={{ background: l.color }} />
                    {l.name}
                  </button>
                );
              })}
              {labelFilter.length ? (
                <button type="button" className="text-[12px] text-[#FAFAFA]/55 underline" onClick={() => setLabelFilter([])}>
                  Clear
                </button>
              ) : null}
            </div>
          ) : null}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3 sm:px-5">
          {inventory.loading && !inventory.overview ? (
            <SkeletonPickerRows rows={5} label="Loading research library" />
          ) : inventory.error && !inventory.overview ? (
            <div className="space-y-3 py-6">
              <p className="text-[13.5px] text-[#FCA5A5]">{inventory.error}</p>
              <button
                type="button"
                className="rounded-lg border border-[#2E2E2E] px-3 py-2 text-[13px] text-[#FAFAFA]/80"
                onClick={() => void inventory.reload()}
              >
                Try again
              </button>
              <p className="text-[12.5px] text-[#FAFAFA]/45">Your current selection is unchanged.</p>
            </div>
          ) : mode === "experiments" && !experimentId ? (
            rootExperiments.length === 0 ? (
              <p className="py-8 text-[13.5px] text-[#FAFAFA]/55">No experiments yet. Create one from Search Hub or a research detail page.</p>
            ) : (
              <ul className="space-y-2">
                {rootExperiments.map((folder) => {
                  const recursive = displayCounts(folder, "recursive");
                  const direct = displayCounts(folder, "direct");
                  const count = category === "dataset" ? recursive.datasets : recursive.models;
                  return (
                    <li key={folder.id}>
                      <button
                        type="button"
                        onClick={() => setExperimentId(folder.id)}
                        className="flex w-full items-center gap-3 rounded-xl border border-[#2E2E2E] bg-[#141414] px-3.5 py-3 text-left hover:border-[#FAFAFA]/25"
                      >
                        <Folder className="h-4 w-4 shrink-0 text-[#FAFAFA]/50" aria-hidden />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[14px] font-medium text-[#FAFAFA]">{folder.name}</span>
                          <span className="block text-[12.5px] text-[#FAFAFA]/45">
                            {count} {category === "dataset" ? (count === 1 ? "dataset" : "datasets") : count === 1 ? "model" : "models"}
                            {" recursive"}
                            {direct.total !== recursive.total ? ` · ${direct.total} direct` : ""}
                            {(folder.child_ids?.length ?? 0) > 0 ? ` · ${folder.child_ids!.length} subfolders` : ""}
                          </span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )
          ) : mode === "experiments" && experimentId ? (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-1 text-[13px] text-[#FAFAFA]/55">
                <button type="button" className="hover:text-[#FAFAFA]" onClick={() => setExperimentId(null)}>
                  Experiments
                </button>
                {(activeExperiment?.path ?? [{ id: experimentId, name: activeExperiment?.name ?? "Folder" }]).map((node) => (
                  <span key={node.id} className="inline-flex items-center gap-1">
                    <span className="text-[#FAFAFA]/25">/</span>
                    <button
                      type="button"
                      className={node.id === experimentId ? "text-[#FAFAFA]" : "hover:text-[#FAFAFA]"}
                      onClick={() => setExperimentId(node.id)}
                    >
                      {node.name}
                    </button>
                  </span>
                ))}
              </div>
              {childExperiments.length ? (
                <ul className="space-y-2">
                  {childExperiments.map((folder) => (
                    <li key={folder.id}>
                      <button
                        type="button"
                        onClick={() => setExperimentId(folder.id)}
                        className="flex w-full items-center gap-3 rounded-xl border border-[#2E2E2E] bg-[#141414] px-3.5 py-3 text-left hover:border-[#FAFAFA]/25"
                      >
                        <Folder className="h-4 w-4 shrink-0 text-[#FAFAFA]/50" aria-hidden />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[14px] font-medium text-[#FAFAFA]">{folder.name}</span>
                          <span className="block text-[12.5px] text-[#FAFAFA]/45">
                            {folderPathLabel(folder)} · direct {displayCounts(folder, "direct").total}
                          </span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
              {list.length === 0 ? (
                <div className="space-y-2 py-6">
                  <p className="text-[13.5px] text-[#FAFAFA]/55">
                    {childExperiments.length
                      ? `No eligible ${category === "dataset" ? "datasets" : "models"} in this folder scope`
                      : `This folder has no eligible ${category === "dataset" ? "datasets" : "models"}`}
                    {query.trim() ? " matching your search" : ""}.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setMode("all");
                      setExperimentId(null);
                    }}
                    className="text-[13px] text-[#A6ECC8] underline-offset-4 hover:underline"
                  >
                    Browse all {category === "dataset" ? "datasets" : "models"}
                  </button>
                </div>
              ) : (
                <ul className="space-y-2">
                  {list.map((item) => (
                    <ArtifactRow
                      key={item.key}
                      item={item}
                      selected={isSelected(item)}
                      eligibility={resolveEligibility(item)}
                      badge={compatibilityBadge ? compatibilityBadge(item) : null}
                      onSelect={() => {
                        if (!resolveEligibility(item).ok) return;
                        onSelect(item);
                        onOpenChange(false);
                      }}
                    />
                  ))}
                </ul>
              )}
            </div>
          ) : list.length === 0 ? (
            <div className="space-y-2 py-8">
              <p className="text-[13.5px] text-[#FAFAFA]/65">
                {baseItems.length === 0
                  ? category === "dataset"
                    ? "No datasets in your library yet. Generate a dataset to begin."
                    : "No trained or uploaded models in your library yet."
                  : intentPool.length === 0
                    ? category === "dataset" && datasetIntent === "training"
                      ? "No training-eligible datasets found. Independent test sets in your library are reserved for Backtester."
                      : emptyLabel
                    : query.trim()
                      ? `No ${category === "dataset" ? "datasets" : "models"} matching “${query.trim()}”.`
                      : mode === "favorites"
                        ? `No favorite ${category === "dataset" ? "datasets" : "models"} in this view.`
                        : labelFilter.length
                          ? "No models match the selected class labels."
                          : emptyLabel}
              </p>
              {query.trim() || mode === "favorites" || labelFilter.length > 0 ? (
                <button
                  type="button"
                  onClick={() => {
                    setQuery("");
                    setMode("all");
                    setLabelFilter([]);
                  }}
                  className="text-[13px] text-[#A6ECC8] underline-offset-4 hover:underline"
                >
                  Clear filters
                </button>
              ) : null}
            </div>
          ) : (
            <ul className="space-y-2">
              {list.map((item) => (
                <ArtifactRow
                  key={item.key}
                  item={item}
                  selected={isSelected(item)}
                  eligibility={resolveEligibility(item)}
                  badge={compatibilityBadge ? compatibilityBadge(item) : null}
                  onSelect={() => {
                    if (!resolveEligibility(item).ok) return;
                    onSelect(item);
                    onOpenChange(false);
                  }}
                />
              ))}
            </ul>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
