"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  Bell,
  Building2,
  ChevronDown,
  ChevronRight,
  Sparkles,
  IndianRupee,
  Settings,
  Layers,
  LayoutDashboard,
  Check,
  ExternalLink,
  Volume2,
  VolumeX,
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { playNotificationSound, useNotificationSoundPreference } from "@/lib/notification-sound";
import {
  showBatchSystemNotifications,
  useBrowserNotifications,
} from "@/lib/browser-notifications";
import { useApi } from "@/lib/api/use-api";
import { useAuth } from "@/lib/auth/auth-context";
import { PERMISSIONS, notificationCategoriesForRole } from "@/lib/permissions";
import { fmtDateTime } from "@/lib/formatting";
import { cn } from "@/lib/utils";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface NotificationOut {
  id: string;
  type: string;
  category: string;
  title: string;
  body: string;
  deep_link: string | null;
  is_read: boolean;
  read_at: string | null;
  created_at: string;
}

interface NotificationList {
  items: NotificationOut[];
  total: number;
  unread: number;
}

// ---------------------------------------------------------------------------
// Category config: colour token + icon + label
// ---------------------------------------------------------------------------

const CATEGORY_CONFIG: Record<
  string,
  { bg: string; dot: string; icon: React.ComponentType<{ className?: string }>; labelKey: string }
> = {
  front_desk: {
    bg: "bg-warning-bg dark:bg-warning/10",
    dot: "bg-warning",
    icon: Building2,
    labelKey: "cat_front_desk",
  },
  housekeeping: {
    bg: "bg-info-bg dark:bg-info/10",
    dot: "bg-info",
    icon: Sparkles,
    labelKey: "cat_housekeeping",
  },
  finance: {
    bg: "bg-success-bg dark:bg-success/10",
    dot: "bg-success",
    icon: IndianRupee,
    labelKey: "cat_finance",
  },
  operations: {
    bg: "bg-muted dark:bg-muted/20",
    dot: "bg-muted-foreground",
    icon: Layers,
    labelKey: "cat_operations",
  },
  admin: {
    bg: "bg-navy-50 dark:bg-navy-900/20",
    dot: "bg-navy-600",
    icon: Settings,
    labelKey: "cat_admin",
  },
  platform: {
    bg: "bg-indigo-50 dark:bg-indigo-900/20",
    dot: "bg-indigo-400",
    icon: LayoutDashboard,
    labelKey: "cat_platform",
  },
};

const DEFAULT_CATEGORY = CATEGORY_CONFIG.front_desk;

// ---------------------------------------------------------------------------
// Deep-link permission map: which permission is needed to navigate to a URL
// ---------------------------------------------------------------------------

const DEEP_LINK_PERMISSION: [RegExp, string][] = [
  [/^\/advance-bookings/, PERMISSIONS.bookingsView],
  [/^\/completed-bookings/, PERMISSIONS.bookingsView],
  [/^\/bookings/, PERMISSIONS.bookingsView],
  [/^\/checkin/, PERMISSIONS.checkin],
  [/^\/current-guests/, PERMISSIONS.guestsView],
  [/^\/housekeeping/, PERMISSIONS.housekeepingManage],
  [/^\/payments/, PERMISSIONS.paymentsView],
  [/^\/invoices/, PERMISSIONS.invoicesManage],
  [/^\/expenses/, PERMISSIONS.expensesView],
  [/^\/daily-closing/, PERMISSIONS.dailyClosing],
  [/^\/shift-handover/, PERMISSIONS.shiftHandover],
  [/^\/team/, PERMISSIONS.hotelManageTeam],
  [/^\/settings/, PERMISSIONS.hotelView],
  [/^\/plan/, PERMISSIONS.hotelView],
];

/**
 * Rewrites legacy "/bookings..." deep links (which may still be stored on the
 * backend) to the current routes at render time:
 * - check-in/arrival intent with a booking id → `/checkin?booking=<id>`
 * - anything else → `/advance-bookings` (preserving a `?q=` param if present)
 */
function remapLegacyDeepLink(link: string, notifType?: string): string {
  if (!/^\/bookings(?:[/?#]|$)/.test(link)) return link;

  const queryIndex = link.indexOf("?");
  const params = new URLSearchParams(queryIndex >= 0 ? link.slice(queryIndex + 1) : "");
  const bookingId = params.get("booking") ?? params.get("booking_id");
  const isCheckinIntent = notifType ? /check_?in|arrival/i.test(notifType) : false;

  if (bookingId && isCheckinIntent) {
    return `/checkin?booking=${encodeURIComponent(bookingId)}`;
  }

  const q = params.get("q");
  return q ? `/advance-bookings?q=${encodeURIComponent(q)}` : "/advance-bookings";
}

function useDeepLink() {
  const { can } = useAuth();

  return useCallback(
    (link: string | null, notifType?: string) => {
      if (!link) return null;
      const resolved = remapLegacyDeepLink(link, notifType);
      const required = DEEP_LINK_PERMISSION.find(([re]) => re.test(resolved))?.[1];
      if (required && !can(required)) {
        // User can read the notification but not navigate to that page.
        return null;
      }
      return resolved;
    },
    [can],
  );
}

// ---------------------------------------------------------------------------
// Individual notification row
// ---------------------------------------------------------------------------

function NotifRow({
  n,
  categoryLabel,
  onMarkRead,
}: {
  readonly n: NotificationOut;
  /** Pre-translated category label from the parent (avoids nested useTranslations). */
  readonly categoryLabel: string;
  readonly onMarkRead: (id: string) => void;
}) {
  const router = useRouter();
  const resolveLink = useDeepLink();
  const cfg = CATEGORY_CONFIG[n.category] ?? DEFAULT_CATEGORY;
  const Icon = cfg.icon;
  const link = resolveLink(n.deep_link, n.type);

  const handleClick = () => {
    if (!n.is_read) onMarkRead(n.id);
    if (link) router.push(link);
  };

  return (
    <button
      type="button"
      onClick={handleClick}
      className={cn(
        "flex w-full items-start gap-3 px-3 py-2.5 text-left transition-colors hover:bg-muted/60",
        n.is_read ? "opacity-60" : "",
        cfg.bg,
      )}
    >
      {/* Category colour dot */}
      <span
        className={cn(
          "mt-1.5 size-2 shrink-0 rounded-full",
          n.is_read ? "bg-muted-foreground/40" : cfg.dot,
        )}
        aria-hidden
      />
      <div className="min-w-0 flex-1">
        <p className={cn("text-xs leading-snug", !n.is_read && "font-semibold")}>
          {n.title}
        </p>
        <p className="mt-0.5 line-clamp-2 text-label text-muted-foreground">
          {n.body}
        </p>
        <div className="mt-1 flex items-center gap-1.5 text-micro text-muted-foreground">
          <Icon className="size-3 shrink-0" aria-hidden />
          <span>{categoryLabel}</span>
          <span className="ml-auto">{fmtDateTime(n.created_at)}</span>
          {link && <ExternalLink className="size-3 shrink-0" aria-hidden />}
        </div>
      </div>
    </button>
  );
}

// ---------------------------------------------------------------------------
// Main bell component
// ---------------------------------------------------------------------------

export function NotificationsBell() {
  const t = useTranslations("notifications");
  const router = useRouter();
  const api = useApi();
  const { activeHotelId, can, activeRoleCode, user } = useAuth();
  const queryClient = useQueryClient();
  const enabled = !!activeHotelId && can(PERMISSIONS.notificationsView);
  // Categories this role is allowed to see (client 9-08 items 1, 2, 36).
  const allowedCategories = notificationCategoriesForRole(activeRoleCode);

  const notifications = useQuery({
    queryKey: ["notifications", activeHotelId, user?.id],
    queryFn: () => api<NotificationList>("/api/v1/notifications?limit=40"),
    enabled,
    refetchInterval: 12_000,
    refetchOnWindowFocus: true,
  });

  const markOne = useMutation({
    mutationFn: (id: string) =>
      api(`/api/v1/notifications/${id}/read`, { method: "POST" }),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: ["notifications", activeHotelId] }),
  });

  const markAll = useMutation({
    mutationFn: () => api("/api/v1/notifications/mark-all-read", { method: "POST" }),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: ["notifications", activeHotelId] }),
  });

  // ── Per-category expand/collapse state ────────────────────────────────────
  // collapsedCategories = set of category keys the user has manually closed.
  const [collapsedCategories, setCollapsedCategories] = useState<Set<string>>(new Set());
  // expandedItems = categories where the user clicked "show more"
  const [expandedItems, setExpandedItems] = useState<Set<string>>(new Set());
  // Top category tab: "all" or a category key present in the data.
  const [activeTab, setActiveTab] = useState<string>("all");

  // ── Audio & Browser notification preference & burst-protection logic ───────
  const [soundEnabled, setSoundEnabled] = useNotificationSoundPreference();
  const {
    isSupported: isBrowserNotifSupported,
    permission: browserNotifPermission,
    requestPermission: requestBrowserNotif,
  } = useBrowserNotifications();
  const isInitializedRef = useRef(false);
  const knownIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!notifications.data) return;
    const items = notifications.data.items ?? [];
    const unreadItems = items.filter(
      (n) => !n.is_read && allowedCategories.includes(n.category),
    );

    // Initial mount: record existing notifications without blasting alerts
    if (!isInitializedRef.current) {
      isInitializedRef.current = true;
      knownIdsRef.current = new Set(items.map((n) => n.id));
      return;
    }

    // Detect if truly new unread notifications arrived since last check
    const newUnreadItems = unreadItems.filter((n) => !knownIdsRef.current.has(n.id));
    const hasNewUnread = newUnreadItems.length > 0;

    // Update known IDs
    items.forEach((n) => knownIdsRef.current.add(n.id));

    // If new unread arrived (whether 1, 3, or 5 at once), play chime once (protected by 3s cooldown)
    // and display grouped or individual desktop/mobile system notification
    if (hasNewUnread) {
      playNotificationSound();
      showBatchSystemNotifications(newUnreadItems);
      if (typeof window !== "undefined") {
        window.dispatchEvent(
          new CustomEvent("dmh:new-notifications", {
            detail: { items: newUnreadItems },
          }),
        );
      }
    }
  }, [notifications.data, allowedCategories]);


  const toggleShowMore = (cat: string) =>
    setExpandedItems((prev) => {
      const next = new Set(prev);
      if (next.has(cat)) next.delete(cat); else next.add(cat);
      return next;
    });

  const unread = notifications.data?.unread ?? 0;
  // Filter notifications to only those the role is allowed to see.
  const all = (notifications.data?.items ?? []).filter(
    (n) => allowedCategories.includes(n.category),
  );

  // Group items by category, unread categories first.
  const grouped = Object.entries(
    all.reduce<Record<string, NotificationOut[]>>((acc, n) => {
      if (!acc[n.category]) acc[n.category] = [];
      acc[n.category].push(n);
      return acc;
    }, {}),
  ).sort(([, aItems], [, bItems]) => {
    const aUnread = aItems.some((i) => !i.is_read) ? 0 : 1;
    const bUnread = bItems.some((i) => !i.is_read) ? 0 : 1;
    return aUnread - bUnread;
  });

  // Fall back to "All" if the selected category vanished from the data.
  const effectiveTab =
    activeTab !== "all" && !grouped.some(([cat]) => cat === activeTab)
      ? "all"
      : activeTab;
  const visibleGroups =
    effectiveTab === "all" ? grouped : grouped.filter(([cat]) => cat === effectiveTab);

  const selectTab = (tab: string) => {
    setActiveTab(tab);
    if (tab !== "all") {
      // Auto-expand the chosen category so the filtered view isn't empty.
      setCollapsedCategories((prev) => {
        const next = new Set(prev);
        next.delete(tab);
        next.add(tab + ":opened");
        return next;
      });
    }
  };

  // Auto-collapse fully-read categories when data first loads.
  useEffect(() => {
    if (!notifications.data) return;
    setCollapsedCategories((prev) => {
      const next = new Set(prev);
      Object.entries(
        notifications.data.items.reduce<Record<string, NotificationOut[]>>((acc, n) => {
          if (!acc[n.category]) acc[n.category] = [];
          acc[n.category].push(n);
          return acc;
        }, {}),
      ).forEach(([cat, items]) => {
        const hasUnread = items.some((i) => !i.is_read);
        if (!hasUnread && !prev.has(cat + ":opened")) next.add(cat);
        if (hasUnread) next.delete(cat);
      });
      return next;
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notifications.dataUpdatedAt]);

  if (!enabled) return null;

  return (
    <DropdownMenu onOpenChange={(open) => { if (open) void notifications.refetch(); }}>
      <DropdownMenuTrigger
        className="relative flex size-9 items-center justify-center rounded-full border text-muted-foreground hover:text-foreground"
        aria-label={t("title")}
      >
        <Bell className="size-4" aria-hidden />
        {unread > 0 && (
          <span className="absolute -top-0.5 -right-0.5 flex size-4 items-center justify-center rounded-full bg-danger text-micro font-bold text-white animate-pulse">
            {unread > 9 ? "9+" : unread}
          </span>
        )}
      </DropdownMenuTrigger>

      <DropdownMenuContent
        align="end"
        className="flex w-[42rem] max-w-[calc(100vw-1.5rem)] max-h-[calc(100dvh-6rem)] flex-col overflow-hidden p-0 shadow-xl"
        sideOffset={6}
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2">
          <div className="flex items-center gap-2">
            <p className="text-sm font-semibold whitespace-nowrap">{t("title")}</p>
            {/* Quick Ringer / Silent Toggle */}
            <button
              type="button"
              onClick={() => {
                const next = !soundEnabled;
                setSoundEnabled(next);
                toast.success(next ? t("soundEnabled") : t("soundMuted"));
              }}
              className={cn(
                "inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded-full px-2 py-0.5 text-micro font-medium transition-colors border",
                soundEnabled
                  ? "bg-gold-50 text-gold-800 border-gold-300 dark:bg-gold-950/40 dark:text-gold-300 dark:border-gold-800"
                  : "bg-muted text-muted-foreground border-border hover:text-foreground",
              )}
              title={soundEnabled ? t("muteSound") : t("unmuteSound")}
              aria-label={soundEnabled ? t("muteSound") : t("unmuteSound")}
            >
              {soundEnabled ? (
                <Volume2 className="size-3 shrink-0" aria-hidden />
              ) : (
                <VolumeX className="size-3 shrink-0" aria-hidden />
              )}
              <span>{soundEnabled ? t("ringerOn") : t("ringerOff")}</span>
            </button>
          </div>
          <div className="flex items-center gap-2.5 shrink-0">
            {unread > 0 && (
              <button
                type="button"
                className="inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded px-1.5 py-0.5 text-label text-muted-foreground hover:bg-muted"
                onClick={() => markAll.mutate()}
                disabled={markAll.isPending}
              >
                <Check className="size-3 shrink-0" aria-hidden />
                {t("markAllRead")}
              </button>
            )}
            <button
              type="button"
              className="shrink-0 whitespace-nowrap text-label font-medium text-gold-600 hover:underline"
              onClick={() => router.push("/notifications")}
            >
              {t("viewAll")}
            </button>
          </div>
        </div>

        {/* Browser notification permission prompt banner */}
        {isBrowserNotifSupported && browserNotifPermission === "default" && (
          <div className="flex items-center justify-between gap-2 border-b bg-muted/40 px-3 py-1.5 text-micro">
            <span className="text-muted-foreground line-clamp-1">{t("browserNotificationsTitle")}</span>
            <button
              type="button"
              onClick={async () => {
                const res = await requestBrowserNotif();
                if (res === "granted") {
                  toast.success(t("browserNotificationsEnabledToast"));
                } else if (res === "denied") {
                  toast.error(t("browserNotificationsDeniedToast"));
                }
              }}
              className="shrink-0 rounded bg-navy-900 px-2 py-0.5 font-medium text-white hover:bg-navy-800 transition-colors"
            >
              {t("enableBrowserNotifications")}
            </button>
          </div>
        )}

        {/* Category tabs: "All" + one tab per category present in the data.
            Only show tabs for categories the role can see. */}
        {all.length > 0 && (
          <div className="flex gap-1.5 overflow-x-auto border-b px-3 py-2 scroll-smooth scrollbar-thin scrollbar-thumb-border hover:scrollbar-thumb-muted-foreground/30 overscroll-x-contain touch-pan-x">
            {[
              ["all", null] as const,
              ...grouped
                .filter(([cat]) => allowedCategories.includes(cat))
                .map(([cat, items]) => [cat, items] as const),
            ].map(([tab, items]) => {
              const isActive = effectiveTab === tab;
              const label =
                tab === "all"
                  ? t("cat_all")
                  : t((CATEGORY_CONFIG[tab] ?? DEFAULT_CATEGORY).labelKey);
              const tabUnread =
                tab === "all" ? unread : (items ?? []).filter((i) => !i.is_read).length;
              return (
                <button
                  key={tab}
                  type="button"
                  onClick={() => selectTab(tab)}
                  className={cn(
                    "flex shrink-0 whitespace-nowrap items-center gap-1 rounded-full px-2.5 py-1 text-label font-medium transition-colors cursor-pointer",
                    isActive
                      ? "bg-navy-900 text-white"
                      : "text-muted-foreground hover:bg-muted",
                  )}
                >
                  {label}
                  {tabUnread > 0 && (
                    <span
                      className={cn(
                        "flex min-w-4 items-center justify-center rounded-full px-1 text-micro font-bold",
                        isActive ? "bg-white/20 text-white" : "bg-danger text-white",
                      )}
                    >
                      {tabUnread > 9 ? "9+" : tabUnread}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}

        {/* Body */}
        <div className="max-h-[60vh] overflow-y-auto">
          {all.length === 0 && (
            <p className="px-4 py-6 text-center text-sm text-muted-foreground">
              {t("empty")}
            </p>
          )}

          {visibleGroups.map(([category, items]) => {
            const cfg = CATEGORY_CONFIG[category] ?? DEFAULT_CATEGORY;
            const Icon = cfg.icon;
            const catUnread = items.filter((i) => !i.is_read).length;
            const isCollapsed = collapsedCategories.has(category);
            const isShowingMore = expandedItems.has(category);
            const PREVIEW_COUNT = 4;
            const visibleItems = isShowingMore ? items : items.slice(0, PREVIEW_COUNT);
            const hasMore = items.length > PREVIEW_COUNT;

            return (
              <div key={category} className="border-b last:border-b-0">
                {/* ── Clickable category header (accordion toggle) ─────── */}
                <button
                  type="button"
                  onClick={() => {
                    // Single atomic update: toggle collapsed + track manual interaction
                    setCollapsedCategories((prev) => {
                      const next = new Set(prev);
                      if (next.has(category)) {
                        next.delete(category);
                        // Mark as manually opened so auto-collapse won't close it again
                        next.add(category + ":opened");
                      } else {
                        next.add(category);
                        next.delete(category + ":opened");
                      }
                      return next;
                    });
                  }}
                  className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-muted/40 transition-colors"
                >
                  <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="text-micro font-semibold uppercase tracking-wider text-muted-foreground flex-1">
                    {t(cfg.labelKey)}
                  </span>
                  {/* Unread badge */}
                  {catUnread > 0 && (
                    <span
                      className={cn(
                        "flex size-4 items-center justify-center rounded-full text-micro font-bold text-white shrink-0",
                        cfg.dot,
                      )}
                    >
                      {catUnread > 9 ? "9+" : catUnread}
                    </span>
                  )}
                  {/* Total count when collapsed */}
                  {isCollapsed && catUnread === 0 && (
                    <span className="text-micro text-muted-foreground shrink-0">
                      {items.length}
                    </span>
                  )}
                  {/* Chevron */}
                  {isCollapsed
                    ? <ChevronRight className="size-3.5 text-muted-foreground shrink-0" aria-hidden />
                    : <ChevronDown className="size-3.5 text-muted-foreground shrink-0" aria-hidden />
                  }
                </button>

                {/* ── Expandable items ─────────────────────────────────── */}
                {!isCollapsed && (
                  <div>
                    {visibleItems.map((n) => (
                      <NotifRow
                        key={n.id}
                        n={n}
                        categoryLabel={t(cfg.labelKey)}
                        onMarkRead={(id) => markOne.mutate(id)}
                      />
                    ))}
                    {hasMore && (
                      <button
                        type="button"
                        onClick={() => toggleShowMore(category)}
                        className="w-full px-3 py-1.5 text-label text-gold-600 font-medium hover:bg-muted/40 transition-colors text-center"
                      >
                        {isShowingMore
                          ? t("showLess")
                          : t("showMore", { count: items.length - PREVIEW_COUNT })}
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
