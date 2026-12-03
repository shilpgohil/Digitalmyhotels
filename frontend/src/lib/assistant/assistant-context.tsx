"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { useAuth } from "@/lib/auth/auth-context";
import { PERMISSIONS } from "@/lib/permissions";
import { useAssistantStream } from "@/lib/assistant/use-assistant-stream";
import type { AssistantThreadOut, AssistantUiMessage } from "@/lib/assistant/types";

export const ASSISTANT_SHEET_EVENT = "dmh:assistant-sheet";

export type AssistantMobileSnap = "closed" | "half" | "full";

interface AssistantContextValue {
  enabled: boolean;
  isOpen: boolean;
  mobileSnap: AssistantMobileSnap;
  setOpen: (v: boolean) => void;
  setMobileSnap: (snap: AssistantMobileSnap) => void;
  toggleOpen: () => void;
  messages: AssistantUiMessage[];
  isStreaming: boolean;
  error: string | null;
  clearError: () => void;
  sendMessage: (prompt: string) => Promise<void>;
  stopStreaming: () => void;
  threads: AssistantThreadOut[];
  threadsLoading: boolean;
  activeThreadId: string | null;
  selectThread: (id: string) => Promise<void>;
  deleteThread: (id: string) => Promise<void>;
  startNewThread: () => void;
}

const AssistantContext = createContext<AssistantContextValue | null>(null);

export function AssistantProvider({ children }: { readonly children: ReactNode }) {
  const { user, activeHotelId, activeRoleCode, can } = useAuth();
  const enabled =
    Boolean(activeHotelId) &&
    activeRoleCode === "owner" &&
    !user?.is_super_admin &&
    can(PERMISSIONS.assistantUse);

  const [isOpen, setIsOpenState] = useState(false);
  const [mobileSnap, setMobileSnapState] = useState<AssistantMobileSnap>("closed");

  const stream = useAssistantStream(activeHotelId, enabled);

  // Close drawer/sheet if user switches to a hotel or role without access
  useEffect(() => {
    if (!enabled) {
      setIsOpenState(false);
      setMobileSnapState("closed");
    }
  }, [enabled]);

  // Notify mobile bottom tab bar whenever the mobile sheet opens/closes
  useEffect(() => {
    if (typeof window === "undefined") return;
    window.dispatchEvent(
      new CustomEvent(ASSISTANT_SHEET_EVENT, {
        detail: { open: mobileSnap !== "closed" },
      }),
    );
  }, [mobileSnap]);

  const setOpen = useCallback(
    (v: boolean) => {
      if (!enabled && v) return;
      setIsOpenState(v);
    },
    [enabled],
  );

  const setMobileSnap = useCallback(
    (snap: AssistantMobileSnap) => {
      if (!enabled && snap !== "closed") return;
      setMobileSnapState(snap);
    },
    [enabled],
  );

  const toggleOpen = useCallback(() => {
    if (!enabled) return;
    if (typeof window !== "undefined" && window.innerWidth < 1024) {
      setMobileSnapState((prev) => (prev === "closed" ? "half" : "closed"));
    } else {
      setIsOpenState((prev) => !prev);
    }
  }, [enabled]);

  // Global Cmd/Ctrl + K and Escape shortcuts
  useEffect(() => {
    if (!enabled || typeof window === "undefined") return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        toggleOpen();
      } else if (e.key === "Escape") {
        setIsOpenState(false);
        setMobileSnapState("closed");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enabled, toggleOpen]);

  const value = useMemo<AssistantContextValue>(
    () => ({
      enabled,
      isOpen,
      mobileSnap,
      setOpen,
      setMobileSnap,
      toggleOpen,
      messages: stream.messages,
      isStreaming: stream.isStreaming,
      error: stream.error,
      clearError: stream.clearError,
      sendMessage: stream.sendMessage,
      stopStreaming: stream.stop,
      threads: stream.threads,
      threadsLoading: stream.threadsLoading,
      activeThreadId: stream.threadId,
      selectThread: stream.loadThread,
      deleteThread: stream.deleteThread,
      startNewThread: stream.startNewChat,
    }),
    [
      enabled,
      isOpen,
      mobileSnap,
      setOpen,
      setMobileSnap,
      toggleOpen,
      stream.messages,
      stream.isStreaming,
      stream.error,
      stream.clearError,
      stream.sendMessage,
      stream.stop,
      stream.threads,
      stream.threadsLoading,
      stream.threadId,
      stream.loadThread,
      stream.deleteThread,
      stream.startNewChat,
    ],
  );

  return (
    <AssistantContext.Provider value={value}>
      {children}
    </AssistantContext.Provider>
  );
}

export function useAssistant(): AssistantContextValue {
  const ctx = useContext(AssistantContext);
  if (!ctx) {
    throw new Error("useAssistant must be used inside <AssistantProvider>");
  }
  return ctx;
}
