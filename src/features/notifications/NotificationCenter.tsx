import { useCallback, useEffect, useState, type CSSProperties } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  Activity,
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Bell,
  CheckCheck,
  CheckCircle2,
  Coins,
  FlaskConical,
  Power,
  Settings,
  ShieldCheck,
  Wallet,
} from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { notificationsApi, type NotificationItem } from "@/lib/api";
import { toCanonical } from "@/features/research/pilotRoutes";
import { cn } from "@/lib/utils";

type FilterMode = "all" | "unread";

function formatRelativeTime(iso: string | null): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return "Just now";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function itemSubline(item: NotificationItem): string {
  if (item.summary && item.summary.trim()) return item.summary.trim();
  const payload = item.payload || {};
  const subject = typeof payload.subject_label === "string" ? payload.subject_label : "";
  if (subject) return subject;
  const symbol = typeof payload.symbol === "string" ? payload.symbol : "";
  const botName = typeof payload.bot_name === "string" ? payload.bot_name : "";
  if (botName && symbol && !botName.includes(symbol)) return `${botName} · ${symbol}`;
  if (botName || symbol) return botName || symbol;
  if (item.event_type.startsWith("research.")) return "Research";
  if (item.event_type.startsWith("account.")) return "Account";
  return "Paper trading";
}

function itemActionLabel(item: NotificationItem): string {
  if (item.event_type.startsWith("research.")) return "View results";
  if (item.event_type.startsWith("account.")) return "View account";
  return "Inspect";
}

function EventIcon({ item }: { item: NotificationItem }) {
  const cls = "h-3.5 w-3.5 shrink-0";
  if (item.severity === "critical") return <AlertTriangle className={cn(cls, "text-[#FCA5A5]")} aria-hidden />;
  if (item.severity === "warning") return <AlertTriangle className={cn(cls, "text-[#FCD34D]")} aria-hidden />;
  if (item.severity === "recovery") return <CheckCircle2 className={cn(cls, "text-[#6EE7B7]")} aria-hidden />;
  switch (item.category) {
    case "research_completed":
      return <FlaskConical className={cn(cls, "text-[#A6ECC8]")} aria-hidden />;
    case "research_failed":
      return <AlertTriangle className={cn(cls, "text-[#FCD34D]")} aria-hidden />;
    case "account_credits":
      return <Coins className={cn(cls, "text-[#FAFAFA]/80")} aria-hidden />;
    case "account_notices":
      return <ShieldCheck className={cn(cls, "text-[#A6ECC8]")} aria-hidden />;
    case "buy_signals":
    case "no_buy_decisions":
      return <Activity className={cn(cls, "text-[#FAFAFA]/70")} aria-hidden />;
    case "position_opened":
      return <ArrowUpRight className={cn(cls, "text-[#FAFAFA]/80")} aria-hidden />;
    case "position_closed":
      return <ArrowDownRight className={cn(cls, "text-[#FAFAFA]/80")} aria-hidden />;
    case "capital_events":
      return <Wallet className={cn(cls, "text-[#FAFAFA]/70")} aria-hidden />;
    case "lifecycle_events":
      return <Power className={cn(cls, "text-[#FAFAFA]/70")} aria-hidden />;
    default:
      return <Bell className={cn(cls, "text-[#FAFAFA]/70")} aria-hidden />;
  }
}

export function NotificationCenter({
  triggerStyle,
  iconStyle,
  compact = false,
}: {
  triggerStyle?: CSSProperties;
  iconStyle?: CSSProperties;
  compact?: boolean;
}) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<FilterMode>("all");
  const [unreadCount, setUnreadCount] = useState<number>(0);
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyAll, setBusyAll] = useState(false);

  const refreshCount = useCallback(async () => {
    try {
      const res = await notificationsApi.unreadCount();
      setUnreadCount(Number(res.unread_count || 0));
    } catch {
      /* Notification failures must never disrupt the workspace shell */
    }
  }, []);

  const loadList = useCallback(
    async (offset = 0, append = false, mode: FilterMode = filter) => {
      if (append) setLoadingMore(true);
      else setLoading(true);
      setError(null);
      try {
        const res = await notificationsApi.list({
          limit: 20,
          offset,
          unread_only: mode === "unread",
        });
        setItems((prev) => (append ? [...prev, ...res.items] : res.items));
        setUnreadCount(Number(res.unread_count || 0));
        setHasMore(Boolean(res.has_more));
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not load notifications.");
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [filter],
  );

  // Gentle unread-count polling while tab is visible
  useEffect(() => {
    void refreshCount();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void refreshCount();
      }
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [refreshCount]);

  useEffect(() => {
    if (open) {
      void loadList(0, false, filter);
    }
  }, [open, filter, loadList]);

  const handleSelectItem = async (item: NotificationItem) => {
    if (!item.is_read) {
      setItems((prev) =>
        filter === "unread"
          ? prev.filter((n) => n.id !== item.id)
          : prev.map((n) => (n.id === item.id ? { ...n, is_read: true } : n)),
      );
      setUnreadCount((c) => Math.max(0, c - 1));
      try {
        const res = await notificationsApi.markRead(item.id);
        setUnreadCount(Number(res.unread_count || 0));
      } catch {
        /* Keep navigation responsive */
      }
    }
    setOpen(false);
    if (item.action_path && item.action_path.startsWith("/")) {
      navigate(toCanonical(item.action_path));
    }
  };

  const handleMarkOneRead = async (e: React.MouseEvent, item: NotificationItem) => {
    e.stopPropagation();
    if (item.is_read) return;
    setItems((prev) =>
      filter === "unread"
        ? prev.filter((n) => n.id !== item.id)
        : prev.map((n) => (n.id === item.id ? { ...n, is_read: true } : n)),
    );
    setUnreadCount((c) => Math.max(0, c - 1));
    try {
      const res = await notificationsApi.markRead(item.id);
      setUnreadCount(Number(res.unread_count || 0));
    } catch {
      void loadList(0, false, filter);
    }
  };

  const handleMarkAllRead = async () => {
    if (busyAll || unreadCount === 0) return;
    setBusyAll(true);
    try {
      const res = await notificationsApi.markAllRead();
      setItems((prev) => (filter === "unread" ? [] : prev.map((n) => ({ ...n, is_read: true }))));
      setUnreadCount(Number(res.unread_count || 0));
    } catch {
      void loadList(0, false, filter);
    } finally {
      setBusyAll(false);
    }
  };

  const badgeLabel = unreadCount > 99 ? "99+" : String(unreadCount);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={unreadCount > 0 ? `Notifications (${unreadCount} unread)` : "Notifications"}
          aria-haspopup="dialog"
          aria-expanded={open}
          style={compact ? undefined : triggerStyle}
          className={cn(
            "relative inline-flex items-center justify-center rounded-lg border border-white/25 bg-white/[0.04] text-white transition hover:border-white/40 hover:bg-white/[0.08] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/40",
            compact ? "h-11 w-11" : "px-2.5",
          )}
        >
          <Bell className={compact ? "h-4.5 w-4.5" : undefined} style={compact ? undefined : iconStyle} aria-hidden />
          {unreadCount > 0 ? (
            <span
              className="absolute -right-1 -top-1 inline-flex min-w-[1.1rem] items-center justify-center rounded-full bg-[#A6ECC8] px-1 text-[10px] font-semibold leading-[1.1rem] text-[#050505] tabular-nums"
              aria-hidden
            >
              {badgeLabel}
            </span>
          ) : null}
        </button>
      </PopoverTrigger>

      <PopoverContent
        align="end"
        sideOffset={8}
        className="z-50 w-[min(23rem,calc(100vw-1.5rem))] rounded-xl border border-[#2E2E2E] bg-[#0D0D0D] p-0 text-[#FAFAFA] shadow-2xl"
      >
        <div className="flex items-center justify-between gap-2 border-b border-[#2E2E2E] px-3.5 py-2.5">
          <div className="flex items-center gap-2">
            <span className="text-[13px] font-semibold tracking-tight text-[#FAFAFA]">Notifications</span>
            {unreadCount > 0 ? (
              <span className="rounded-full bg-white/[0.08] px-1.5 py-0.5 text-[11px] font-medium text-[#FAFAFA]/80 tabular-nums">
                {unreadCount}
              </span>
            ) : null}
          </div>
          <div className="flex items-center gap-1">
            {unreadCount > 0 ? (
              <button
                type="button"
                onClick={() => void handleMarkAllRead()}
                disabled={busyAll}
                className="inline-flex min-h-8 items-center gap-1 rounded-md px-2 text-[11.5px] text-[#FAFAFA]/65 transition hover:bg-white/[0.06] hover:text-[#FAFAFA] disabled:opacity-50"
                title="Mark all as read"
              >
                <CheckCheck className="h-3.5 w-3.5" aria-hidden />
                <span>Mark all read</span>
              </button>
            ) : null}
            <Link
              to="/account?tab=preferences#notifications"
              onClick={() => setOpen(false)}
              className="inline-flex h-8 w-8 items-center justify-center rounded-md text-[#FAFAFA]/60 transition hover:bg-white/[0.06] hover:text-[#FAFAFA]"
              aria-label="Notification preferences"
              title="Notification preferences"
            >
              <Settings className="h-3.5 w-3.5" aria-hidden />
            </Link>
          </div>
        </div>

        {/* All / Unread filter tabs */}
        <div className="flex items-center gap-1 border-b border-white/[0.06] px-3 py-1.5" role="tablist" aria-label="Notification filter">
          {(["all", "unread"] as const).map((mode) => {
            const active = filter === mode;
            return (
              <button
                key={mode}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setFilter(mode)}
                className={cn(
                  "inline-flex min-h-7 items-center gap-1.5 rounded-md px-2.5 text-[11.5px] font-medium transition",
                  active
                    ? "bg-white/[0.1] text-[#FAFAFA]"
                    : "text-[#FAFAFA]/55 hover:bg-white/[0.05] hover:text-[#FAFAFA]/85",
                )}
              >
                <span>{mode === "all" ? "All" : "Unread"}</span>
                {mode === "unread" && unreadCount > 0 ? (
                  <span className="tabular-nums text-[10.5px] text-[#A6ECC8]">{unreadCount}</span>
                ) : null}
              </button>
            );
          })}
        </div>

        <div className="max-h-[min(24rem,62dvh)] overflow-y-auto overscroll-contain">
          {loading && items.length === 0 ? (
            <div className="px-4 py-8 text-center text-[12.5px] text-[#FAFAFA]/55">Loading…</div>
          ) : error ? (
            <div className="space-y-2 px-4 py-6 text-center">
              <p className="text-[12.5px] text-[#FCA5A5]">{error}</p>
              <button
                type="button"
                onClick={() => void loadList(0, false, filter)}
                className="inline-flex min-h-9 items-center rounded-lg border border-[#2E2E2E] px-3 text-[12px] text-[#FAFAFA] hover:bg-white/[0.05]"
              >
                Try again
              </button>
            </div>
          ) : items.length === 0 ? (
            <div className="px-4 py-10 text-center">
              <p className="text-[13px] font-medium text-[#FAFAFA]/70">
                {filter === "unread" ? "No unread notifications" : "No notifications"}
              </p>
            </div>
          ) : (
            <ul className="divide-y divide-white/[0.06]">
              {items.map((item) => {
                const subline = itemSubline(item);
                const when = formatRelativeTime(item.occurred_at);
                return (
                  <li key={item.id}>
                    <div
                      role="button"
                      tabIndex={0}
                      onClick={() => void handleSelectItem(item)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          void handleSelectItem(item);
                        }
                      }}
                      className={cn(
                        "flex cursor-pointer items-start gap-2.5 px-3.5 py-2.5 transition hover:bg-white/[0.04] focus-visible:bg-white/[0.06] focus-visible:outline-none",
                        !item.is_read && "bg-white/[0.025]",
                      )}
                    >
                      <div className="mt-0.5">
                        <EventIcon item={item} />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-start justify-between gap-2">
                          <p
                            className={cn(
                              "truncate text-[12.5px] leading-snug",
                              item.is_read ? "font-normal text-[#FAFAFA]/75" : "font-medium text-[#FAFAFA]",
                            )}
                          >
                            {item.title}
                          </p>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <span className="text-[11px] tabular-nums text-[#FAFAFA]/45">{when}</span>
                            {!item.is_read ? (
                              <button
                                type="button"
                                onClick={(e) => void handleMarkOneRead(e, item)}
                                aria-label="Mark as read"
                                title="Mark as read"
                                className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full hover:bg-white/10"
                              >
                                <span className="h-2 w-2 rounded-full bg-[#A6ECC8]" />
                              </button>
                            ) : null}
                          </div>
                        </div>
                        <p className="mt-0.5 truncate text-[11.5px] text-[#FAFAFA]/55">{subline}</p>
                        {item.action_path ? (
                          <span className="mt-1 inline-block text-[11px] font-medium text-[#FAFAFA]/70 underline-offset-2 hover:text-[#FAFAFA]">
                            {itemActionLabel(item)}
                          </span>
                        ) : null}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          {hasMore ? (
            <div className="border-t border-white/[0.06] p-2 text-center">
              <button
                type="button"
                disabled={loadingMore}
                onClick={() => void loadList(items.length, true, filter)}
                className="inline-flex min-h-9 w-full items-center justify-center rounded-lg text-[12px] text-[#FAFAFA]/70 transition hover:bg-white/[0.05] hover:text-[#FAFAFA] disabled:opacity-50"
              >
                {loadingMore ? "Loading…" : "Show older"}
              </button>
            </div>
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}
