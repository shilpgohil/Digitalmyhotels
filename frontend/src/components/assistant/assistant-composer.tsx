"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowUp, Mic, Slash, Square } from "lucide-react";
import { useTranslations } from "next-intl";

interface SpeechRecLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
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
  const [slashOpen, setSlashOpen] = useState(false);
  const [voiceOn, setVoiceOn] = useState(false);
  const [voiceLang, setVoiceLang] = useState<"en-IN" | "hi-IN">("en-IN");
  const [speechSupported, setSpeechSupported] = useState(false);
  const recRef = useRef<SpeechRecLike | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const win = window as unknown as {
      SpeechRecognition?: new () => SpeechRecLike;
      webkitSpeechRecognition?: new () => SpeechRecLike;
    };
    setSpeechSupported(Boolean(win.SpeechRecognition || win.webkitSpeechRecognition));
  }, []);

  const stopVoice = () => {
    try {
      recRef.current?.stop();
    } catch {
      // ignore
    }
    recRef.current = null;
    setVoiceOn(false);
    onVoiceChange?.(false);
  };

  useEffect(() => () => stopVoice(), []);

  const toggleVoice = () => {
    if (voiceOn) {
      stopVoice();
      return;
    }
    const win = window as unknown as {
      SpeechRecognition?: new () => SpeechRecLike;
      webkitSpeechRecognition?: new () => SpeechRecLike;
    };
    const Ctor = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!Ctor) return;
    try {
      const rec = new Ctor();
      rec.lang = voiceLang;
      rec.continuous = true;
      rec.interimResults = true;
      rec.onresult = (ev) => {
        let transcript = "";
        for (let i = 0; i < ev.results.length; i++) {
          transcript += ev.results[i][0]?.transcript ?? "";
        }
        setText(transcript);
      };
      rec.onerror = () => stopVoice();
      rec.onend = () => {
        setVoiceOn(false);
        onVoiceChange?.(false);
      };
      recRef.current = rec;
      rec.start();
      setVoiceOn(true);
      onVoiceChange?.(true);
    } catch {
      stopVoice();
    }
  };

  const handleSubmit = () => {
    const trimmed = text.trim();
    if (!trimmed || isStreaming) return;
    if (voiceOn) stopVoice();
    setSlashOpen(false);
    setText("");
    onSend(trimmed);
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
        {voiceOn ? (
          <div className="flex items-center justify-between gap-3 px-2 py-1.5">
            <div className="flex items-center gap-2 min-w-0">
              <span className="size-2.5 rounded-full bg-[#BE322A] animate-pulse shrink-0" />
              <span className="truncate text-xs font-medium text-[#121211]">
                {t("listeningLabel")}
              </span>
            </div>
            <div className="flex h-4 items-center gap-1 shrink-0" aria-hidden>
              <span className="pg-wave-bar w-1 h-full rounded-full bg-[#B88628]" style={{ animationDelay: "0ms" }} />
              <span className="pg-wave-bar w-1 h-full rounded-full bg-[#B88628]" style={{ animationDelay: "140ms" }} />
              <span className="pg-wave-bar w-1 h-full rounded-full bg-[#B88628]" style={{ animationDelay: "260ms" }} />
              <span className="pg-wave-bar w-1 h-full rounded-full bg-[#B88628]" style={{ animationDelay: "90ms" }} />
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => setVoiceLang((l) => (l === "en-IN" ? "hi-IN" : "en-IN"))}
                className="rounded-full bg-black/5 px-2 py-1 text-[10px] font-semibold text-[#4E4D48]"
              >
                {voiceLang === "en-IN" ? "EN" : "HI"}
              </button>
              <button
                type="button"
                onClick={handleSubmit}
                className="pg-press rounded-full bg-[#121211] px-3 py-1 text-[11px] font-semibold text-white"
              >
                {t("send")}
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-1.5">
            <textarea
              ref={textareaRef}
              rows={compact ? 1 : 2}
              value={text}
              onFocus={() => onInputFocus?.()}
              onChange={(e) => {
                const v = e.target.value;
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
                  <button
                    type="button"
                    onClick={toggleVoice}
                    className="pg-press inline-flex h-7 items-center gap-1 rounded-full bg-[#B88628]/14 px-2.5 text-[11px] font-medium text-[#8F7118] hover:bg-[#B88628]/22"
                  >
                    <Mic className="size-3" aria-hidden />
                    <span>{t("voiceBtn")}</span>
                  </button>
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
                  disabled={!text.trim()}
                  aria-label={t("send")}
                  className="pg-press flex size-8 items-center justify-center rounded-full bg-[#121211] text-white shadow-md disabled:opacity-35"
                >
                  <ArrowUp className="size-4" aria-hidden />
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
