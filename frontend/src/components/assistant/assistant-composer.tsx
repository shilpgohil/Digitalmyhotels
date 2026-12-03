"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowUp, Mic, Slash, Square, X } from "lucide-react";
import { useTranslations } from "next-intl";

interface SpeechRecResultLike extends ArrayLike<{ transcript: string }> {
  isFinal?: boolean;
}

interface SpeechRecLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives?: number;
  onresult: ((ev: { resultIndex?: number; results: ArrayLike<SpeechRecResultLike> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort?: () => void;
}

const SLASH_COMMANDS = [
  { cmd: "Show available rooms tonight", tag: "/rooms" },
  { cmd: "Show today's daily closing & cash balance", tag: "/closing" },
  { cmd: "List current in-house guests with pending dues", tag: "/dues" },
  { cmd: "Who is arriving today?", tag: "/arrivals" },
  { cmd: "Show expense summary this month", tag: "/expenses" },
  { cmd: "Show today's staff attendance & absentees", tag: "/attendance" },
] as const;

export function AssistantComposer({
  isStreaming,
  onSend,
  onStop,
  onVoiceChange,
  onInputFocus,
  compact = false,
}: {
  readonly isStreaming: boolean;
  readonly onSend: (text: string) => void;
  readonly onStop: () => void;
  readonly onVoiceChange?: (active: boolean) => void;
  readonly onInputFocus?: () => void;
  readonly compact?: boolean;
}) {
  const t = useTranslations("assistant");
  const [text, setText] = useState("");
  const [interimText, setInterimText] = useState("");
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [slashOpen, setSlashOpen] = useState(false);
  const [voiceOn, setVoiceOn] = useState(false);
  const [voiceLang, setVoiceLang] = useState<"en-IN" | "hi-IN">("en-IN");
  const [speechSupported, setSpeechSupported] = useState(false);
  const recRef = useRef<SpeechRecLike | null>(null);
  const baseTextRef = useRef("");
  const interimRef = useRef("");
  const retryTimerRef = useRef<number | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const win = window as unknown as {
      SpeechRecognition?: new () => SpeechRecLike;
      webkitSpeechRecognition?: new () => SpeechRecLike;
    };
    setSpeechSupported(Boolean(win.SpeechRecognition || win.webkitSpeechRecognition));
  }, []);

  const commitInterimToText = useCallback((extra = "") => {
    const pending = (extra || interimRef.current).trim();
    interimRef.current = "";
    setInterimText("");
    if (!pending) return baseTextRef.current;
    const base = baseTextRef.current;
    const sep = base && !base.endsWith(" ") ? " " : "";
    const merged = `${base}${sep}${pending}`;
    baseTextRef.current = merged;
    setText(merged);
    return merged;
  }, []);

  const releaseRec = useCallback((rec: SpeechRecLike | null) => {
    if (!rec) return;
    rec.onresult = null;
    rec.onerror = null;
    rec.onend = null;
    try {
      if (typeof rec.abort === "function") {
        rec.abort();
      } else {
        rec.stop();
      }
    } catch {
      // ignore
    }
  }, []);

  const stopVoice = useCallback(
    (commit = true) => {
      if (retryTimerRef.current !== null && typeof window !== "undefined") {
        window.clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
      const rec = recRef.current;
      recRef.current = null;
      releaseRec(rec);
      if (commit) {
        commitInterimToText();
      } else {
        interimRef.current = "";
        setInterimText("");
      }
      setVoiceOn(false);
      onVoiceChange?.(false);
    },
    [commitInterimToText, onVoiceChange, releaseRec],
  );

  useEffect(() => () => stopVoice(false), [stopVoice]);

  const startVoiceWithLang = useCallback(
    (lang: "en-IN" | "hi-IN", initialText: string, attempt = 0) => {
      const win = window as unknown as {
        SpeechRecognition?: new () => SpeechRecLike;
        webkitSpeechRecognition?: new () => SpeechRecLike;
      };
      const Ctor = win.SpeechRecognition || win.webkitSpeechRecognition;
      if (!Ctor) return;

      // Ensure any previous recognition instance is aborted & released immediately
      if (recRef.current) {
        releaseRec(recRef.current);
        recRef.current = null;
      }

      setVoiceError(null);
      try {
        const rec = new Ctor();
        rec.lang = lang;
        rec.continuous = true;
        rec.interimResults = true;
        rec.maxAlternatives = 1;
        baseTextRef.current = initialText;
        interimRef.current = "";
        setInterimText("");
        const startedAt = Date.now();

        rec.onresult = (ev) => {
          let sessionFinal = "";
          let sessionInterim = "";
          for (let i = 0; i < ev.results.length; i++) {
            const res = ev.results[i];
            const part = res?.[0]?.transcript ?? "";
            if (!part) continue;
            if (res?.isFinal) {
              sessionFinal += part;
            } else {
              sessionInterim += part;
            }
          }

          const prefix = initialText.trimEnd();
          const finalTrim = sessionFinal.trim();
          const committed = [prefix, finalTrim].filter(Boolean).join(" ");
          baseTextRef.current = committed;
          setText(committed);

          const cleanInterim = sessionInterim.trimStart();
          interimRef.current = cleanInterim;
          setInterimText(cleanInterim);
        };

        rec.onerror = (ev?: unknown) => {
          const code = (ev as { error?: string } | undefined)?.error;
          if (recRef.current !== rec) return;
          recRef.current = null;
          releaseRec(rec);

          // If the previous OS audio session was still closing, retry once cleanly
          if (
            (code === "aborted" || code === "audio-capture") &&
            attempt === 0 &&
            Date.now() - startedAt < 500 &&
            typeof window !== "undefined"
          ) {
            retryTimerRef.current = window.setTimeout(() => {
              retryTimerRef.current = null;
              startVoiceWithLang(lang, baseTextRef.current, 1);
            }, 160);
            return;
          }

          commitInterimToText();
          setVoiceOn(false);
          onVoiceChange?.(false);
          if (code === "not-allowed" || code === "service-not-allowed") {
            setVoiceError("Microphone permission denied. Please allow mic access.");
          } else if (code === "network") {
            setVoiceError("Voice service unavailable right now. You can type below.");
          } else if (code && code !== "no-speech") {
            setVoiceError(`Voice input stopped (${code}). Tap Voice input to retry.`);
          }
        };

        rec.onend = () => {
          if (recRef.current === rec) {
            recRef.current = null;
            commitInterimToText();
            setVoiceOn(false);
            onVoiceChange?.(false);
          }
        };

        recRef.current = rec;
        rec.start();
        setVoiceOn(true);
        onVoiceChange?.(true);
      } catch {
        if (attempt === 0 && typeof window !== "undefined") {
          retryTimerRef.current = window.setTimeout(() => {
            retryTimerRef.current = null;
            startVoiceWithLang(lang, initialText, 1);
          }, 160);
          return;
        }
        stopVoice(true);
        setVoiceError("Could not start microphone. Please try again.");
      }
    },
    [commitInterimToText, onVoiceChange, releaseRec, stopVoice],
  );

  const toggleVoice = () => {
    if (voiceOn) {
      stopVoice(true);
      return;
    }
    startVoiceWithLang(voiceLang, text);
  };

  const switchVoiceLang = () => {
    if (voiceOn) return;
    setVoiceLang((prev) => (prev === "en-IN" ? "hi-IN" : "en-IN"));
  };

  const handleSubmit = () => {
    const combined = [text.trim(), interimRef.current.trim()].filter(Boolean).join(" ");
    if (!combined || isStreaming) return;
    if (voiceOn) stopVoice(false);
    setSlashOpen(false);
    setVoiceError(null);
    setText("");
    setInterimText("");
    interimRef.current = "";
    baseTextRef.current = "";
    onSend(combined);
  };

  return (
    <div className="relative">
      {slashOpen && (
        <div className="pg-msg-rise pg-liquid-composer absolute bottom-full left-0 right-0 mb-2 rounded-2xl p-1.5 z-30">
          <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-[#83817A]">
            {t("quickCommands")}
          </div>
          {SLASH_COMMANDS.map((item) => (
            <button
              key={item.tag}
              type="button"
              onClick={() => {
                setSlashOpen(false);
                setText("");
                onSend(item.cmd);
              }}
              className="w-full rounded-xl px-2.5 py-2 text-left text-xs hover:bg-black/5 flex items-center justify-between gap-2"
            >
              <span className="truncate font-medium text-[#121211]">{item.cmd}</span>
              <span className="font-mono text-[10px] text-[#B88628]">{item.tag}</span>
            </button>
          ))}
        </div>
      )}

      <div className="pg-liquid-composer rounded-[26px] p-2.5">
        {voiceOn && (
          <div className="mb-1.5 flex items-center justify-between gap-2 rounded-2xl bg-[#B88628]/10 px-2.5 py-1.5">
            <div className="flex items-center gap-2 min-w-0">
              <span className="size-2 rounded-full bg-[#BE322A] animate-pulse shrink-0" />
              <span className="truncate text-[11px] font-medium text-[#121211]">
                {t("listeningLabel")}
              </span>
              <div className="flex h-3.5 items-center gap-0.5 shrink-0" aria-hidden>
                <span className="pg-wave-bar w-0.5 h-full rounded-full bg-[#B88628]" style={{ animationDelay: "0ms" }} />
                <span className="pg-wave-bar w-0.5 h-full rounded-full bg-[#B88628]" style={{ animationDelay: "140ms" }} />
                <span className="pg-wave-bar w-0.5 h-full rounded-full bg-[#B88628]" style={{ animationDelay: "260ms" }} />
                <span className="pg-wave-bar w-0.5 h-full rounded-full bg-[#B88628]" style={{ animationDelay: "90ms" }} />
              </div>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <span className="rounded-full bg-white/80 px-2 py-0.5 text-[10px] font-semibold text-[#4E4D48] ring-1 ring-black/10">
                {voiceLang === "en-IN" ? "EN" : "HI"}
              </span>
              <button
                type="button"
                onClick={() => stopVoice(true)}
                aria-label={t("dismiss")}
                className="pg-press rounded-full p-1 text-[#4E4D48] hover:bg-black/5"
              >
                <X className="size-3" aria-hidden />
              </button>
            </div>
          </div>
        )}

        <div className="space-y-1.5">
          {voiceError && (
            <div className="rounded-xl bg-[#FBE4E1] px-2.5 py-1 text-[11px] text-[#BE322A] flex items-center justify-between gap-2">
              <span>{voiceError}</span>
              <button
                type="button"
                onClick={() => setVoiceError(null)}
                className="font-semibold underline shrink-0"
              >
                {t("dismiss")}
              </button>
            </div>
          )}

          {voiceOn && interimText && (
            <div className="px-2 text-[12px] leading-snug text-[#6B6962]">
              <span>{interimText}</span>
              <span className="pg-stream-caret" aria-hidden />
            </div>
          )}

          <textarea
            ref={textareaRef}
            rows={compact ? 1 : 2}
            value={text}
            onFocus={() => onInputFocus?.()}
            onChange={(e) => {
              const v = e.target.value;
              baseTextRef.current = v;
              setText(v);
              setSlashOpen(v.startsWith("/"));
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                handleSubmit();
              }
            }}
            placeholder={t("placeholder")}
            className="pg-composer-input w-full resize-none border-0 px-2 py-0.5 text-[13.5px] leading-relaxed text-[#121211] placeholder:text-[#83817A] focus:outline-none"
          />

          <div className="flex items-center justify-between px-1">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setSlashOpen((v) => !v)}
                className="pg-press inline-flex h-7 items-center gap-1 rounded-full bg-black/[0.045] px-2.5 text-[11px] font-medium text-[#4E4D48] hover:bg-black/[0.08]"
              >
                <Slash className="size-3" aria-hidden />
                <span>{t("commandsBtn")}</span>
              </button>
              {speechSupported && (
                <>
                  <button
                    type="button"
                    onClick={toggleVoice}
                    className={
                      voiceOn
                        ? "pg-press inline-flex h-7 items-center gap-1 rounded-full bg-[#BE322A]/12 px-2.5 text-[11px] font-medium text-[#BE322A]"
                        : "pg-press inline-flex h-7 items-center gap-1 rounded-full bg-[#B88628]/14 px-2.5 text-[11px] font-medium text-[#8F7118] hover:bg-[#B88628]/22"
                    }
                  >
                    <Mic className="size-3" aria-hidden />
                    <span>{voiceOn ? t("stop") : t("voiceBtn")}</span>
                  </button>
                  {!voiceOn && (
                    <button
                      type="button"
                      onClick={switchVoiceLang}
                      className="pg-press inline-flex h-7 items-center rounded-full bg-black/[0.045] px-2 text-[10px] font-semibold text-[#4E4D48] hover:bg-black/[0.08]"
                      title="Select voice language before speaking (EN / HI)"
                    >
                      {voiceLang === "en-IN" ? "EN" : "HI"}
                    </button>
                  )}
                </>
              )}
            </div>

            {isStreaming ? (
              <button
                type="button"
                onClick={onStop}
                aria-label={t("stop")}
                className="pg-press flex size-8 items-center justify-center rounded-full bg-[#BE322A] text-white shadow-md"
              >
                <Square className="size-3.5 fill-current" aria-hidden />
              </button>
            ) : (
              <button
                type="button"
                onClick={handleSubmit}
                disabled={!text.trim() && !interimText.trim()}
                aria-label={t("send")}
                className="pg-press flex size-8 items-center justify-center rounded-full bg-[#121211] text-white shadow-md disabled:opacity-35"
              >
                <ArrowUp className="size-4" aria-hidden />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
