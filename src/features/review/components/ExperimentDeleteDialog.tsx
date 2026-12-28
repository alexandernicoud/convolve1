/**
 * T0-C3A — folder delete confirmation (E1 children_mode).
 * Deletes memberships/folder rows only — never scientific artifacts.
 */
import { useState } from "react";
import type { ExperimentFolder } from "@/lib/api";
import { reviewApi } from "@/lib/api";
import {
  displayCounts,
  folderHasChildFolders,
  folderHasDirectMembers,
} from "@/features/research/laboratory";
import { btn, btnSm, cx, surface } from "./primitives";

type ChildrenMode = "reparent" | "cascade";

export function ExperimentDeleteDialog({
  folder,
  allFolders,
  onCancel,
  onDeleted,
}: {
  folder: ExperimentFolder;
  allFolders: ExperimentFolder[];
  onCancel: () => void;
  onDeleted: (parentId: string | null) => void;
}) {
  const hasChildren = folderHasChildFolders(folder, allFolders);
  const hasMembers = folderHasDirectMembers(folder);
  const childCount = allFolders.filter((e) => e.parent_id === folder.id && !e.archived).length;
  const counts = displayCounts(folder, "direct");
  const [mode, setMode] = useState<ChildrenMode>("reparent");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ack, setAck] = useState(false);

  const submit = async () => {
    if (!ack) return;
    setBusy(true);
    setError(null);
    try {
      await reviewApi.deleteExperiment(folder.id, hasChildren ? { children_mode: mode } : undefined);
      onDeleted(folder.parent_id ?? null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Delete failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-4 sm:items-center"
      role="dialog"
      aria-modal="true"
      aria-labelledby="exp-delete-title"
    >
      <div className={cx(surface, "w-full max-w-lg border border-[#2E2E2E] p-4 sm:p-5")}>
        <h2 id="exp-delete-title" className="text-[16px] font-semibold text-[#FAFAFA]">
          Delete “{folder.name}”?
        </h2>
        <div className="mt-3 space-y-2 text-[13px] leading-snug text-[#FAFAFA]/70">
          <p>
            This removes the <span className="text-[#FAFAFA]">folder and its membership links</span> only.
            Datasets, models, runs, backtests, and analysis results stay on disk and in inventory.
          </p>
          <p>
            Folder notes, description, and saved comparisons for this folder are removed with the folder.
            Artifacts that also belong to other experiments keep those memberships.
          </p>
          {hasMembers ? (
            <p className="text-[#FCD34D]">
              Direct memberships to remove: {counts.datasets} datasets · {counts.models} models · {counts.runs}{" "}
              runs. Active computations are not cancelled; resulting artifacts may need a new research destination.
            </p>
          ) : (
            <p>This folder has no direct research memberships.</p>
          )}
          {hasChildren ? (
            <div className="space-y-2 rounded-lg border border-[#2E2E2E] bg-[#141414]/60 p-3">
              <p className="text-[#FAFAFA]">
                This folder has {childCount} subfolder{childCount === 1 ? "" : "s"}. Choose how to handle them:
              </p>
              <label className="flex cursor-pointer items-start gap-2">
                <input
                  type="radio"
                  name="children_mode"
                  checked={mode === "reparent"}
                  onChange={() => setMode("reparent")}
                  className="mt-1"
                />
                <span>
                  <span className="text-[#FAFAFA]">Keep subfolders</span>
                  <span className="block text-[12px] text-[#FAFAFA]/55">
                    Reparent children to {folder.parent_id ? "this folder’s parent" : "the experiment root"}.
                  </span>
                </span>
              </label>
              <label className="flex cursor-pointer items-start gap-2">
                <input
                  type="radio"
                  name="children_mode"
                  checked={mode === "cascade"}
                  onChange={() => setMode("cascade")}
                  className="mt-1"
                />
                <span>
                  <span className="text-[#FAFAFA]">Delete subfolder structure</span>
                  <span className="block text-[12px] text-[#FAFAFA]/55">
                    Removes descendant folders and their memberships — still never deletes scientific files.
                  </span>
                </span>
              </label>
            </div>
          ) : null}
          <label className="flex cursor-pointer items-start gap-2 pt-1">
            <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} className="mt-1" />
            <span>I understand this deletes organisation only, not research artifacts.</span>
          </label>
        </div>
        {error ? <p className="mt-3 text-[13px] text-[#FCA5A5]">{error}</p> : null}
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          <button type="button" className={btnSm} disabled={busy} onClick={onCancel}>
            Cancel
          </button>
          <button
            type="button"
            disabled={!ack || busy}
            className={cx(
              btn,
              "border border-[#FCA5A5]/50 bg-transparent text-[#FCA5A5] hover:bg-[#FCA5A5]/10 disabled:opacity-40",
            )}
            onClick={() => void submit()}
          >
            {busy ? "Deleting…" : "Delete folder"}
          </button>
        </div>
      </div>
    </div>
  );
}
