"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowUpRight, Sparkles, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { DmhAiMark } from "@/components/assistant/dmh-ai-mark";
import { useAssistant } from "@/lib/assistant/use-assistant-stream";
import { useAuth } from "@/lib/auth/auth-context";
import { cn } from "@/lib/utils";

interface NotifItem {
  id: string;
  type: string;
  category: string;
  title: string;
  body: string;
  deep_link: string | null;
}

type PopoutState =
  | { kind: "welcome"; greeting: string; hint: string }
  | {
      kind: "notif";
      title: string;
      body: string;
      deepLink: string | null;
      askPrompt: string;
    };

function getIstHour(): number {
  try {
    const parts = new Intl.DateTimeFormat("en-IN", {
      timeZone: "Asia/Kolkata",
      hour: "numeric",
      hour12: false,
    }).formatToParts(new Date());
    const h = Number(parts.find((p) => p.type === "hour")?.value ?? "12");
    return Number.isFinite(h) ? h : 12;
  } catch {
    return new Date().getHours();
  }
}

export function AssistantHeaderTrigger() {
  const t = useTranslations("assistant");
  const router = useRouter();
  const { user, activeHotelId } = useAuth();
  const {
    enabled,
    isOpen,
    mobileSnap,
    isStreaming,
    toggleOpen,
    setOpen,
    setMobileSnap,
    sendMessage,
  } = useAssistant();

  const [popout, setPopout] = useState<PopoutState | null>(null);
  const [hovered, setHovered] = useState(false);

  const dismissTimerRef = useRef<number | null>(null);
  const batchTimerRef = useRef<number | null>(null);
  const batchQueueRef = useRef<NotifItem[]>([]);

  const active = isOpen || mobileSnap !== "closed";

  const clearDismissTimer = useCallback(() => {
    if (dismissTimerRef.current !== null && typeof window !== "undefined") {
      window.clearTimeout(dismissTimerRef.current);
      dismissTimerRef.current = null;
    }
  }, []);

  const scheduleDismiss = useCallback(
    (ms: number) => {
      clearDismissTimer();
      if (typeof window === "undefined") return;
      dismissTimerRef.current = window.setTimeout(() => {
        setPopout(null);
      }, ms);
    },
    [clearDismissTimer],
  );

  // Hide popout whenever user opens the AI drawer/sheet
  useEffect(() => {
    if (active) {
      setPopout(null);
      clearDismissTimer();
    }
  }, [active, clearDismissTimer]);

  // Pause auto-dismiss while hovering on desktop
  useEffect(() => {
    if (!popout) return;
    if (hovered) {
      clearDismissTimer();
    } else {
      scheduleDismiss(popout.kind === "welcome" ? 6500 : 7500);
    }
  }, [hovered, popout, clearDismissTimer, scheduleDismiss]);

  // Session welcome thought-bubble (once per session)
  useEffect(() => {
    if (!enabled || !activeHotelId || typeof window === "undefined") return;
    const key = `dmh:ai-greeted:${activeHotelId}`;
    try {
      if (sessionStorage.getItem(key)) return;
    } catch {
      return;
    }

    const timer = window.setTimeout(() => {
      if (active) return;
      const firstName = (user?.full_name ?? "Owner").split(/\s+/)[0] || "Owner";
      const hour = getIstHour();
      const greetKey =
        hour < 12
          ? "greetingMorning"
          : hour < 17
            ? "greetingAfternoon"
            : "greetingEvening";
      try {
        sessionStorage.setItem(key, "1");
      } catch {
        /* ignore */
      }
      setPopout({
        kind: "welcome",
        greeting: t(greetKey, { name: firstName }),
        hint: t("welcomeBubbleHint"),
      });
    }, 1200);

    return () => window.clearTimeout(timer);
  }, [enabled, activeHotelId, active, user?.full_name, t]);

  // Coalesced live notification popout (2.5s burst window)
  useEffect(() => {
    if (!enabled || typeof window === "undefined") return;

    const flushBatch = () => {
      batchTimerRef.current = null;
      const items = batchQueueRef.current.splice(0);
      if (items.length === 0 || active) return;

      if (items.length === 1) {
        const item = items[0];
        const summary = item.body ? `${item.title} — ${item.body}` : item.title;
        setPopout({
          kind: "notif",
          title: item.title,
          body: item.body || t("notifTapToCheck"),
          deepLink: item.deep_link,
          askPrompt: `Give me details about this update: ${summary}`,
        });
      } else {
        const latest = items[0];
        setPopout({
          kind: "notif",
          title: t("notifGroupedTitle", { count: items.length }),
          body: t("notifGroupedBody", {
            latest: latest.title,
            more: items.length - 1,
          }),
          deepLink: null,
          askPrompt: `Summarize my latest ${items.length} hotel updates including: ${items
            .slice(0, 3)
            .map((x) => x.title)
            .join("; ")}`,
        });
      }
    };

    const onNewNotifs = (ev: Event) => {
      if (active) return;
      const detail = (ev as CustomEvent<{ items?: NotifItem[] }>).detail;
      const incoming = detail?.items ?? [];
      if (incoming.length === 0) return;

      batchQueueRef.current.push(...incoming);
      if (batchTimerRef.current === null) {
        batchTimerRef.current = window.setTimeout(flushBatch, 2500);
      }
    };

    window.addEventListener("dmh:new-notifications", onNewNotifs);
    return () => {
      window.removeEventListener("dmh:new-notifications", onNewNotifs);
      if (batchTimerRef.current !== null) {
        window.clearTimeout(batchTimerRef.current);
        batchTimerRef.current = null;
      }
    };
  }, [enabled, active, t]);

  useEffect(() => () => clearDismissTimer(), [clearDismissTimer]);

  if (!enabled) return null;

  const openPanel = () => {
    setPopout(null);
    if (typeof window !== "undefined" && window.innerWidth < 1024) {
      setMobileSnap("half");
    } else {
      setOpen(true);
    }
  };

  const handleAskFromPopout = (prompt: string) => {
    openPanel();
    void sendMessage(prompt);
  };

  return (
    <div className="relative">
      <button
        type="button"
        onClick={toggleOpen}
        aria-label={t("triggerLabel")}
        aria-expanded={active}
        className={cn(
          "pg-press group relative flex items-center gap-1.5 rounded-full border px-2.5 py-1.5 text-xs font-semibold transition-all duration-200",
          active
            ? "border-[#B88628]/55 bg-[#FFF7E6] text-[#121211] shadow-[0_2px_14px_rgba(184,134,40,0.22)]"
            : "border-[#D6AD5C]/45 bg-gradient-to-r from-white/95 via-[#FFFBF0]/95 to-white/95 text-[#121211] shadow-[0_2px_12px_rgba(184,134,40,0.14)] hover:border-[#B88628]/65 hover:shadow-[0_4px_16px_rgba(184,134,40,0.22)]",
        )}
      >
        <DmhAiMark
          size={21}
          active
          boost={isStreaming || Boolean(popout)}
        />
        <span className="hidden lg:inline tracking-tight">{t("triggerLabel")}</span>
        <span className="lg:hidden text-[11px] font-semibold">{t("triggerShort")}</span>
        <kbd className="hidden xl:inline-flex items-center rounded border border-[#B88628]/20 bg-white/80 px-1.5 py-0.5 font-mono text-[10px] text-[#6B5A2C]">
          ⌘K
        </kbd>
      </button>

      {/* ── Smart Thought-Bubble Popout (Welcome + Coalesced Live Alerts) ── */}
      {popout && !active && (
        <div
          role="status"
          onMouseEnter={() => setHovered(true)}
          onMouseLeave={() => setHovered(false)}
          className="pg-msg-rise fixed inset-x-3 top-[calc(3.75rem+env(safe-area-inset-top,0px))] z-40 sm:absolute sm:inset-x-auto sm:right-0 sm:top-full sm:mt-2.5 sm:w-[320px]"
        >
          <div className="pg-liquid-glass relative rounded-2xl border border-[#D6AD5C]/40 p-3 shadow-[0_14px_34px_rgba(15,23,42,0.14),0_2px_10px_rgba(184,134,40,0.14)]">
            <div className="flex items-start gap-2.5">
              <DmhAiMark size={28} active boost className="mt-0.5" />
              <div className="min-w-0 flex-1">
                {popout.kind === "welcome" ? (
                  <button
                    type="button"
                    onClick={openPanel}
                    className="w-full text-left"
                  >
                    <div className="text-[12.5px] font-semibold text-[#121211] leading-snug">
                      {popout.greeting}
                    </div>
                    <p className="mt-0.5 text-[11.5px] leading-snug text-[#4E4D48]">
                      {popout.hint}
                    </p>
                  </button>
                ) : (
                  <div>
                    <div className="text-[12px] font-semibold text-[#121211] leading-snug line-clamp-1">
                      {popout.title}
                    </div>
                    <p className="mt-0.5 text-[11.5px] leading-snug text-[#4E4D48] line-clamp-2">
                      {popout.body}
                    </p>
                    <div className="mt-2 flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleAskFromPopout(popout.askPrompt)}
                        className="pg-press inline-flex items-center gap-1 rounded-full bg-[#0F172A] px-2.5 py-1 text-[10.5px] font-medium text-[#F4DC9A]"
                      >
                        <Sparkles className="size-2.5" aria-hidden />
                        <span>{t("notifAskAi")}</span>
                      </button>
                      {popout.deepLink && (
                        <button
                          type="button"
                          onClick={() => {
                            setPopout(null);
                            router.push(popout.deepLink!);
                          }}
                          className="pg-press inline-flex items-center gap-0.5 rounded-full border border-black/10 bg-white/80 px-2.5 py-1 text-[10.5px] font-medium text-[#121211]"
                        >
                          <span>{t("notifOpen")}</span>
                          <ArrowUpRight className="size-3" aria-hidden />
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>
              <button
                type="button"
                aria-label={t("dismiss")}
                onClick={() => setPopout(null)}
                className="pg-press shrink-0 rounded-full p-1 text-[#83817A] hover:bg-black/[0.06] hover:text-[#121211]"
              >
                <X className="size-3.5" aria-hidden />
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
