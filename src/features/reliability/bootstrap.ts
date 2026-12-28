/**
 * Bootstrap and async failure handling outside React render.
 * Does not escalate every console warning into a fatal state.
 */

import { buildDiagnostics, formatDiagnostics, isChunkLoadError } from "./diagnostics";

const BOOTSTRAP_FLAG = "data-convolve-bootstrap-failure";
let installed = false;
let lastShownAt = 0;

function showBootstrapOverlay(title: string, body: string, details: string) {
  if (typeof document === "undefined") return;
  const now = Date.now();
  if (now - lastShownAt < 4000) return;
  lastShownAt = now;

  const existing = document.querySelector(`[${BOOTSTRAP_FLAG}]`);
  if (existing) existing.remove();

  const root = document.getElementById("root");
  if (root && root.childElementCount === 0) {
    root.innerHTML = "";
  }

  const host = document.createElement("div");
  host.setAttribute(BOOTSTRAP_FLAG, "1");
  host.setAttribute("role", "alert");
  host.style.cssText =
    "position:fixed;inset:0;z-index:2147483000;background:#050505;color:#FAFAFA;padding:2rem 1.25rem;overflow:auto;font-family:Inter,ui-sans-serif,system-ui,-apple-system,Segoe UI,sans-serif;";
  host.innerHTML = `
    <div style="max-width:36rem;margin:0 auto;border:1px solid #2E2E2E;background:#0D0D0D;border-radius:12px;padding:1.25rem 1.35rem;">
      <p style="margin:0;font-size:12px;letter-spacing:0.06em;text-transform:uppercase;color:#FCD34D;">Application recovery</p>
      <h1 style="margin:0.75rem 0 0;font-size:1.25rem;font-weight:600;">${escapeHtml(title)}</h1>
      <p style="margin:0.75rem 0 0;font-size:14px;line-height:1.5;color:rgba(250,250,250,0.7);">${escapeHtml(body)}</p>
      <div style="display:flex;flex-wrap:wrap;gap:0.5rem;margin-top:1.25rem;">
        <button type="button" data-action="reload" style="min-height:44px;padding:0 1rem;border-radius:999px;border:none;background:#FAFAFA;color:#050505;font-size:13px;font-weight:600;cursor:pointer;">Reload application</button>
        <a href="/tools/run-log" style="display:inline-flex;align-items:center;min-height:44px;padding:0 1rem;border-radius:999px;border:1px solid #2E2E2E;color:#FAFAFA;font-size:13px;text-decoration:none;">Open Search Hub</a>
        <a href="/dashboard" style="display:inline-flex;align-items:center;min-height:44px;padding:0 1rem;border-radius:999px;border:1px solid #2E2E2E;color:#FAFAFA;font-size:13px;text-decoration:none;">Return to Overview</a>
      </div>
      <details style="margin-top:1rem;">
        <summary style="cursor:pointer;font-size:13px;color:rgba(250,250,250,0.7);">Technical details</summary>
        <pre style="margin:0.75rem 0 0;max-height:12rem;overflow:auto;padding:0.75rem;border-radius:8px;border:1px solid #2E2E2E;background:#141414;font-size:11px;white-space:pre-wrap;word-break:break-word;color:rgba(250,250,250,0.75);">${escapeHtml(details)}</pre>
      </details>
    </div>
  `;
  host.querySelector("[data-action=reload]")?.addEventListener("click", () => window.location.reload());
  document.body.appendChild(host);
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function shouldSurfaceUnhandled(error: unknown): boolean {
  if (isChunkLoadError(error)) return true;
  if (error instanceof Error) {
    const message = error.message.toLowerCase();
    if (message.includes("loading css chunk")) return true;
    if (message.includes("failed to fetch") && message.includes("module")) return true;
  }
  return false;
}

/** Install once from application bootstrap. */
export function installFrontendFailureHandlers(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;

  window.addEventListener("error", (event) => {
    if (!shouldSurfaceUnhandled(event.error ?? event.message)) return;
    const diagnostics = buildDiagnostics({
      level: "async",
      error: event.error ?? event.message,
      category: isChunkLoadError(event.error ?? event.message) ? "chunk_load" : "async_error",
    });
    showBootstrapOverlay(
      "We couldn't load this part of the application.",
      "A required interface module failed. Reload the application. This does not delete saved research by itself.",
      formatDiagnostics(diagnostics),
    );
  });

  window.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason;
    if (!shouldSurfaceUnhandled(reason)) return;
    const diagnostics = buildDiagnostics({
      level: "async",
      error: reason,
      category: isChunkLoadError(reason) ? "chunk_load" : "async_rejection",
    });
    showBootstrapOverlay(
      "We couldn't finish loading this page.",
      "An unexpected loading failure occurred. Reload the application. Retrying does not start a new computation.",
      formatDiagnostics(diagnostics),
    );
  });
}

export function mountBootstrapFailure(error: unknown): void {
  const diagnostics = buildDiagnostics({
    level: "bootstrap",
    error,
    category: "bootstrap",
  });
  showBootstrapOverlay(
    "Convolve could not start.",
    "The application failed while initialising. Reload the page. If the problem continues, return later.",
    formatDiagnostics(diagnostics),
  );
}
