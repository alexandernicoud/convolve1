/**
 * Layered React error boundaries for the non-blank-page policy.
 * Root / route / component levels share diagnostics but differ in recovery chrome.
 */
import { Component, type ErrorInfo, type ReactNode } from "react";
import {
  buildDiagnostics,
  isChunkLoadError,
  type FailureDiagnostics,
  type FailureLevel,
} from "./diagnostics";
import {
  ComponentRecoveryNotice,
  FrontendRecovery,
  MinimalBootstrapFallback,
  defaultRouteActions,
} from "./FrontendRecovery";

type SharedProps = {
  children: ReactNode;
  /** Reset the boundary when this value changes (e.g. route pathname). */
  resetKey?: string | number | null;
  instrument?: string | null;
  researchId?: string | null;
  onError?: (diagnostics: FailureDiagnostics, error: unknown) => void;
};

type BoundaryState = {
  error: Error | null;
  diagnostics: FailureDiagnostics | null;
};

class BaseErrorBoundary extends Component<
  SharedProps & {
    level: FailureLevel;
    fallback: (args: {
      error: Error;
      diagnostics: FailureDiagnostics;
      reset: () => void;
    }) => ReactNode;
  },
  BoundaryState
> {
  state: BoundaryState = { error: null, diagnostics: null };

  static getDerivedStateFromError(error: Error): Partial<BoundaryState> {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    const diagnostics = buildDiagnostics({
      level: this.props.level,
      error,
      componentStack: info.componentStack,
      instrument: this.props.instrument,
      researchId: this.props.researchId,
      category: isChunkLoadError(error) ? "chunk_load" : "frontend_render",
    });
    this.setState({ diagnostics });
    this.props.onError?.(diagnostics, error);
    if (typeof console !== "undefined") {
      console.error(`[convolve:${this.props.level}]`, diagnostics.referenceId, error);
    }
  }

  componentDidUpdate(prevProps: SharedProps & { level: FailureLevel }) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.error) {
      this.reset();
    }
  }

  reset = () => {
    this.setState({ error: null, diagnostics: null });
  };

  render() {
    const { error, diagnostics } = this.state;
    if (error && diagnostics) {
      return this.props.fallback({ error, diagnostics, reset: this.reset });
    }
    return this.props.children;
  }
}

/** Final application fallback. Avoids Router Link when the tree may be broken. */
export function RootErrorBoundary({ children, onError }: SharedProps) {
  return (
    <BaseErrorBoundary
      level="root"
      onError={onError}
      fallback={({ diagnostics, reset }) => {
        try {
          return (
            <div style={{ minHeight: "100dvh", background: "#050505", padding: "2rem 1.25rem" }}>
              <FrontendRecovery
                plain
                diagnostics={diagnostics}
                heading={
                  diagnostics.category === "chunk_load"
                    ? "We couldn't load this part of the application."
                    : "We couldn't display your research."
                }
                description={
                  diagnostics.category === "chunk_load"
                    ? "A required interface module failed to load. Reload the application. Your saved research is not deleted by this display failure."
                    : "Something unexpected occurred while rendering the application. You can reload or return to your research library."
                }
                actions={[
                  {
                    id: "retry",
                    label: diagnostics.category === "chunk_load" ? "Reload application" : "Try loading again",
                    kind: "primary",
                    onClick: () => {
                      if (diagnostics.category === "chunk_load") window.location.reload();
                      else reset();
                    },
                  },
                  { id: "library", label: "Open Search Hub", to: "/tools/run-log" },
                  { id: "overview", label: "Return to Overview", to: "/dashboard" },
                ]}
              />
            </div>
          );
        } catch {
          return <MinimalBootstrapFallback />;
        }
      }}
    >
      {children}
    </BaseErrorBoundary>
  );
}

/** Contain a tool/page failure inside the workspace shell. */
export function RouteErrorBoundary({ children, resetKey, instrument, researchId, onError }: SharedProps) {
  return (
    <BaseErrorBoundary
      level="route"
      resetKey={resetKey}
      instrument={instrument}
      researchId={researchId}
      onError={onError}
      fallback={({ diagnostics, reset }) => (
        <div
          className="flex min-h-[min(70vh,36rem)] w-full items-start justify-center px-3 py-8 sm:px-4"
          style={{ background: "#050505" }}
          data-recovery="route"
        >
          <div className="w-full max-w-xl border-l-2 border-[#A6ECC8] pl-1">
            <FrontendRecovery
              diagnostics={diagnostics}
              heading="We couldn't display your research."
              description="Something unexpected occurred while loading this page. The surrounding workspace remains available. Retrying reloads this view and does not start a new computation. Your saved research is not deleted by this display failure."
              actions={defaultRouteActions({
                onRetry: reset,
                researchId: diagnostics.researchId,
                instrument: diagnostics.instrument,
              })}
            />
          </div>
        </div>
      )}
    >
      {children}
    </BaseErrorBoundary>
  );
}

/** Contain a nonessential visualisation without hiding the rest of the result. */
export function ComponentErrorBoundary({
  children,
  label = "This panel",
  resetKey,
  onError,
}: SharedProps & { label?: string }) {
  return (
    <BaseErrorBoundary
      level="component"
      resetKey={resetKey}
      onError={onError}
      fallback={({ diagnostics, reset }) => (
        <ComponentRecoveryNotice label={label} diagnostics={diagnostics} onRetry={reset} />
      )}
    >
      {children}
    </BaseErrorBoundary>
  );
}
