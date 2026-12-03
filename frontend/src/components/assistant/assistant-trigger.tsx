"use client";

import { useTranslations } from "next-intl";
import { DmhAiMark } from "@/components/assistant/dmh-ai-mark";
import { useAssistant } from "@/lib/assistant/use-assistant-stream";
import { cn } from "@/lib/utils";

export function AssistantHeaderTrigger() {
  const t = useTranslations("assistant");
  const { enabled, isOpen, mobileSnap, isStreaming, toggleOpen } = useAssistant();

  if (!enabled) return null;

  const active = isOpen || mobileSnap !== "closed";

  return (
    <button
      type="button"
      onClick={toggleOpen}
      aria-label={t("triggerLabel")}
      aria-expanded={active}
      className={cn(
        "pg-press pg-liquid-card flex items-center gap-1.5 rounded-full px-2.5 py-1.5 text-xs font-medium transition-all",
        active
          ? "border-[#B88628]/45 bg-[#B88628]/15 text-[#121211]"
          : "text-[#121211] hover:border-[#B88628]/35",
      )}
    >
      <DmhAiMark size={20} active={active || isStreaming} boost={isStreaming} />
      <span className="hidden lg:inline">{t("triggerLabel")}</span>
      <span className="lg:hidden text-[11px] font-semibold">{t("triggerShort")}</span>
      <kbd className="hidden xl:inline-flex items-center rounded border border-black/10 bg-white/60 px-1.5 py-0.5 font-mono text-[10px] text-[#4E4D48]">
        ⌘K
      </kbd>
    </button>
  );
}
