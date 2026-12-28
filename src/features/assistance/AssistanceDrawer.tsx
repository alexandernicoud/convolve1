import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Link, useLocation } from "react-router-dom";
import {
  ArrowUp,
  ArrowUpRight,
  BookOpen,
  Check,
  Copy,
  History,
  MessageSquarePlus,
  RotateCcw,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { useExplainStore } from "@/features/help/ExplainMode";
import { cx } from "@/features/review/components/primitives";
import {
  AssistantApiError,
  assistantApi,
  type AssistantContextRef,
  type AssistantConversationSummary,
  type AssistantMessageRecord,
  type AssistantNavLink,
  type AssistantStatusResponse,
} from "@/lib/api";
import { AssistantMarkdown } from "./AssistantMarkdown";
import { useAssistance } from "./store";
import { getSuggestedPrompts, inferToolFromPath, toolDisplayLabel } from "./suggestedPrompts";
import type { AssistanceContext, AssistanceFinding, AssistanceRecommendation, AssistanceTopic } from "./types";

const ring = "focus:outline-none focus-visible:ring-1 focus-visible:ring-[#FAFAFA]/40";

const SEVERITY: Record<AssistanceFinding["severity"], string> = {
  problem: "text-[#FCA5A5]",
  warning: "text-amber-100/90",
  info: "text-[#FAFAFA]/55",
  ok: "text-[#FAFAFA]/80",
};

/** Extract typed artifact references from both the active page publisher and URL path/query params. */
function deriveContextRef(
  pathname: string,
  search: string,
  context: AssistanceContext | null,
): AssistantContextRef {
  const params = new URLSearchParams(search);
  const pub = context?.researchRef ?? {};
  const tool = pub.tool || inferToolFromPath(pathname, context?.tool);

  const segments = pathname.split("/").filter(Boolean);
  let pathBotId: string | null = null;
  let pathTrainerRunId: string | null = null;
  let pathBacktestRunId: string | null = null;
  let pathGeneratorRunId: string | null = null;
  let pathOptimizerRunId: string | null = null;
  let pathExperimentId: string | null = null;

  if (segments[0] === "fleet" && segments[1] && segments[1] !== "deploy") {
    pathBotId = decodeURIComponent(segments[1]);
  }
  if ((segments[0] === "trainer" || (segments[0] === "tools" && segments[1] === "trainer")) && segments.includes("results")) {
    const idx = segments.indexOf("results");
    if (segments[idx + 1]) pathTrainerRunId = decodeURIComponent(segments[idx + 1]);
  }
  if ((segments[0] === "backtester" || (segments[0] === "tools" && segments[1] === "backtester")) && segments.includes("results")) {
    const idx = segments.indexOf("results");
    if (segments[idx + 1]) pathBacktestRunId = decodeURIComponent(segments[idx + 1]);
  }
  if ((segments[0] === "generator" || (segments[0] === "tools" && segments[1] === "generator")) && segments.includes("results")) {
    const idx = segments.indexOf("results");
    if (segments[idx + 1]) pathGeneratorRunId = decodeURIComponent(segments[idx + 1]);
  }
  if (segments[0] === "labeling-optimizer" && segments.includes("results")) {
    const idx = segments.indexOf("results");
    if (segments[idx + 1]) pathOptimizerRunId = decodeURIComponent(segments[idx + 1]);
  }
  if (segments[0] === "experiments" && segments[1]) {
    pathExperimentId = decodeURIComponent(segments[1]);
  }

  const queryModel = params.get("model");
  let queryTrainerFromModel: string | null = null;
  let queryModelId: string | null = null;
  if (queryModel?.startsWith("trained:")) {
    queryTrainerFromModel = queryModel.slice("trained:".length);
  } else if (queryModel) {
    queryModelId = queryModel;
  }

  const trainingRunId =
    pub.training_run_id ||
    pathTrainerRunId ||
    params.get("trainer_run") ||
    params.get("modelRunId") ||
    queryTrainerFromModel ||
    null;

  const backtestRunId = pub.backtest_run_id || pathBacktestRunId || params.get("backtest_run") || null;
  const datasetId = pub.dataset_id || params.get("dataset") || params.get("datasetId") || pathGeneratorRunId || null;
  const modelId = pub.model_id || queryModelId || null;
  const experimentId = pub.experiment_id || pathExperimentId || params.get("experiment") || params.get("experimentId") || null;
  const botId = pub.bot_id || pathBotId || params.get("bot") || null;
  const analysisRunId = pub.analysis_run_id || params.get("analysis_run") || null;
  const optimizerRunId = pub.optimizer_run_id || pathOptimizerRunId || null;
  const currency = pub.currency || params.get("currency") || null;

  const fallbackLabel =
    pub.label ||
    (context?.title && context.title.toLowerCase() !== toolDisplayLabel(tool).toLowerCase()
      ? `${toolDisplayLabel(tool)} · ${context.title}`
      : toolDisplayLabel(tool));

  return {
    schema_version: "assistant.context.v1",
    route: pathname,
    tool,
    page: pub.page || context?.page || "other",
    label: fallbackLabel,
    experiment_id: experimentId,
    dataset_id: datasetId,
    model_id: modelId,
    training_run_id: trainingRunId,
    compare_run_id: pub.compare_run_id || null,
    backtest_run_id: backtestRunId,
    analysis_run_id: analysisRunId,
    optimizer_run_id: optimizerRunId,
    bot_id: botId,
    currency,
    reporting_period: pub.reporting_period || null,
    config_draft: pub.config_draft ?? null,
  };
}

function TopicList({ topics }: { topics: AssistanceTopic[] }) {
  const [openId, setOpenId] = useState<string | null>(topics[0]?.id ?? null);
  const [more, setMore] = useState(false);
  if (!topics.length) {
    return <p className="text-[13px] leading-snug text-[#FAFAFA]/60">No explanation is recorded for this view.</p>;
  }
  return (
    <ul className="space-y-1.5">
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
                      {topic.use ? (
                        <p>
                          <span className="text-[#FAFAFA]/80">What to do with it. </span>
                          {topic.use}
                        </p>
                      ) : null}
                      {topic.misconception ? (
                        <p>
                          <span className="text-[#FAFAFA]/80">Common misreading. </span>
                          {topic.misconception}
                        </p>
                      ) : null}
                    </div>
                  ) : (
                    <button
                      type="button"
                      className={cx(ring, "text-[12.5px] text-[#FAFAFA]/55 hover:text-[#FAFAFA]")}
                      onClick={() => setMore(true)}
                    >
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
        <span className={cx("shrink-0 text-[11px] capitalize", SEVERITY[finding.severity])}>
          {finding.severity === "ok" ? "Passed" : finding.severity}
        </span>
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
          <Link
            to={finding.action.to}
            className={cx(ring, "text-[12.5px] text-[#FAFAFA] underline-offset-2 hover:underline")}
            onClick={finding.action.onSelect}
          >
            {finding.action.label}
          </Link>
        ) : finding.action?.onSelect ? (
          <button
            type="button"
            className={cx(ring, "text-[12.5px] text-[#FAFAFA] underline-offset-2 hover:underline")}
            onClick={finding.action.onSelect}
          >
            {finding.action.label}
          </button>
        ) : null}
        {expandable ? (
          <button
            type="button"
            className={cx(ring, "text-[12.5px] text-[#FAFAFA]/50 hover:text-[#FAFAFA]")}
            aria-expanded={open}
            onClick={onToggle}
          >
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
        <p className="text-[13px] leading-snug text-[#FAFAFA]/70">
          This is a research direction. Improve does not have an exact configuration for it yet.
        </p>
      ) : null}
      {item.unchanged.length ? (
        <div>
          <p className="text-[11px] uppercase tracking-[0.08em] text-[#FAFAFA]/40">Held constant</p>
          <dl className="mt-1 space-y-1">
            {item.unchanged.map((row) => (
              <div key={row.label} className="flex justify-between gap-3 text-[12.5px]">
                <dt className="text-[#FAFAFA]/45">{row.label}</dt>
                <dd className="truncate text-right text-[#FAFAFA]/75" title={row.value}>
                  {row.value}
                </dd>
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

type DrawerView = "chat" | "history" | "guide";

function formatHistoryDate(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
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
  const { pathname, search } = useLocation();
  const panelRef = useRef<HTMLDivElement>(null);
  const scrollEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const titleId = useId();

  const [view, setView] = useState<DrawerView>("chat");
  const [guideTab, setGuideTab] = useState<"understand" | "investigate" | "improve">("understand");
  const [openFinding, setOpenFinding] = useState<string | null>(null);

  // Assistant state
  const [status, setStatus] = useState<AssistantStatusResponse | null>(null);
  const [statusLoading, setStatusLoading] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [acceptingDisclosure, setAcceptingDisclosure] = useState(false);

  const [conversationId, setConversationId] = useState<string | null>(null);
  const [messages, setMessages] = useState<AssistantMessageRecord[]>([]);
  const [conversations, setConversations] = useState<AssistantConversationSummary[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);

  const [attachContext, setAttachContext] = useState(true);
  const [draft, setDraft] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [lastFailedPrompt, setLastFailedPrompt] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [isMockSession, setIsMockSession] = useState(false);

  const currentContextRef = useMemo(
    () => deriveContextRef(pathname, search, context),
    [pathname, search, context],
  );
  const suggestedPrompts = useMemo(
    () => getSuggestedPrompts(pathname, context?.tool),
    [pathname, context?.tool],
  );

  // Jump directly into Page Guide -> Investigate when a component calls openFinding(id)
  useEffect(() => {
    if (focusId) {
      setView("guide");
      setGuideTab("investigate");
      setOpenFinding(focusId);
    }
  }, [focusId]);

  const loadStatus = useCallback(async () => {
    setStatusLoading(true);
    setStatusError(null);
    try {
      const res = await assistantApi.getStatus();
      setStatus(res);
      setIsMockSession(res.provider_mode === "mock");
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : "Could not check assistant availability.");
    } finally {
      setStatusLoading(false);
    }
  }, []);

  const loadHistory = useCallback(async () => {
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      const res = await assistantApi.listConversations(30);
      setConversations(res.items);
    } catch (err) {
      setHistoryError(err instanceof Error ? err.message : "Could not load conversation history.");
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  // Fetch status when drawer opens (no paid LLM call)
  useEffect(() => {
    if (!open) return;
    void loadStatus();
  }, [open, loadStatus]);

  useEffect(() => {
    if (open && view === "history") {
      void loadHistory();
    }
  }, [open, view, loadHistory]);

  // Auto-scroll conversation on new deltas
  useEffect(() => {
    if (view === "chat" && open) {
      scrollEndRef.current?.scrollIntoView({ behavior: streaming ? "auto" : "smooth", block: "end" });
    }
  }, [messages, view, open, streaming]);

  // Abort active stream cleanly on unmount only (closing drawer does not duplicate requests)
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  // Keyboard handling (Escape closes drawer unless Explain mode is active)
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (useExplainStore.getState().on) return;
        event.preventDefault();
        setOpen(false);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
    };
  }, [open, setOpen]);

  const handleCloseOnMobileNav = useCallback(() => {
    if (typeof window !== "undefined" && window.innerWidth < 1024) {
      setOpen(false);
    }
  }, [setOpen]);

  const handleAcceptDisclosure = useCallback(async () => {
    setAcceptingDisclosure(true);
    setStreamError(null);
    try {
      const res = await assistantApi.acceptDisclosure();
      setStatus((prev) =>
        prev
          ? { ...prev, disclosure_accepted: res.accepted, disclosure_accepted_at: res.accepted_at }
          : prev,
      );
      setTimeout(() => inputRef.current?.focus(), 50);
    } catch (err) {
      setStreamError(err instanceof Error ? err.message : "Could not record acknowledgement.");
    } finally {
      setAcceptingDisclosure(false);
    }
  }, []);

  const handleNewConversation = useCallback(() => {
    if (streaming) {
      abortRef.current?.abort();
      setStreaming(false);
    }
    setConversationId(null);
    setMessages([]);
    setStreamError(null);
    setLastFailedPrompt(null);
    setIsMockSession(false);
    setView("chat");
    setTimeout(() => inputRef.current?.focus(), 50);
  }, [streaming]);

  const handleOpenConversation = useCallback(
    async (id: string) => {
      if (streaming) {
        abortRef.current?.abort();
        setStreaming(false);
      }
      setStreamError(null);
      setLastFailedPrompt(null);
      try {
        const detail = await assistantApi.getConversation(id);
        setConversationId(detail.id);
        setMessages(detail.messages);
        setView("chat");
      } catch (err) {
        setHistoryError(err instanceof Error ? err.message : "Could not open conversation.");
      }
    },
    [streaming],
  );

  const handleDeleteConversation = useCallback(
    async (id: string) => {
      try {
        await assistantApi.deleteConversation(id);
        setConversations((prev) => prev.filter((c) => c.id !== id));
        if (conversationId === id) {
          setConversationId(null);
          setMessages([]);
        }
      } catch (err) {
        setHistoryError(err instanceof Error ? err.message : "Could not delete conversation.");
      }
    },
    [conversationId],
  );

  const handleStop = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const handleCopy = useCallback(async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1600);
    } catch {
      // Ignore clipboard permission denials
    }
  }, []);

  const sendMessage = useCallback(
    async (rawText: string) => {
      const text = rawText.trim();
      if (!text || streaming) return;
      if (!status?.available || !status.disclosure_accepted) return;

      setStreamError(null);
      setLastFailedPrompt(null);
      setDraft("");
      setView("chat");

      const tempUserId = `tmp-u-${Date.now()}`;
      const tempAsstId = `tmp-a-${Date.now()}`;
      const ctxLabel = attachContext ? currentContextRef.label || toolDisplayLabel(currentContextRef.tool || "overview") : null;

      setMessages((prev) => [
        ...prev,
        {
          id: tempUserId,
          conversation_id: conversationId || "",
          role: "user",
          content: text,
          status: "completed",
          context_label: ctxLabel,
          context: attachContext ? currentContextRef : null,
          nav_links: [],
          created_at: new Date().toISOString(),
        },
        {
          id: tempAsstId,
          conversation_id: conversationId || "",
          role: "assistant",
          content: "",
          status: "streaming",
          context_label: ctxLabel,
          nav_links: [],
          created_at: new Date().toISOString(),
        },
      ]);

      const controller = new AbortController();
      abortRef.current = controller;
      setStreaming(true);

      let activeAsstId = tempAsstId;
      let activeUserId = tempUserId;

      try {
        await assistantApi.streamChat(
          {
            message: text,
            conversation_id: conversationId,
            attach_context: attachContext,
            context: attachContext ? currentContextRef : null,
          },
          {
            onMeta: (meta) => {
              setConversationId(meta.conversation_id);
              const prevUser = activeUserId;
              const prevAsst = activeAsstId;
              activeUserId = meta.user_message_id;
              activeAsstId = meta.assistant_message_id;
              setMessages((prev) =>
                prev.map((m) => {
                  if (m.id === prevUser) {
                    return {
                      ...m,
                      id: meta.user_message_id,
                      conversation_id: meta.conversation_id,
                      context_label: meta.context_label ?? m.context_label,
                    };
                  }
                  if (m.id === prevAsst) {
                    return {
                      ...m,
                      id: meta.assistant_message_id,
                      conversation_id: meta.conversation_id,
                      context_label: meta.context_label ?? m.context_label,
                      nav_links: meta.nav_links ?? [],
                    };
                  }
                  return m;
                }),
              );
            },
            onDelta: (delta) => {
              setMessages((prev) =>
                prev.map((m) => (m.id === activeAsstId ? { ...m, content: m.content + delta } : m)),
              );
            },
            onDone: (done) => {
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === activeAsstId
                    ? {
                        ...m,
                        status: done.status,
                        nav_links: done.nav_links ?? m.nav_links,
                        context_label: done.context_label ?? m.context_label,
                      }
                    : m,
                ),
              );
              if (done.quota) {
                setStatus((prev) => (prev ? { ...prev, quota: done.quota! } : prev));
              }
            },
            onError: (err) => {
              setStreamError(err.message);
              setLastFailedPrompt(text);
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === activeAsstId ? { ...m, status: "failed", error_code: err.code } : m,
                ),
              );
            },
          },
          controller.signal,
        );
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
          setMessages((prev) =>
            prev.map((m) => (m.id === activeAsstId && m.status === "streaming" ? { ...m, status: "interrupted" } : m)),
          );
        } else {
          const msg =
            err instanceof AssistantApiError
              ? err.message
              : err instanceof Error
                ? err.message
                : "Assistant request failed.";
          setStreamError(msg);
          setLastFailedPrompt(text);
          // Remove empty placeholder assistant bubble on pre-stream rejection (403/429/503)
          setMessages((prev) =>
            prev
              .map((m) => (m.id === activeAsstId ? { ...m, status: "failed" as const } : m))
              .filter((m) => !(m.id === activeAsstId && !m.content.trim())),
          );
          if (err instanceof AssistantApiError && (err.status === 429 || err.status === 503)) {
            void loadStatus();
          }
        }
      } finally {
        setStreaming(false);
        abortRef.current = null;
      }
    },
    [attachContext, conversationId, currentContextRef, loadStatus, status, streaming],
  );

  const handleComposerKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void sendMessage(draft);
    }
  };

  if (!open || typeof document === "undefined") return null;

  const recommendations = context?.recommendations ?? [];
  const guideTabs = [
    ["understand", "Understand"],
    ["investigate", "Investigate"],
    ...(recommendations.length ? [["improve", "Improve"] as const] : []),
  ] as const;
  const activeGuideTab = guideTabs.some((item) => item[0] === guideTab) ? guideTab : "understand";
  const findings = context?.findings ?? [];

  const contextLabel = currentContextRef.label || toolDisplayLabel(currentContextRef.tool || "overview");
  const quota = status?.quota;
  const quotaBlocked = Boolean(quota?.exhausted);
  const canSend =
    Boolean(status?.available) &&
    Boolean(status?.disclosure_accepted) &&
    !quotaBlocked &&
    !streaming &&
    draft.trim().length > 0;

  return createPortal(
    <div className="pointer-events-none fixed inset-0 z-[200]" data-explain-ui>
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="false"
        aria-labelledby={titleId}
        className="pointer-events-auto absolute inset-0 flex h-[100dvh] w-full flex-col bg-[#050505] pb-[env(safe-area-inset-bottom)] pt-[env(safe-area-inset-top)] text-[#FAFAFA] lg:inset-y-0 lg:left-auto lg:right-0 lg:w-[min(420px,100%)] lg:border-l lg:border-[#2E2E2E] lg:pb-0 lg:pt-0 lg:shadow-[-24px_0_60px_-36px_rgba(0,0,0,0.9)]"
      >
        {/* Compact Header (Section 5) */}
        <header className="shrink-0 border-b border-[#2E2E2E] px-4 pb-3 pt-3.5">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <p id={titleId} className="truncate text-[15px] font-semibold tracking-[-0.02em] text-[#FAFAFA]">
                Convolve Assistant<span className="text-[#A6ECC8]">.</span>
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-0.5">
              <button
                type="button"
                title="New conversation"
                aria-label="Start a new conversation"
                onClick={handleNewConversation}
                className={cx(
                  ring,
                  "flex h-9 w-9 items-center justify-center rounded-lg text-[#FAFAFA]/65 transition-colors hover:bg-[#141414] hover:text-[#FAFAFA]",
                )}
              >
                <MessageSquarePlus className="h-4 w-4" />
              </button>
              <button
                type="button"
                title="Conversation history"
                aria-label="Conversation history"
                aria-pressed={view === "history"}
                onClick={() => setView((v) => (v === "history" ? "chat" : "history"))}
                className={cx(
                  ring,
                  "flex h-9 w-9 items-center justify-center rounded-lg transition-colors",
                  view === "history"
                    ? "bg-[#141414] text-[#A6ECC8]"
                    : "text-[#FAFAFA]/65 hover:bg-[#141414] hover:text-[#FAFAFA]",
                )}
              >
                <History className="h-4 w-4" />
              </button>
              <button
                type="button"
                title="Page guide and checks"
                aria-label="Page guide and recorded checks"
                aria-pressed={view === "guide"}
                onClick={() => setView((v) => (v === "guide" ? "chat" : "guide"))}
                className={cx(
                  ring,
                  "flex h-9 w-9 items-center justify-center rounded-lg transition-colors",
                  view === "guide"
                    ? "bg-[#141414] text-[#A6ECC8]"
                    : "text-[#FAFAFA]/65 hover:bg-[#141414] hover:text-[#FAFAFA]",
                )}
              >
                <BookOpen className="h-4 w-4" />
              </button>
              <button
                type="button"
                data-assistance-close
                title="Close assistant"
                aria-label="Close assistant"
                onClick={() => setOpen(false)}
                className={cx(
                  ring,
                  "flex h-9 w-9 items-center justify-center rounded-lg text-[#FAFAFA]/65 transition-colors hover:bg-[#141414] hover:text-[#FAFAFA]",
                )}
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          {/* Concise Context Indicator & Detach Control (Sections 5 & 15) */}
          <div className="mt-2 flex items-center justify-between gap-2">
            {attachContext ? (
              <div className="flex min-w-0 items-center gap-1.5 rounded-full border border-[#2E2E2E] bg-[#0D0D0D] px-2.5 py-1 text-[12px] text-[#FAFAFA]/80">
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#A6ECC8]" aria-hidden="true" />
                <span className="truncate" title={contextLabel}>
                  Context: {contextLabel}
                </span>
                <button
                  type="button"
                  onClick={() => setAttachContext(false)}
                  aria-label="Detach current page context"
                  title="Detach context for a general question"
                  className={cx(ring, "ml-0.5 shrink-0 rounded-full p-0.5 text-[#FAFAFA]/45 hover:text-[#FAFAFA]")}
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            ) : (
              <div className="flex min-w-0 items-center gap-2 text-[12px] text-[#FAFAFA]/55">
                <span className="truncate">General mode (context detached)</span>
                <button
                  type="button"
                  onClick={() => setAttachContext(true)}
                  className={cx(ring, "shrink-0 text-[#FAFAFA]/80 underline underline-offset-2 hover:text-[#FAFAFA]")}
                >
                  Attach {toolDisplayLabel(currentContextRef.tool || "overview")}
                </button>
              </div>
            )}
            {isMockSession ? (
              <span className="shrink-0 rounded border border-amber-400/30 bg-amber-400/10 px-1.5 py-0.5 text-[10.5px] font-medium text-amber-200">
                Local mock
              </span>
            ) : null}
          </div>
        </header>

        {/* VIEW: Page Guide & Checks (Preserves Understand / Investigate / Improve / Explain) */}
        {view === "guide" ? (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="flex items-center justify-between border-b border-[#2E2E2E] px-4 py-2">
              <div className="flex flex-1 gap-1" role="tablist" aria-label="Page guide">
                {guideTabs.map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    aria-selected={activeGuideTab === id}
                    className={cx(
                      ring,
                      "min-h-9 flex-1 rounded-full px-2 py-1.5 text-[12.5px]",
                      activeGuideTab === id ? "bg-[#FAFAFA] font-medium text-black" : "text-[#FAFAFA]/70 hover:text-[#FAFAFA]",
                    )}
                    onClick={() => setGuideTab(id)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
              {context?.notice ? (
                <p className="mb-3 text-[12.5px] leading-snug text-[#FAFAFA]/65">{context.notice}</p>
              ) : null}
              {activeGuideTab === "understand" ? (
                <div className="space-y-3">
                  <button
                    type="button"
                    aria-pressed={explainOn}
                    onClick={toggleExplain}
                    className={cx(
                      ring,
                      "w-full rounded-xl border px-3 py-2 text-left text-[13px]",
                      explainOn ? "border-[#A6ECC8]/60 bg-[#0D0D0D] text-[#FAFAFA]" : "border-[#2E2E2E] bg-[#0D0D0D] text-[#FAFAFA]/85",
                    )}
                  >
                    {explainOn ? "Explaining controls on this page" : "Explain controls on this page"}
                    <span className="mt-0.5 block text-[12px] text-[#FAFAFA]/45">
                      Uses the existing inline explanations. Controls do nothing until you turn it off.
                    </span>
                  </button>
                  <TopicList topics={context?.topics ?? []} />
                </div>
              ) : null}
              {activeGuideTab === "investigate" ? (
                findings.length ? (
                  <div className="space-y-2">
                    {findings.map((finding) => (
                      <FindingCard
                        key={finding.id}
                        finding={finding}
                        open={openFinding === finding.id}
                        onToggle={() => setOpenFinding((cur) => (cur === finding.id ? null : finding.id))}
                        evidence={openFinding === finding.id && finding.healthId ? resolveEvidence?.(finding.healthId) : null}
                      />
                    ))}
                    {context?.passed?.length ? (
                      <p className="pt-1 text-[12.5px] text-[#FAFAFA]/45">
                        {context.passed.length} recorded check{context.passed.length === 1 ? "" : "s"} passed.
                      </p>
                    ) : null}
                  </div>
                ) : (
                  <p className="text-[13px] leading-snug text-[#FAFAFA]/65">
                    No recorded checks require attention on this page.
                    {context?.passed?.length ? ` ${context.passed.length} check${context.passed.length === 1 ? "" : "s"} passed.` : ""}
                  </p>
                )
              ) : null}
              {activeGuideTab === "improve" && recommendations[0] ? <RecommendationView item={recommendations[0]} /> : null}
            </div>
          </div>
        ) : null}

        {/* VIEW: Conversation History (Section 30) */}
        {view === "history" ? (
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-[13px] font-medium text-[#FAFAFA]">Recent conversations</h2>
              <button
                type="button"
                onClick={handleNewConversation}
                className={cx(ring, "text-[12px] text-[#FAFAFA]/70 hover:text-[#FAFAFA]")}
              >
                New chat
              </button>
            </div>
            {historyLoading ? (
              <p className="text-[13px] text-[#FAFAFA]/55">Loading conversations…</p>
            ) : historyError ? (
              <div className="rounded-xl border border-[#2E2E2E] bg-[#0D0D0D] p-3 text-[12.5px] text-[#FCA5A5]">
                <p>{historyError}</p>
                <button
                  type="button"
                  onClick={() => void loadHistory()}
                  className={cx(ring, "mt-2 text-[#FAFAFA] underline underline-offset-2")}
                >
                  Try again
                </button>
              </div>
            ) : !conversations.length ? (
              <p className="text-[13px] text-[#FAFAFA]/55">No previous conversations yet.</p>
            ) : (
              <ul className="space-y-1.5">
                {conversations.map((conv) => {
                  const active = conv.id === conversationId;
                  return (
                    <li
                      key={conv.id}
                      className={cx(
                        "flex items-center justify-between gap-2 rounded-xl border px-3 py-2.5",
                        active ? "border-[#FAFAFA]/35 bg-[#141414]" : "border-[#2E2E2E] bg-[#0D0D0D]",
                      )}
                    >
                      <button
                        type="button"
                        onClick={() => void handleOpenConversation(conv.id)}
                        className={cx(ring, "min-w-0 flex-1 text-left")}
                      >
                        <p className="truncate text-[13px] font-medium text-[#FAFAFA]">{conv.title}</p>
                        <p className="mt-0.5 truncate text-[11.5px] text-[#FAFAFA]/50">
                          {[conv.last_context_label, formatHistoryDate(conv.updated_at)].filter(Boolean).join(" · ")}
                        </p>
                      </button>
                      <button
                        type="button"
                        aria-label={`Delete conversation ${conv.title}`}
                        title="Delete conversation"
                        onClick={() => void handleDeleteConversation(conv.id)}
                        className={cx(
                          ring,
                          "flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[#FAFAFA]/45 hover:bg-[#1C1C1C] hover:text-[#FCA5A5]",
                        )}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        ) : null}

        {/* VIEW: Conversation & Composer (Parts A, D, H, I, J) */}
        {view === "chat" ? (
          <>
            <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
              {statusLoading && !status ? (
                <p className="text-[13px] text-[#FAFAFA]/55">Checking assistant availability…</p>
              ) : statusError && !status ? (
                <div className="rounded-xl border border-[#2E2E2E] bg-[#0D0D0D] p-3.5">
                  <p className="text-[13px] font-medium text-[#FAFAFA]">Assistant status unavailable</p>
                  <p className="mt-1 text-[12.5px] leading-snug text-[#FAFAFA]/65">{statusError}</p>
                  <div className="mt-3 flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => void loadStatus()}
                      className={cx(ring, "rounded-full border border-[#2E2E2E] px-3 py-1.5 text-[12.5px] text-[#FAFAFA] hover:border-[#FAFAFA]/40")}
                    >
                      Try again
                    </button>
                    <button
                      type="button"
                      onClick={() => setView("guide")}
                      className={cx(ring, "text-[12.5px] text-[#FAFAFA]/65 hover:text-[#FAFAFA]")}
                    >
                      Open page guide
                    </button>
                  </div>
                </div>
              ) : status && !status.available ? (
                <div className="space-y-4">
                  <div className="rounded-xl border border-[#2E2E2E] bg-[#0D0D0D] p-3.5">
                    <p className="text-[13.5px] font-medium text-[#FAFAFA]">Assistant temporarily unavailable</p>
                    <p className="mt-1.5 text-[12.5px] leading-relaxed text-[#FAFAFA]/65">
                      {status.unavailable_reason || "Convolve Assistant is not configured on this server yet."}
                    </p>
                    <p className="mt-2 text-[12px] leading-snug text-[#FAFAFA]/50">
                      All Convolve tools, recorded page explanations, and inline Explain controls remain fully available.
                    </p>
                    <div className="mt-3 flex flex-wrap items-center gap-2.5">
                      <button
                        type="button"
                        onClick={() => setView("guide")}
                        className={cx(ring, "rounded-full bg-[#FAFAFA] px-3 py-1.5 text-[12.5px] font-medium text-[#050505] hover:bg-white")}
                      >
                        Page guide & checks
                      </button>
                      <button
                        type="button"
                        onClick={toggleExplain}
                        className={cx(ring, "rounded-full border border-[#2E2E2E] px-3 py-1.5 text-[12.5px] text-[#FAFAFA]/85 hover:border-[#FAFAFA]/40")}
                      >
                        {explainOn ? "Turn off Explain" : "Explain controls"}
                      </button>
                    </div>
                  </div>

                  {/* Show context-relevant questions preview (read-only) so researchers still see supported topics */}
                  <div>
                    <p className="mb-2 text-[11px] uppercase tracking-[0.08em] text-[#FAFAFA]/45">
                      Contextual questions for {toolDisplayLabel(currentContextRef.tool || "overview")}
                    </p>
                    <ul className="space-y-1.5">
                      {suggestedPrompts.map((p) => (
                        <li
                          key={p.id}
                          className="rounded-xl border border-[#2E2E2E]/70 bg-[#0D0D0D]/60 px-3 py-2 text-[12.5px] text-[#FAFAFA]/50"
                        >
                          {p.text}
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              ) : status && !status.disclosure_accepted ? (
                /* First-use external data transmission disclosure (Section 36) */
                <div className="rounded-xl border border-[#2E2E2E] bg-[#0D0D0D] p-4">
                  <p className="text-[13.5px] font-medium text-[#FAFAFA]">Before using Convolve Assistant</p>
                  <p className="mt-2 text-[12.5px] leading-relaxed text-[#FAFAFA]/75">{status.disclosure_text}</p>
                  <p className="mt-2 text-[12px] leading-snug text-[#FAFAFA]/50">{status.read_only_notice}</p>
                  {streamError ? <p className="mt-2 text-[12px] text-[#FCA5A5]">{streamError}</p> : null}
                  <div className="mt-4 flex items-center gap-2.5">
                    <button
                      type="button"
                      disabled={acceptingDisclosure}
                      onClick={() => void handleAcceptDisclosure()}
                      className={cx(
                        ring,
                        "rounded-full bg-[#FAFAFA] px-4 py-2 text-[13px] font-medium text-[#050505] hover:bg-white disabled:opacity-50",
                      )}
                    >
                      {acceptingDisclosure ? "Saving…" : "Continue"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setView("guide")}
                      className={cx(ring, "rounded-full border border-[#2E2E2E] px-3 py-2 text-[12.5px] text-[#FAFAFA]/75 hover:text-[#FAFAFA]")}
                    >
                      Page guide
                    </button>
                  </div>
                </div>
              ) : !messages.length ? (
                /* Empty state with concise static suggested questions (Section 7) */
                <div className="space-y-3">
                  <p className="text-[13px] leading-relaxed text-[#FAFAFA]/70">
                    Ask about Convolve, your configuration, or the active results. Responses are read-only and never run jobs or change settings.
                  </p>
                  <div className="space-y-1.5 pt-1">
                    {suggestedPrompts.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        disabled={quotaBlocked || streaming}
                        onClick={() => void sendMessage(item.text)}
                        className={cx(
                          ring,
                          "flex w-full items-center justify-between gap-2 rounded-xl border border-[#2E2E2E] bg-[#0D0D0D] px-3 py-2.5 text-left text-[13px] text-[#FAFAFA]/85 transition-colors hover:border-[#FAFAFA]/35 hover:bg-[#141414] disabled:opacity-50",
                        )}
                      >
                        <span>{item.text}</span>
                        <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-[#FAFAFA]/40" />
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                /* Conversation thread with context-change provenance markers (Section 15) */
                <div className="space-y-3">
                  {messages.map((msg, idx) => {
                    const prev = idx > 0 ? messages[idx - 1] : null;
                    const showContextDivider =
                      msg.role === "user" &&
                      msg.context_label &&
                      prev &&
                      prev.context_label &&
                      prev.context_label !== msg.context_label;

                    return (
                      <div key={msg.id} className="space-y-2">
                        {showContextDivider ? (
                          <div className="flex items-center gap-2 py-1 text-[11px] text-[#FAFAFA]/45">
                            <span className="h-px flex-1 bg-[#2E2E2E]" />
                            <span className="truncate">Context · {msg.context_label}</span>
                            <span className="h-px flex-1 bg-[#2E2E2E]" />
                          </div>
                        ) : null}

                        {msg.role === "user" ? (
                          <div className="flex justify-end">
                            <div className="max-w-[88%] rounded-2xl border border-[#2E2E2E] bg-[#141414] px-3.5 py-2.5 text-[13px] leading-[1.5] text-[#FAFAFA]">
                              <p className="whitespace-pre-wrap break-words">{msg.content}</p>
                            </div>
                          </div>
                        ) : (
                          <div className="space-y-2">
                            <div className="rounded-2xl border border-[#2E2E2E]/80 bg-[#0D0D0D] px-3.5 py-3">
                              {msg.content ? (
                                <AssistantMarkdown content={msg.content} onNavigate={handleCloseOnMobileNav} />
                              ) : msg.status === "streaming" ? (
                                <span className="inline-block text-[12.5px] text-[#FAFAFA]/50">Thinking…</span>
                              ) : null}

                              {msg.status === "interrupted" ? (
                                <p className="mt-2 text-[11.5px] text-[#FAFAFA]/45">Generation stopped.</p>
                              ) : null}

                              {/* Validated internal navigation links (Section 27) */}
                              {msg.nav_links?.length ? (
                                <div className="mt-3 flex flex-wrap gap-1.5 border-t border-[#2E2E2E]/80 pt-2.5">
                                  {msg.nav_links.map((nl: AssistantNavLink) => (
                                    <Link
                                      key={`${nl.to}-${nl.label}`}
                                      to={nl.to}
                                      onClick={handleCloseOnMobileNav}
                                      className={cx(
                                        ring,
                                        "inline-flex items-center gap-1 rounded-full border border-[#2E2E2E] bg-[#141414] px-2.5 py-1 text-[11.5px] text-[#FAFAFA]/85 hover:border-[#FAFAFA]/35 hover:text-[#FAFAFA]",
                                      )}
                                    >
                                      <span>{nl.label}</span>
                                      <ArrowUpRight className="h-3 w-3 text-[#FAFAFA]/50" />
                                    </Link>
                                  ))}
                                </div>
                              ) : null}
                            </div>

                            {/* Compact assistant message actions */}
                            {msg.status !== "streaming" && msg.content ? (
                              <div className="flex items-center gap-3 px-1 text-[11.5px] text-[#FAFAFA]/45">
                                <button
                                  type="button"
                                  onClick={() => void handleCopy(msg.id, msg.content)}
                                  className={cx(ring, "inline-flex items-center gap-1 hover:text-[#FAFAFA]")}
                                >
                                  {copiedId === msg.id ? (
                                    <>
                                      <Check className="h-3 w-3 text-[#A6ECC8]" />
                                      <span>Copied</span>
                                    </>
                                  ) : (
                                    <>
                                      <Copy className="h-3 w-3" />
                                      <span>Copy</span>
                                    </>
                                  )}
                                </button>
                                {msg.context_label ? (
                                  <span className="truncate text-[#FAFAFA]/35">{msg.context_label}</span>
                                ) : null}
                              </div>
                            ) : null}
                          </div>
                        )}
                      </div>
                    );
                  })}
                  <div ref={scrollEndRef} />
                </div>
              )}

              {/* Recoverable error banner with explicit Retry (Sections 6 & 39) */}
              {streamError && status?.available && status.disclosure_accepted ? (
                <div className="mt-3 rounded-xl border border-[#FCA5A5]/30 bg-[#0D0D0D] px-3 py-2.5 text-[12.5px] text-[#FCA5A5]">
                  <p>{streamError}</p>
                  {lastFailedPrompt && !quotaBlocked ? (
                    <button
                      type="button"
                      onClick={() => void sendMessage(lastFailedPrompt)}
                      className={cx(ring, "mt-1.5 inline-flex items-center gap-1 text-[#FAFAFA] underline underline-offset-2")}
                    >
                      <RotateCcw className="h-3 w-3" />
                      <span>Retry</span>
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>

            {/* Progressive-disclosure quota notice (Section 34: only when nearing or exhausted) */}
            {status?.available && status.disclosure_accepted && quota && (quota.exhausted || quota.nearing_limit) ? (
              <div className="shrink-0 border-t border-[#2E2E2E] bg-[#0D0D0D] px-4 py-2 text-[12px]">
                {quota.exhausted ? (
                  <p className="text-amber-200">
                    {quota.exhausted_reason === "daily"
                      ? `Daily assistant limit reached (${quota.daily_limit}/day). Try again tomorrow.`
                      : quota.exhausted_reason === "monthly"
                        ? `Monthly assistant allowance used (${quota.monthly_limit}/month).`
                        : "Assistant is temporarily unavailable due to platform capacity limits."}
                  </p>
                ) : (
                  <p className="text-[#FAFAFA]/65">
                    {quota.daily_remaining} of {quota.daily_limit} daily assistant requests remaining.
                  </p>
                )}
              </div>
            ) : null}

            {/* Message Composer (Sections 4, 6, 10) */}
            {status?.available && status.disclosure_accepted ? (
              <div className="shrink-0 border-t border-[#2E2E2E] bg-[#050505] px-4 py-3">
                <div className="flex items-end gap-2 rounded-2xl border border-[#2E2E2E] bg-[#0D0D0D] px-3 py-2 focus-within:border-[#FAFAFA]/40">
                  <textarea
                    ref={inputRef}
                    rows={1}
                    value={draft}
                    disabled={quotaBlocked}
                    maxLength={status.limits.max_message_chars}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={handleComposerKeyDown}
                    placeholder={quotaBlocked ? "Assistant limit reached" : "Ask about your research or Convolve…"}
                    aria-label="Message Convolve Assistant"
                    className="max-h-32 min-h-[36px] flex-1 resize-none bg-transparent py-1.5 text-[13.5px] leading-snug text-[#FAFAFA] placeholder:text-[#FAFAFA]/40 focus:outline-none disabled:opacity-50"
                  />
                  {streaming ? (
                    <button
                      type="button"
                      onClick={handleStop}
                      aria-label="Stop generating"
                      title="Stop generating"
                      className={cx(
                        ring,
                        "flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[#2E2E2E] bg-[#141414] text-[#FAFAFA] hover:border-[#FAFAFA]/45",
                      )}
                    >
                      <Square className="h-3.5 w-3.5 fill-current" />
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={!canSend}
                      onClick={() => void sendMessage(draft)}
                      aria-label="Send message"
                      title="Send message"
                      className={cx(
                        ring,
                        "flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#FAFAFA] text-[#050505] transition-opacity hover:bg-white disabled:cursor-not-allowed disabled:opacity-30",
                      )}
                    >
                      <ArrowUp className="h-4 w-4" />
                    </button>
                  )}
                </div>
              </div>
            ) : null}
          </>
        ) : null}
      </div>
    </div>,
    document.body,
  );
}

export function AssistanceButton({ className }: { className?: string }) {
  const open = useAssistance((s) => s.open);
  const toggle = useAssistance((s) => s.toggle);
  return (
    <button
      type="button"
      data-explain-ui
      data-assistance-trigger
      className={cx(ring, className)}
      aria-expanded={open}
      onClick={toggle}
    >
      {open ? "Close assistance" : "Assistance"}
    </button>
  );
}
