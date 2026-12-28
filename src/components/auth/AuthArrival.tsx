import { useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "@/context/AuthContext";
import { authContinuation, parseOAuthCallbackError, urlHasAuthCallbackParams } from "@/lib/authRedirect";
import { markInteractiveAuth } from "@/features/entry/pending";

/**
 * Sends a session that arrived on a public page, usually `/`, to its validated destination.
 * A normal refresh has no auth parameters, so it stays on the current route.
 */
export function AuthArrival() {
  const { session, loading } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const captured = useRef<{ destination: string; error: string | null } | null | undefined>(undefined);
  if (captured.current === undefined) {
    const search = typeof window === "undefined" ? location.search : window.location.search;
    const hash = typeof window === "undefined" ? location.hash : window.location.hash;
    if (!urlHasAuthCallbackParams(search, hash) || location.pathname === "/auth/callback") {
      captured.current = null;
    } else {
      const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
      captured.current = {
        destination: authContinuation(params.get("next")),
        error: parseOAuthCallbackError(search, hash),
      };
    }
  }
  const handled = useRef(false);

  useEffect(() => {
    const arrival = captured.current;
    if (!arrival || handled.current || loading) return;
    if (location.pathname === "/auth/callback") return;
    if (session) {
      handled.current = true;
      if (session.user?.id) markInteractiveAuth(session.user.id, arrival.destination);
      navigate(arrival.destination, { replace: true });
      return;
    }
    if (!arrival.error) return;
    handled.current = true;
    navigate(`/login?next=${encodeURIComponent(arrival.destination)}&error=${encodeURIComponent(arrival.error)}`, { replace: true });
  }, [loading, session, location.pathname, navigate]);

  return null;
}
