"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { DmhEmblemLoader } from "@/components/ui/dmh-emblem-loader";

/**
 * Form-heavy creation/edit routes where pull-to-refresh is disabled so staff
 * scrolling near the top of a multi-section entry screen never trigger a
 * disruptive data refetch mid-edit.
 */
const FORM_ENTRY_PREFIXES = [
  "/checkin",
  "/advance-booking",
  "/edit-hotel",
  "/staff/new",
  "/settings",
  "/admin/add-hotel",
  "/admin/settings",
];

const PULL_SLOP_PX = 10;
const TRIGGER_DISTANCE_PX = 54;
const MAX_VISUAL_PULL_PX = 82;

function isRouteDisabled(pathname: string): boolean {
  if (
    FORM_ENTRY_PREFIXES.some(
      (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
    )
  ) {
    return true;
  }
  return /^\/admin\/hotels\/[^/]+\/edit(?:\/|$)/.test(pathname);
}

function findActiveScrollEl(): HTMLElement | null {
  const root = document.getElementById("main-content");
  if (!root) return null;
  const partnerMain = root.querySelector("main");
  if (partnerMain instanceof HTMLElement) {
    const oy = window.getComputedStyle(partnerMain).overflowY;
    if (oy === "auto" || oy === "scroll") return partnerMain;
  }
  const rootOy = window.getComputedStyle(root).overflowY;
  if (rootOy === "auto" || rootOy === "scroll") return root;
  return partnerMain instanceof HTMLElement ? partnerMain : root;
}

function isBlockingOverlayOpen(): boolean {
  if (document.querySelector('[role="dialog"][data-state="open"], [aria-modal="true"]')) {
    return true;
  }
  const assistantEls = document.querySelectorAll('[aria-label="DMH Intelligence"]');
  for (const el of assistantEls) {
    if (el.getAttribute("aria-hidden") === "true") continue;
    if (el.closest('[aria-hidden="true"]')) continue;
    return true;
  }
  return false;
}

function shouldIgnoreTouchTarget(target: EventTarget | null, scrollEl: HTMLElement): boolean {
  if (!(target instanceof Element)) return true;
  if (!scrollEl.contains(target)) return true;

  let cur: Element | null = target;
  while (cur && cur !== scrollEl) {
    const tag = cur.tagName;
    if (
      tag === "INPUT" ||
      tag === "TEXTAREA" ||
      tag === "SELECT" ||
      tag === "CANVAS" ||
      cur.getAttribute("contenteditable") === "true" ||
      cur.hasAttribute("data-no-pull-refresh") ||
      cur.getAttribute("role") === "dialog" ||
      cur.getAttribute("aria-modal") === "true"
    ) {
      return true;
    }
    const slot = cur.getAttribute("data-slot");
    if (
      slot === "dialog-content" ||
      slot === "sheet-content" ||
      slot === "popover-content" ||
      slot === "dropdown-menu-content"
    ) {
      return true;
    }
    if (cur instanceof HTMLElement) {
      const style = window.getComputedStyle(cur);
      const oy = style.overflowY;
      if (
        (oy === "auto" || oy === "scroll") &&
        cur.scrollHeight > cur.clientHeight + 2 &&
        cur.scrollTop > 0
      ) {
        return true;
      }
    }
    cur = cur.parentElement;
  }
  return false;
}

/**
 * PullToRefresh — mobile touch pull-down refresher for locked app-shell layouts.
 *
 * Uses passive listeners + an isolated floating <DmhEmblemLoader /> badge under
 * the header so `<main>` is never CSS-transformed (preserving fixed modals,
 * sticky headers, horizontal tables, and bottom tab bars). Refreshes active
 * React Query data + RSC state rather than hard-reloading the browser document.
 */
export function PullToRefresh() {
  const pathname = usePathname();
  const router = useRouter();
  const queryClient = useQueryClient();

  const [pullY, setPullY] = useState(0);
  const [refreshing, setRefreshing] = useState(false);

  const refreshingRef = useRef(false);
  const pullYRef = useRef(0);
  const gestureRef = useRef<{
    active: boolean;
    locked: "pull" | null;
    startX: number;
    startY: number;
    scrollEl: HTMLElement | null;
  }>({
    active: false,
    locked: null,
    startX: 0,
    startY: 0,
    scrollEl: null,
  });

  const disabled = isRouteDisabled(pathname);

  const triggerRefresh = useCallback(async () => {
    if (refreshingRef.current) return;
    refreshingRef.current = true;
    setRefreshing(true);
    setPullY(TRIGGER_DISTANCE_PX);
    pullYRef.current = TRIGGER_DISTANCE_PX;

    try {
      router.refresh();
      await Promise.race([
        Promise.allSettled([
          queryClient.invalidateQueries({ refetchType: "active" }),
          new Promise<void>((resolve) => setTimeout(resolve, 480)),
        ]),
        new Promise<void>((resolve) => setTimeout(resolve, 4000)),
      ]);
    } finally {
      refreshingRef.current = false;
      setRefreshing(false);
      setPullY(0);
      pullYRef.current = 0;
    }
  }, [queryClient, router]);

  useEffect(() => {
    if (disabled) {
      gestureRef.current.active = false;
      gestureRef.current.locked = null;
      if (!refreshingRef.current) {
        setPullY(0);
        pullYRef.current = 0;
      }
      return;
    }

    const disarm = () => {
      gestureRef.current.active = false;
      gestureRef.current.locked = null;
      gestureRef.current.scrollEl = null;
      if (!refreshingRef.current && pullYRef.current !== 0) {
        pullYRef.current = 0;
        setPullY(0);
      }
    };

    const onTouchStart = (e: TouchEvent) => {
      if (refreshingRef.current || e.touches.length !== 1) return;
      if (isBlockingOverlayOpen()) return;
      const scrollEl = findActiveScrollEl();
      if (!scrollEl || scrollEl.scrollTop > 1) return;
      if (shouldIgnoreTouchTarget(e.target, scrollEl)) return;

      const t = e.touches[0];
      gestureRef.current = {
        active: true,
        locked: null,
        startX: t.clientX,
        startY: t.clientY,
        scrollEl,
      };
    };

    const onTouchMove = (e: TouchEvent) => {
      const g = gestureRef.current;
      if (!g.active || refreshingRef.current) return;
      if (e.touches.length !== 1 || !g.scrollEl || g.scrollEl.scrollTop > 2) {
        disarm();
        return;
      }

      const t = e.touches[0];
      const dx = t.clientX - g.startX;
      const dy = t.clientY - g.startY;

      if (g.locked === null) {
        if (Math.hypot(dx, dy) < PULL_SLOP_PX) return;
        // Abort cleanly for scrolling down the page (dy <= 0) or horizontal table swipes
        if (dy <= 0 || Math.abs(dx) > Math.abs(dy) * 0.85) {
          disarm();
          return;
        }
        g.locked = "pull";
      }

      const damped = Math.min(
        MAX_VISUAL_PULL_PX,
        Math.max(0, (dy - PULL_SLOP_PX) * 0.48),
      );
      pullYRef.current = damped;
      setPullY(damped);
    };

    const onTouchEnd = () => {
      const g = gestureRef.current;
      const wasPulling = g.active && g.locked === "pull";
      const finalPull = pullYRef.current;
      g.active = false;
      g.locked = null;
      g.scrollEl = null;

      if (refreshingRef.current) return;
      if (wasPulling && finalPull >= TRIGGER_DISTANCE_PX) {
        void triggerRefresh();
      } else if (pullYRef.current !== 0) {
        pullYRef.current = 0;
        setPullY(0);
      }
    };

    window.addEventListener("touchstart", onTouchStart, { passive: true });
    window.addEventListener("touchmove", onTouchMove, { passive: true });
    window.addEventListener("touchend", onTouchEnd, { passive: true });
    window.addEventListener("touchcancel", onTouchEnd, { passive: true });
    return () => {
      disarm();
      window.removeEventListener("touchstart", onTouchStart);
      window.removeEventListener("touchmove", onTouchMove);
      window.removeEventListener("touchend", onTouchEnd);
      window.removeEventListener("touchcancel", onTouchEnd);
    };
  }, [disabled, pathname, triggerRefresh]);

  const visible = refreshing || pullY > 6;
  if (!visible) return null;

  const progress = Math.min(1, pullY / TRIGGER_DISTANCE_PX);
  const ready = refreshing || pullY >= TRIGGER_DISTANCE_PX;
  const scale = refreshing ? 1 : 0.72 + progress * 0.28;
  const opacity = refreshing ? 1 : Math.min(1, progress * 1.15);

  return (
    <div
      aria-live="polite"
      aria-label={refreshing ? "Refreshing" : undefined}
      className="pointer-events-none fixed left-1/2 z-[9997] -translate-x-1/2 lg:hidden"
      style={{
        top: `calc(5.25rem + env(safe-area-inset-top, 0px) + ${Math.round(pullY * 0.55)}px)`,
        opacity,
        transition: refreshing || pullY === 0 ? "top 180ms ease, opacity 180ms ease" : "none",
      }}
    >
      <div style={{ transform: `scale(${scale})`, transition: refreshing ? "transform 150ms ease" : "none" }}>
        <DmhEmblemLoader
          size={42}
          spinning={refreshing}
          progress={progress}
          ready={ready}
        />
      </div>
    </div>
  );
}
