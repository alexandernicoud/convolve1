import type { IllustrationKind } from "./logic";

const frame = "h-16 w-[4.5rem] shrink-0 rounded-lg border border-[#2E2E2E] bg-[#0D0D0D]";

/** Small monochrome drawings. Each one is an illustration, not a result from the current run. */
export function GuidanceIllustration({ kind }: { kind: IllustrationKind }) {
  return (
    <div className="shrink-0">
      <Drawing kind={kind} />
      <p className="mt-1 text-center text-[10px] leading-none text-[#FAFAFA]/45">Illustration</p>
    </div>
  );
}

function Drawing({ kind }: { kind: IllustrationKind }) {
  if (kind === "labels" || kind === "horizon") {
    return (
      <svg viewBox="0 0 72 64" className={frame} role="img" aria-label="Illustration of an entry price, a take-profit above it, and a stop-loss below it">
        <line x1="8" x2="64" y1="14" y2="14" className="stroke-white/70" strokeDasharray="3 2" />
        <line x1="8" x2="64" y1="32" y2="32" className="stroke-white/30" />
        <line x1="8" x2="64" y1="50" y2="50" className="stroke-white/45" strokeDasharray="2 2" />
        <path d="M16,32 L28,36 L40,28 L52,18" className="fill-none stroke-white" strokeWidth="1.4" />
      </svg>
    );
  }
  if (kind === "charts") {
    return (
      <svg viewBox="0 0 72 64" className={frame} role="img" aria-label="Illustration of a lookback window of price bars">
        {Array.from({ length: 8 }, (_, i) => (
          <rect key={i} x={8 + i * 8} y={18 + (i % 3) * 6} width="4" height={22 - (i % 3) * 4} className="fill-white/70" />
        ))}
      </svg>
    );
  }
  if (kind === "precision") {
    return (
      <svg viewBox="0 0 72 64" className={frame} role="img" aria-label="Illustration of predicted positives, some matching the label and some not">
        <rect x="10" y="16" width="14" height="14" className="fill-white/80" />
        <rect x="29" y="16" width="14" height="14" className="fill-white/80" />
        <rect x="48" y="16" width="14" height="14" className="fill-white/25" />
        <text x="10" y="48" className="fill-white/50 text-[7px]">predicted positive</text>
      </svg>
    );
  }
  if (kind === "economic" || kind === "backtest") {
    return (
      <svg viewBox="0 0 72 64" className={frame} role="img" aria-label="Illustration of a historical equity path, not a forecast">
        <path d="M8,46 L20,40 L32,42 L44,28 L56,34 L64,22" className="fill-none stroke-white/80" strokeWidth="1.4" />
        <line x1="8" x2="64" y1="52" y2="52" className="stroke-white/20" />
      </svg>
    );
  }
  if (kind === "attribution") {
    return (
      <svg viewBox="0 0 72 64" className={frame} role="img" aria-label="Illustration of a chart with a brighter region where the network response is stronger">
        <rect x="8" y="12" width="56" height="40" className="fill-white/10" />
        <rect x="28" y="20" width="18" height="16" className="fill-white/70" />
      </svg>
    );
  }
  if (kind === "representation") {
    return (
      <svg viewBox="0 0 72 64" className={frame} role="img" aria-label="Illustration of points in a representation space. No clusters are claimed">
        <circle cx="22" cy="40" r="2" className="fill-white/70" />
        <circle cx="30" cy="28" r="2" className="fill-white/70" />
        <circle cx="46" cy="36" r="2" className="fill-white/45" />
        <circle cx="52" cy="22" r="2" className="fill-white/45" />
      </svg>
    );
  }
  if (kind === "variants") {
    return (
      <svg viewBox="0 0 72 64" className={frame} role="img" aria-label="Illustration of one source model and one changed variant">
        <rect x="8" y="18" width="22" height="28" rx="2" className="fill-none stroke-white/50" />
        <rect x="40" y="18" width="22" height="28" rx="2" className="fill-none stroke-white/80" />
        <path d="M30,32 H40" className="stroke-white/40" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 72 64" className={frame} role="img" aria-label="Illustration of a checkpoint chosen on the validation split">
      <path d="M10,46 L22,40 L34,42 L46,24 L58,30" className="fill-none stroke-white/35" strokeWidth="1.3" />
      <path d="M10,50 L22,36 L34,38 L46,28 L58,34" className="fill-none stroke-white/80" strokeWidth="1.3" />
      <circle cx="46" cy="28" r="2.5" className="fill-white" />
    </svg>
  );
}
