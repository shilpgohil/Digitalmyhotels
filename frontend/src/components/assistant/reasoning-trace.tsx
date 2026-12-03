"use client";

import { useState } from "react";
import { Check, ChevronDown, Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import type { AssistantTraceItem } from "@/lib/assistant/use-assistant-stream";
import { cn } from "@/lib/utils";

export function ReasoningTracePill({
  items,
}: {
  readonly items: readonly AssistantTraceItem[];
}) {
  const t = useTranslations("assistant");
  const [expanded, setExpanded] = useState(false);

  if (items.length === 0) return null;

  const running = items.some((i) => i.status === "running");
  const totalMs = items.reduce((acc, i) => acc + (i.duration_ms ?? i.ms ?? 0), 0);
  const summaryLabel = running
    ? items.find((i) => i.status === "running")?.label ?? t("checkingRecords")
    : `${t("syncedSources", { count: items.length })} · ${(totalMs / 1000).toFixed(1)}s`;

  return (
    <div className="space-y-1.5">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="pg-press pg-liquid-card inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-[11.5px] font-medium text-[#4E4D48]"
      >
        {running ? (
          <Loader2 className="size-3 animate-spin text-[#B88628]" aria-hidden />
        ) : (
          <span className="size-1.5 rounded-full bg-[#12784B]" aria-hidden />
        )}
        <span className="truncate max-w-[260px]">{summaryLabel}</span>
        <ChevronDown
          className={cn(
            "size-3.5 transition-transform duration-200",
            expanded && "rotate-180",
          )}
          aria-hidden
        />
      </button>

      {expanded && (
        <div className="pg-msg-rise ml-2 space-y-1 border-l-2 border-[#B88628]/25 pl-3 text-[11px] text-[#4E4D48]">
          {items.map((item, idx) => {
            const ms = item.duration_ms ?? item.ms;
            return (
              <div key={`${item.agent}-${idx}`} className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5">
                  {item.status === "running" ? (
                    <Loader2 className="size-3 animate-spin text-[#B88628]" aria-hidden />
                  ) : (
                    <Check className="size-3 text-[#12784B]" aria-hidden />
                  )}
                  <span>{item.label}</span>
                </span>
                {ms !== undefined && (
                  <span className="font-tabular text-[10px] text-[#83817A]">
                    {ms}ms
                  </span>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
