import { cx } from "@/features/review/components/primitives";
import { workspaceSurface } from "./layout";

/** Completed-run epoch marks. Selected is mint, completed is white, the rest are unfilled. */
export function EpochTrack({
  selected,
  completed,
  configured,
}: {
  selected: number | null;
  completed: number | null;
  configured: number | null;
}) {
  const total = configured ?? completed ?? 0;
  if (total <= 0) return null;
  if (total > 48) {
    const done = Math.min(total, completed ?? 0);
    const marker = selected != null ? ((selected - 0.5) / total) * 100 : null;
    return (
      <div className="relative h-2.5 rounded-full bg-[#2A2A2A]" role="img" aria-label={`${done} of ${total} configured epochs completed`}>
        <div className="h-full rounded-full bg-[#FAFAFA]/70" style={{ width: `${(done / total) * 100}%` }} />
        {marker != null ? <span className="absolute top-1/2 h-4 w-1 -translate-y-1/2 rounded-sm bg-[#A6ECC8]" style={{ left: `${marker}%` }} /> : null}
      </div>
    );
  }
  return (
    <div className="flex gap-0.5" role="img" aria-label={`Selected epoch ${selected ?? "unknown"} of ${completed ?? 0} completed, ${total} configured`}>
      {Array.from({ length: total }, (_, i) => {
        const epoch = i + 1;
        const state = selected === epoch ? "selected" : completed != null && epoch <= completed ? "done" : "open";
        return (
          <span
            key={epoch}
            title={state === "open" ? `Epoch ${epoch}, not run` : `Epoch ${epoch}${state === "selected" ? ", selected" : ""}`}
            className={cx("h-3.5 min-w-0 flex-1 rounded-[2px]", state === "selected" ? "bg-[#A6ECC8]" : state === "done" ? "bg-[#FAFAFA]/75" : "bg-[#2A2A2A]")}
          />
        );
      })}
    </div>
  );
}

/** Live epoch marks. The best recorded epoch is mint. This does not mean the epoch is saved. */
export function EpochBlocks({ total, done, best }: { total: number; done: number; best?: number | null }) {
  if (total > 48) {
    return (
      <div className="mt-2 h-2 overflow-hidden rounded-full bg-white/[0.08]" role="img" aria-label={`${done} of up to ${total} epochs`}>
        <div className="h-full rounded-full bg-[#FAFAFA]" style={{ width: `${Math.min(100, (done / total) * 100)}%` }} />
      </div>
    );
  }
  return (
    <div className="mt-2 flex gap-[3px]" role="img" aria-label={`${done} of up to ${total} epochs`}>
      {Array.from({ length: total }, (_, i) => i + 1).map((epoch) => (
        <span
          key={epoch}
          title={epoch === best ? `Epoch ${epoch} · best so far` : `Epoch ${epoch}`}
          className="h-2.5 flex-1 rounded-[2px]"
          style={{ background: epoch === best ? "#A6ECC8" : epoch <= done ? "rgba(250,250,250,0.82)" : "rgba(250,250,250,0.08)" }}
        />
      ))}
    </div>
  );
}

/** Finding-scale epoch strip: selected, earlier completed, and later completed epochs. */
export function EpochStrip({
  selected,
  completed,
  label,
}: {
  selected: number;
  completed: number;
  label: string;
}) {
  const later = Math.max(0, completed - selected);
  const n = Math.min(completed, 36);
  return (
    <div>
      <div className="flex gap-px" role="img" aria-label={label}>
        {Array.from({ length: n }, (_, i) => {
          const epoch = completed > n ? Math.round(((i + 0.5) / n) * completed) : i + 1;
          const state = epoch === selected ? "selected" : epoch > selected ? "later" : "earlier";
          return <span key={i} className={cx("h-2 min-w-0 flex-1 rounded-[1px]", state === "selected" ? "bg-[#A6ECC8]" : state === "later" ? "bg-[#FAFAFA]/55" : "bg-[#FAFAFA]/20")} />;
        })}
      </div>
      <p className="mt-1 flex justify-between text-[11px] text-[#FAFAFA]/45">
        <span>Selected {selected}</span>
        <span>{later} later</span>
      </p>
    </div>
  );
}

export type StageState = "done" | "active" | "pending" | "stopped";

/** Named stages for a job. The tool decides the names and which stage is current. */
export function StageList({ steps }: { steps: { id: string; label: string; state: StageState }[] }) {
  return (
    <ol className={cx(workspaceSurface, "flex h-full flex-wrap content-center gap-x-4 gap-y-1.5 px-3 py-2")}>
      {steps.map((step) => (
        <li key={step.id} className="flex min-w-[8.75rem] flex-1 items-center gap-2">
          <span
            className={cx(
              "h-1.5 w-1.5 shrink-0 rounded-full",
              step.state === "stopped" ? "bg-[#FCA5A5]" : step.state === "done" || step.state === "active" ? "bg-[#A6ECC8]" : "bg-white/20",
            )}
          />
          <span className="min-w-0">
            <span className={cx("block text-[12.5px] leading-snug", step.state === "pending" ? "text-[#FAFAFA]/40" : "text-[#FAFAFA]")}>
              {step.label}
            </span>
            <span className="block text-[11px] text-[#FAFAFA]/35">
              {step.state === "stopped" ? "Stopped" : step.state === "active" ? "Active" : step.state === "done" ? "Done" : "Pending"}
            </span>
          </span>
        </li>
      ))}
    </ol>
  );
}
