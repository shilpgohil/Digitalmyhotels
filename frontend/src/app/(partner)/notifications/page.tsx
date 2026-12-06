"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, Check, ExternalLink, Volume2, VolumeX } from "lucide-react";
import { toast } from "sonner";
import { PartnerHeader } from "@/components/layout/partner-header";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { Button } from "@/components/ui/button";
import { DEFAULT_PAGE_SIZE, PaginationFooter } from "@/components/ui/pagination-footer";
import { playNotificationSound, useNotificationSoundPreference } from "@/lib/notification-sound";
import { useBrowserNotifications } from "@/lib/browser-notifications";
import { useApi } from "@/lib/api/use-api";
import { useAuth } from "@/lib/auth/auth-context";
import { PERMISSIONS, notificationCategoriesForRole } from "@/lib/permissions";
import { RequirePermission } from "@/components/auth/require-permission";
import { fmtDateTime } from "@/lib/formatting";
import { cn } from "@/lib/utils";
import type { NotificationOut } from "@/components/layout/notifications-bell";

const CATEGORIES = [
  { key: "", labelKey: "cat_all" },
  { key: "front_desk", labelKey: "cat_front_desk" },
  { key: "housekeeping", labelKey: "cat_housekeeping" },
  { key: "finance", labelKey: "cat_finance" },
  { key: "operations", labelKey: "cat_operations" },
  { key: "admin", labelKey: "cat_admin" },
  { key: "platform", labelKey: "cat_platform" },
];

const DOT: Record<string, string> = {
  front_desk:  "bg-warning",
  housekeeping:"bg-info",
  finance:     "bg-success",
  operations:  "bg-muted-foreground",
  // admin/platform: use a lighter sky tone so the dot is visible on both
  // unselected (white bg) and selected (navy-900 bg) tabs.
  admin:       "bg-sky-400",
  platform:    "bg-slate-400",
};

const ROW_BG: Record<string, string> = {
  front_desk:  "border-l-warning",
  housekeeping:"border-l-info",
  finance:     "border-l-success",
  operations:  "border-l-muted-foreground",
  admin:       "border-l-sky-400",
  platform:    "border-l-slate-400",
};

const DEEP_LINK_PERMISSION: [RegExp, string][] = [
  [/^\/bookings/, PERMISSIONS.bookingsView],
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

function NotificationsContent() {
  const t = useTranslations("notifications");
  const tn = useTranslations("nav");
  const tc = useTranslations("common");
  const api = useApi();
  const router = useRouter();
  const { activeHotelId, can, activeRoleCode } = useAuth();
  const allowedCategories = notificationCategoriesForRole(activeRoleCode);
  const queryClient = useQueryClient();
  const [activeCategory, setActiveCategory] = useState("");
  const [page, setPage] = useState(1);
  const [soundEnabled, setSoundEnabled] = useNotificationSoundPreference();
  const {
    isSupported: isBrowserNotifSupported,
    permission: browserNotifPermission,
    requestPermission: requestBrowserNotif,
    sendTestNotification,
  } = useBrowserNotifications();

  const filterQs = activeCategory ? `&category=${activeCategory}` : "";

  const notifications = useQuery({
    queryKey: ["notifications-page", activeHotelId, activeCategory, page],
    queryFn: () =>
      api<{ items: NotificationOut[]; total: number; unread: number }>(
        `/api/v1/notifications?limit=${DEFAULT_PAGE_SIZE}&offset=${(page - 1) * DEFAULT_PAGE_SIZE}${filterQs}`,
      ),
    enabled: !!activeHotelId,
    placeholderData: keepPreviousData,
    refetchInterval: 12_000,
    refetchOnWindowFocus: true,
  });

  const markOne = useMutation({
    mutationFn: (id: string) =>
      api(`/api/v1/notifications/${id}/read`, { method: "POST" }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["notifications", activeHotelId] });
      queryClient.invalidateQueries({ queryKey: ["notifications-page", activeHotelId] });
    },
  });

  const markAll = useMutation({
    mutationFn: () => api("/api/v1/notifications/mark-all-read", { method: "POST" }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["notifications", activeHotelId] });
      queryClient.invalidateQueries({ queryKey: ["notifications-page", activeHotelId] });
    },
  });

  const handleNavigate = (n: NotificationOut) => {
    if (!n.is_read) markOne.mutate(n.id);
    if (!n.deep_link) return;
    const required = DEEP_LINK_PERMISSION.find(([re]) => re.test(n.deep_link!))?.[1];
    if (required && !can(required)) return;
    router.push(n.deep_link);
  };

  const items = (notifications.data?.items ?? []).filter(
    (n) => allowedCategories.includes(n.category),
  );
  const unread = notifications.data?.unread ?? 0;

  return (
    <>
      <PartnerHeader title={t("title")} subtitle={tn("overview")} />
      <main className="flex-1 overflow-y-auto p-4 sm:p-6">
        {/* Browser notification permission banner */}
        {isBrowserNotifSupported && browserNotifPermission === "default" && (
          <div className="mb-4 flex flex-col gap-2 rounded-lg border border-gold-300 bg-gold-50/60 p-3 sm:flex-row sm:items-center sm:justify-between dark:border-gold-800 dark:bg-gold-950/20">
            <div className="flex items-center gap-2">
              <Bell className="size-4 text-gold-600 dark:text-gold-400 shrink-0" aria-hidden />
              <p className="text-xs text-foreground font-medium">
                {t("browserNotificationsDesc")}
              </p>
            </div>
            <Button
              type="button"
              size="sm"
              variant="default"
              className="shrink-0 text-xs"
              onClick={async () => {
                const res = await requestBrowserNotif();
                if (res === "granted") {
                  toast.success(t("browserNotificationsEnabledToast"));
                } else if (res === "denied") {
                  toast.error(t("browserNotificationsDeniedToast"));
                }
              }}
            >
              {t("enableBrowserNotifications")}
            </Button>
          </div>
        )}

        {isBrowserNotifSupported && browserNotifPermission === "denied" && (
          <div className="mb-4 rounded-lg border bg-muted/40 p-3 text-xs text-muted-foreground">
            {t("browserNotificationsBlockedHint")}
          </div>
        )}

        {/* Category filter chips — only categories this role can see */}
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1.5">
            {CATEGORIES.filter(
              (cat) => !cat.key || allowedCategories.includes(cat.key),
            ).map((cat) => (
              <button
                key={cat.key}
                type="button"
                onClick={() => {
                  setActiveCategory(cat.key);
                  setPage(1);
                }}
                className={cn(
                  "flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs transition-colors",
                  activeCategory === cat.key
                    ? "border-navy-900 bg-navy-900 font-medium text-white"
                    : "text-muted-foreground hover:bg-muted",
                )}
              >
                {cat.key && (
                  <span className={cn("size-2 rounded-full", DOT[cat.key])} aria-hidden />
                )}
                {t(cat.labelKey)}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="gap-1.5"
              onClick={() => {
                const next = !soundEnabled;
                setSoundEnabled(next);
                if (next) {
                  playNotificationSound(true);
                  toast.success(t("soundEnabled"));
                } else {
                  toast.info(t("soundMuted"));
                }
              }}
              title={soundEnabled ? t("muteSound") : t("unmuteSound")}
              aria-label={soundEnabled ? t("muteSound") : t("unmuteSound")}
            >
              {soundEnabled ? (
                <>
                  <Volume2 className="size-3.5 text-navy-900 dark:text-gold-400" aria-hidden />
                  <span>{t("ringerOn")}</span>
                </>
              ) : (
                <>
                  <VolumeX className="size-3.5 text-muted-foreground" aria-hidden />
                  <span>{t("ringerOff")}</span>
                </>
              )}
            </Button>
            {browserNotifPermission === "granted" && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="gap-1.5"
                onClick={async () => {
                  const sent = await sendTestNotification();
                  if (sent) {
                    toast.success(t("testNotificationSent"));
                  }
                }}
                title={t("testBrowserNotification")}
                aria-label={t("testBrowserNotification")}
              >
                <Bell className="size-3.5 text-navy-900 dark:text-gold-400" aria-hidden />
                <span>{t("testBrowserNotification")}</span>
              </Button>
            )}
            {unread > 0 && (
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5"
                onClick={() => markAll.mutate()}
                disabled={markAll.isPending}
              >
                <Check className="size-3.5" aria-hidden />
                {t("markAllRead")}
              </Button>
            )}
          </div>
        </div>

        {/* List */}
        <div className="space-y-1 rounded-lg border bg-card">
          {notifications.isLoading && (
            <div className="space-y-2 p-4">
              {Array.from({ length: 8 }).map((_, i) => (
                <Skeleton key={i} className="h-16 rounded" />
              ))}
            </div>
          )}
          {notifications.isError && (
            <p className="m-4 rounded-lg border border-danger/20 bg-danger-bg px-3 py-2 text-sm text-danger">
              {tc("error")}{" "}
              <button
                type="button"
                className="underline"
                onClick={() => notifications.refetch()}
              >
                {tc("retry")}
              </button>
            </p>
          )}
          {!notifications.isLoading && !notifications.isError && items.length === 0 && (
            <EmptyState icon={Bell} title={t("empty")} subtitle="You're all caught up — nothing new to show." />
          )}
          {items.map((n) => {
            const borderColor = ROW_BG[n.category] ?? "border-l-muted";
            const hasLink = !!n.deep_link && (() => {
              const required = DEEP_LINK_PERMISSION.find(([re]) =>
                re.test(n.deep_link!),
              )?.[1];
              return !required || can(required);
            })();

            return (
              <button
                key={n.id}
                type="button"
                className={cn(
                  "flex w-full items-start gap-3 border-b border-l-[3px] p-4 text-left transition-colors hover:bg-muted/50 last:border-b-0",
                  borderColor,
                  !n.is_read && "bg-muted/20",
                )}
                onClick={() => handleNavigate(n)}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    {!n.is_read && (
                      <span
                        className={cn(
                          "inline-block size-2 shrink-0 rounded-full",
                          DOT[n.category] ?? "bg-muted-foreground",
                        )}
                        aria-hidden
                      />
                    )}
                    <p
                      className={cn(
                        "text-xs leading-snug",
                        !n.is_read && "font-semibold",
                      )}
                    >
                      {n.title}
                    </p>
                    {hasLink && (
                      <ExternalLink
                        className="ml-auto size-3.5 shrink-0 text-muted-foreground"
                        aria-hidden
                      />
                    )}
                  </div>
                  <p className="mt-0.5 text-xs text-muted-foreground">{n.body}</p>
                  <p className="mt-1 text-micro text-muted-foreground/70">
                    {fmtDateTime(n.created_at)}
                    {!hasLink && n.deep_link && (
                      <span className="ml-2 text-muted-foreground/50">
                        ({tc("unauthorized")})
                      </span>
                    )}
                  </p>
                </div>
              </button>
            );
          })}
          <PaginationFooter
            page={page}
            total={notifications.data?.total ?? items.length}
            pageSize={DEFAULT_PAGE_SIZE}
            onPageChange={setPage}
          />
        </div>
      </main>
    </>
  );
}

export default function NotificationsPage() {
  return (
    <RequirePermission permission={PERMISSIONS.notificationsView}>
      <NotificationsContent />
    </RequirePermission>
  );
}
