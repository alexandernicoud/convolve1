/**
 * Sanitised diagnostics for frontend rendering failures.
 * Never include tokens, credentials, or environment secrets.
 */

export type FailureLevel = "root" | "route" | "component" | "bootstrap" | "async";

export type FailureDiagnostics = {
  referenceId: string;
  timestamp: string;
  level: FailureLevel;
  category: string;
  message: string;
  route: string | null;
  instrument: string | null;
  researchId: string | null;
  componentStack: string | null;
  name: string | null;
};

const SENSITIVE = /(authorization|bearer|cookie|password|secret|token|api[_-]?key|refresh[_-]?token|access[_-]?token)/i;

export function newReferenceId(): string {
  const stamp = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 8);
  return `fe-${stamp}-${rand}`;
}

export function sanitizeText(value: string, max = 800): string {
  const lines = value
    .split("\n")
    .map((line) => (SENSITIVE.test(line) ? "[redacted]" : line))
    .join("\n");
  return lines.length > max ? `${lines.slice(0, max)}…` : lines;
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return sanitizeText(error.message, 400);
  if (typeof error === "string" && error.trim()) return sanitizeText(error, 400);
  return "Unexpected rendering failure";
}

export function errorName(error: unknown): string | null {
  if (error instanceof Error && error.name) return sanitizeText(error.name, 80);
  return null;
}

export function inferInstrument(pathname: string | null): string | null {
  if (!pathname) return null;
  if (pathname.startsWith("/tools/generator")) return "Generator";
  if (pathname.startsWith("/tools/trainer") || pathname.startsWith("/products/trainer")) return "Trainer";
  if (pathname.startsWith("/tools/optimizer") || pathname.startsWith("/products/labeling")) return "Labeling Optimizer";
  if (pathname.startsWith("/tools/analysis") || pathname.startsWith("/products/trainer/analysis")) return "Analysis";
  if (pathname.startsWith("/tools/backtester")) return "Backtester";
  if (pathname.startsWith("/tools/improve")) return "Improve";
  if (pathname.startsWith("/tools/deploy/fleet")) return "Fleet";
  if (pathname.startsWith("/tools/deploy")) return "Deploy";
  if (pathname.startsWith("/tools/run-log")) return "Search Hub";
  if (pathname.startsWith("/dashboard")) return "Overview";
  if (pathname.startsWith("/account")) return "Account";
  return null;
}

export function inferResearchId(pathname: string | null, search: string | null): string | null {
  if (!pathname) return null;
  const run = pathname.match(/\/(?:runs|results|run)\/([^/?#]+)/);
  if (run?.[1]) return decodeURIComponent(run[1]);
  if (search) {
    const params = new URLSearchParams(search.startsWith("?") ? search : `?${search}`);
    for (const key of ["datasetId", "generatorRun", "runId", "modelId", "sessionId"]) {
      const value = params.get(key)?.trim();
      if (value) return value;
    }
  }
  return null;
}

export function buildDiagnostics(input: {
  level: FailureLevel;
  error: unknown;
  componentStack?: string | null;
  route?: string | null;
  search?: string | null;
  instrument?: string | null;
  researchId?: string | null;
  category?: string;
}): FailureDiagnostics {
  const route = input.route ?? (typeof window !== "undefined" ? window.location.pathname : null);
  const search = input.search ?? (typeof window !== "undefined" ? window.location.search : null);
  return {
    referenceId: newReferenceId(),
    timestamp: new Date().toISOString(),
    level: input.level,
    category: input.category ?? "frontend_render",
    message: errorMessage(input.error),
    route,
    instrument: input.instrument ?? inferInstrument(route),
    researchId: input.researchId ?? inferResearchId(route, search),
    componentStack: input.componentStack ? sanitizeText(input.componentStack, 1200) : null,
    name: errorName(input.error),
  };
}

export function formatDiagnostics(diagnostics: FailureDiagnostics): string {
  const lines = [
    `reference: ${diagnostics.referenceId}`,
    `timestamp: ${diagnostics.timestamp}`,
    `level: ${diagnostics.level}`,
    `category: ${diagnostics.category}`,
    `message: ${diagnostics.message}`,
    diagnostics.name ? `name: ${diagnostics.name}` : null,
    diagnostics.route ? `route: ${diagnostics.route}` : null,
    diagnostics.instrument ? `instrument: ${diagnostics.instrument}` : null,
    diagnostics.researchId ? `research: ${diagnostics.researchId}` : null,
    diagnostics.componentStack ? `componentStack:\n${diagnostics.componentStack}` : null,
  ].filter(Boolean);
  return lines.join("\n");
}

export async function copyDiagnostics(diagnostics: FailureDiagnostics): Promise<boolean> {
  const text = formatDiagnostics(diagnostics);
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through */
  }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.left = "-9999px";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

export function isChunkLoadError(error: unknown): boolean {
  const message = errorMessage(error).toLowerCase();
  const name = (errorName(error) || "").toLowerCase();
  return (
    name.includes("chunkloaderror") ||
    message.includes("failed to fetch dynamically imported module") ||
    message.includes("loading chunk") ||
    message.includes("error loading dynamically imported module")
  );
}
