"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Copy, History, Plus, Trash2, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { AssistantCards } from "@/components/assistant/assistant-cards";
import { AssistantComposer } from "@/components/assistant/assistant-composer";
import { AssistantMarkdown } from "@/components/assistant/assistant-markdown";
import { DmhAiMark } from "@/components/assistant/dmh-ai-mark";
import { FluidShaderBg } from "@/components/assistant/fluid-shader-bg";
import { ReasoningTracePill } from "@/components/assistant/reasoning-trace";
import { useAssistant } from "@/lib/assistant/use-assistant-stream";
import { useAuth } from "@/lib/auth/auth-context";
import { cn } from "@/lib/utils";

const STARTER_PROMPTS = [
  { key: "starterRooms", prompt: "Show available rooms tonight and cleaning queue" },
  { key: "starterClosing", prompt: "Show today's daily closing, cash balance, and UPI collection" },
  { key: "starterDues", prompt: "List current in-house guests with pending dues" },
  { key: "starterArrivals", prompt: "Who is arriving today and any missed arrivals?" },
] as const;

function ConversationBody({
  compact = false,
  interactive = true,
  onNavigate,
  onVoiceChange,
  onInputFocus,
}: {
  readonly compact?: boolean;
  readonly interactive?: boolean;
  readonly onNavigate?: () => void;
  readonly onVoiceChange: (v: boolean) => void;
  readonly onInputFocus?: () => void;
}) {
  const t = useTranslations("assistant");
  const { user } = useAuth();
  const {
    messages,
    isStreaming,
    error,
    clearError,
    sendMessage,
    stopStreaming,
  } = useAssistant();

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, isStreaming]);

  const copyText = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1500);
    } catch {
      // ignore clipboard error
    }
  };

  const firstName = (user?.full_name ?? "Owner").split(/\s+/)[0];

  return (
    <div className="relative flex-1 min-h-0 flex flex-col overflow-hidden">
      <div
        ref={scrollRef}
        className={cn(
          "flex-1 min-h-0 overflow-y-auto overscroll-contain touch-pan-y space-y-5",
          compact ? "px-4 pt-2 pb-32" : "px-5 pt-5 pb-36",
        )}
      >
        {messages.length === 0 ? (
          <div className="pg-msg-rise space-y-5 pt-4">
            <div className="flex items-center gap-3.5">
              <DmhAiMark size={compact ? 44 : 52} active boost={false} className="shadow-lg" />
              <div className="min-w-0">
                <div className="text-[10.5px] font-semibold uppercase tracking-widest text-[#B88628]">
                  {t("ownerConcierge")}
                </div>
                <h2 className="font-display text-xl sm:text-2xl font-medium leading-tight text-[#121211]">
                  {t("greeting", { name: firstName })}
                </h2>
              </div>
            </div>
            <p className="text-xs leading-relaxed text-[#4E4D48]">{t("readOnlyHint")}</p>
            <div className="grid grid-cols-2 gap-2.5">
              {STARTER_PROMPTS.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => void sendMessage(item.prompt)}
                  className="pg-press pg-liquid-card pg-sheen-card rounded-2xl p-3.5 text-left"
                >
                  <div className="text-xs font-semibold text-[#121211]">
                    {t(`${item.key}Title`)}
                  </div>
                  <div className="mt-1 text-[11px] leading-snug text-[#4E4D48]">
                    {t(`${item.key}Desc`)}
                  </div>
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((m) =>
            m.role === "user" ? (
              <div key={m.id} className="pg-msg-rise flex justify-end">
                <div className="max-w-[84%] rounded-[20px] rounded-br-sm bg-[#121211]/90 px-4 py-2.5 text-[13.5px] leading-relaxed text-white shadow-md">
                  {m.content}
                </div>
              </div>
            ) : (
              <div key={m.id} className="pg-msg-rise space-y-3">
                {m.traces && m.traces.length > 0 && <ReasoningTracePill items={m.traces} />}

                {(m.content || m.streaming) && (
                  <AssistantMarkdown
                    content={m.content}
                    streaming={Boolean(m.streaming)}
                  />
                )}

                {m.cards && m.cards.length > 0 && (
                  <AssistantCards cards={m.cards} onNavigate={onNavigate} />
                )}

                {!m.streaming && m.content && (
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                    <button
                      type="button"
                      onClick={() => void copyText(m.id, m.content)}
                      className="pg-press inline-flex items-center gap-1 rounded-full px-2 py-1 text-[11px] text-[#83817A] hover:bg-black/5 hover:text-[#121211]"
                    >
                      {copiedId === m.id ? (
                        <Check className="size-3 text-[#12784B]" aria-hidden />
                      ) : (
                        <Copy className="size-3" aria-hidden />
                      )}
                      <span>{copiedId === m.id ? t("copied") : t("copy")}</span>
                    </button>

                    {m.suggestions && m.suggestions.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {m.suggestions.slice(0, 2).map((s) => (
                          <button
                            key={s}
                            type="button"
                            onClick={() => void sendMessage(s)}
                            className="pg-press rounded-full bg-white/75 border border-black/10 px-2.5 py-1 text-[10.5px] font-medium text-[#4E4D48] hover:text-[#121211]"
                          >
                            {s}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            ),
          )
        )}

        {error && (
          <div className="pg-msg-rise rounded-2xl border border-[#BE322A]/25 bg-[#FBE4E1]/90 px-3.5 py-2.5 text-xs text-[#BE322A] flex items-center justify-between gap-2">
            <span>{error}</span>
            <button type="button" onClick={clearError} className="font-semibold underline">
              {t("dismiss")}
            </button>
          </div>
        )}
      </div>

      {/* Floating Pearl Glass Composer over gradient fade */}
      <div
        className={cn(
          "pointer-events-none absolute left-0 right-0 bottom-0 z-20 pt-8",
          compact
            ? "px-3.5 pb-[max(0.875rem,env(safe-area-inset-bottom,0px))]"
            : "px-4 pb-4",
        )}
        style={{
          background:
            "linear-gradient(to top, rgba(255,255,255,0.92) 55%, rgba(255,255,255,0) 100%)",
        }}
      >
        <div className={interactive ? "pointer-events-auto" : "pointer-events-none"}>
          <AssistantComposer
            compact={compact}
            isStreaming={isStreaming}
            onSend={(txt) => void sendMessage(txt)}
            onStop={stopStreaming}
            onVoiceChange={onVoiceChange}
            onInputFocus={onInputFocus}
          />
        </div>
      </div>
    </div>
  );
}

function ThreadHistoryDrawer({
  onClose,
}: {
  readonly onClose: () => void;
}) {
  const t = useTranslations("assistant");
  const { threads, activeThreadId, selectThread, deleteThread, startNewThread } = useAssistant();

  return (
    <div className="pg-msg-rise absolute inset-x-3 top-16 z-30 rounded-2xl pg-liquid-composer p-2.5 max-h-[65%] flex flex-col">
      <div className="flex items-center justify-between px-2 pb-2 border-b border-black/[0.06]">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-[#4E4D48]">
          {t("recentThreads")}
        </span>
        <button
          type="button"
          onClick={() => {
            startNewThread();
            onClose();
          }}
          className="pg-press inline-flex items-center gap-1 rounded-full bg-[#121211] px-2.5 py-1 text-[10.5px] font-semibold text-white"
        >
          <Plus className="size-3" aria-hidden />
          <span>{t("newChat")}</span>
        </button>
      </div>
      <div className="mt-1.5 flex-1 overflow-y-auto space-y-1">
        {threads.length === 0 ? (
          <p className="px-2 py-4 text-center text-xs text-[#83817A]">{t("noThreads")}</p>
        ) : (
          threads.map((th) => (
            <div
              key={th.id}
              className={cn(
                "flex items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-xs transition-colors",
                th.id === activeThreadId
                  ? "bg-[#B88628]/15 font-semibold text-[#121211]"
                  : "hover:bg-black/[0.04] text-[#4E4D48]",
              )}
            >
              <button
                type="button"
                onClick={() => {
                  void selectThread(th.id);
                  onClose();
                }}
                className="flex-1 truncate text-left"
              >
                {th.title}
              </button>
              <button
                type="button"
                aria-label={t("deleteThread")}
                onClick={() => void deleteThread(th.id)}
                className="pg-press shrink-0 rounded-full p-1 text-[#83817A] hover:bg-[#BE322A]/10 hover:text-[#BE322A]"
              >
                <Trash2 className="size-3.5" aria-hidden />
              </button>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

export function AssistantShell() {
  const t = useTranslations("assistant");
  const {
    enabled,
    isOpen,
    mobileSnap,
    setOpen,
    setMobileSnap,
    startNewThread,
    isStreaming,
  } = useAssistant();

  const [historyOpen, setHistoryOpen] = useState(false);
  const [voiceActive, setVoiceActive] = useState(false);
  const mobileSheetRef = useRef<HTMLElement | null>(null);
  const dragInfoRef = useRef<{
    startY: number;
    lastY: number;
    startTime: number;
    baseHeightPx: number;
  } | null>(null);

  if (!enabled) return null;

  const boostShader = isStreaming || voiceActive;
  const mobileOpen = mobileSnap !== "closed";

  const handleSheetTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (target?.closest("button[data-no-drag]")) return;
    const y = e.touches[0]?.clientY;
    const sheet = mobileSheetRef.current;
    if (typeof y !== "number" || !sheet) return;
    sheet.style.transition = "none";
    dragInfoRef.current = {
      startY: y,
      lastY: y,
      startTime: Date.now(),
      baseHeightPx: sheet.getBoundingClientRect().height,
    };
  };

  const handleSheetTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    const info = dragInfoRef.current;
    const sheet = mobileSheetRef.current;
    if (!info || !sheet) return;
    const y = e.touches[0]?.clientY;
    if (typeof y !== "number") return;
    info.lastY = y;
    const dy = y - info.startY;
    const vh = window.innerHeight || 800;

    if (dy < 0) {
      // Dragging up: smoothly expand height up to 84% of viewport (never push top bar off-screen)
      const nextH = Math.min(vh * 0.84, info.baseHeightPx - dy);
      sheet.style.transform = "translate3d(0, 0, 0)";
      sheet.style.height = `${Math.round(nextH)}px`;
    } else if (mobileSnap === "full") {
      // Dragging down from full: shrink height until half, then translate down
      const minHalf = vh * 0.64;
      const targetH = info.baseHeightPx - dy;
      if (targetH >= minHalf) {
        sheet.style.transform = "translate3d(0, 0, 0)";
        sheet.style.height = `${Math.round(targetH)}px`;
      } else {
        sheet.style.height = `${Math.round(minHalf)}px`;
        sheet.style.transform = `translate3d(0, ${Math.round(minHalf - targetH)}px, 0)`;
      }
    } else {
      // Dragging down from half: pure GPU translate3d
      sheet.style.height = `${Math.round(info.baseHeightPx)}px`;
      sheet.style.transform = `translate3d(0, ${Math.round(dy)}px, 0)`;
    }
  };

  const handleSheetTouchEnd = () => {
    const info = dragInfoRef.current;
    const sheet = mobileSheetRef.current;
    dragInfoRef.current = null;
    if (sheet) {
      sheet.style.transition = "";
      sheet.style.transform = "";
      sheet.style.height = "";
    }
    if (!info) return;

    const dy = info.lastY - info.startY;
    const elapsed = Math.max(1, Date.now() - info.startTime);
    const velocity = dy / elapsed;

    if (mobileSnap === "half") {
      if (dy < -40 || velocity < -0.3) {
        setMobileSnap("full");
      } else if (dy > 70 || velocity > 0.4) {
        setMobileSnap("closed");
      }
    } else if (mobileSnap === "full") {
      if (dy > 165 || velocity > 0.85) {
        setMobileSnap("closed");
      } else if (dy > 50 || velocity > 0.3) {
        setMobileSnap("half");
      }
    }
  };

  return (
    <>
      {/* ── Desktop Floating Pearl Glass Sidecar (>= 1024px) ─────────────── */}
      <aside
        aria-label={t("title")}
        aria-hidden={!isOpen}
        inert={!isOpen || undefined}
        className={cn(
          "pg-liquid-glass pg-glass-grain fixed top-4 right-4 bottom-4 z-40 hidden lg:flex w-[490px] xl:w-[520px] max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-[28px] will-change-transform",
          isOpen
            ? "visible pointer-events-auto translate-x-0 opacity-100"
            : "invisible pointer-events-none translate-x-6 opacity-0",
        )}
        style={{
          transition: isOpen
            ? "transform 250ms cubic-bezier(0.22,1,0.36,1), opacity 250ms cubic-bezier(0.22,1,0.36,1), visibility 0s linear 0ms"
            : "transform 250ms cubic-bezier(0.22,1,0.36,1), opacity 250ms cubic-bezier(0.22,1,0.36,1), visibility 0s linear 250ms",
        }}
      >
        <FluidShaderBg active={isOpen} boost={boostShader} />

        <header className="relative z-10 flex items-center justify-between gap-2 border-b border-black/[0.07] bg-white/15 px-4 py-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <DmhAiMark size={34} active={isOpen} boost={boostShader} className="shadow-sm" />
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[#121211]">
                <span className="truncate">{t("title")}</span>
              </div>
              <div className="truncate text-[11px] text-[#4E4D48]">{t("subtitle")}</div>
            </div>
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setHistoryOpen((v) => !v)}
              aria-label={t("recentThreads")}
              title={t("recentThreads")}
              className="pg-press pg-liquid-card flex size-8 items-center justify-center rounded-full text-[#4E4D48]"
            >
              <History className="size-3.5" aria-hidden />
            </button>
            <button
              type="button"
              onClick={() => {
                setHistoryOpen(false);
                startNewThread();
              }}
              aria-label={t("newChat")}
              title={t("newChat")}
              className="pg-press pg-liquid-card flex size-8 items-center justify-center rounded-full text-[#4E4D48]"
            >
              <Plus className="size-3.5" aria-hidden />
            </button>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label={t("close")}
              title={t("close")}
              className="pg-press pg-liquid-card flex size-8 items-center justify-center rounded-full text-[#4E4D48]"
            >
              <X className="size-3.5" aria-hidden />
            </button>
          </div>
        </header>

        {historyOpen && <ThreadHistoryDrawer onClose={() => setHistoryOpen(false)} />}

        <div className="relative z-10 flex-1 min-h-0 flex flex-col">
          <ConversationBody
            interactive={isOpen}
            onVoiceChange={setVoiceActive}
            onNavigate={() => setOpen(false)}
          />
        </div>
      </aside>

      {/* ── Mobile Tri-State Pearl Glass Bottom Sheet (< 1024px) ─────────── */}
      <div
        aria-hidden={!mobileOpen}
        inert={!mobileOpen || undefined}
        className={cn(
          "lg:hidden fixed inset-0 z-40",
          mobileOpen ? "visible pointer-events-auto opacity-100" : "invisible pointer-events-none opacity-0",
        )}
        style={{
          transition: mobileOpen
            ? "opacity 250ms ease, visibility 0s linear 0ms"
            : "opacity 250ms ease, visibility 0s linear 250ms",
        }}
      >
        <div
          onClick={() => setMobileSnap("closed")}
          className={cn(
            "absolute inset-0 bg-black/15 transition-opacity duration-250",
            mobileOpen ? "opacity-100" : "opacity-0",
          )}
          aria-hidden
        />
        <section
          ref={mobileSheetRef}
          aria-label={t("title")}
          className={cn(
            "pg-liquid-glass pg-glass-grain absolute left-0 right-0 bottom-0 flex flex-col overflow-hidden rounded-t-[30px] will-change-transform transition-[transform,height,opacity] duration-250 ease-[cubic-bezier(0.22,1,0.36,1)]",
            mobileOpen ? "translate-y-0 opacity-100" : "translate-y-full opacity-0",
          )}
          style={{
            height: mobileSnap === "full" ? "82dvh" : "64dvh",
            maxHeight: "calc(100% - 56px)",
          }}
        >
          <FluidShaderBg active={mobileOpen} boost={boostShader} />

          {/* Swipable Grab Pill + Header */}
          <div
            onTouchStart={handleSheetTouchStart}
            onTouchMove={handleSheetTouchMove}
            onTouchEnd={handleSheetTouchEnd}
            onTouchCancel={handleSheetTouchEnd}
            className="relative z-10 shrink-0 touch-none select-none px-4 pt-2.5 pb-2 border-b border-black/[0.06]"
          >
            <button
              type="button"
              aria-label={t("resizeSheet")}
              onClick={() => setMobileSnap(mobileSnap === "half" ? "full" : "half")}
              className="mx-auto mb-2 block h-1.5 w-12 rounded-full bg-black/20"
            />
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <DmhAiMark size={26} active={mobileOpen} boost={boostShader} />
                <span className="truncate text-xs font-semibold text-[#121211]">
                  {t("title")}
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  data-no-drag
                  onClick={() => setHistoryOpen((v) => !v)}
                  aria-label={t("recentThreads")}
                  className="pg-press pg-liquid-card flex size-8 items-center justify-center rounded-full text-[#4E4D48]"
                >
                  <History className="size-3.5" aria-hidden />
                </button>
                <button
                  type="button"
                  data-no-drag
                  onClick={() => {
                    setHistoryOpen(false);
                    startNewThread();
                  }}
                  aria-label={t("newChat")}
                  className="pg-press pg-liquid-card flex size-8 items-center justify-center rounded-full text-[#4E4D48]"
                >
                  <Plus className="size-3.5" aria-hidden />
                </button>
                <button
                  type="button"
                  data-no-drag
                  onClick={() => setMobileSnap("closed")}
                  aria-label={t("close")}
                  className="pg-press pg-liquid-card flex size-8 items-center justify-center rounded-full text-[#4E4D48]"
                >
                  <X className="size-3.5" aria-hidden />
                </button>
              </div>
            </div>
          </div>

          {historyOpen && <ThreadHistoryDrawer onClose={() => setHistoryOpen(false)} />}

          <div className="relative z-10 flex-1 min-h-0 flex flex-col">
            <ConversationBody
              compact
              interactive={mobileOpen}
              onVoiceChange={setVoiceActive}
              onNavigate={() => setMobileSnap("closed")}
            />
          </div>
        </section>
      </div>
    </>
  );
}
