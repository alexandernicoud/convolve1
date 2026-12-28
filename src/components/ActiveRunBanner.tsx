import { useEffect, useState, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ChevronRight, ChevronDown, Play, CheckCircle, XCircle, Clock, X, ExternalLink } from 'lucide-react';
import { useRunsStore } from '@/state/runsStore';
import { readAccountValue, removeAccountValue, writeAccountValue } from '@/session/accountStorage';
import { getSessionUserId, registerSessionReset } from '@/session/lifecycle';
import { useHeaderReveal } from '@/context/HeaderRevealContext';
import { cancelAnyRun } from '@/lib/api';
import { toast } from '@/hooks/use-toast';
import { useSmoothProgress } from '@/lib/smoothProgress';

const LIVE_POLL_MS = 5000;
const TERMINAL = new Set(['succeeded', 'failed', 'cancelled', 'interrupted']);

const DISMISSED = 'dismissed-runs';
const NOTIFIED_TERMINAL = 'notified-terminal-runs';

function readNotifiedTerminalRuns(): Set<string> {
  const userId = getSessionUserId();
  if (!userId) return new Set();
  try {
    const stored = readAccountValue(userId, NOTIFIED_TERMINAL, "session");
    const parsed = stored ? JSON.parse(stored) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

function rememberNotifiedTerminalRun(runId: string): void {
  const userId = getSessionUserId();
  if (!userId) return;
  try {
    const next = readNotifiedTerminalRuns();
    next.add(runId);
    // Keep bounded to the most recent 200 terminal run IDs per session.
    const trimmed = Array.from(next).slice(-200);
    writeAccountValue(userId, NOTIFIED_TERMINAL, JSON.stringify(trimmed), "session");
  } catch {
    /* ignore */
  }
}

function RunProgress({ runId, progress, labelClassName }: { runId: string; progress: number; labelClassName: string }) {
  const shown = useSmoothProgress(progress, { key: runId });
  return (
    <>
      <div className="h-1.5 w-24 overflow-hidden rounded-full bg-white/20">
        <div className="h-full rounded-full bg-white transition-[width] duration-300 ease-out" style={{ width: `${Math.max(3, shown * 100)}%` }} />
      </div>
      <span className={labelClassName}>{Math.round(shown * 100)}%</span>
    </>
  );
}

const getDismissedRuns = (): string[] => {
  const userId = getSessionUserId();
  if (!userId) return [];
  try {
    const stored = readAccountValue(userId, DISMISSED, "session");
    return stored ? JSON.parse(stored) : [];
  } catch {
    return [];
  }
};

const setDismissedRuns = (runIds: string[]) => {
  const userId = getSessionUserId();
  if (!userId) return;
  try {
    writeAccountValue(userId, DISMISSED, JSON.stringify(runIds), "session");
  } catch (error) {
    console.warn('Failed to save dismissed runs:', error);
  }
};

registerSessionReset("dismissed-runs", ({ previousUserId }) => {
  removeAccountValue(previousUserId, DISMISSED, "session");
  removeAccountValue(previousUserId, NOTIFIED_TERMINAL, "session");
});

const addDismissedRun = (runId: string) => {
  const dismissed = getDismissedRuns();
  if (!dismissed.includes(runId)) {
    setDismissedRuns([...dismissed, runId]);
  }
};

const getToolLabel = (tool: string) => {
  switch (tool) {
    case 'labeling-optimizer':
      return 'Labeling Optimizer';
    case 'training-chart-generator':
      return 'Chart Generator';
    case 'trainer':
      return 'CNN Trainer';
    case 'analysis':
      return 'CNN Analysis';
    case 'testdata':
      return 'Test Dataset';
    case 'backtester':
      return 'Backtester';
    default:
      return tool;
  }
};

const removeDismissedRun = (runId: string) => {
  const dismissed = getDismissedRuns();
  setDismissedRuns(dismissed.filter(id => id !== runId));
};

export default function ActiveRunBanner() {
  const { runsById, activeRunIds } = useRunsStore();
  const { compactShellTopPx } = useHeaderReveal();
  const [isExpanded, setIsExpanded] = useState(false);
  const [dismissedRunIds, setDismissedRunIds] = useState<string[]>(getDismissedRuns());
  const progressStuckTimers = useRef<Map<string, NodeJS.Timeout>>(new Map());
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const getRunRoute = useRunsStore((s) => s.getRunRoute);

  // Get visible (non-dismissed) active runs; a run's own page already shows its progress.
  const visibleRuns = activeRunIds
    .map(runId => runsById[runId])
    .filter(run => run && run.status === 'running' && !dismissedRunIds.includes(run.id))
    .filter(run => getRunRoute(run).split('?')[0] !== pathname)
    .sort((a, b) => (b.updated_at || 0) - (a.updated_at || 0));

  // Keep live runs fresh between the app-wide reconcile passes.
  const liveIds = activeRunIds
    .filter(id => runsById[id]?.status === 'running' || runsById[id]?.status === 'queued')
    .join(',');
  useEffect(() => {
    if (!liveIds) return;
    const ids = liveIds.split(',');
    const timer = setInterval(() => {
      if (document.hidden) return;
      ids.forEach(id => void useRunsStore.getState().refreshRun(id));
    }, LIVE_POLL_MS);
    return () => clearInterval(timer);
  }, [liveIds]);

  // Announce runs that finish while the user is elsewhere (at most once per run ID).
  const lastStatus = useRef<Record<string, string>>({});
  const notifiedIds = useRef<Set<string>>(readNotifiedTerminalRuns());
  useEffect(() => {
    const ids = new Set([...activeRunIds, ...Object.keys(lastStatus.current)]);
    ids.forEach(id => {
      const run = runsById[id];
      if (!run) return;
      const prev = lastStatus.current[id];
      if (
        prev &&
        !TERMINAL.has(prev) &&
        TERMINAL.has(run.status) &&
        !notifiedIds.current.has(id) &&
        getRunRoute(run).split('?')[0] !== pathname
      ) {
        notifiedIds.current.add(id);
        rememberNotifiedTerminalRun(id);
        const route = getRunRoute(run);
        toast({
          title: `${getToolLabel(run.tool)} ${run.status === 'succeeded' ? 'finished' : run.status}`,
          description: run.status === 'failed' ? run.message || 'Open the run for details.' : 'Open the run to see the results.',
          variant: run.status === 'failed' ? 'destructive' : undefined,
          onClick: () => navigate(route),
        });
      }
      if (TERMINAL.has(run.status)) {
        notifiedIds.current.add(id);
        delete lastStatus.current[id];
      } else {
        lastStatus.current[id] = run.status;
      }
    });
  }, [runsById, activeRunIds, pathname, getRunRoute, navigate]);

  // Track progress changes to detect stuck progress
  useEffect(() => {
    const now = Date.now();

    visibleRuns.forEach(run => {
      const timerKey = `progress_${run.id}`;
      const existingTimer = progressStuckTimers.current.get(timerKey);

      if (existingTimer) {
        clearTimeout(existingTimer);
      }

      // Set timer to mark progress as stuck after 3 seconds of no change
      const timer = setTimeout(() => {
        // Force re-render to show indeterminate animation
        setDismissedRunIds(prev => [...prev]); // Trigger re-render
      }, 3000);

      progressStuckTimers.current.set(timerKey, timer);
    });

    // Cleanup timers for runs that are no longer visible
    progressStuckTimers.current.forEach((timer, key) => {
      const runId = key.replace('progress_', '');
      if (!visibleRuns.find(run => run.id === runId)) {
        clearTimeout(timer);
        progressStuckTimers.current.delete(key);
      }
    });

    return () => {
      progressStuckTimers.current.forEach(timer => clearTimeout(timer));
      progressStuckTimers.current.clear();
    };
  }, [visibleRuns.map(run => `${run.id}_${run.progress}_${run.updated_at}`).join('|')]);

  // Cleanup dismissed runs when they complete
  useEffect(() => {
    activeRunIds.forEach(runId => {
      const run = runsById[runId];
      if (run && run.status !== 'running' && dismissedRunIds.includes(runId)) {
        removeDismissedRun(runId);
        setDismissedRunIds(prev => prev.filter(id => id !== runId));
      }
    });
  }, [activeRunIds, runsById, dismissedRunIds]);

  const handleDismiss = () => {
    // Add all currently visible runs to dismissed list
    visibleRuns.forEach(run => addDismissedRun(run.id));
    setDismissedRunIds(prev => [...prev, ...visibleRuns.map(run => run.id)]);
  };

  const [cancellingIds, setCancellingIds] = useState<string[]>([]);

  const handleCancelRun = async (runId: string, e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (cancellingIds.includes(runId)) return;
    setCancellingIds((prev) => [...prev, runId]);
    try {
      await cancelAnyRun(runId);
      useRunsStore.getState().updateRun(runId, {
        status: 'cancelled',
        progress: 0,
        stage: 'cancelled',
        message: 'Cancelled by user',
      });
    } catch (err) {
      console.error('Failed to cancel run', err);
    } finally {
      setCancellingIds((prev) => prev.filter((id) => id !== runId));
    }
  };

  const handleRunClick = (runId: string) => {
    const run = useRunsStore.getState().runsById[runId];
    const href = run
      ? useRunsStore.getState().getRunRoute(run)
      : `/tools/run-log?highlight=${encodeURIComponent(runId)}`;
    navigate(href);
  };

  // Add shimmer animation styles
  useEffect(() => {
    const style = document.createElement('style');
    style.textContent = `
      @keyframes shimmer {
        0% { background-position: -200% 0; }
        100% { background-position: 200% 0; }
      }
      .shimmer-animation {
        animation: shimmer 1.5s ease-in-out infinite;
        background-size: 200% 100%;
      }
    `;
    document.head.appendChild(style);
    return () => {
      document.head.removeChild(style);
    };
  }, []);

  // Don't render if no visible runs
  if (visibleRuns.length === 0) {
    return null;
  }

  const getStatusIcon = (status: string) => {
    switch (status) {
      case 'running':
        return <Play className="w-4 h-4 text-white animate-pulse" />;
      case 'succeeded':
        return <CheckCircle className="w-4 h-4 text-[#e5e5e5]" />;
      case 'failed':
        return <XCircle className="w-4 h-4 text-red-400" />;
      case 'queued':
        return <Clock className="w-4 h-4 text-yellow-400" />;
      default:
        return <Play className="w-4 h-4 text-gray-400" />;
    }
  };

  const getStatusText = (run: any) => {
    if (run.status === 'succeeded') {
      return 'Completed — click to view results';
    }
    if (run.status === 'failed') {
      return 'Failed — click to view details';
    }
    if (run.status === 'running') {
      return run.stage || run.message || 'Running...';
    }
    if (run.status === 'queued') {
      return 'Queued';
    }
    return run.stage || run.message || 'Processing...';
  };

  const CollapsedView = () => (
    <div className="flex items-center justify-between text-white">
      {/* Left: Status and count */}
      <div className="flex items-center gap-3">
        <div className="relative">
          <Play className="w-4 h-4 text-white animate-pulse" />
          <div className="absolute -top-1 -right-1 w-2 h-2 bg-white rounded-full animate-ping" />
        </div>
        {visibleRuns.length === 1 ? (
          <button
            type="button"
            onClick={() => handleRunClick(visibleRuns[0].id)}
            className="flex items-center gap-2 rounded transition hover:text-white/80"
            title="Open run"
          >
            <span className="font-medium">{getToolLabel(visibleRuns[0].tool)}</span>
            <span className="text-white/70 text-sm">{visibleRuns[0].id.slice(-8)}</span>
            <ExternalLink className="h-3.5 w-3.5 text-white/50" />
          </button>
        ) : (
          <span className="font-medium">{`${visibleRuns.length} processes running`}</span>
        )}
      </div>

      {/* Center: Status text */}
      <div className="flex-1 text-center text-sm text-white/90">
        {visibleRuns.length === 1
          ? getStatusText(visibleRuns[0])
          : `${visibleRuns.length} active processes`
        }
      </div>

      {/* Right: Progress and actions */}
      <div className="flex items-center gap-3">
        {visibleRuns.length === 1 && visibleRuns[0].status === 'running' && (
          <>
            <RunProgress runId={visibleRuns[0].id} progress={visibleRuns[0].progress} labelClassName="text-sm font-medium min-w-[3ch]" />
            <button
              type="button"
              onClick={(e) => handleCancelRun(visibleRuns[0].id, e)}
              disabled={cancellingIds.includes(visibleRuns[0].id)}
              className="rounded-md border border-white/20 px-2 py-0.5 text-xs font-medium text-white/85 transition hover:bg-white/10 disabled:opacity-50"
              title="Cancel run"
            >
              {cancellingIds.includes(visibleRuns[0].id) ? 'Stopping…' : 'Cancel'}
            </button>
          </>
        )}
        <button
          onClick={() => setIsExpanded(!isExpanded)}
          className="p-1 hover:bg-white/10 rounded transition-colors"
        >
          {isExpanded ? (
            <ChevronDown className="w-4 h-4 text-white/70" />
          ) : (
            <ChevronRight className="w-4 h-4 text-white/70" />
          )}
        </button>
        <button
          onClick={handleDismiss}
          className="p-1 hover:bg-white/10 rounded transition-colors"
          title="Hide banner"
        >
          <X className="w-4 h-4 text-white/70 hover:text-white" />
        </button>
      </div>
    </div>
  );

  const ExpandedView = () => (
    <div className="space-y-3">
      {/* Header */}
      <div className="flex items-center justify-between text-white">
        <div className="flex items-center gap-2">
          <div className="relative">
            <Play className="w-4 h-4 text-white animate-pulse" />
            <div className="absolute -top-1 -right-1 w-2 h-2 bg-white rounded-full animate-ping" />
          </div>
          <span className="font-medium">{visibleRuns.length} processes running</span>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setIsExpanded(false)}
            className="p-1 hover:bg-white/10 rounded transition-colors"
          >
            <ChevronDown className="w-4 h-4 text-white/70" />
          </button>
          <button
            onClick={handleDismiss}
            className="p-1 hover:bg-white/10 rounded transition-colors"
            title="Hide banner"
          >
            <X className="w-4 h-4 text-white/70 hover:text-white" />
          </button>
        </div>
      </div>

      {/* Run list */}
      <div className="space-y-2">
        {visibleRuns.map(run => (
          <div
            key={run.id}
            onClick={() => handleRunClick(run.id)}
            className="flex items-center justify-between p-3 bg-white/5 rounded-lg hover:bg-white/10 transition-colors cursor-pointer border border-white/5 hover:border-white/10"
          >
            {/* Left: Status and tool */}
            <div className="flex items-center gap-3">
              {getStatusIcon(run.status)}
              <div>
                <div className="font-medium text-white text-sm">
                  {getToolLabel(run.tool)}
                </div>
                <div className="text-white/60 text-xs">
                  {run.display_name || run.auto_name || `${getToolLabel(run.tool)} · ${run.id.slice(-8)}`}
                </div>
              </div>
            </div>

            {/* Center: Status text */}
            <div className="flex-1 text-center text-sm text-white/80">
              {getStatusText(run)}
            </div>

            {/* Right: Progress and action */}
            <div className="flex items-center gap-3">
              {run.status === 'running' && (
                <>
                  <RunProgress runId={run.id} progress={run.progress} labelClassName="text-sm font-medium min-w-[3ch] text-white/90" />
                  <button
                    type="button"
                    onClick={(e) => handleCancelRun(run.id, e)}
                    disabled={cancellingIds.includes(run.id)}
                    className="rounded-md border border-white/20 px-2 py-0.5 text-xs font-medium text-white/85 transition hover:bg-white/10 disabled:opacity-50"
                    title="Cancel run"
                  >
                    {cancellingIds.includes(run.id) ? 'Stopping…' : 'Cancel'}
                  </button>
                </>
              )}
              <ExternalLink className="w-4 h-4 text-white/70" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );

  return (
    <div
      className="fixed left-0 right-0 z-[45] border-b border-white/10 bg-black/90 shadow-lg backdrop-blur-md transition-[top] duration-200 ease-out hover:shadow-xl"
      style={{ top: compactShellTopPx }}
    >
      <div className="container-aligned">
        <div className="py-4">
          {isExpanded ? <ExpandedView /> : <CollapsedView />}
        </div>
      </div>

    </div>
  );
}


