"use client";

import { useCallback, useEffect, useRef } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { driver, type Driver, type DriveStep } from "driver.js";
import "driver.js/dist/driver.css";
import { useAuth } from "@/lib/auth/auth-context";
import { PERMISSIONS } from "@/lib/permissions";
import { useSubscription } from "@/components/subscription/subscription-gate";

const TOUR_DONE_KEY_PREFIX = "dmh.tourDone.v1";
const TOUR_PENDING_KEY = "dmh.tourPending.v1";

function isElementVisible(el: Element | null): el is HTMLElement {
  if (!(el instanceof HTMLElement)) return false;
  if (el.getClientRects().length === 0) return false;
  const style = window.getComputedStyle(el);
  if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
    return false;
  }
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function hasBlockingUiOpen(): boolean {
  if (typeof document === "undefined") return false;
  if (
    document.querySelector(
      "[role='dialog'][data-state='open'], [role='dialog'][data-open], [aria-modal='true']",
    )
  ) {
    return true;
  }
  const assistantEls = document.querySelectorAll("[aria-label='DMH Intelligence']");
  for (const el of assistantEls) {
    if (el.getAttribute("aria-hidden") === "true") continue;
    if (el.closest("[aria-hidden='true'], [inert]")) continue;
    return true;
  }
  return false;
}

/**
 * Guided product tour for the partner portal.
 *
 * Auto-starts once per user after first login (persisted in localStorage) and can
 * be replayed anytime from the "?" Help menu. Steps dynamically skip hidden
 * responsive elements (e.g., desktop sidebar on mobile) and support cross-route
 * navigation cleanly back to `/dashboard`.
 */
export function useProductTour() {
  const t = useTranslations("tour");
  const { can, user, accessMode, memberships, activeHotelId } = useAuth();
  const sub = useSubscription();
  const router = useRouter();
  const pathname = usePathname();
  const driverRef = useRef<Driver | null>(null);
  const unmountingRef = useRef(false);
  const scrollCleanupRef = useRef<(() => void) | null>(null);

  const tourDoneKey = user?.id ? `${TOUR_DONE_KEY_PREFIX}.${user.id}` : TOUR_DONE_KEY_PREFIX;

  const isTourCompleted = useCallback(() => {
    if (typeof window === "undefined") return true;
    return Boolean(
      localStorage.getItem(tourDoneKey) || localStorage.getItem(TOUR_DONE_KEY_PREFIX),
    );
  }, [tourDoneKey]);

  const markTourCompleted = useCallback(() => {
    if (typeof window === "undefined") return;
    localStorage.setItem(tourDoneKey, "1");
    localStorage.setItem(TOUR_DONE_KEY_PREFIX, "1");
  }, [tourDoneKey]);

  const buildSteps = useCallback((): DriveStep[] => {
    const steps: DriveStep[] = [
      {
        popover: {
          title: t("welcomeTitle"),
          description: t("welcomeBody"),
        },
      },
      {
        element: "[data-tour='sidebar']",
        popover: {
          title: t("sidebarTitle"),
          description: t("sidebarBody"),
          side: "right",
        },
      },
      {
        element: "[data-tour='mobile-menu']",
        popover: {
          title: t("sidebarTitle"),
          description: t("sidebarBody"),
          side: "bottom",
        },
      },
      {
        element: "[data-tour='status-cards']",
        popover: {
          title: t("statusCardsTitle"),
          description: t("statusCardsBody"),
          side: "bottom",
        },
      },
    ];

    if (can(PERMISSIONS.guestsView)) {
      steps.push({
        element: "[data-tour='inhouse']",
        popover: {
          title: t("inhouseTitle"),
          description: t("inhouseBody"),
          side: "top",
        },
      });
    }
    steps.push({
      element: "[data-tour='quick-actions']",
      popover: {
        title: t("quickActionsTitle"),
        description: t("quickActionsBody"),
        side: "top",
      },
    });
    if (can(PERMISSIONS.checkin)) {
      steps.push({
        element: "[data-tour='nav-checkin']",
        popover: {
          title: t("checkinTitle"),
          description: t("checkinBody"),
          side: "right",
        },
      });
    }
    if (can(PERMISSIONS.roomsView)) {
      steps.push({
        element: "[data-tour='nav-rooms']",
        popover: {
          title: t("roomsTitle"),
          description: t("roomsBody"),
          side: "right",
        },
      });
    }
    if (can(PERMISSIONS.paymentsView)) {
      steps.push({
        element: "[data-tour='nav-payments']",
        popover: {
          title: t("paymentsTitle"),
          description: t("paymentsBody"),
          side: "right",
        },
      });
    }
    if (can(PERMISSIONS.expensesView) && accessMode !== "checkin_only") {
      steps.push({
        element: "[data-tour='nav-expenses']",
        popover: {
          title: t("expensesTitle"),
          description: t("expensesBody"),
          side: "right",
        },
      });
    }
    if (can(PERMISSIONS.reportsView)) {
      steps.push({
        element: "[data-tour='nav-reports']",
        popover: {
          title: t("reportsTitle"),
          description: t("reportsBody"),
          side: "right",
        },
      });
    }
    if (can(PERMISSIONS.notificationsView)) {
      steps.push({
        element: "[data-tour='bell']",
        popover: {
          title: t("bellTitle"),
          description: t("bellBody"),
          side: "bottom",
        },
      });
    }
    steps.push({
      element: "[data-tour='locale']",
      popover: {
        title: t("localeTitle"),
        description: t("localeBody"),
        side: "bottom",
      },
    });
    if (can(PERMISSIONS.hotelManageSettings)) {
      steps.push({
        element: "[data-tour='upgrade-plan']",
        popover: {
          title: t("planTitle"),
          description: t("planBody"),
          side: "top",
        },
      });
    }
    steps.push({
      popover: {
        title: t("doneTitle"),
        description: t("doneBody"),
      },
    });
    return steps;
  }, [can, t, accessMode]);

  const canRunTour = useCallback(() => {
    if (!user || user.must_reset_password) return false;
    const activeMem =
      memberships.find((m) => m.hotel_id === activeHotelId) ?? memberships[0];
    if (activeMem?.hotel_status === "suspended") return false;
    if (sub.data?.status === "expired" || sub.data?.status === "suspended") return false;
    if (hasBlockingUiOpen()) return false;
    return true;
  }, [user, memberships, activeHotelId, sub.data?.status]);

  const launchTourInPlace = useCallback(() => {
    scrollCleanupRef.current?.();
    scrollCleanupRef.current = null;
    driverRef.current?.destroy();
    if (!canRunTour()) return;

    const filtered = buildSteps().filter((step) => {
      if (!step.element) return true;
      return isElementVisible(document.querySelector(step.element as string));
    });
    if (filtered.length <= 2) return;

    let rafId: number | null = null;
    const handleScroll = () => {
      if (rafId !== null) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        driverRef.current?.refresh();
      });
    };
    window.addEventListener("scroll", handleScroll, true);
    scrollCleanupRef.current = () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      window.removeEventListener("scroll", handleScroll, true);
    };

    const instance = driver({
      showProgress: true,
      overlayOpacity: 0.6,
      stagePadding: 6,
      stageRadius: 10,
      smoothScroll: true,
      nextBtnText: t("next"),
      prevBtnText: t("back"),
      doneBtnText: t("finish"),
      progressText: "{{current}} / {{total}}",
      steps: filtered,
      onDestroyed: () => {
        scrollCleanupRef.current?.();
        scrollCleanupRef.current = null;
        if (!unmountingRef.current) {
          markTourCompleted();
        }
      },
    });
    driverRef.current = instance;
    instance.drive();
  }, [buildSteps, canRunTour, markTourCompleted, t]);

  const startTour = useCallback(() => {
    if (!canRunTour()) return;
    if (pathname !== "/dashboard") {
      try {
        sessionStorage.setItem(TOUR_PENDING_KEY, "1");
      } catch {
        // Ignore restricted storage
      }
      router.push("/dashboard");
      return;
    }
    launchTourInPlace();
  }, [canRunTour, launchTourInPlace, pathname, router]);

  // Trigger deferred manual tour once navigation to `/dashboard` settles
  useEffect(() => {
    if (pathname !== "/dashboard") return;
    let pending = false;
    try {
      pending = sessionStorage.getItem(TOUR_PENDING_KEY) === "1";
    } catch {
      pending = false;
    }
    if (!pending) return;

    let attempts = 0;
    const interval = window.setInterval(() => {
      attempts += 1;
      const anchor =
        document.querySelector("[data-tour='status-cards']") ??
        document.querySelector("[data-tour='quick-actions']");
      if (isElementVisible(anchor) || attempts >= 20) {
        window.clearInterval(interval);
        try {
          sessionStorage.removeItem(TOUR_PENDING_KEY);
        } catch {
          // Ignore
        }
        launchTourInPlace();
      }
    }, 120);

    return () => window.clearInterval(interval);
  }, [pathname, launchTourInPlace]);

  // Auto-start once after first login on the dashboard with safety guards
  useEffect(() => {
    if (!user || pathname !== "/dashboard") return;
    if (user.must_reset_password) return;
    const activeMem =
      memberships.find((m) => m.hotel_id === activeHotelId) ?? memberships[0];
    if (activeMem?.hotel_status === "suspended") return;
    if (sub.isLoading || sub.data?.status === "expired" || sub.data?.status === "suspended") return;
    if (isTourCompleted()) return;

    const timer = window.setTimeout(() => {
      const hasAnchor =
        isElementVisible(document.querySelector("[data-tour='status-cards']")) ||
        isElementVisible(document.querySelector("[data-tour='quick-actions']"));
      if (!hasAnchor || hasBlockingUiOpen()) return;
      launchTourInPlace();
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [
    user,
    pathname,
    memberships,
    activeHotelId,
    sub.isLoading,
    sub.data?.status,
    isTourCompleted,
    launchTourInPlace,
  ]);

  useEffect(() => {
    unmountingRef.current = false;
    return () => {
      unmountingRef.current = true;
      scrollCleanupRef.current?.();
      scrollCleanupRef.current = null;
      driverRef.current?.destroy();
    };
  }, []);

  return { startTour, startTourInPlace: startTour };
}
