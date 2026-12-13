import { useEffect, useRef, useState, type ReactNode } from "react";
import { Notice } from "@/features/account/ui";
import { useAuth } from "@/context/AuthContext";
import { fetchApi, StaleSessionError } from "@/lib/api";
import { captureSession, sessionOwns } from "@/session/lifecycle";
import { useSessionGeneration } from "@/session/useSession";
import {
  adminPermissionRequest,
  currentAdminGeneration,
  rememberAdminPermission,
  settledAdminPermission,
  subscribeAdminPermission,
  type AdminPermission,
} from "./permission";

export type { AdminPermission };

async function readPermission(): Promise<AdminPermission | "stale"> {
  const stamp = captureSession();
  try {
    const res = await fetchApi("/api/me");
    if (!sessionOwns(stamp)) return "stale";
    if (res.status === 401 || res.status === 403 || !res.ok) return "failed";
    const body = (await res.json()) as { is_admin?: boolean };
    return body.is_admin === true ? "authorized" : "unauthorized";
  } catch (error) {
    if (!sessionOwns(stamp) || error instanceof StaleSessionError) return "stale";
    if (error instanceof DOMException && error.name === "AbortError") return "stale";
    return "failed";
  }
}

/**
 * Server administrator status for the current session.
 * A failed or rejected request is not stored, so a later session can ask again.
 */
export function useAdminPermission(): AdminPermission {
  const { session, loading } = useAuth();
  const userId = session?.user?.id ?? null;
  const token = session?.access_token ?? null;
  const generation = useSessionGeneration();
  const [permission, setPermission] = useState<AdminPermission>("unknown");
  const [epoch, setEpoch] = useState(0);
  const [failure, setFailure] = useState(0);
  const tokenRef = useRef(token);
  tokenRef.current = token;
  const previousToken = useRef(token);

  useEffect(() => subscribeAdminPermission(() => setEpoch((n) => n + 1)), []);

  useEffect(() => {
    const prior = previousToken.current;
    previousToken.current = token;
    if (!prior || !token || prior === token) return;
    if (permission === "failed") setFailure((n) => n + 1);
  }, [token, permission]);

  useEffect(() => {
    if (loading) {
      setPermission("unknown");
      return;
    }
    if (!userId || !tokenRef.current) {
      setPermission("unauthorized");
      return;
    }
    const gen = currentAdminGeneration();
    const remembered = settledAdminPermission();
    if (remembered && remembered.userId === userId && remembered.generation === gen) {
      setPermission(remembered.state);
      return;
    }
    let live = true;
    const started = tokenRef.current;
    setPermission("loading");
    void adminPermissionRequest(userId, gen, () => readPermission()).then((state) => {
      if (!live || gen !== currentAdminGeneration() || state === "stale") return;
      if (state === "failed" && tokenRef.current && tokenRef.current !== started) {
        setFailure((n) => n + 1);
        return;
      }
      if (state === "authorized" || state === "unauthorized") {
        rememberAdminPermission({ userId, token: started, generation: gen, state });
      }
      setPermission(state);
    });
    return () => {
      live = false;
    };
  }, [loading, userId, generation, epoch, failure]);

  return permission;
}

/** True only after this session's server check has authorized the account. */
export function useIsAdmin(): boolean {
  return useAdminPermission() === "authorized";
}

export type AdminAccess = "loading" | "admin" | "denied" | "unavailable";

/**
 * Server administrator status for callers that still want a gate word.
 * Local development is not an administrator.
 */
export function useAdminAccess(): AdminAccess {
  const permission = useAdminPermission();
  if (permission === "authorized") return "admin";
  if (permission === "unauthorized") return "denied";
  if (permission === "failed") return "unavailable";
  return "loading";
}

export type ArchiveAccess = "loading" | "open" | "closed" | "unavailable";

/**
 * Archived interfaces. A local development build may open them without making that
 * visitor an administrator. Production opens them only for an authorized administrator.
 */
export function useArchiveAccess(): ArchiveAccess {
  const permission = useAdminPermission();
  if (import.meta.env.DEV) return "open";
  if (permission === "authorized") return "open";
  if (permission === "unauthorized") return "closed";
  if (permission === "failed") return "unavailable";
  return "loading";
}

/** Renders administrative UI only after the server has authorized this session. */
export function AdminOnly({ children }: { children: ReactNode }) {
  const permission = useAdminPermission();
  if (permission === "authorized") return <>{children}</>;
  if (permission === "failed") {
    return <Notice kind="error">Administrator access could not be checked. Refresh and try again.</Notice>;
  }
  if (permission === "unauthorized") {
    return <Notice kind="error">This page is only available to the administrator.</Notice>;
  }
  return <p className="text-sm text-white/55">Checking access…</p>;
}
