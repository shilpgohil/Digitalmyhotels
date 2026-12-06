"use client";

import { Fragment, type ReactNode } from "react";
import { cn } from "@/lib/utils";

interface AssistantMarkdownProps {
  readonly content: string;
  readonly streaming?: boolean;
  readonly className?: string;
}

const ENTITY_MAP: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&apos;": "'",
  "&nbsp;": " ",
  "&bull;": "•",
  "&#8226;": "•",
  "&#8377;": "₹",
  "&rupee;": "₹",
  "&rarr;": "→",
  "&larr;": "←",
  "&ndash;": "–",
  "&mdash;": "—",
};

function decodeHtmlEntities(input: string): string {
  return input.replace(
    /&(?:amp|lt|gt|quot|#39|apos|nbsp|bull|#8226|#8377|rupee|rarr|larr|ndash|mdash);/gi,
    (m) => ENTITY_MAP[m.toLowerCase()] ?? m,
  );
}

function sanitizeHref(rawHref: string): string | null {
  const trimmed = rawHref.trim();
  if (
    trimmed.startsWith("/") ||
    trimmed.startsWith("https://") ||
    trimmed.startsWith("http://") ||
    trimmed.startsWith("mailto:") ||
    trimmed.startsWith("tel:")
  ) {
    return trimmed;
  }
  return null;
}

function normalizeAssistantText(raw: string, streaming: boolean): string {
  let text = raw.replace(/\r\n/g, "\n");
  if (streaming) {
    // Prevent partial `<br` or `<strong` tag flashes mid-word during drip streaming
    text = text.replace(/<\/?[a-zA-Z][^>\n]{0,24}$/, "");
  }
  text = decodeHtmlEntities(text);

  // Convert table-embedded HTML lists into `<br>` + bullets before splitting lines
  text = text
    .split("\n")
    .map((line) => {
      if (isTableLikeLine(line)) {
        return line
          .replace(/<\/?(?:ul|ol)\b[^>]*>/gi, "")
          .replace(/<li\b[^>]*>/gi, "<br>• ")
          .replace(/<\/li>/gi, "")
          .replace(/<p\b[^>]*>/gi, "")
          .replace(/<\/p>/gi, "<br>")
          .replace(/\|(?:[ \t]*<br\s*\/?>)+[ \t]*/gi, "| ");
      }
      return line;
    })
    .join("\n");

  // Normalize block HTML outside tables
  text = text
    .replace(/<hr\s*\/?>/gi, "\n---\n")
    .replace(/<\/?(?:ul|ol)\b[^>]*>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<\/li>/gi, "")
    .replace(/<h([1-3])\b[^>]*>(.*?)<\/h\1>/gi, (_, lvl: string, inner: string) => {
      return `\n${"#".repeat(Number(lvl))} ${inner.trim()}\n`;
    })
    .replace(/<\/?(?:p|div|span)\b[^>]*>/gi, "\n");

  return text;
}

function parseInline(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  // Supports Markdown (**bold**, __bold__, *italic*, `code`, [label](url))
  // plus inline HTML tags (<b>, <strong>, <i>, <em>, <code>) safely as React nodes.
  const tokenRe =
    /(\*\*[^*\n]+\*\*|__[^_\n]+__|<strong\b[^>]*>[^<\n]*<\/strong>|<b\b[^>]*>[^<\n]*<\/b>|<em\b[^>]*>[^<\n]*<\/em>|<i\b[^>]*>[^<\n]*<\/i>|<code\b[^>]*>[^<\n]*<\/code>|\*[^*\n]+\*|`[^`\n]+`|\[[^\]]+\]\([^)\n]+\))/gi;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    const lower = token.toLowerCase();

    if (
      (token.startsWith("**") && token.endsWith("**")) ||
      (token.startsWith("__") && token.endsWith("__"))
    ) {
      nodes.push(
        <strong key={key++} className="font-semibold text-[#121211]">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (lower.startsWith("<strong") || lower.startsWith("<b")) {
      const inner = token.replace(/^<(?:strong|b)\b[^>]*>|<\/(?:strong|b)>$/gi, "");
      nodes.push(
        <strong key={key++} className="font-semibold text-[#121211]">
          {inner}
        </strong>,
      );
    } else if (lower.startsWith("<em") || lower.startsWith("<i")) {
      const inner = token.replace(/^<(?:em|i)\b[^>]*>|<\/(?:em|i)>$/gi, "");
      nodes.push(
        <em key={key++} className="italic text-[#4E4D48]">
          {inner}
        </em>,
      );
    } else if (lower.startsWith("<code")) {
      const inner = token.replace(/^<code\b[^>]*>|<\/code>$/gi, "");
      nodes.push(
        <code
          key={key++}
          className="rounded-md bg-black/[0.06] px-1.5 py-0.5 font-mono text-[12px] text-[#0F172A]"
        >
          {inner}
        </code>,
      );
    } else if (token.startsWith("*") && token.endsWith("*")) {
      nodes.push(
        <em key={key++} className="italic text-[#4E4D48]">
          {token.slice(1, -1)}
        </em>,
      );
    } else if (token.startsWith("`") && token.endsWith("`")) {
      nodes.push(
        <code
          key={key++}
          className="rounded-md bg-black/[0.06] px-1.5 py-0.5 font-mono text-[12px] text-[#0F172A]"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith("[")) {
      const linkMatch = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
      const safeHref = linkMatch ? sanitizeHref(linkMatch[2]) : null;
      if (linkMatch && safeHref) {
        const external = safeHref.startsWith("http://") || safeHref.startsWith("https://");
        nodes.push(
          <a
            key={key++}
            href={safeHref}
            target={external ? "_blank" : undefined}
            rel={external ? "noopener noreferrer" : undefined}
            className="font-medium text-[#8F6516] underline decoration-[#B88628]/45 underline-offset-2 hover:text-[#121211]"
          >
            {linkMatch[1]}
          </a>,
        );
      } else {
        nodes.push(linkMatch ? linkMatch[1] : token);
      }
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

function parseRichLines(text: string): ReactNode {
  const parts = text.split(/<br\s*\/?>/gi);
  if (parts.length === 1) return parseInline(parts[0]);
  return parts.map((part, idx) => (
    <Fragment key={idx}>
      {idx > 0 && <br />}
      {parseInline(part.trim())}
    </Fragment>
  ));
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim();
  const stripped = trimmed.replace(/^\|/, "").replace(/\|$/, "");
  return stripped.split("|").map((cell) => cell.trim());
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes("|") || !trimmed.includes("-")) return false;
  const cells = splitTableRow(trimmed);
  return cells.length >= 2 && cells.every((c) => /^:?--+:?$/.test(c));
}

function isTableLikeLine(line: string): boolean {
  const trimmed = line.trim();
  return trimmed.startsWith("|") && trimmed.split("|").length >= 3;
}

export function AssistantMarkdown({
  content,
  streaming = false,
  className,
}: AssistantMarkdownProps) {
  const normalized = normalizeAssistantText(content, streaming);
  const lines = normalized.split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;
  let blockKey = 0;

  while (i < lines.length) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block
    if (trimmed.startsWith("```")) {
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !(lines[i] ?? "").trim().startsWith("```")) {
        codeLines.push(lines[i] ?? "");
        i++;
      }
      if (i < lines.length && (lines[i] ?? "").trim().startsWith("```")) {
        i++;
      }
      blocks.push(
        <pre
          key={blockKey++}
          className="my-2 overflow-x-auto rounded-xl border border-black/[0.08] bg-[#0F172A] px-3 py-2.5 font-mono text-[11.5px] leading-relaxed text-[#F8FAFC]"
        >
          <code>{codeLines.join("\n")}</code>
        </pre>,
      );
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push(<hr key={blockKey++} className="my-2 border-black/[0.08]" />);
      i++;
      continue;
    }

    // Blockquote (> ...)
    if (/^>\s?/.test(trimmed)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^>\s?/.test((lines[i] ?? "").trim())) {
        quoteLines.push((lines[i] ?? "").trim().replace(/^>\s?/, ""));
        i++;
      }
      blocks.push(
        <blockquote
          key={blockKey++}
          className="my-1.5 border-l-2 border-[#B88628]/60 bg-[#B88628]/[0.05] px-3 py-1.5 text-[13px] italic leading-relaxed text-[#4E4D48]"
        >
          {quoteLines.map((qLine, qIdx) => (
            <Fragment key={qIdx}>
              {qIdx > 0 && <br />}
              {parseRichLines(qLine)}
            </Fragment>
          ))}
        </blockquote>,
      );
      continue;
    }

    // Markdown pipe table (requires header + separator row)
    if (
      isTableLikeLine(line) &&
      i + 1 < lines.length &&
      isTableSeparator(lines[i + 1] ?? "")
    ) {
      const headers = splitTableRow(line);
      i += 2; // skip header + separator
      const rows: string[][] = [];
      while (i < lines.length && isTableLikeLine(lines[i] ?? "")) {
        const rowCells = splitTableRow(lines[i] ?? "");
        while (rowCells.length < headers.length) rowCells.push("");
        rows.push(rowCells.slice(0, headers.length));
        i++;
      }

      blocks.push(
        <div
          key={blockKey++}
          className="pg-msg-rise my-2 overflow-x-auto rounded-xl border border-black/[0.08] bg-white/65 shadow-[0_2px_10px_rgba(15,23,42,0.04)] backdrop-blur-sm"
        >
          <table className="w-full min-w-[360px] border-collapse text-left text-[11.5px]">
            <thead>
              <tr className="border-b border-black/[0.08] bg-[#0F172A]/[0.045]">
                {headers.map((h, idx) => (
                  <th
                    key={idx}
                    className="whitespace-nowrap px-2.5 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-[#4E4D48]"
                  >
                    {parseRichLines(h)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-black/[0.05]">
              {rows.map((row, rIdx) => (
                <tr key={rIdx} className="transition-colors hover:bg-[#B88628]/[0.06]">
                  {row.map((cell, cIdx) => (
                    <td
                      key={cIdx}
                      className={cn(
                        "px-2.5 py-1.5 text-[#121211] align-top",
                        /^[\d₹Rs.,\s%-]+$/i.test(cell) && "font-tabular whitespace-nowrap",
                      )}
                    >
                      {parseRichLines(cell)}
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

    // Headings (#, ##, ###)
    const headingMatch = /^(#{1,3})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const level = headingMatch[1].length;
      blocks.push(
        <div
          key={blockKey++}
          className={cn(
            "font-semibold tracking-tight text-[#121211]",
            level === 1 ? "text-[15px] pt-1" : level === 2 ? "text-[14px] pt-0.5" : "text-[13.5px]",
          )}
        >
          {parseRichLines(headingMatch[2])}
        </div>,
      );
      i++;
      continue;
    }

    // Unordered list (-, *, •)
    if (/^([-*•])\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^([-*•])\s+/.test((lines[i] ?? "").trim())) {
        items.push((lines[i] ?? "").trim().replace(/^([-*•])\s+/, ""));
        i++;
      }
      blocks.push(
        <ul key={blockKey++} className="my-1 space-y-1 pl-4 list-disc marker:text-[#B88628]">
          {items.map((item, idx) => (
            <li key={idx} className="text-[13.5px] leading-[1.6] text-[#121211]">
              {parseRichLines(item)}
            </li>
          ))}
        </ul>,
      );
      continue;
    }

    // Ordered list (1. 2. ...)
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test((lines[i] ?? "").trim())) {
        items.push((lines[i] ?? "").trim().replace(/^\d+\.\s+/, ""));
        i++;
      }
      blocks.push(
        <ol
          key={blockKey++}
          className="my-1 space-y-1 pl-4 list-decimal marker:font-semibold marker:text-[#8F6516]"
        >
          {items.map((item, idx) => (
            <li key={idx} className="text-[13.5px] leading-[1.6] text-[#121211]">
              {parseRichLines(item)}
            </li>
          ))}
        </ol>,
      );
      continue;
    }

    // Paragraph (collect consecutive plain lines)
    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i] ?? "";
      const curTrim = cur.trim();
      if (
        !curTrim ||
        curTrim.startsWith("```") ||
        /^>\s?/.test(curTrim) ||
        /^(#{1,3})\s+/.test(curTrim) ||
        /^([-*•])\s+/.test(curTrim) ||
        /^\d+\.\s+/.test(curTrim) ||
        /^(-{3,}|\*{3,}|_{3,})$/.test(curTrim) ||
        (isTableLikeLine(cur) && i + 1 < lines.length && isTableSeparator(lines[i + 1] ?? ""))
      ) {
        break;
      }
      paraLines.push(curTrim);
      i++;
    }

    blocks.push(
      <p key={blockKey++} className="text-[13.5px] leading-[1.65] text-[#121211]">
        {paraLines.map((pLine, pIdx) => (
          <Fragment key={pIdx}>
            {pIdx > 0 && <br />}
            {parseRichLines(pLine)}
          </Fragment>
        ))}
      </p>,
    );
  }

  return (
    <div className={cn("space-y-2", className)}>
      {blocks}
      {streaming && <span className="pg-stream-caret" aria-hidden />}
    </div>
  );
}
