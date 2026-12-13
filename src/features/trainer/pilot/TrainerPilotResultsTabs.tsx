import { focusRing } from "./PilotLayout";

export type ResultsTab = "overview" | "evaluation" | "research" | "configuration";

const LABEL: Record<ResultsTab, string> = {
  overview: "Overview",
  evaluation: "Evaluation",
  research: "Research",
  configuration: "Configuration",
};

export function TrainerPilotResultsTabs({
  tab,
  tabs,
  onChange,
}: {
  tab: ResultsTab;
  tabs: ResultsTab[];
  onChange: (tab: ResultsTab) => void;
}) {
  return (
    <div className="-mx-1 border-b border-[#2E2E2E] px-1">
      <div role="tablist" aria-label="Training results" className="flex gap-1 overflow-x-auto">
        {tabs.map((id) => {
          const selected = id === tab;
          return (
            <button
              key={id}
              type="button"
              role="tab"
              id={`results-tab-${id}`}
              aria-selected={selected}
              aria-controls={`results-panel-${id}`}
              onClick={() => onChange(id)}
              className={
                selected
                  ? `shrink-0 border-b-2 border-white px-3 py-1.5 text-[13px] font-medium text-[#FAFAFA] ${focusRing}`
                  : `shrink-0 border-b-2 border-transparent px-3 py-1.5 text-[13px] text-[#FAFAFA]/50 transition hover:text-[#FAFAFA]/80 ${focusRing}`
              }
            >
              {LABEL[id]}
            </button>
          );
        })}
      </div>
    </div>
  );
}
