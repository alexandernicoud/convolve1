/**
 * Compact expandable collections for overview panels and ancillary inventories.
 * Default is collapsed (no items mounted). Optional single-item preview only.
 * Do not nest large scroll cages; do not mount hidden trees.
 */
import { ChevronDown, ChevronRight } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { focusRing, workspaceSurface } from "./layout";
import { WORKSPACE } from "./tokens";

const PAGE_SIZE = 50;
const PERSIST_PREFIX = "convolve:expand:v2:";

export type ExpandablePreview = "none" | "one" | "few";

export type ExpandableCollectionProps = {
  /** Stable id for expanded-state persistence within the current research context. */
  id: string;
  title: string;
  /** Authoritative total; may exceed rendered items when filtering. */
  count: number;
  items: ReactNode[];
  /**
   * Collapsed preview. Dashboard default is `none` (zero items).
   * Use `one` only when a single highlighted item provides real context.
   */
  preview?: ExpandablePreview;
  /**
   * @deprecated Prefer `preview`. Values above 1 are capped to a single preview item.
   * `0` maps to `none`.
   */
  previewCount?: number;
  /** Force full list (e.g. while a search filter is active). */
  forceExpanded?: boolean;
  /** Default open state when no persisted preference exists. Fresh dashboards stay collapsed. */
  defaultExpanded?: boolean;
  /** Optional session persistence scope (experiment id, hub tab, …). */
  persistenceScope?: string;
  /** Concise status shown in the collapsed header when justified. */
  status?: ReactNode;
  aside?: ReactNode;
  empty?: ReactNode;
  className?: string;
};

type PersistMap = Record<string, boolean>;

function resolvePreview(preview: ExpandablePreview | undefined, previewCount: number | undefined): ExpandablePreview {
  if (preview) return preview;
  if (typeof previewCount === "number") {
    if (previewCount <= 0) return "none";
    if (previewCount === 1) return "one";
    return "few";
  }
  return "none";
}

function readPersisted(scope: string | undefined, id: string): boolean | null {
  if (!scope || typeof window === "undefined") return null;
  try {
    const raw = sessionStorage.getItem(`${PERSIST_PREFIX}${scope}`);
    if (!raw) return null;
    const map = JSON.parse(raw) as PersistMap;
    return typeof map[id] === "boolean" ? map[id] : null;
  } catch {
    return null;
  }
}

function writePersisted(scope: string | undefined, id: string, value: boolean) {
  if (!scope || typeof window === "undefined") return;
  try {
    const raw = sessionStorage.getItem(`${PERSIST_PREFIX}${scope}`);
    const map = (raw ? (JSON.parse(raw) as PersistMap) : {}) as PersistMap;
    map[id] = value;
    sessionStorage.setItem(`${PERSIST_PREFIX}${scope}`, JSON.stringify(map));
  } catch {
    /* private mode / quota — in-memory state still works */
  }
}

export function ExpandableCollection({
  id,
  title,
  count,
  items,
  preview: previewProp,
  previewCount,
  forceExpanded = false,
  defaultExpanded = false,
  persistenceScope,
  status,
  aside,
  empty,
  className,
}: ExpandableCollectionProps) {
  const previewMode = resolvePreview(previewProp, previewCount);
  const persisted = readPersisted(persistenceScope, id);
  const [expanded, setExpanded] = useState(persisted ?? defaultExpanded);
  const [page, setPage] = useState(0);

  useEffect(() => {
    setPage(0);
  }, [id, forceExpanded, expanded, items.length]);

  const open = forceExpanded || expanded;
  const previewLimit = previewMode === "few" ? 5 : previewMode === "one" ? 1 : 0;

  const shown = useMemo(() => {
    if (!open) {
      if (previewLimit === 0) return [];
      return items.slice(0, previewLimit);
    }
    if (items.length <= PAGE_SIZE) return items;
    const start = page * PAGE_SIZE;
    return items.slice(start, start + PAGE_SIZE);
  }, [items, open, previewLimit, page]);

  const pages = open && items.length > PAGE_SIZE ? Math.ceil(items.length / PAGE_SIZE) : 1;
  const canToggle = !forceExpanded;

  const toggle = () => {
    if (!canToggle) return;
    setExpanded((v) => {
      const next = !v;
      writePersisted(persistenceScope, id, next);
      return next;
    });
  };

  const headerLabel = open ? "Collapse" : count === 0 ? "Empty" : "Expand";

  return (
    <section className={`${workspaceSurface} ${className ?? ""}`.trim()}>
      <div className="flex flex-wrap items-center gap-2 border-b border-[#2E2E2E] px-3.5 py-2 sm:px-4">
        <button
          type="button"
          onClick={toggle}
          disabled={!canToggle}
          className={`inline-flex min-h-11 min-w-0 flex-1 items-center gap-2 text-left disabled:cursor-default ${focusRing}`}
          aria-expanded={open}
          aria-label={`${headerLabel} ${title}`}
        >
          {open ? (
            <ChevronDown className="h-4 w-4 shrink-0" style={{ color: WORKSPACE.accent }} aria-hidden />
          ) : (
            <ChevronRight className="h-4 w-4 shrink-0 text-[#FAFAFA]/55" aria-hidden />
          )}
          <span className="truncate text-[14px] font-medium text-[#FAFAFA]">{title}</span>
          <span className="font-digits shrink-0 tabular-nums text-[13px] text-[#FAFAFA]/70">{count}</span>
          {status ? <span className="min-w-0 truncate text-[12px] text-[#FAFAFA]/55">{status}</span> : null}
        </button>
        {aside}
        {canToggle && items.length > 0 ? (
          <button
            type="button"
            className={`inline-flex min-h-11 shrink-0 items-center rounded-lg border border-[#2E2E2E] px-3 text-[12.5px] text-[#FAFAFA]/85 hover:border-[#A6ECC8]/35 hover:text-[#FAFAFA] ${focusRing}`}
            onClick={toggle}
          >
            {open ? "Collapse" : "Expand"}
          </button>
        ) : null}
        {forceExpanded && items.length > previewLimit ? (
          <span className="text-[12px] text-[#FAFAFA]/55">Showing matches</span>
        ) : null}
      </div>
      {!open && previewMode === "none" ? null : items.length === 0 ? (
        <div className="px-3.5 py-4 text-[13px] text-[#FAFAFA]/55 sm:px-4">{empty ?? "None in this collection."}</div>
      ) : shown.length === 0 ? null : (
        <ul className="divide-y divide-[#2E2E2E]">{shown.map((node, i) => <li key={i}>{node}</li>)}</ul>
      )}
      {pages > 1 ? (
        <div className="flex flex-wrap items-center gap-2 border-t border-[#2E2E2E] px-3.5 py-2 sm:px-4">
          <span className="text-[12.5px] text-[#FAFAFA]/55">
            Page {page + 1} of {pages}
          </span>
          <button
            type="button"
            className={`inline-flex min-h-11 items-center rounded-lg border border-[#2E2E2E] px-3 text-[12.5px] text-[#FAFAFA] disabled:opacity-40 ${focusRing}`}
            disabled={page <= 0}
            onClick={() => setPage((p) => Math.max(0, p - 1))}
          >
            Previous
          </button>
          <button
            type="button"
            className={`inline-flex min-h-11 items-center rounded-lg border border-[#2E2E2E] px-3 text-[12.5px] text-[#FAFAFA] disabled:opacity-40 ${focusRing}`}
            disabled={page >= pages - 1}
            onClick={() => setPage((p) => Math.min(pages - 1, p + 1))}
          >
            Next
          </button>
        </div>
      ) : null}
    </section>
  );
}
