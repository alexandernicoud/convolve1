/**
 * Hierarchical experiment folder helpers (E1).
 * Pure functions over overview/list payloads — no network.
 */
import type { ExperimentFolder } from "@/lib/api";

export type FolderTreeNode = {
  folder: ExperimentFolder;
  children: FolderTreeNode[];
};

export function folderPathLabel(folder: ExperimentFolder | null | undefined): string {
  if (!folder) return "";
  const path = folder.path?.length ? folder.path : [{ id: folder.id, name: folder.name }];
  return path.map((p) => p.name).join(" / ");
}

export function collectScopeFolderIds(
  folders: ExperimentFolder[],
  rootId: string,
  recursive = true,
): string[] {
  const hit = folders.find((f) => f.id === rootId);
  if (!hit) return [];
  if (!recursive) return [rootId];
  if (hit.scope_folder_ids?.length) return [...hit.scope_folder_ids];
  const byParent = new Map<string | null, ExperimentFolder[]>();
  for (const f of folders) {
    const pid = f.parent_id ?? null;
    const list = byParent.get(pid) ?? [];
    list.push(f);
    byParent.set(pid, list);
  }
  const out = [rootId];
  const stack = [rootId];
  let guard = 0;
  while (stack.length && guard < 10_000) {
    guard += 1;
    const cur = stack.pop()!;
    for (const child of byParent.get(cur) ?? []) {
      out.push(child.id);
      stack.push(child.id);
    }
  }
  return out;
}

export function buildFolderForest(folders: ExperimentFolder[], includeArchived = false): FolderTreeNode[] {
  const active = includeArchived ? folders : folders.filter((f) => !f.archived);
  const byId = new Map(active.map((f) => [f.id, f]));
  const children = new Map<string | null, ExperimentFolder[]>();
  for (const f of active) {
    const pid = f.parent_id && byId.has(f.parent_id) ? f.parent_id : null;
    const list = children.get(pid) ?? [];
    list.push(f);
    children.set(pid, list);
  }
  const sortFn = (a: ExperimentFolder, b: ExperimentFolder) =>
    (b.last_activity_at ?? b.updated_at ?? 0) - (a.last_activity_at ?? a.updated_at ?? 0);

  const walk = (pid: string | null): FolderTreeNode[] =>
    (children.get(pid) ?? [])
      .slice()
      .sort(sortFn)
      .map((folder) => ({ folder, children: walk(folder.id) }));

  return walk(null);
}

export function displayCounts(
  folder: ExperimentFolder,
  mode: "direct" | "recursive" = "direct",
): { models: number; datasets: number; runs: number; total: number; children: number } {
  const src =
    mode === "recursive" ? folder.counts_recursive ?? folder.counts : folder.counts_direct ?? folder.counts;
  return {
    models: src.models ?? 0,
    datasets: src.datasets ?? 0,
    runs: src.runs ?? 0,
    total: src.total ?? 0,
    children: src.children ?? folder.child_ids?.length ?? 0,
  };
}
