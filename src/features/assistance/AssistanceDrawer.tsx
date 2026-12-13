import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Link, useLocation } from "react-router-dom";
import { X } from "lucide-react";
import { useExplainStore } from "@/features/help/ExplainMode";
import { cx } from "@/features/review/components/primitives";
import { useAssistance } from "./store";
import type { AssistanceFinding, AssistanceRecommendation, AssistanceTopic } from "./types";

const ring = "focus:outline-none focus-visible:ring-1 focus-visible:ring-[#FAFAFA]/40";

const SEVERITY: Record<AssistanceFinding["severity"], string> = {
  problem: "text-[#FCA5A5]",
  warning: "text-amber-100/90",
  info: "text-[#FAFAFA]/55",
  ok: "text-[#FAFAFA]/80",
};

function TopicList({ topics }: { topics: AssistanceTopic[] }) {
  const [openId, setOpenId] = useState<string | null>(topics[0]?.id ?? null);
  const [more, setMore] = useState(false);
  if (!topics.length) {
    return <p className="text-[13px] leading-snug text-[#FAFAFA]/60">No explanation is recorded for this view.</p>;
  }
  return (
    <ul className="space-y-1">
      {topics.map((topic) => {
        const open = openId === topic.id;
        const extra = !!(topic.more || topic.use || topic.misconception);
        return (
          <li key={topic.id} className="rounded-xl border border-[#2E2E2E] bg-[#0D0D0D]">
            <button
              type="button"
              className={cx(ring, "flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left")}
              aria-expanded={open}
              onClick={() => {
                setOpenId(open ? null : topic.id);
                setMore(false);
              }}
            >
              <span className="text-[13px] font-medium text-[#FAFAFA]">{topic.title}</span>
              <span className="text-[12px] text-[#FAFAFA]/40">{open ? "Hide" : "Read"}</span>
            </button>
            {open ? (
              <div className="space-y-2 border-t border-[#2E2E2E] px-3 py-2.5 text-[13px] leading-snug text-[#FAFAFA]/75">
                <p>{topic.body}</p>
                {topic.links?.length ? (
                  <div className="flex flex-wrap gap-3">
                    {topic.links.map((link) => (
                      <Link key={link.to} to={link.to} className={cx(ring, "text-[12.5px] text-[#FAFAFA] underline-offset-2 hover:underline")}>
                        {link.label}
                      </Link>
                    ))}
                  </div>
                ) : null}
                {extra ? (
                  more ? (
                    <div className="space-y-2 text-[#FAFAFA]/60">
                      {topic.more ? <p>{topic.more}</p> : null}
                      {topic.use ? <p><span className="text-[#FAFAFA]/80">What to do with it. </span>{topic.use}</p> : null}
                      {topic.misconception ? <p><span className="text-[#FAFAFA]/80">Common misreading. </span>{topic.misconception}</p> : null}
                    </div>
                  ) : (
                    <button type="button" className={cx(ring, "text-[12.5px] text-[#FAFAFA]/55 hover:text-[#FAFAFA]")} onClick={() => setMore(true)}>
                      More detail
                    </button>
                  )
                ) : null}
              </div>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

function FindingCard({
  finding,
  open,
  onToggle,
  evidence,
}: {
  finding: AssistanceFinding;
  open: boolean;
  onToggle: () => void;
  evidence?: ReactNode;
}) {
  const expandable = !!(finding.why || finding.measured?.length || evidence);
  return (
    <article className="rounded-xl border border-[#2E2E2E] bg-[#0D0D0D] px-3 py-2.5">
      <div className="flex items-start justify-between gap-3">
        <h3 className="text-[13px] font-medium leading-snug text-[#FAFAFA]">{finding.title}</h3>
        <span className={cx("shrink-0 text-[11px] capitalize", SEVERITY[finding.severity])}>{finding.severity === "ok" ? "Passed" : finding.severity}</span>
      </div>
      {finding.evidence ? <p className="mt-1 text-[12px] text-[#FAFAFA]/45">{finding.evidence}</p> : null}
      <p className="mt-1.5 text-[13px] leading-snug text-[#FAFAFA]/70">{finding.detail}</p>
      {open ? (
        <div className="mt-2 space-y-2">
          {evidence}
          {finding.why ? <p className="text-[12.5px] leading-snug text-[#FAFAFA]/60">{finding.why}</p> : null}
          {finding.measured?.length ? (
            <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 text-[12.5px]">
              {finding.measured.map((row) => (
                <div key={row.label} className="contents">
                  <dt className="text-[#FAFAFA]/45">{row.label}</dt>
                  <dd className="text-right font-digits tabular-nums text-[#FAFAFA]">{row.value}</dd>
                </div>
              ))}
            </dl>
          ) : null}
        </div>
      ) : null}
      <div className="mt-2 flex flex-wrap items-center gap-3">
        {finding.action?.to ? (
          <Link to={finding.action.to} className={cx(ring, "text-[12.5px] text-[#FAFAFA] underline-offset-2 hover:underline")} onClick={finding.action.onSelect}>
            {finding.action.label}
          </Link>
        ) : finding.action?.onSelect ? (
          <button type="button" className={cx(ring, "text-[12.5px] text-[#FAFAFA] underline-offset-2 hover:underline")} onClick={finding.action.onSelect}>
            {finding.action.label}
          </button>
        ) : null}
        {expandable ? (
          <button type="button" className={cx(ring, "text-[12.5px] text-[#FAFAFA]/50 hover:text-[#FAFAFA]")} aria-expanded={open} onClick={onToggle}>
            {open ? "Hide evidence" : "Evidence"}
          </button>
        ) : null}
      </div>
    </article>
  );
}

function RecommendationView({ item }: { item: AssistanceRecommendation }) {
  return (
    <article className="space-y-3">
      <div>
        <p className="text-[11px] uppercase tracking-[0.08em] text-[#FAFAFA]/40">Hypothesis</p>
        <p className="mt-1 text-[13px] leading-snug text-[#FAFAFA]/80">{item.hypothesis}</p>
      </div>
      <div>
        <p className="text-[11px] uppercase tracking-[0.08em] text-[#FAFAFA]/40">From</p>
        <p className="mt-1 text-[13px] font-medium text-[#FAFAFA]">{item.findingTitle}</p>
        {item.findingDetail ? <p className="mt-1 text-[12.5px] leading-snug text-[#FAFAFA]/60">{item.findingDetail}</p> : null}
      </div>
      {item.changes.length ? (
        <table className="w-full text-[12.5px]">
          <thead>
            <tr className="text-left text-[11px] text-[#FAFAFA]/40">
              <th className="py-1 font-normal">Parameter</th>
              <th className="py-1 font-normal">Current</th>
              <th className="py-1 font-normal">Proposed</th>
            </tr>
          </thead>
          <tbody>
            {item.changes.map((row) => (
              <tr key={row.parameter} className="border-t border-[#2E2E2E]">
                <td className="py-1.5 pr-2 text-[#FAFAFA]/70">{row.parameter}</td>
                <td className="py-1.5 pr-2 font-digits tabular-nums text-[#FAFAFA]/55">{row.current}</td>
                <td className="py-1.5 font-digits tabular-nums text-[#FAFAFA]">{row.proposed}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : item.directionOnly ? (
        <p className="text-[13px] leading-snug text-[#FAFAFA]/70">This is a research direction. Improve does not have an exact configuration for it yet.</p>
      ) : null}
      {item.unchanged.length ? (
        <div>
          <p className="text-[11px] uppercase tracking-[0.08em] text-[#FAFAFA]/40">Held constant</p>
          <dl className="mt-1 space-y-1">
            {item.unchanged.map((row) => (
              <div key={row.label} className="flex justify-between gap-3 text-[12.5px]">
                <dt className="text-[#FAFAFA]/45">{row.label}</dt>
                <dd className="truncate text-right text-[#FAFAFA]/75" title={row.value}>{row.value}</dd>
              </div>
            ))}
          </dl>
        </div>
      ) : null}
      {item.note ? <p className="text-[12.5px] leading-snug text-[#FAFAFA]/60">{item.note}</p> : null}
      <p className="text-[12.5px] leading-snug text-[#FAFAFA]/55">{item.limitation}</p>
      {item.prepare?.to ? (
        <Link
          to={item.prepare.to}
          onClick={item.prepare.onSelect}
          className={cx(ring, "inline-flex rounded-full bg-[#FAFAFA] px-3 py-1.5 text-[13px] font-medium text-black hover:bg-white")}
        >
          {item.prepare.label}
        </Link>
      ) : null}
    </article>
  );
}

export function AssistanceDrawer({ evidenceFor }: { evidenceFor?: (healthId: string) => ReactNode }) {
  const open = useAssistance((s) => s.open);
  const context = useAssistance((s) => s.context);
  const storedEvidence = useAssistance((s) => s.evidenceFor);
  const resolveEvidence = evidenceFor ?? storedEvidence ?? undefined;
  const focusId = useAssistance((s) => s.focusId);
  const setOpen = useAssistance((s) => s.setOpen);
  const explainOn = useExplainStore((s) => s.on);
  const toggleExplain = useExplainStore((s) => s.toggle);
  const { pathname } = useLocation();
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const [tab, setTab] = useState<"understand" | "investigate" | "improve">("understand");
  const [openFinding, setOpenFinding] = useState<string | null>(null);

  useEffect(() => {
    setOpen(false);
  }, [pathname, setOpen]);

  useEffect(() => {
    if (focusId) {
      setTab("investigate");
      setOpenFinding(focusId);
    }
  }, [focusId]);

  useEffect(() => {
    if (!open) return;
    const root = panelRef.current;
    const previous = document.activeElement as HTMLElement | null;
    root?.querySelector<HTMLElement>("[data-assistance-close]")?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (useExplainStore.getState().on) return;
        event.preventDefault();
        setOpen(false);
        return;
      }
      if (event.key !== "Tab" || !root || useExplainStore.getState().on) return;
      const nodes = [...root.querySelectorAll<HTMLElement>("a[href],button,input,textarea,select,[tabindex]:not([tabindex='-1'])")].filter((node) => !node.hasAttribute("disabled"));
      if (!nodes.length) return;
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      previous?.focus();
    };
  }, [open, setOpen]);

  if (!open || typeof document === "undefined") return null;

  const recommendations = context?.recommendations ?? [];
  const tabs = [
    ["understand", "Understand"],
    ["investigate", "Investigate"],
    ...(recommendations.length ? [["improve", "Improve"] as const] : []),
  ] as const;
  const active = tabs.some((item) => item[0] === tab) ? tab : "understand";
  const findings = context?.findings ?? [];

  return createPortal(
    <div className="pointer-events-none fixed inset-0 z-[200]" data-explain-ui>
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="false"
        aria-labelledby={titleId}
        className="pointer-events-auto absolute inset-0 flex w-full flex-col bg-[#050505] pb-[env(safe-area-inset-bottom)] pt-[env(safe-area-inset-top)] text-[#FAFAFA] lg:inset-y-0 lg:left-auto lg:right-0 lg:w-[min(420px,100%)] lg:border-l lg:border-[#2E2E2E] lg:pb-0 lg:pt-0 lg:shadow-[-24px_0_60px_-36px_rgba(0,0,0,0.9)]"
      >
        <header className="flex items-start justify-between gap-3 px-4 pb-2 pt-4">
          <div className="min-w-0">
            <p id={titleId} className="text-[15px] font-semibold tracking-[-0.02em]">
              Assistance<span className="text-[#A6ECC8]">.</span>
            </p>
            <p className="mt-1 truncate text-[13px] text-[#FAFAFA]/80">{context?.title ?? "This page"}</p>
            {context?.subtitle ? <p className="mt-0.5 truncate text-[12px] text-[#FAFAFA]/45">{context.subtitle}</p> : null}
          </div>
          <button type="button" data-assistance-close className={cx(ring, "flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-[#FAFAFA]/70 hover:text-[#FAFAFA]")} aria-label="Close assistance" onClick={() => setOpen(false)}>
            <X className="h-5 w-5" />
          </button>
        </header>
        {context?.notice ? <p className="px-4 pb-2 text-[12.5px] leading-snug text-[#FAFAFA]/70">{context.notice}</p> : null}
        <div className="flex gap-1 px-4 pb-3" role="tablist" aria-label="Assistance">
          {tabs.map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={active === id}
              className={cx(ring, "min-h-11 flex-1 rounded-full px-2 py-2 text-[13px]", active === id ? "bg-[#FAFAFA] text-black" : "text-[#FAFAFA]/70 hover:text-[#FAFAFA]")}
              onClick={() => setTab(id)}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-6">
          {active === "understand" ? (
            <div className="space-y-3">
              <button
                type="button"
                aria-pressed={explainOn}
                onClick={toggleExplain}
                className={cx(ring, "w-full rounded-xl border px-3 py-2 text-left text-[13px]", explainOn ? "border-[#FAFAFA]/50 text-[#FAFAFA]" : "border-[#2E2E2E] text-[#FAFAFA]/80")}
              >
                {explainOn ? "Explaining controls on this page" : "Explain controls on this page"}
                <span className="mt-0.5 block text-[12px] text-[#FAFAFA]/45">Uses the existing explanations. Controls do nothing until you turn it off.</span>
              </button>
              <TopicList topics={context?.topics ?? []} />
            </div>
          ) : null}
          {active === "investigate" ? (
            findings.length ? (
              <div className="space-y-2">
                {findings.map((finding) => (
                  <FindingCard
                    key={finding.id}
                    finding={finding}
                    open={openFinding === finding.id}
                    onToggle={() => setOpenFinding((current) => (current === finding.id ? null : finding.id))}
                    evidence={openFinding === finding.id && finding.healthId ? resolveEvidence?.(finding.healthId) : null}
                  />
                ))}
                {context?.passed?.length ? (
                  <p className="pt-1 text-[12.5px] text-[#FAFAFA]/45">{context.passed.length} recorded check{context.passed.length === 1 ? "" : "s"} passed and {context.passed.length === 1 ? "is" : "are"} not shown here.</p>
                ) : null}
              </div>
            ) : (
              <p className="text-[13px] leading-snug text-[#FAFAFA]/65">
                Nothing here needs attention from the recorded checks. Explanations for this page are under Understand.
                {context?.passed?.length ? ` ${context.passed.length} check${context.passed.length === 1 ? "" : "s"} passed.` : ""}
              </p>
            )
          ) : null}
          {active === "improve" && recommendations[0] ? <RecommendationView item={recommendations[0]} /> : null}
        </div>
      </div>
    </div>,
    document.body,
  );
}

export function AssistanceButton({ className }: { className?: string }) {
  const open = useAssistance((s) => s.open);
  const toggle = useAssistance((s) => s.toggle);
  return (
    <button type="button" data-explain-ui data-assistance-trigger className={cx(ring, className)} aria-expanded={open} onClick={toggle}>
      {open ? "Close assistance" : "Assistance"}
    </button>
  );
}
