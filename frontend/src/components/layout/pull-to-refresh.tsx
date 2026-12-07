"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { DmhEmblemLoader } from "@/components/ui/dmh-emblem-loader";

const PULL_SLOP_PX = 10;
const TRIGGER_DISTANCE_PX = 54;
const MAX_VISUAL_PULL_PX = 82;

function findActiveScrollEl(): HTMLElement | null {
  const shell = document.querySelector<HTMLElement>('[data-slot="partner-shell"]');
  if (shell) {
    const shellOy = window.getComputedStyle(shell).overflowY;
    if (shellOy === "auto" || shellOy === "scroll") return shell;
  }

  const root = document.getElementById("main-content");
  if (root) {
    const rootOy = window.getComputedStyle(root).overflowY;
    if (rootOy === "auto" || rootOy === "scroll") return root;

    const partnerMain = root.querySelector("main");
    if (partnerMain instanceof HTMLElement) {
      const oy = window.getComputedStyle(partnerMain).overflowY;
      if (oy === "auto" || oy === "scroll") return partnerMain;
    }
    return partnerMain instanceof HTMLElement ? partnerMain : root;
  }

  return shell;
}

function measureHeaderBottom(scrollEl: HTMLElement): number {
  let bottom = 56;
  const checkEl = (el: Element | null) => {
    if (!(el instanceof HTMLElement)) return;
    const rect = el.getBoundingClientRect();
    if (rect.height > 0 && rect.bottom > bottom && rect.bottom < window.innerHeight * 0.45) {
      bottom = rect.bottom;
    }
  };
  checkEl(document.querySelector('[data-slot="partner-header"]') ?? document.querySelector("header"));
  if (scrollEl.dataset.slot === "partner-shell") {
    checkEl(scrollEl.querySelector('[data-slot="partner-mobile-title"]'));
  }
  return Math.max(52, Math.min(180, Math.round(bottom + 8)));
}

function isBlockingOverlayOpen(): boolean {
  if (document.body.classList.contains("driver-active")) {
    return true;
  }
  if (
    document.querySelector(
      '[role="dialog"][data-state="open"], [role="dialog"][data-open], [aria-modal="true"]',
    )
  ) {
    return true;
  }
  const openDialogs = document.querySelectorAll('[role="dialog"]');
  for (const dlg of openDialogs) {
    if (dlg.getAttribute("aria-hidden") === "true") continue;
    const rect = dlg.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) return true;
  }
  const assistantEls = document.querySelectorAll('[aria-label="DMH Intelligence"]');
  for (const el of assistantEls) {
    if (el.getAttribute("aria-hidden") === "true") continue;
    if (el.closest('[aria-hidden="true"], [inert]')) continue;
    return true;
  }
  return false;
}

function shouldIgnoreTouchTarget(target: EventTarget | null, scrollEl: HTMLElement): boolean {
  if (!(target instanceof Element)) return true;
  if (!scrollEl.contains(target)) return true;

  const activeEl = document.activeElement;
  let cur: Element | null = target;
  while (cur && cur !== scrollEl) {
    const tag = cur.tagName;
    if (
      tag === "CANVAS" ||
      cur.getAttribute("contenteditable") === "true" ||
      cur.hasAttribute("data-no-pull-refresh") ||
      cur.getAttribute("role") === "dialog" ||
      cur.getAttribute("aria-modal") === "true"
    ) {
      return true;
    }
    if (tag === "TEXTAREA" && cur instanceof HTMLTextAreaElement) {
      if (cur === activeEl || cur.scrollHeight > cur.clientHeight + 2) return true;
    }
    if (tag === "INPUT" && cur instanceof HTMLInputElement) {
      if (cur === activeEl || cur.type === "range" || cur.type === "file") return true;
    }
    if (tag === "SELECT" && cur === activeEl) {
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
        cur.scrollTop > 2
      ) {
        return true;
      }
    }
    cur = cur.parentElement;
  }
  return false;
}

/**
 * PullToRefresh — universal mobile touch pull-down refresher across both
 * Partner and Super Admin portals (including form screens without clobbering
 * guarded unsaved edits).
 *
 * Uses passive listeners + an isolated floating <DmhEmblemLoader /> badge under
 * the measured active header so scrollers are never CSS-transformed.
 */
export function PullToRefresh() {
  const pathname = usePathname();
  const router = useRouter();
  const queryClient = useQueryClient();

  const [pullY, setPullY] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [baseTop, setBaseTop] = useState(72);

  const refreshingRef = useRef(false);
  const pullYRef = useRef(0);
  const rafRef = useRef<number | null>(null);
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
    const cancelRaf = () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };

    const disarm = () => {
      cancelRaf();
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
      if (!scrollEl || scrollEl.scrollTop > 3) return;
      if (shouldIgnoreTouchTarget(e.target, scrollEl)) return;

      const t = e.touches[0];
      setBaseTop(measureHeaderBottom(scrollEl));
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
      if (e.touches.length !== 1 || !g.scrollEl || g.scrollEl.scrollTop > 4) {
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
      if (rafRef.current === null) {
        rafRef.current = requestAnimationFrame(() => {
          rafRef.current = null;
          setPullY(pullYRef.current);
        });
      }
    };

    const onTouchEnd = () => {
      cancelRaf();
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
  }, [pathname, triggerRefresh]);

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
        top: `${baseTop + Math.round(pullY * 0.55)}px`,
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
