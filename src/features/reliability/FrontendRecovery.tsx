/**
 * Branded recovery for frontend rendering failures.
 * Distinct from ServiceUnavailable (backend connectivity).
 * Must remain usable without complex shared providers when possible.
 */
import { useState, type CSSProperties, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { copyDiagnostics, type FailureDiagnostics } from "./diagnostics";

export type RecoveryAction = {
  id: string;
  label: string;
  kind?: "primary" | "secondary" | "danger";
  to?: string;
  onClick?: () => void;
};

type Props = {
  diagnostics: FailureDiagnostics;
  heading?: string;
  description?: string;
  actions?: RecoveryAction[];
  compact?: boolean;
  /** When true, avoid Router Link (root/bootstrap fallbacks). */
  plain?: boolean;
};

const shell: CSSProperties = {
  boxSizing: "border-box",
  width: "100%",
  maxWidth: "36rem",
  margin: "0 auto",
  padding: "1.25rem 1.35rem",
  borderRadius: "12px",
  border: "1px solid #2E2E2E",
  background: "#0D0D0D",
  color: "#FAFAFA",
  fontFamily: 'Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif',
};

const primaryBtn: CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  minHeight: "44px",
  padding: "0 1rem",
  borderRadius: "999px",
  border: "none",
  background: "#FAFAFA",
  color: "#050505",
  fontSize: "13px",
  fontWeight: 600,
  textDecoration: "none",
  cursor: "pointer",
};

const secondaryBtn: CSSProperties = {
  ...primaryBtn,
  background: "transparent",
  color: "#FAFAFA",
  border: "1px solid #2E2E2E",
  fontWeight: 500,
};

function ActionButton({ action, plain }: { action: RecoveryAction; plain?: boolean }) {
  const style = action.kind === "primary" ? primaryBtn : secondaryBtn;
  if (action.to && !plain) {
    return (
      <Link to={action.to} style={style} onClick={action.onClick}>
        {action.label}
      </Link>
    );
  }
  if (action.to && plain) {
    return (
      <a href={action.to} style={style} onClick={action.onClick}>
        {action.label}
      </a>
    );
  }
  return (
    <button type="button" style={style} onClick={action.onClick}>
      {action.label}
    </button>
  );
}

/** Minimal standalone fallback that does not import the design system. */
export function MinimalBootstrapFallback({
  title = "Convolve could not start.",
  body = "Reload the page. If the problem continues, return later or contact support from the website.",
}: {
  title?: string;
  body?: string;
}) {
  return (
    <div
      style={{
        minHeight: "100dvh",
        margin: 0,
        padding: "2rem 1.25rem",
        background: "#050505",
        color: "#FAFAFA",
        fontFamily: 'Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif',
        boxSizing: "border-box",
      }}
      role="alert"
    >
      <div style={shell}>
        <p style={{ margin: 0, fontSize: "12px", letterSpacing: "0.06em", textTransform: "uppercase", color: "#FCD34D" }}>
          Application recovery
        </p>
        <h1 style={{ margin: "0.75rem 0 0", fontSize: "1.25rem", fontWeight: 600 }}>{title}</h1>
        <p style={{ margin: "0.75rem 0 0", fontSize: "14px", lineHeight: 1.5, color: "rgba(250,250,250,0.7)" }}>{body}</p>
        <div style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem", marginTop: "1.25rem" }}>
          <button type="button" style={primaryBtn} onClick={() => window.location.reload()}>
            Reload application
          </button>
          <a href="/" style={secondaryBtn}>
            Return home
          </a>
        </div>
      </div>
    </div>
  );
}

export function FrontendRecovery({
  diagnostics,
  heading = "We couldn't display your research.",
  description = "Something unexpected occurred while loading this page. You can try loading it again or return to your research library.",
  actions,
  compact = false,
  plain = false,
}: Props) {
  const [copied, setCopied] = useState(false);
  const [open, setOpen] = useState(false);
  const defaultActions: RecoveryAction[] = actions ?? [
    { id: "retry", label: "Try loading again", kind: "primary", onClick: () => window.location.reload() },
    { id: "library", label: "Open Search Hub", to: "/tools/run-log" },
    { id: "overview", label: "Return to Overview", to: "/dashboard" },
  ];

  return (
    <section
      role="alert"
      style={{
        ...shell,
        maxWidth: compact ? "28rem" : shell.maxWidth,
        padding: compact ? "1rem 1.1rem" : shell.padding,
      }}
    >
      <p style={{ margin: 0, fontSize: "12px", fontWeight: 500, letterSpacing: "0.06em", textTransform: "uppercase", color: "#FCD34D" }}>
        Display failure
      </p>
      <h2 style={{ margin: "0.65rem 0 0", fontSize: compact ? "17px" : "20px", fontWeight: 500, lineHeight: 1.25 }}>
        {heading}
      </h2>
      <p style={{ margin: "0.65rem 0 0", fontSize: "14px", lineHeight: 1.55, color: "rgba(250,250,250,0.7)" }}>
        {description}
      </p>
      <dl
        style={{
          margin: "0.9rem 0 0",
          display: "grid",
          gridTemplateColumns: "auto 1fr",
          gap: "0.35rem 0.85rem",
          fontSize: "12px",
          color: "rgba(250,250,250,0.55)",
        }}
      >
        {diagnostics.instrument ? (
          <>
            <dt>Instrument</dt>
            <dd style={{ margin: 0, color: "#FAFAFA" }}>{diagnostics.instrument}</dd>
          </>
        ) : null}
        {diagnostics.route ? (
          <>
            <dt>Route</dt>
            <dd style={{ margin: 0, color: "#FAFAFA", overflowWrap: "anywhere" }}>{diagnostics.route}</dd>
          </>
        ) : null}
        {diagnostics.researchId ? (
          <>
            <dt>Research id</dt>
            <dd style={{ margin: 0, color: "#FAFAFA", fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace" }}>
              {diagnostics.researchId}
            </dd>
          </>
        ) : null}
        <dt>Reference</dt>
        <dd style={{ margin: 0, color: "#FAFAFA", fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace" }}>
          {diagnostics.referenceId}
        </dd>
      </dl>
      <p style={{ margin: "0.75rem 0 0", fontSize: "12px", color: "rgba(250,250,250,0.45)" }}>
        This is a frontend display failure. It does not by itself mean the computation failed or that artifacts were deleted.
      </p>
      <div style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem", marginTop: "1.1rem" }}>
        {defaultActions.map((action) => (
          <ActionButton key={action.id} action={action} plain={plain} />
        ))}
      </div>
      <div style={{ marginTop: "1rem", borderTop: "1px solid #2E2E2E", paddingTop: "0.75rem" }}>
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          style={{
            background: "transparent",
            border: "none",
            color: "rgba(250,250,250,0.7)",
            fontSize: "13px",
            cursor: "pointer",
            padding: 0,
            textDecoration: "underline",
            textUnderlineOffset: "2px",
          }}
        >
          {open ? "Hide technical details" : "Technical details"}
        </button>
        {open ? (
          <pre
            style={{
              margin: "0.75rem 0 0",
              maxHeight: "12rem",
              overflow: "auto",
              padding: "0.75rem",
              borderRadius: "8px",
              border: "1px solid #2E2E2E",
              background: "#141414",
              fontSize: "11px",
              lineHeight: 1.45,
              whiteSpace: "pre-wrap",
              wordBreak: "break-word",
              color: "rgba(250,250,250,0.75)",
            }}
          >
            {[
              diagnostics.message,
              diagnostics.name ? `name: ${diagnostics.name}` : null,
              `category: ${diagnostics.category}`,
              `level: ${diagnostics.level}`,
              `time: ${diagnostics.timestamp}`,
              diagnostics.componentStack,
            ]
              .filter(Boolean)
              .join("\n\n")}
          </pre>
        ) : null}
        <div style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem", marginTop: "0.75rem" }}>
          <button
            type="button"
            style={secondaryBtn}
            onClick={() => {
              void copyDiagnostics(diagnostics).then((ok) => {
                setCopied(ok);
                if (ok) window.setTimeout(() => setCopied(false), 2000);
              });
            }}
          >
            {copied ? "Copied" : "Copy diagnostics"}
          </button>
          {plain ? (
            <a href="/dashboard/feedback" style={secondaryBtn}>
              Report a problem
            </a>
          ) : (
            <Link to="/dashboard/feedback" style={secondaryBtn}>
              Report a problem
            </Link>
          )}
        </div>
      </div>
    </section>
  );
}

export function defaultRouteActions(input: {
  onRetry: () => void;
  researchId?: string | null;
  instrument?: string | null;
}): RecoveryAction[] {
  const actions: RecoveryAction[] = [
    { id: "retry", label: "Try loading again", kind: "primary", onClick: input.onRetry },
  ];
  if (input.researchId && input.instrument === "Generator") {
    actions.push({
      id: "reopen",
      label: "Reopen this generator run",
      to: `/tools/generator/runs/${encodeURIComponent(input.researchId)}`,
    });
  }
  actions.push(
    { id: "library", label: "Open Search Hub", to: "/tools/run-log" },
    { id: "overview", label: "Return to Overview", to: "/dashboard" },
  );
  return actions;
}

export function ComponentRecoveryNotice({
  label,
  diagnostics,
  onRetry,
}: {
  label: string;
  diagnostics: FailureDiagnostics;
  onRetry: () => void;
}): ReactNode {
  return (
    <div
      role="alert"
      className="rounded-lg border border-[#2E2E2E] bg-[#0D0D0D] px-3 py-3 text-[#FAFAFA]"
    >
      <p className="text-[13px] font-medium">{label} could not be displayed.</p>
      <p className="mt-1 text-[12px] leading-snug text-[#FAFAFA]/55">
        The rest of this result remains available. Reference {diagnostics.referenceId}.
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex min-h-11 items-center rounded-full border border-[#2E2E2E] px-3 text-[13px] text-[#FAFAFA]"
        >
          Try again
        </button>
        <button
          type="button"
          onClick={() => void copyDiagnostics(diagnostics)}
          className="inline-flex min-h-11 items-center rounded-full border border-[#2E2E2E] px-3 text-[13px] text-[#FAFAFA]/70"
        >
          Copy diagnostics
        </button>
      </div>
    </div>
  );
}
