"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch, refreshAccessToken } from "@/lib/api/client";
import { getAccessToken } from "@/lib/auth/session";
import type {
  AssistantCard,
  AssistantThreadDetailOut,
  AssistantThreadOut,
  AssistantTraceStep,
  AssistantUiMessage,
} from "@/lib/assistant/types";

interface ThreadListOut {
  items: AssistantThreadOut[];
  total: number;
}

export function useAssistantStream(hotelId: string | null, enabled: boolean) {
  const qc = useQueryClient();
  const [threadId, setThreadId] = useState<string | null>(null);
  const [messages, setMessages] = useState<AssistantUiMessage[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const pendingQueueRef = useRef<{
    botMsgId: string;
    text: string;
    doneReceived: boolean;
  } | null>(null);
  const dripTimerRef = useRef<number | null>(null);

  const stopDripTimer = useCallback(() => {
    if (dripTimerRef.current !== null && typeof window !== "undefined") {
      window.clearInterval(dripTimerRef.current);
    }
    dripTimerRef.current = null;
    pendingQueueRef.current = null;
  }, []);

  const threadsQuery = useQuery({
    queryKey: ["assistant-threads", hotelId],
    queryFn: () =>
      apiFetch<ThreadListOut>("/api/v1/assistant/threads?limit=30&offset=0", {
        hotelId: hotelId ?? undefined,
      }),
    enabled: enabled && !!hotelId,
    staleTime: 30_000,
  });

  // Reset local thread state if hotel switches
  useEffect(() => {
    abortRef.current?.abort();
    stopDripTimer();
    setThreadId(null);
    setMessages([]);
    setIsStreaming(false);
    setError(null);
  }, [hotelId, stopDripTimer]);

  const clearError = useCallback(() => {
    setError(null);
  }, []);

  const stop = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    stopDripTimer();
    setIsStreaming(false);
    setMessages((prev) =>
      prev.map((m) => (m.streaming ? { ...m, streaming: false } : m)),
    );
  }, [stopDripTimer]);

  const startNewChat = useCallback(() => {
    stop();
    setThreadId(null);
    setMessages([]);
    setError(null);
  }, [stop]);

  const loadThread = useCallback(
    async (id: string) => {
      stop();
      setError(null);
      try {
        const detail = await apiFetch<AssistantThreadDetailOut>(
          `/api/v1/assistant/threads/${id}`,
          { hotelId: hotelId ?? undefined },
        );
        setThreadId(detail.thread.id);
        setMessages(
          detail.messages.map((m) => ({
            id: m.id,
            role: m.role,
            content: m.content,
            cards: m.cards_json ?? [],
            traces: m.trace_json ?? [],
            suggestions: m.suggestions_json ?? [],
          })),
        );
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to load conversation");
      }
    },
    [hotelId, stop],
  );

  const deleteThread = useCallback(
    async (id: string) => {
      await apiFetch(`/api/v1/assistant/threads/${id}`, {
        method: "DELETE",
        hotelId: hotelId ?? undefined,
      });
      if (threadId === id) {
        startNewChat();
      }
      qc.invalidateQueries({ queryKey: ["assistant-threads", hotelId] });
    },
    [hotelId, qc, startNewChat, threadId],
  );

  const sendMessage = useCallback(
    async (text: string, route?: string) => {
      const trimmed = text.trim();
      if (!trimmed || isStreaming || !hotelId) return;

      setError(null);
      const userMsgId = `u_${Date.now()}`;
      const botMsgId = `a_${Date.now()}`;

      setMessages((prev) => [
        ...prev,
        {
          id: userMsgId,
          role: "user",
          content: trimmed,
          cards: [],
          traces: [],
          suggestions: [],
        },
        {
          id: botMsgId,
          role: "assistant",
          content: "",
          cards: [],
          traces: [],
          suggestions: [],
          streaming: true,
        },
      ]);
      setIsStreaming(true);

      const ctrl = new AbortController();
      abortRef.current = ctrl;

      const doFetch = async (token: string | null) => {
        const headers: Record<string, string> = {
          "Content-Type": "application/json",
        };
        if (token) headers["Authorization"] = `Bearer ${token}`;
        if (hotelId) headers["X-Hotel-Id"] = hotelId;
        return fetch("/api/v1/assistant/stream", {
          method: "POST",
          headers,
          body: JSON.stringify({
            thread_id: threadId,
            message: trimmed,
            page_context: route ? { route } : undefined,
          }),
          signal: ctrl.signal,
        });
      };

      let streamCompleted = false;

      try {
        let token = getAccessToken();
        let res: Response | null = null;
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            res = await doFetch(token);
            if (res.status === 401) {
              const refreshed = await refreshAccessToken();
              if (refreshed) {
                token = getAccessToken();
                res = await doFetch(token);
              }
            }
            if ((res.status === 502 || res.status === 503 || res.status === 504) && attempt === 0) {
              await new Promise((r) => setTimeout(r, 1100));
              continue;
            }
            break;
          } catch (netErr) {
            if ((netErr as Error)?.name === "AbortError" || attempt === 1) {
              throw netErr;
            }
            await new Promise((r) => setTimeout(r, 1100));
          }
        }

        if (!res || !res.ok || !res.body) {
          let errMsg = `Request failed (${res?.status ?? "network"})`;
          try {
            if (res) {
              const j = await res.json();
              errMsg = j?.error?.message ?? errMsg;
            }
          } catch {
            /* ignore */
          }
          throw new Error(errMsg);
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder("utf-8");
        let buffer = "";
        pendingQueueRef.current = { botMsgId, text: "", doneReceived: false };

        const ensureDripRunning = () => {
          if (dripTimerRef.current !== null || typeof window === "undefined") return;
          dripTimerRef.current = window.setInterval(() => {
            const q = pendingQueueRef.current;
            if (!q) {
              stopDripTimer();
              return;
            }
            if (q.text.length > 0) {
              // Release one word (or up to 14 chars for unbroken tokens) per tick
              const m = /^\S*\s*/.exec(q.text);
              const takeLen = m && m[0].length > 0 ? Math.min(m[0].length, 14) : 1;
              const slice = q.text.slice(0, takeLen);
              q.text = q.text.slice(takeLen);
              setMessages((prev) =>
                prev.map((msg) =>
                  msg.id === q.botMsgId
                    ? { ...msg, content: msg.content + slice }
                    : msg,
                ),
              );
              return;
            }
            if (q.doneReceived) {
              const finishedId = q.botMsgId;
              stopDripTimer();
              setIsStreaming(false);
              setMessages((prev) =>
                prev.map((msg) =>
                  msg.id === finishedId ? { ...msg, streaming: false } : msg,
                ),
              );
              qc.invalidateQueries({ queryKey: ["assistant-threads", hotelId] });
            }
          }, 20);
        };

        const handleEvent = (evName: string, rawData: string) => {
          let data: Record<string, unknown>;
          try {
            data = JSON.parse(rawData) as Record<string, unknown>;
          } catch {
            return;
          }

          if (evName === "meta" && typeof data.thread_id === "string") {
            setThreadId(data.thread_id);
          } else if (evName === "trace") {
            const step = data as unknown as AssistantTraceStep;
            setMessages((prev) =>
              prev.map((m) => {
                if (m.id !== botMsgId) return m;
                const idx = m.traces.findIndex(
                  (t) =>
                    (t.agent && step.agent && t.agent === step.agent) ||
                    (t.step && step.step && t.step === step.step),
                );
                const nextTraces = [...m.traces];
                if (idx >= 0) nextTraces[idx] = step;
                else nextTraces.push(step);
                return { ...m, traces: nextTraces };
              }),
            );
          } else if (evName === "card") {
            const card = data as unknown as AssistantCard;
            setMessages((prev) =>
              prev.map((m) =>
                m.id === botMsgId ? { ...m, cards: [...m.cards, card] } : m,
              ),
            );
          } else if (evName === "delta" && typeof data.text === "string") {
            if (pendingQueueRef.current) {
              pendingQueueRef.current.text += data.text;
              ensureDripRunning();
            }
          } else if (evName === "suggestions" && Array.isArray(data.items)) {
            const items = data.items.filter(
              (x): x is string => typeof x === "string",
            );
            setMessages((prev) =>
              prev.map((m) =>
                m.id === botMsgId ? { ...m, suggestions: items } : m,
              ),
            );
          } else if (evName === "error" && typeof data.message === "string") {
            setError(data.message);
          } else if (evName === "done") {
            streamCompleted = true;
            if (pendingQueueRef.current) {
              pendingQueueRef.current.doneReceived = true;
              if (pendingQueueRef.current.text.length === 0) {
                stopDripTimer();
                setIsStreaming(false);
                setMessages((prev) =>
                  prev.map((m) =>
                    m.id === botMsgId ? { ...m, streaming: false } : m,
                  ),
                );
                qc.invalidateQueries({ queryKey: ["assistant-threads", hotelId] });
              } else {
                ensureDripRunning();
              }
            }
          }
        };

        const processBlocks = (blocks: string[]) => {
          for (const block of blocks) {
            if (!block.trim()) continue;
            let evName = "message";
            const dataLines: string[] = [];
            for (const line of block.split(/\r?\n/)) {
              if (line.startsWith("event:")) evName = line.slice(6).trim();
              else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
            }
            if (dataLines.length > 0) handleEvent(evName, dataLines.join("\n"));
          }
        };

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const blocks = buffer.split(/\r?\n\r?\n/);
          buffer = blocks.pop() ?? "";
          processBlocks(blocks);
        }
        buffer += decoder.decode();
        if (buffer.trim()) {
          processBlocks([buffer]);
        }
        // If stream closed cleanly without a final "done" frame, mark doneReceived
        if (pendingQueueRef.current) {
          pendingQueueRef.current.doneReceived = true;
          if (pendingQueueRef.current.text.length === 0) {
            stopDripTimer();
            setIsStreaming(false);
            setMessages((prev) =>
              prev.map((m) =>
                m.id === botMsgId ? { ...m, streaming: false } : m,
              ),
            );
          }
        }
      } catch (err) {
        // iOS Safari occasionally throws "TypeError: Load failed" when an
        // HTTP/2 SSE stream closes cleanly right after the final `done` frame.
        if (streamCompleted) {
          return;
        }
        stopDripTimer();
        setIsStreaming(false);
        setMessages((prev) =>
          prev
            .map((m) => (m.streaming ? { ...m, streaming: false } : m))
            .filter(
              (m) =>
                !(
                  m.id === botMsgId &&
                  !m.content &&
                  m.cards.length === 0 &&
                  m.traces.length === 0
                ),
            ),
        );
        if ((err as Error)?.name !== "AbortError") {
          const raw = err instanceof Error ? err.message : "";
          const isNetErr = /load failed|failed to fetch|networkerror|network error|offline/i.test(
            raw,
          );
          setError(
            isNetErr
              ? "Connection interrupted while reaching DMH Intelligence. Please tap Send again."
              : raw || "DMH Intelligence connection error",
          );
        }
      } finally {
        abortRef.current = null;
      }
    },
    [hotelId, isStreaming, qc, stopDripTimer, threadId],
  );

  return {
    threadId,
    messages,
    isStreaming,
    error,
    clearError,
    threads: threadsQuery.data?.items ?? [],
    threadsLoading: threadsQuery.isLoading,
    sendMessage,
    stop,
    startNewChat,
    loadThread,
    deleteThread,
  };
}

export {
  AssistantProvider,
  useAssistant,
  ASSISTANT_SHEET_EVENT,
  type AssistantMobileSnap,
} from "@/lib/assistant/assistant-context";

export type {
  AssistantCard as AssistantCardItem,
  AssistantTraceStep as AssistantTraceItem,
} from "@/lib/assistant/types";
