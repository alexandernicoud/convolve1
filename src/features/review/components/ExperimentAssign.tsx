/**
 * Compact add-to-experiment control for Search Hub and result pages.
 * Membership is a soft association; it never copies or deletes artifacts.
 */
import { FolderPlus, Search } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { useAuth } from "@/context/AuthContext";
import { refreshOverview } from "@/features/workflow/overviewCache";
import { reviewApi, type ExperimentFolder } from "@/lib/api";
import { btn, btnSm, cx } from "./primitives";

type Kind = "model" | "dataset" | "run";

type Props = {
  kind: Kind;
  assetId: string;
  /** Overview ids already linked to this asset, used until membership is confirmed. */
  experimentIds?: string[] | null;
  onChanged?: () => void;
  className?: string;
  /** Header placement: compact control with membership shown beside it. */
  placement?: "inline" | "header";
};

function folderLabel(folder: ExperimentFolder): string {
  const path = folder.path?.map((node) => node.name).filter(Boolean);
  return path && path.length > 1 ? path.join(" / ") : folder.name;
}

/** Membership lookups use the durable organisation id, not the archive alias. */
function membershipAssetId(kind: Kind, assetId: string): string {
  if (kind === "dataset" && assetId.startsWith("generated:")) {
    return assetId.slice("generated:".length).trim() || assetId;
  }
  return assetId;
}

export function ExperimentAssign({
  kind,
  assetId,
  experimentIds,
  onChanged,
  className,
  placement = "inline",
}: Props) {
  const { user } = useAuth();
  const dialogId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const [menuPos, setMenuPos] = useState<{ top?: number; bottom?: number; left: number; width: number; maxHeight: number } | null>(null);
  const [open, setOpen] = useState(false);
  const [folders, setFolders] = useState<ExperimentFolder[] | null>(null);
  const [linkedIds, setLinkedIds] = useState<string[]>(experimentIds ?? []);
  const [query, setQuery] = useState("");
  const [createName, setCreateName] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [membershipReady, setMembershipReady] = useState(false);

  const linked = useMemo(() => new Set(linkedIds), [linkedIds]);
  const assigned = linkedIds.length > 0;
  const memberId = membershipAssetId(kind, assetId);
  const header = placement === "header";
  const triggerClass = header ? btnSm : btn;

  const notify = useCallback(() => {
    if (user?.id) void refreshOverview(user.id);
    onChanged?.();
  }, [onChanged, user?.id]);

  const loadMembership = useCallback(async () => {
    if (!assetId) return;
    const [listed, suggested] = await Promise.all([
      reviewApi.listExperiments(),
      reviewApi.suggestExperiments([{ kind, asset_id: memberId }]),
    ]);
    const active = (listed.experiments ?? []).filter((folder) => !folder.archived);
    setFolders(active);
    setLinkedIds((suggested.experiments ?? []).map((folder) => folder.id));
    setMembershipReady(true);
  }, [kind, memberId]);

  useEffect(() => {
    setLinkedIds(experimentIds ?? []);
    setMembershipReady(false);
  }, [assetId, experimentIds, kind]);

  useEffect(() => {
    if (!assetId) return;
    let cancelled = false;
    void loadMembership().catch((err: unknown) => {
      if (!cancelled) setError(err instanceof Error ? err.message : "Could not load experiments");
    });
    return () => {
      cancelled = true;
    };
  }, [assetId, loadMembership]);

  useEffect(() => {
    if (!open) {
      setMenuPos(null);
      return;
    }
    const place = () => {
      const anchor = rootRef.current;
      if (!anchor) return;
      const rect = anchor.getBoundingClientRect();
      const drawer = anchor.closest('aside[aria-label^="Inspector"]') as HTMLElement | null;
      const bounds = drawer?.getBoundingClientRect();
      const view = {
        top: Math.max(8, (bounds?.top ?? 0) + 8),
        left: Math.max(8, (bounds?.left ?? 0) + 8),
        right: Math.min(window.innerWidth - 8, (bounds?.right ?? window.innerWidth) - 8),
        bottom: Math.min(window.innerHeight - 8, (bounds?.bottom ?? window.innerHeight) - 8),
      };
      const availableWidth = Math.max(0, view.right - view.left);
      const width = Math.min(320, availableWidth || 320);
      const gap = 8;
      const spaceBelow = Math.max(0, view.bottom - rect.bottom - gap);
      const spaceAbove = Math.max(0, rect.top - view.top - gap);
      const openDown = spaceBelow >= 240 || spaceBelow >= spaceAbove;
      const maxHeight = Math.max(1, openDown ? spaceBelow : spaceAbove);
      const left = Math.min(Math.max(rect.right - width, view.left), Math.max(view.left, view.right - width));
      setMenuPos(
        openDown
          ? { top: rect.bottom + gap, left, width, maxHeight }
          : { bottom: window.innerHeight - rect.top + gap, left, width, maxHeight },
      );
    };
    place();
    const onPointer = (event: MouseEvent) => {
      const target = event.target as Node;
      if (rootRef.current?.contains(target) || dialogRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (!assetId) return null;

  const linkedFolders = (folders ?? []).filter((folder) => linked.has(folder.id));
  const membershipText =
    !membershipReady && !linkedIds.length
      ? null
      : linkedFolders.length === 1
        ? folderLabel(linkedFolders[0])
        : linkedFolders.length > 1
          ? `${linkedFolders.length} experiments`
          : linkedIds.length === 1
            ? "In experiment"
            : linkedIds.length > 1
              ? `${linkedIds.length} experiments`
              : null;

  const needle = query.trim().toLowerCase();
  const visible = (folders ?? []).filter((folder) => !needle || folderLabel(folder).toLowerCase().includes(needle));

  const assign = async (experimentId: string) => {
    if (linked.has(experimentId) || busyId) return;
    setBusyId(experimentId);
    setError(null);
    setOk(null);
    try {
      await reviewApi.addExperimentMember(experimentId, { kind, asset_id: memberId });
      setLinkedIds((prev) => (prev.includes(experimentId) ? prev : [...prev, experimentId]));
      setOk("Added to experiment.");
      notify();
      await loadMembership().catch(() => undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add to experiment");
    } finally {
      setBusyId(null);
    }
  };

  const remove = async (experimentId: string) => {
    if (busyId) return;
    setBusyId(experimentId);
    setError(null);
    setOk(null);
    try {
      await reviewApi.removeExperimentMember(experimentId, kind, memberId);
      setLinkedIds((prev) => prev.filter((id) => id !== experimentId));
      setOk("Removed from experiment. The research artifact was not deleted.");
      notify();
      await loadMembership().catch(() => undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not remove from experiment");
    } finally {
      setBusyId(null);
    }
  };

  const createAndAssign = async (event: FormEvent) => {
    event.preventDefault();
    if (busyId) return;
    setBusyId("create");
    setError(null);
    setOk(null);
    try {
      const row = await reviewApi.createExperiment({
        name: createName.trim() || "Untitled experiment",
        initial_members: [{ kind, asset_id: memberId }],
      });
      setCreateName("");
      setLinkedIds((prev) => (prev.includes(row.id) ? prev : [...prev, row.id]));
      setOk("Created experiment and added this research.");
      notify();
      await loadMembership().catch(() => undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create experiment");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div ref={rootRef} className={cx("relative inline-flex max-w-full flex-col items-stretch", className)}>
      <div className="inline-flex max-w-full flex-wrap items-center gap-1.5">
        {header && membershipText ? (
          <span className="max-w-[12rem] truncate text-[12px] text-[#FAFAFA]/55" title={membershipText}>
            {membershipText}
          </span>
        ) : null}
        <button
          type="button"
          className={triggerClass}
          aria-expanded={open}
          aria-haspopup="dialog"
          aria-controls={dialogId}
          title={assigned ? "Manage experiments" : "Add to experiment"}
          onClick={() => {
            setOpen((value) => !value);
            setError(null);
            setOk(null);
            setQuery("");
          }}
        >
          <FolderPlus className="h-3.5 w-3.5" aria-hidden />
          {assigned ? "Manage experiments" : "Add to experiment"}
        </button>
      </div>
      {ok && !open ? (
        <p className="mt-1 text-[12px] text-[#A6ECC8]" role="status">
          {ok}
        </p>
      ) : null}
      {error && !open ? (
        <p className="mt-1 text-[12px] text-[#FCA5A5]" role="alert">
          {error}
        </p>
      ) : null}
      {open && menuPos
        ? createPortal(
            <div
              ref={dialogRef}
              id={dialogId}
              role="dialog"
              aria-label={assigned ? "Manage experiments" : "Add to experiment"}
              className="fixed z-[80] flex flex-col overflow-hidden rounded-xl border border-[#2E2E2E] bg-[#0D0D0D] p-3 shadow-xl"
              style={{
                top: menuPos.top,
                bottom: menuPos.bottom,
                left: menuPos.left,
                width: menuPos.width,
                maxHeight: menuPos.maxHeight,
              }}
            >
              <label className="relative block shrink-0">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-white/35" aria-hidden />
                <input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="Search experiments"
                  className="h-9 w-full rounded-lg border border-[#2E2E2E] bg-black pl-8 pr-2 text-[13px] text-[#FAFAFA] placeholder:text-white/35"
                />
              </label>

              <div className="mt-2 min-h-0 flex-1 overflow-y-auto">
                {folders == null ? (
                  <p className="px-1 py-2 text-[13px] text-white/55">Loading experiments…</p>
                ) : visible.length === 0 ? (
                  <p className="px-1 py-2 text-[13px] text-white/55">
                    {folders.length === 0 ? "No experiments yet. Create one below." : "No matching experiments."}
                  </p>
                ) : (
                  <ul className="space-y-1">
                    {visible.map((folder) => {
                      const isLinked = linked.has(folder.id);
                      return (
                        <li
                          key={folder.id}
                          className="flex items-center justify-between gap-2 rounded-lg px-1.5 py-1.5 hover:bg-white/[0.04]"
                        >
                          <span className="min-w-0 truncate text-[13px] text-[#FAFAFA]" title={folderLabel(folder)}>
                            {folderLabel(folder)}
                            {isLinked ? <span className="ml-1.5 text-[11px] text-white/45">Already linked</span> : null}
                          </span>
                          {isLinked ? (
                            <button
                              type="button"
                              disabled={busyId != null}
                              className="shrink-0 text-[12px] text-[#FCA5A5] underline-offset-2 hover:underline disabled:opacity-40"
                              onClick={() => void remove(folder.id)}
                            >
                              {busyId === folder.id ? "Removing…" : "Remove"}
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={busyId != null}
                              className="shrink-0 text-[12px] text-[#FAFAFA]/80 underline-offset-2 hover:underline disabled:opacity-40"
                              onClick={() => void assign(folder.id)}
                            >
                              {busyId === folder.id ? "Adding…" : "Add"}
                            </button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>

              <form onSubmit={(event) => void createAndAssign(event)} className="mt-3 shrink-0 border-t border-[#2E2E2E] pt-3">
                <label className="block text-[11px] text-white/45">
                  Create new experiment
                  <input
                    value={createName}
                    onChange={(event) => setCreateName(event.target.value)}
                    placeholder="Experiment name"
                    className="mt-1 h-9 w-full rounded-lg border border-[#2E2E2E] bg-black px-2 text-[13px] text-[#FAFAFA]"
                  />
                </label>
                <button type="submit" disabled={busyId != null} className={`${btnSm} mt-2`}>
                  {busyId === "create" ? "Saving…" : "Create and add"}
                </button>
              </form>
              {ok ? (
                <p className="mt-2 text-[12px] text-[#A6ECC8]" role="status">
                  {ok}
                </p>
              ) : null}
              {error ? (
                <p className="mt-2 text-[12px] text-[#FCA5A5]" role="alert">
                  {error}
                </p>
              ) : null}
              <button
                type="button"
                className="mt-2 text-[12px] text-white/45 underline-offset-2 hover:underline"
                onClick={() => setOpen(false)}
              >
                Close
              </button>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}

