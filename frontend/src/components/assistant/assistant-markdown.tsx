"use client";

import { Fragment, type ReactNode } from "react";
import { cn } from "@/lib/utils";

interface AssistantMarkdownProps {
  readonly content: string;
  readonly streaming?: boolean;
  readonly className?: string;
}

function parseInline(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  // Matches **bold**, *italic*, `code`, or [label](url)
  const tokenRe = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith("**") && token.endsWith("**")) {
      nodes.push(
        <strong key={key++} className="font-semibold text-[#121211]">
          {token.slice(2, -2)}
        </strong>,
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
      if (linkMatch) {
        nodes.push(
          <a
            key={key++}
            href={linkMatch[2]}
            className="font-medium text-[#8F6516] underline decoration-[#B88628]/45 underline-offset-2 hover:text-[#121211]"
          >
            {linkMatch[1]}
          </a>,
        );
      } else {
        nodes.push(token);
      }
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

function parseCellLines(cell: string): ReactNode {
  const parts = cell.split(/<br\s*\/?>/gi);
  if (parts.length === 1) return parseInline(cell);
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
  if (!trimmed.includes("|") && !trimmed.includes("-")) return false;
  return /^\|?(\s*:?-{2,}:?\s*\|)+\s*:?-{0,}:?\s*\|?$/.test(trimmed);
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
  const lines = content.replace(/\r\n/g, "\n").split("\n");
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

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push(<hr key={blockKey++} className="my-2 border-black/[0.08]" />);
      i++;
      continue;
    }

    // Markdown pipe table (requires header + separator row, or active streaming partial table)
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
        // Pad or trim to header count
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
                    {parseInline(h)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-black/[0.05]">
              {rows.map((row, rIdx) => (
                <tr
                  key={rIdx}
                  className="transition-colors hover:bg-[#B88628]/[0.06]"
                >
                  {row.map((cell, cIdx) => (
                    <td
                      key={cIdx}
                      className={cn(
                        "px-2.5 py-1.5 text-[#121211] align-top",
                        /^[\d₹Rs.,\s%-]+$/i.test(cell) && "font-tabular whitespace-nowrap",
                      )}
                    >
                      {parseCellLines(cell)}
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
          {parseInline(headingMatch[2])}
        </div>,
      );
      i++;
      continue;
    }

    // Unordered list (- or *)
    if (/^[-*]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*]\s+/.test((lines[i] ?? "").trim())) {
        items.push((lines[i] ?? "").trim().replace(/^[-*]\s+/, ""));
        i++;
      }
      blocks.push(
        <ul key={blockKey++} className="my-1 space-y-1 pl-4 list-disc marker:text-[#B88628]">
          {items.map((item, idx) => (
            <li key={idx} className="text-[13.5px] leading-[1.6] text-[#121211]">
              {parseInline(item)}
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
        <ol key={blockKey++} className="my-1 space-y-1 pl-4 list-decimal marker:font-semibold marker:text-[#8F6516]">
          {items.map((item, idx) => (
            <li key={idx} className="text-[13.5px] leading-[1.6] text-[#121211]">
              {parseInline(item)}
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
        /^(#{1,3})\s+/.test(curTrim) ||
        /^[-*]\s+/.test(curTrim) ||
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
            {parseInline(pLine)}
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
