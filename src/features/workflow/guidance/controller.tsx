import { useEffect, useRef } from "react";
import { useSyncExternalStore } from "react";
import { useAuth } from "@/context/AuthContext";
import { useAssistance } from "@/features/assistance/store";
import { getEntryOverlayOpen, subscribeEntryOverlay } from "@/features/entry/pending";
import { useExplainStore } from "@/features/help/ExplainMode";
import { computationOccupies, isActiveComputation, presentGuidance, guidanceLane, retainedShown, type GuidanceOffer } from "./logic";
import { guidanceBlocked, terminalBlocked, useConfigurationIdle, useGuidanceFocus, useObservedComputation } from "./idle";
import { claimGuidance, dismissedMap, releaseGuidance, terminalMap, useGuidanceStore } from "./store";
import { pendingDraft, pendingFromDraft, readObserved, readPending, rememberObserved, rememberPending, researchDestination, writeObserved, writePending } from "../continuity";
import { composeTerminal, earnedTerminal, presentTerminal } from "./terminal";

/** The open instrument publishes the decisions that are actually present. The shell shows at most one. */
export function useConfigurationGuidance(offer: GuidanceOffer) {
  const key = JSON.stringify(offer);
  useEffect(() => {
    const owned = claimGuidance(offer);
    return () => releaseGuidance(owned);
    // key is the offer snapshot.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
}

export function ConfigurationGuidanceController() {
  const { user } = useAuth();
  const accountId = user?.id ?? null;
  const registration = useGuidanceStore((state) => state.registration);
  const revision = useGuidanceStore((state) => state.dismissalRevision);
  const holdRunId = useGuidanceStore((state) => state.holdRunId);
  const topicId = useGuidanceStore((state) => state.topicId);
  const setShown = useGuidanceStore((state) => state.setShown);
  const entry = useSyncExternalStore(subscribeEntryOverlay, getEntryOverlayOpen, () => false);
  const assistanceOpen = useAssistance((state) => state.open);
  const explainOn = useExplainStore((state) => state.on);
  const explainSelected = useExplainStore((state) => state.selected);
  const overlay = entry || assistanceOpen || explainOn || Boolean(explainSelected);
  const offer = registration?.offer;
  const computation = offer?.computation ?? null;
  const occupies = computationOccupies(computation?.status);
  const watchId = accountId && isActiveComputation(computation?.status) && !computation?.fixture ? computation?.runId ?? null : null;
  const observed = useObservedComputation(watchId);
  const ready = Boolean(computation?.fixture && isActiveComputation(computation.status)) || observed;
  const dismissed = dismissedMap(accountId);
  const configCandidate = offer?.active ? presentGuidance({
    items: offer.items,
    dismissed,
    configurationIdle: true,
    computationOccupies: false,
    computationReady: false,
    holdRunId: null,
    topicId: null,
  }) : null;
  const idle = useConfigurationIdle(Boolean(accountId && configCandidate && !occupies && !overlay), accountId ?? "");
  const idleRef = useRef(idle);
  idleRef.current = idle;
  const focusRevision = useGuidanceFocus();
  const acceptTerminal = useGuidanceStore((state) => state.acceptTerminal);
  const setShownTerminal = useGuidanceStore((state) => state.setShownTerminal);
  const clearTerminal = useGuidanceStore((state) => state.clearTerminal);
  const terminalQueue = useGuidanceStore((state) => state.terminalQueue);
  const holdReturns = useGuidanceStore((state) => state.holdReturns);
  const watched = useRef<{ account: string | null; ids: Set<string> }>({ account: null, ids: new Set() });
  const coveredReturn = useRef<string | null>(null);

  useEffect(() => {
    if (watched.current.account !== accountId) {
      watched.current = { account: accountId, ids: new Set() };
      coveredReturn.current = null;
      clearTerminal();
      return;
    }
    const computation = offer?.computation ?? null;
    const draft = offer?.terminal ?? null;
    if (computation?.runId && isActiveComputation(computation.status) && !computation.fixture) {
      watched.current.ids.add(computation.runId);
      const instrument = draft?.instrument ?? offer?.items[0]?.instrument ?? null;
      const route = researchDestination(window.location.pathname, window.location.search);
      if (accountId && instrument && route && !readObserved(accountId).some((item) => item.runId === computation.runId)) {
        writeObserved(accountId, rememberObserved(readObserved(accountId), {
          runId: computation.runId,
          instrument,
          route,
          observedAt: Date.now(),
        }));
      }
    }
    if (!draft || !accountId) return;
    const preview = import.meta.env.DEV && draft.preview === true;
    const created = draft.origin === "created";
    const transition = Boolean(
      computation
      && computation.runId === draft.runId
      && computation.status === draft.status
      && earnedTerminal({ watchedActive: watched.current.ids.has(computation.runId), status: computation.status }),
    );
    if (!preview && !created && !transition) return;
    const event = composeTerminal(draft, Date.now());
    acceptTerminal(event);
    if (!draft.preview) {
      const ref = pendingFromDraft(draft, event.id, event.observedAt);
      if (ref) writePending(accountId, rememberPending(readPending(accountId), ref));
    }
  }, [offer, accountId, acceptTerminal, clearTerminal]);

  useEffect(() => {
    if (!accountId) return;
    const acknowledged = terminalMap(accountId);
    for (const ref of readPending(accountId)) {
      if (ref.id in acknowledged) continue;
      acceptTerminal(composeTerminal(pendingDraft(ref), ref.observedAt));
    }
  }, [accountId, acceptTerminal]);

  useEffect(() => {
    if (!accountId) {
      setShownTerminal(null);
      return;
    }
    const queue = holdReturns
      ? terminalQueue.filter((event) => !event.draft.returned)
      : coveredReturn.current
        ? terminalQueue.filter((event) => !event.draft.returned || event.id === coveredReturn.current)
        : terminalQueue;
    const next = presentTerminal({
      queue,
      acknowledged: terminalMap(accountId),
      blocked: terminalBlocked(entry, explainOn || Boolean(explainSelected)),
    });
    if (next?.draft.returned) coveredReturn.current = next.id;
    setShownTerminal(next);
  }, [accountId, terminalQueue, holdReturns, revision, entry, explainOn, explainSelected, focusRevision, setShownTerminal]);

  useEffect(() => {
    if (!offer?.active || !accountId || overlay || guidanceBlocked()) {
      setShown(null);
      return;
    }
    const choice = presentGuidance({
      items: offer.items,
      dismissed: dismissedMap(accountId),
      configurationIdle: idleRef.current,
      computationOccupies: occupies,
      computationReady: ready,
      holdRunId,
      topicId,
    });
    if (occupies) {
      setShown(choice);
      return;
    }
    const shown = useGuidanceStore.getState().shown;
    if (!choice) {
      if (shown && guidanceLane(shown) === "configuration") setShown(retainedShown(shown, offer.items));
      return;
    }
    if (!idleRef.current) {
      if (shown && (shown.id !== choice.id || shown.contextKey !== choice.contextKey)) setShown(null);
      return;
    }
    setShown(choice);
  }, [offer, idle, overlay, accountId, revision, ready, occupies, holdRunId, topicId, focusRevision, setShown]);

  return null;
}
