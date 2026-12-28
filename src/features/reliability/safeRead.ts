/**
 * Bounded retries for safe retrieval (GET) only.
 * Never use for training/generation/backtest/analysis/improve starts or other mutations.
 */

export type SafeReadOptions = {
  /** Max attempts including the first try. Default 2 (one retry). */
  attempts?: number;
  /** Initial backoff in ms. Default 400. */
  backoffMs?: number;
  /** Abort when the caller navigates away or changes selection. */
  signal?: AbortSignal;
  /** Called before a retry (1-based retry index). */
  onRetry?: (attempt: number, error: unknown) => void;
};

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError"));
      return;
    }
    const t = window.setTimeout(resolve, ms);
    const onAbort = () => {
      window.clearTimeout(t);
      reject(signal?.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function isAbort(error: unknown): boolean {
  return (error instanceof DOMException && error.name === "AbortError") || (error instanceof Error && error.name === "AbortError");
}

/** Retryable transport / temporary server conditions for reads. */
export function isRetryableReadFailure(error: unknown): boolean {
  if (isAbort(error)) return false;
  if (error instanceof TypeError) return true;
  if (!error || typeof error !== "object") return false;
  const status = (error as { status?: unknown }).status;
  if (typeof status !== "number") {
    const message = error instanceof Error ? error.message : String(error);
    return /Cannot reach|Failed to fetch|NetworkError|timed out|timeout|ECONNREFUSED/i.test(message);
  }
  return status === 408 || status === 429 || status === 502 || status === 503 || status === 504;
}

/**
 * Execute a read-only loader with bounded exponential backoff.
 * Throws the last error when attempts are exhausted.
 */
export async function safeRead<T>(loader: (signal?: AbortSignal) => Promise<T>, options: SafeReadOptions = {}): Promise<T> {
  const attempts = Math.max(1, Math.min(options.attempts ?? 2, 4));
  const backoffMs = Math.max(100, options.backoffMs ?? 400);
  let lastError: unknown;
  for (let i = 0; i < attempts; i++) {
    if (options.signal?.aborted) {
      throw options.signal.reason instanceof Error ? options.signal.reason : new DOMException("Aborted", "AbortError");
    }
    try {
      return await loader(options.signal);
    } catch (error) {
      lastError = error;
      const more = i < attempts - 1 && isRetryableReadFailure(error);
      if (!more) throw error;
      options.onRetry?.(i + 1, error);
      await wait(backoffMs * 2 ** i, options.signal);
    }
  }
  throw lastError;
}
