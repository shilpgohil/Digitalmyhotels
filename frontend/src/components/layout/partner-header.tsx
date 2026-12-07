"use client";

import { type ReactNode, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import {
  BookOpen,
  Building2,
  Check,
  ChevronsUpDown,
  CircleHelp,
  Compass,
  ExternalLink,
  LogOut,
  Menu,
  Zap,
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { apiFetch } from "@/lib/api/client";
import { useAuth } from "@/lib/auth/auth-context";
import { PERMISSIONS } from "@/lib/permissions";
import type { HotelOut } from "@/types/hotel";
import { PartnerBrand, PartnerNav, PartnerBottomNav } from "@/components/layout/partner-sidebar";
import { LocaleSwitcher } from "@/components/layout/locale-switcher";
import { NotificationsBell } from "@/components/layout/notifications-bell";
import { GlobalSearch } from "@/components/layout/global-search";
import { useProductTour } from "@/components/tour/product-tour";
import { AssistantHeaderTrigger } from "@/components/assistant/assistant-trigger";

function initials(name: string | undefined): string {
  if (!name) return "?";
  return name
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
}

/**
 * Compact hotel select shown only when the user belongs to MORE than one
 * hotel. Switching updates the auth context (drives the X-Hotel-Id header
 * app-wide) and clears the react-query cache, since the context itself does
 * not invalidate queries on switch.
 */
function HotelSwitcher({ className }: { readonly className?: string }) {
  const t = useTranslations("nav");
  const { memberships, activeHotelId, setActiveHotelId } = useAuth();
  const queryClient = useQueryClient();

  // Memberships only carry hotel_id — fetch each hotel's name via the
  // per-request X-Hotel-Id override. Only enabled for multi-hotel users.
  const hotelQueries = useQueries({
    queries: memberships.map((m) => ({
      queryKey: ["hotel-switcher-name", m.hotel_id],
      queryFn: () =>
        apiFetch<HotelOut>("/api/v1/hotels/me", { hotelId: m.hotel_id }),
      staleTime: 300_000,
      enabled: memberships.length > 1,
    })),
  });

  if (memberships.length <= 1) return null;

  const nameOf = (hotelId: string): string => {
    const idx = memberships.findIndex((m) => m.hotel_id === hotelId);
    return hotelQueries[idx]?.data?.name ?? `${t("hotel")} ${idx + 1}`;
  };

  const switchTo = (hotelId: string) => {
    if (hotelId === activeHotelId) return;
    setActiveHotelId(hotelId);
    // The context only persists the id — drop all cached data so every
    // screen refetches under the new X-Hotel-Id.
    queryClient.clear();
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className={cn(
          "flex h-9 items-center gap-2 rounded-md border px-2.5 text-sm",
          className,
        )}
        aria-label={t("switchHotel")}
        title={t("switchHotel")}
      >
        <Building2 className="size-4 shrink-0 opacity-70" aria-hidden />
        <span className="max-w-36 truncate">
          {activeHotelId ? nameOf(activeHotelId) : t("switchHotel")}
        </span>
        <ChevronsUpDown className="size-3 shrink-0 opacity-60" aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56">
        <DropdownMenuLabel>{t("switchHotel")}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {memberships.map((m) => (
          <DropdownMenuItem key={m.hotel_id} onClick={() => switchTo(m.hotel_id)}>
            <span className="flex-1 truncate">{nameOf(m.hotel_id)}</span>
            {m.hotel_id === activeHotelId && (
              <Check className="size-4 shrink-0" aria-hidden />
            )}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Hamburger + slide-in drawer with the same nav as the desktop sidebar. */
function MobileNavDrawer() {
  const t = useTranslations("nav");
  const { can } = useAuth();
  const [open, setOpen] = useState(false);

  return (
    <>
      <button
        type="button"
        data-tour="mobile-menu"
        onClick={() => setOpen(true)}
        className="flex size-9 shrink-0 items-center justify-center rounded-md border text-muted-foreground hover:text-foreground lg:hidden"
        aria-label={t("openMenu")}
        title={t("openMenu")}
      >
        <Menu className="size-5" aria-hidden />
      </button>
      <Sheet open={open} onOpenChange={setOpen}>
        {/* !w-64 forces 256px, overriding data-[side=left]:w-3/4 CSS specificity.
            PartnerSidebar content (brand + nav) fills this container naturally. */}
        <SheetContent
          side="left"
          className="!w-64 gap-0 sidebar-navy p-0 text-sidebar-foreground overflow-y-auto"
          aria-label={t("openMenu")}
        >
          <SheetTitle className="sr-only">{t("openMenu")}</SheetTitle>
          <PartnerBrand />
          <div className="px-3 pb-1">
            <HotelSwitcher className="w-full border-white/15 text-sidebar-foreground" />
          </div>
          <PartnerNav onNavigate={() => setOpen(false)} />
          {/* Upgrade Plan CTA — was present on desktop sidebar but missing
              from the mobile drawer (client 21/09/2026). Shown only to
              users with settings permission, same gate as the desktop button. */}
          {can(PERMISSIONS.hotelManageSettings) && (
            <div className="px-4 pb-2 pt-2">
              <Link
                href="/plan"
                onClick={() => setOpen(false)}
                className="flex items-center justify-center gap-1.5 rounded-md bg-gold-500 px-3 py-2.5 text-sm font-semibold text-navy-900 shadow-[0_2px_10px_rgba(192,154,46,0.25)] transition-all duration-200 hover:bg-gold-400 active:scale-[0.98]"
              >
                <Zap className="size-3.5" aria-hidden />
                {t("upgradePlan")}
              </Link>
            </div>
          )}
          <div className="pb-[max(0.75rem,env(safe-area-inset-bottom,0px))]">
            <PartnerBottomNav onNavigate={() => setOpen(false)} />
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}

export function PartnerHeader({
  title,
  subtitle,
  action,
}: {
  title: string;
  subtitle?: string;
  /** Optional right-side slot rendered between the title block and the toolbar icons */
  action?: ReactNode;
}) {
  const ta = useTranslations("auth");
  const ts = useTranslations("staff");
  const tt = useTranslations("tour");
  const { user, memberships, activeHotelId, logout } = useAuth();
  const router = useRouter();
  const [helpOpen, setHelpOpen] = useState(false);

  const activeMem = memberships.find((m) => m.hotel_id === activeHotelId);
  const roleKey = activeMem?.role_code
    ? (`role_${activeMem.role_code}` as Parameters<typeof ts>[0])
    : null;
  const roleName =
    roleKey && ts.has(roleKey) ? ts(roleKey) : activeMem?.role_name;

  const { startTour } = useProductTour();

  // Global "?" keyboard shortcut opens the Help & Demo menu outside text inputs.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "?" || e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      e.preventDefault();
      setHelpOpen((prev) => !prev);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const handleLogout = async () => {
    await logout();
    router.replace("/login");
  };

  return (
    <>
      <header
        data-slot="partner-header"
        className="sticky top-0 shrink-0 w-full z-20 bg-background/95 glass-nav shadow-[0_1px_3px_rgba(16,24,40,0.04)]"
      >
        {/* ── Row 1: Sticky utility bar on mobile (<sm), full single-row header on sm+ ── */}
        <div className="flex items-center justify-between gap-2 sm:gap-4 md:grid md:grid-cols-[1fr_minmax(0,26rem)_1fr] px-3 sm:px-4 pt-[max(0.5rem,env(safe-area-inset-top,0px))] sm:pt-2.5 pb-1.5 sm:pb-2.5 lg:px-6">
        {/* ── 1. Left Section: Drawer + Title & Subtitle (sm+ single row) ── */}
        <div className="flex items-center gap-1.5 sm:gap-3 min-w-0 sm:flex-1 md:flex-initial">
          <MobileNavDrawer />
          <div className="hidden sm:block min-w-0 flex-1 pr-1">
            {subtitle && (
              <p className="text-micro font-semibold tracking-widest text-gold-600 uppercase truncate leading-tight">
                {subtitle}
              </p>
            )}
            <h1 className="truncate font-display text-lg lg:text-xl font-semibold text-foreground leading-tight">
              {title}
            </h1>
          </div>
        </div>

        {/* ── 2. Center Section: Desktop / Web Search Bar (Truly Centered) ── */}
        <div className="hidden md:flex w-full items-center justify-center">
          <div className="w-full max-w-md">
            <GlobalSearch variant="desktop" />
          </div>
        </div>

        {/* ── 3. Right Section: Action Slot + Mobile Search Trigger + Utilities + User Menu ── */}
        <div className="flex shrink-0 items-center justify-end gap-1 sm:gap-2.5 ml-auto md:ml-0">
          {action && <div className="hidden sm:block shrink-0">{action}</div>}
          <div className="md:hidden">
            <GlobalSearch variant="mobile" />
          </div>
          <HotelSwitcher className="hidden lg:flex" />
          <AssistantHeaderTrigger />
          <DropdownMenu open={helpOpen} onOpenChange={setHelpOpen}>
            <DropdownMenuTrigger
              className="flex size-8 sm:size-9 shrink-0 items-center justify-center rounded-full border text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
              aria-label={tt("helpButton")}
              title={tt("helpButton")}
            >
              <CircleHelp className="size-4" aria-hidden />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuLabel>{tt("helpMenuTitle")}</DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onClick={() => {
                  setHelpOpen(false);
                  startTour();
                }}
              >
                <Compass className="size-4 text-gold-600" aria-hidden />
                <span>{tt("takeTour")}</span>
              </DropdownMenuItem>
              <DropdownMenuItem
                render={
                  <a
                    href="https://digitalmyhotels.com/guide-demo/"
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => setHelpOpen(false)}
                  />
                }
              >
                <BookOpen className="size-4 text-gold-600" aria-hidden />
                <span className="flex-1">{tt("guideDemo")}</span>
                <ExternalLink className="size-3.5 opacity-60" aria-hidden />
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <span data-tour="bell">
            <NotificationsBell />
          </span>
          <span data-tour="locale">
            <LocaleSwitcher />
          </span>
          <DropdownMenu>
            <DropdownMenuTrigger
              className="flex size-8 sm:size-9 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-foreground"
              aria-label="User menu"
            >
              {initials(user?.full_name)}
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuLabel className="truncate">
                <span className="block text-sm font-semibold">{user?.full_name}</span>
                {roleName && (
                  <span className="block truncate text-xs font-medium text-gold-600 dark:text-gold-400">
                    {roleName}
                  </span>
                )}
                <span className="block truncate text-xs font-normal text-muted-foreground">
                  {user?.email && !user.email.endsWith("@noemail.example") ? user.email : "—"}
                </span>
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={handleLogout} variant="destructive">
                <LogOut className="size-4" aria-hidden />
                {ta("signOut")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      </header>

      {/* ── Row 2 (mobile <sm only): In-flow page heading that scrolls natively with content ── */}
      <div
        data-slot="partner-mobile-title"
        className="sm:hidden shrink-0 border-b border-border/60 bg-background px-3 py-1.5"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0 flex-1">
            {subtitle && (
              <p className="text-[10px] font-semibold tracking-widest text-gold-600 uppercase truncate leading-tight">
                {subtitle}
              </p>
            )}
            <h1 className="font-display text-sm font-semibold text-foreground leading-snug line-clamp-2">
              {title}
            </h1>
          </div>
          {action && <div className="shrink-0">{action}</div>}
        </div>
      </div>
    </>
  );
}
