import { Fragment, type ReactNode } from "react";
import { Link } from "react-router-dom";

/**
 * Safe, zero-dependency Markdown + compact math renderer for Convolve Assistant responses.
 *
 * Security guarantees:
 * - Renders exclusively via React elements (never uses `dangerouslySetInnerHTML`).
 * - Raw HTML tags are rendered verbatim as text, never parsed or executed.
 * - Links are restricted to validated internal Convolve paths (`/...`, excluding `//`).
 *   External or scriptable URLs (`javascript:`, `data:`, `http:`) are rendered as plain text.
 */

const ALLOWED_INTERNAL_PREFIXES = [
  "/dashboard",
  "/overview",
  "/tools",
  "/generator",
  "/trainer",
  "/analysis",
  "/backtester",
  "/improve",
  "/labeling-optimizer",
  "/deploy",
  "/fleet",
  "/search-hub",
  "/experiments",
  "/account",
  "/help",
  "/guide",
  "/research-methods",
];

function isSafeInternalPath(href: string): boolean {
  const trimmed = href.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) return false;
  if (/[\s<>'"\\]/.test(trimmed)) return false;
  return ALLOWED_INTERNAL_PREFIXES.some(
    (prefix) => trimmed === prefix || trimmed.startsWith(`${prefix}/`) || trimmed.startsWith(`${prefix}?`) || trimmed.startsWith(`${prefix}#`),
  );
}

/** Light mathematical notation formatter for \(...\) and \[...\] expressions without eval or HTML. */
function formatMathText(raw: string): string {
  return raw
    .replace(/\\times/g, "×")
    .replace(/\\cdot/g, "·")
    .replace(/\\pm/g, "±")
    .replace(/\\leq|\\le/g, "≤")
    .replace(/\\geq|\\ge/g, "≥")
    .replace(/\\neq|\\ne/g, "≠")
    .replace(/\\approx/g, "≈")
    .replace(/\\infty/g, "∞")
    .replace(/\\sigma/g, "σ")
    .replace(/\\mu/g, "μ")
    .replace(/\\alpha/g, "α")
    .replace(/\\beta/g, "β")
    .replace(/\\Delta/g, "Δ")
    .replace(/\\sum/g, "Σ")
    .replace(/\\sqrt\{([^}]+)\}/g, "√($1)")
    .replace(/\\frac\{([^}]+)\}\{([^}]+)\}/g, "($1) / ($2)")
    .replace(/\\text\{([^}]+)\}/g, "$1")
    .replace(/\\mathrm\{([^}]+)\}/g, "$1")
    .replace(/\\left|\\right/g, "")
    .replace(/\\%/g, "%")
    .trim();
}

function renderInline(text: string, onNavigate?: () => void): ReactNode[] {
  const nodes: ReactNode[] = [];
  // Matches: `code`, \(math\), **bold**, *italic*, [label](href)
  const tokenRe = /(`[^`]+`|\\\([\s\S]+?\\\)|\*\*[^*\n]+?\*\*|\*[^*\n]+?\*|\[[^\]]+\]\([^)]+\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let keyIdx = 0;

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(<Fragment key={`t-${keyIdx++}`}>{text.slice(lastIndex, match.index)}</Fragment>);
    }
    const token = match[0];
    if (token.startsWith("`") && token.endsWith("`")) {
      nodes.push(
        <code
          key={`c-${keyIdx++}`}
          className="rounded border border-[#2E2E2E] bg-[#141414] px-1 py-0.5 font-mono text-[12px] text-[#FAFAFA]"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith("\\(") && token.endsWith("\\)")) {
      nodes.push(
        <span
          key={`m-${keyIdx++}`}
          className="rounded bg-[#141414] px-1 py-0.5 font-mono text-[12px] text-[#FAFAFA]/90"
        >
          {formatMathText(token.slice(2, -2))}
        </span>,
      );
    } else if (token.startsWith("**") && token.endsWith("**")) {
      nodes.push(
        <strong key={`b-${keyIdx++}`} className="font-semibold text-[#FAFAFA]">
          {renderInline(token.slice(2, -2), onNavigate)}
        </strong>,
      );
    } else if (token.startsWith("*") && token.endsWith("*")) {
      nodes.push(
        <em key={`i-${keyIdx++}`} className="italic text-[#FAFAFA]/90">
          {renderInline(token.slice(1, -1), onNavigate)}
        </em>,
      );
    } else if (token.startsWith("[")) {
      const linkMatch = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
      if (linkMatch) {
        const [, label, href] = linkMatch;
        if (isSafeInternalPath(href)) {
          nodes.push(
            <Link
              key={`l-${keyIdx++}`}
              to={href.trim()}
              onClick={onNavigate}
              className="text-[#A6ECC8] underline decoration-[#A6ECC8]/40 underline-offset-2 hover:decoration-[#A6ECC8]"
            >
              {label}
            </Link>,
          );
        } else {
          nodes.push(<Fragment key={`lt-${keyIdx++}`}>{label}</Fragment>);
        }
      } else {
        nodes.push(<Fragment key={`f-${keyIdx++}`}>{token}</Fragment>);
      }
    }
    lastIndex = tokenRe.lastIndex;
  }

  if (lastIndex < text.length) {
    nodes.push(<Fragment key={`tail-${keyIdx++}`}>{text.slice(lastIndex)}</Fragment>);
  }
  return nodes;
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes("|")) return false;
  const cells = trimmed.replace(/^\||\|$/g, "").split("|");
  return cells.length >= 2 && cells.every((c) => /^\s*:?-{2,}:?\s*$/.test(c));
}

function parseTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((c) => c.trim());
}

export function AssistantMarkdown({
  content,
  onNavigate,
}: {
  content: string;
  onNavigate?: () => void;
}) {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;
  let blockKey = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block
    if (trimmed.startsWith("```")) {
      const lang = trimmed.slice(3).trim();
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith("```")) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1; // closing ```
      blocks.push(
        <div key={`code-${blockKey++}`} className="my-2 overflow-hidden rounded-lg border border-[#2E2E2E] bg-[#0D0D0D]">
          {lang ? (
            <div className="border-b border-[#2E2E2E] px-2.5 py-1 text-[10.5px] uppercase tracking-[0.06em] text-[#FAFAFA]/45">
              {lang}
            </div>
          ) : null}
          <pre className="overflow-x-auto p-2.5 font-mono text-[12px] leading-relaxed text-[#FAFAFA]/90">
            <code>{codeLines.join("\n")}</code>
          </pre>
        </div>,
      );
      continue;
    }

    // Block math: \[ ... \] or $$ ... $$
    if (trimmed.startsWith("\\[") || trimmed.startsWith("$$")) {
      const closer = trimmed.startsWith("\\[") ? "\\]" : "$$";
      const openerLen = 2;
      if (trimmed.endsWith(closer) && trimmed.length > openerLen + closer.length) {
        const inner = trimmed.slice(openerLen, -closer.length);
        blocks.push(
          <div
            key={`bm-${blockKey++}`}
            className="my-2 overflow-x-auto rounded-lg border border-[#2E2E2E] bg-[#0D0D0D] px-3 py-2 font-mono text-[12.5px] text-[#FAFAFA]/90"
          >
            {formatMathText(inner)}
          </div>,
        );
        i += 1;
        continue;
      }
      const mathLines: string[] = [trimmed.slice(openerLen)];
      i += 1;
      while (i < lines.length && !lines[i].trim().endsWith(closer)) {
        mathLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) {
        mathLines.push(lines[i].trim().slice(0, -closer.length));
        i += 1;
      }
      blocks.push(
        <div
          key={`bm-${blockKey++}`}
          className="my-2 overflow-x-auto rounded-lg border border-[#2E2E2E] bg-[#0D0D0D] px-3 py-2 font-mono text-[12.5px] text-[#FAFAFA]/90"
        >
          {formatMathText(mathLines.join(" "))}
        </div>,
      );
      continue;
    }

    // Headings
    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const headingText = headingMatch[2];
      const cls =
        level <= 2
          ? "mt-3 mb-1 text-[13.5px] font-semibold tracking-[-0.01em] text-[#FAFAFA]"
          : "mt-2.5 mb-1 text-[13px] font-semibold text-[#FAFAFA]/95";
      blocks.push(
        <p key={`h-${blockKey++}`} className={cls}>
          {renderInline(headingText, onNavigate)}
        </p>,
      );
      i += 1;
      continue;
    }

    // Markdown table
    if (trimmed.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = parseTableRow(lines[i]);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().includes("|")) {
        rows.push(parseTableRow(lines[i]));
        i += 1;
      }
      blocks.push(
        <div key={`tbl-${blockKey++}`} className="my-2 overflow-x-auto rounded-lg border border-[#2E2E2E] bg-[#0D0D0D]">
          <table className="w-full border-collapse text-[12px]">
            <thead>
              <tr className="border-b border-[#2E2E2E] text-left text-[#FAFAFA]/55">
                {headers.map((h, hi) => (
                  <th key={hi} className="px-2.5 py-1.5 font-medium">
                    {renderInline(h, onNavigate)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, ri) => (
                <tr key={ri} className="border-t border-[#2E2E2E]/70">
                  {headers.map((_, ci) => (
                    <td key={ci} className="px-2.5 py-1.5 align-top font-digits tabular-nums text-[#FAFAFA]/85">
                      {renderInline(row[ci] ?? "", onNavigate)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    // Unordered list
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*+]\s+/, ""));
        i += 1;
      }
      blocks.push(
        <ul key={`ul-${blockKey++}`} className="my-1.5 list-disc space-y-1 pl-4 text-[13px] leading-[1.5] text-[#FAFAFA]/85">
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item, onNavigate)}</li>
          ))}
        </ul>,
      );
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, ""));
        i += 1;
      }
      blocks.push(
        <ol key={`ol-${blockKey++}`} className="my-1.5 list-decimal space-y-1 pl-4 text-[13px] leading-[1.5] text-[#FAFAFA]/85">
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item, onNavigate)}</li>
          ))}
        </ol>,
      );
      continue;
    }

    // Blockquote
    if (trimmed.startsWith("> ")) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith("> ")) {
        quoteLines.push(lines[i].trim().slice(2));
        i += 1;
      }
      blocks.push(
        <blockquote
          key={`bq-${blockKey++}`}
          className="my-2 border-l-2 border-[#2E2E2E] pl-3 text-[12.5px] leading-snug text-[#FAFAFA]/70"
        >
          {renderInline(quoteLines.join(" "), onNavigate)}
        </blockquote>,
      );
      continue;
    }

    // Paragraph (collect contiguous plain lines)
    const paraLines: string[] = [trimmed];
    i += 1;
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !lines[i].trim().startsWith("```") &&
      !lines[i].trim().startsWith("\\[") &&
      !lines[i].trim().startsWith("$$") &&
      !/^(#{1,4})\s+/.test(lines[i].trim()) &&
      !/^[-*+]\s+/.test(lines[i].trim()) &&
      !/^\d+\.\s+/.test(lines[i].trim()) &&
      !lines[i].trim().startsWith("> ")
    ) {
      if (lines[i].trim().includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
        break;
      }
      paraLines.push(lines[i].trim());
      i += 1;
    }
    blocks.push(
      <p key={`p-${blockKey++}`} className="my-1.5 text-[13px] leading-[1.55] text-[#FAFAFA]/85 first:mt-0 last:mb-0">
        {renderInline(paraLines.join(" "), onNavigate)}
      </p>,
    );
  }

  return <div className="space-y-1 break-words">{blocks}</div>;
}
