"use client";

/**
 * Hotel Partner Smart Dashboard
 *
 * One API call → GET /api/v1/reports/smart-dashboard
 * Returns: KPIs, 30-day trend, guest mix, room-type revenue,
 *          week pattern, rule-generated insights.
 * Secondary calls (low priority): today's payments, arrivals, in-house.
 *
 * Sections
 * ─────────
 * 1. Room-status cards     — Live room inventory counts (top)
 * 2. Operational top row   — Guest-mix donut · Cash/UPI split · Quick Actions
 * 3. In-House guests table — Elevated to row 2 for immediate front-desk operations
 * 4. Operational mid row   — Arrivals today · Week pattern bars
 * 5. Room-type revenue     — Horizontal bar (ADR by room type)
 * 6. Smart Insights panel  — Operational intelligence statements
 * 7. Hero KPIs row         — RevPAR · ADR · ALOS · Occupancy · Revenue
 * 8. 30-day area trend     — Revenue + occupancy overlay, interactive
 */

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  ResponsiveContainer,
  Area,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  PieChart,
  Pie,
  Cell,
  ComposedChart,
  Line,
  Legend,
} from "recharts";
import {
  AlertTriangle,
  AlertOctagon,
  BedDouble,
  BookOpen,
  Bookmark,
  Building2,
  CalendarCheck,
  CalendarDays,
  CheckSquare,
  DoorClosed,
  DoorOpen,
  Eye,
  IndianRupee,
  LogIn,
  LogOut,
  MoreVertical,
  Sparkles,
  TrendingDown,
  TrendingUp,
  UserCheck,
  Users,
  UserX,
  Wallet,
  Wrench,
  Zap,
} from "lucide-react";
import { PartnerHeader } from "@/components/layout/partner-header";
import { Skeleton } from "@/components/ui/skeleton";
import { buttonVariants } from "@/components/ui/button";
import { StatCard, StatCardGrid } from "@/components/ui/stat-card";
import { SectionPanel } from "@/components/ui/section-panel";
import type { StatCardTone } from "@/components/ui/stat-card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { PaymentStatusBadge } from "@/components/stay/booking-badges";
import { useApi } from "@/lib/api/use-api";
import { useAuth } from "@/lib/auth/auth-context";
import { fmtApiDate, fmtINR, localToday } from "@/lib/formatting";
import { PERMISSIONS, canSeeFinanceMetrics } from "@/lib/permissions";
import { roomBucket, type RoomBucket } from "@/lib/room-buckets";
import { cn } from "@/lib/utils";
import type { CurrentGuestOut } from "@/types/stay";

// ── API types ─────────────────────────────────────────────────────────────────
interface SmartInsight {
  id: string;
  level: "alert" | "warning" | "success" | "info";
  icon: string;
  title: string;
  body: string;
  metric?: string | null;
  link?: string | null;
}
interface HotelKpis {
  revpar: string;
  adr: string;
  alos: string;
  lead_days: string;
  no_show_rate: string;
  revpar_wow: string;
  revenue_wow: string;
}
interface TrendPoint { date: string; revenue: string; checkins: number; checkouts: number; occupancy_pct: string; }
interface GuestMix  { guest_type: string; count: number; revenue: string; }
interface RoomTypeRev { room_type: string; revenue: string; room_nights: number; adr: string; }
interface WeekPat   { dow: string; avg_revenue: string; avg_checkins: string; }
interface SmartDashboard {
  insights: SmartInsight[];
  kpis: HotelKpis;
  trend_30d: TrendPoint[];
  guest_mix: GuestMix[];
  room_type_revenue: RoomTypeRev[];
  week_pattern: WeekPat[];
  today_occupancy_pct: string;
  total_rooms: number;
  available_rooms: number;
  in_house_count: number;
  arrivals_today: number;
  overdue_count: number;
}
interface PaymentSummary { total_collected: string; cash: string; upi: string; card: string; other: string; refunds: string; }

// ── Icon map for insights ─────────────────────────────────────────────────────
const ICON_MAP: Record<string, React.ElementType> = {
  TrendingUp, TrendingDown, AlertTriangle, AlertOctagon, BedDouble,
  Building2, CalendarCheck, CalendarDays, IndianRupee, UserX,
};

// ── Colour palettes ───────────────────────────────────────────────────────────
const GUEST_COLORS = ["#a08236", "#1e3a5f", "#166534", "#7c3aed", "#0e7490", "#9f1239"];
const LEVEL_STYLES: Record<string, { bg: string; border: string; icon: string }> = {
  alert:   { bg: "bg-danger-bg",  border: "border-danger/30",  icon: "text-danger" },
  warning: { bg: "bg-warning-bg", border: "border-warning/30", icon: "text-warning" },
  success: { bg: "bg-success-bg", border: "border-success/30", icon: "text-success" },
  info:    { bg: "bg-info-bg",    border: "border-info/30",    icon: "text-info" },
};

// ── Helpers ────────────────────────────────────────────────────────────────────
const p = (v: string | number | undefined) => Number.parseFloat(String(v ?? "0"));
const fmtRev = (v: number) =>
  v >= 100000 ? `₹${(v / 100000).toFixed(1)}L` : v >= 1000 ? `₹${(v / 1000).toFixed(1)}K` : `₹${v}`;

function shortDate(iso: string) {
  const d = new Date(iso + "T00:00:00");
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "short" });
}

// Local SectionCard alias → use shared SectionPanel (keeps existing call-sites unchanged)
const SectionCard = SectionPanel;

function PaymentBar({ label, amount, pct, color }: { label: string; amount: number; pct: number; color: string }) {
  return (
    <div>
      <div className="mb-1 flex items-center justify-between text-xs">
        <span className="font-medium">{label}</span>
        <span className="tabular-nums">{fmtINR(amount)}</span>
      </div>
      <div className="h-2 w-full rounded-full bg-muted overflow-hidden">
        <div className={`h-full rounded-full transition-all ${color}`} style={{ width: `${pct}%` }} />
      </div>
      <p className="mt-0.5 text-label text-muted-foreground">{pct}%</p>
    </div>
  );
}

// ── Live room-status cards (client 9-08 item 17) ──────────────────────────────
// The six cards from the Rooms page, kept at the TOP of the smart dashboard.
// Visible to every role with rooms.view (incl. housekeeping, who see no
// finance content below). Clicking a card opens Rooms pre-filtered.
const ROOM_CARDS: Array<{
  key: string;
  labelNs: "rooms" | "dashboard";
  labelKey: string;
  icon: React.ElementType;
  tone: StatCardTone;
  bucket: RoomBucket | null;
  filter: string;
}> = [
  { key: "total",       labelNs: "rooms",     labelKey: "statTotal",  icon: Building2, tone: "navy",    bucket: null,          filter: "all"         },
  { key: "booked",      labelNs: "rooms",     labelKey: "statBooked", icon: DoorClosed, tone: "danger", bucket: "occupied",    filter: "occupied"    },
  { key: "available",   labelNs: "dashboard", labelKey: "available",  icon: DoorOpen,   tone: "success",bucket: "available",   filter: "available"   },
  { key: "reserved",    labelNs: "dashboard", labelKey: "reserved",   icon: Bookmark,   tone: "info",   bucket: "reserved",    filter: "reserved"    },
  { key: "cleaning",    labelNs: "dashboard", labelKey: "cleaning",   icon: Sparkles,   tone: "warning",bucket: "cleaning",    filter: "cleaning"    },
  { key: "maintenance", labelNs: "dashboard", labelKey: "maintenance",icon: Wrench,     tone: "navy2",  bucket: "maintenance", filter: "maintenance" },
];

function RoomStatusCards() {
  const t = useTranslations("dashboard");
  const tr = useTranslations("rooms");
  const api = useApi();
  const { activeHotelId, can } = useAuth();

  const rooms = useQuery({
    queryKey: ["rooms", activeHotelId],
    queryFn: () =>
      api<{ items: { status: string; arriving_today?: boolean }[] }>(
        "/api/v1/rooms?limit=200",
      ),
    enabled: !!activeHotelId && can(PERMISSIONS.roomsView),
    staleTime: 30_000,
    refetchInterval: 60_000,
  });

  if (!can(PERMISSIONS.roomsView)) return null;

  // Shared bucket partition (redesign 15/09) — identical to Room Status page,
  // so the dashboard chips and the grid can never disagree.
  const counts: Partial<Record<RoomBucket, number>> = {};
  for (const room of rooms.data?.items ?? []) {
    const bucket = roomBucket(room);
    counts[bucket] = (counts[bucket] ?? 0) + 1;
  }
  const value = (bucket: RoomBucket | null) =>
    bucket === null ? (rooms.data?.items.length ?? 0) : (counts[bucket] ?? 0);

  return (
    <div data-tour="status-cards">
      <StatCardGrid cols={6}>
        {ROOM_CARDS.map((card) => {
          const label = card.labelNs === "rooms" ? tr(card.labelKey) : t(card.labelKey);
          return (
            <StatCard
              key={card.key}
              label={label}
              value={rooms.isLoading ? "—" : String(value(card.bucket))}
              icon={card.icon as React.ComponentType<{ className?: string }>}
              tone={card.tone}
              isLoading={rooms.isLoading}
              href={`/rooms?filter=${card.filter}`}
            />
          );
        })}
      </StatCardGrid>
    </div>
  );
}

// ── Custom tooltips ────────────────────────────────────────────────────────────
function RevTooltip({ active, payload, label }: {
  active?: boolean;
  payload?: { name: string; value: number | undefined; color: string; dataKey?: string }[];
  label?: string;
}) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-lg border bg-white px-3 py-2 text-xs shadow-md">
      <p className="mb-1 font-semibold">{label}</p>
      {payload.map((entry) => {
        const v = entry.value ?? 0;
        const dk = (entry as { dataKey?: string }).dataKey ?? entry.name;
        const text =
          dk === "revenue" || entry.name.toLowerCase().includes("rev")
            ? `${entry.name}: ${fmtINR(v)}`
            : dk === "occupancy_pct" || entry.name.toLowerCase().includes("occupan")
              ? `${entry.name}: ${v.toFixed(0)}%`
              : `${entry.name}: ${v}`;
        return (
          <p key={entry.name} style={{ color: entry.color }}>
            {text}
          </p>
        );
      })}
    </div>
  );
}

function localizeInsight(
  ins: SmartInsight,
  t: (key: string, values?: Record<string, string | number>) => string,
  locale: string,
): { title: string; body: string } {
  if (locale !== "hi") return { title: ins.title, body: ins.body };
  switch (ins.id) {
    case "rev_above_avg": {
      const match = ins.body.match(/is (\d+)% above/);
      const pct = match ? match[1] : "";
      return {
        title: t("insight_rev_above_avg_title"),
        body: t("insight_rev_above_avg_body", { pct }),
      };
    }
    case "rev_below_avg": {
      const match = ins.body.match(/is (\d+)% below/);
      const pct = match ? match[1] : "";
      return {
        title: t("insight_rev_below_avg_title"),
        body: t("insight_rev_below_avg_body", { pct }),
      };
    }
    case "rev_3day_growth":
      return {
        title: t("insight_rev_3day_growth_title"),
        body: t("insight_rev_3day_growth_body"),
      };
    case "overdue_checkouts": {
      const match = ins.body.match(/^(\d+)/);
      const count = match ? Number(match[1]) : 1;
      return {
        title: t("insight_overdue_checkouts_title", { count }),
        body: t("insight_overdue_checkouts_body", { count }),
      };
    }
    case "low_avail_vs_arrivals": {
      const mAvail = ins.body.match(/Only (\d+)/);
      const mArr = ins.body.match(/but (\d+)/);
      return {
        title: t("insight_low_avail_vs_arrivals_title"),
        body: t("insight_low_avail_vs_arrivals_body", {
          available: mAvail ? mAvail[1] : "1",
          arrivals: mArr ? mArr[1] : "1",
        }),
      };
    }
    case "low_avail": {
      const mAvail = ins.body.match(/Only (\d+)/);
      const mTot = ins.body.match(/of (\d+)/);
      const mPct = ins.body.match(/\((\d+)%\)/);
      return {
        title: t("insight_low_avail_title"),
        body: t("insight_low_avail_body", {
          available: mAvail ? mAvail[1] : "1",
          total: mTot ? mTot[1] : "1",
          pct: mPct ? mPct[1] : "0",
        }),
      };
    }
    case "arrivals_reminder": {
      const match = ins.body.match(/^(\d+)/);
      const count = match ? Number(match[1]) : 1;
      return {
        title: t("insight_arrivals_reminder_title", { count }),
        body: t("insight_arrivals_reminder_body", { count }),
      };
    }
    case "high_occupancy": {
      const match = ins.body.match(/at (\d+)%/);
      const pct = match ? match[1] : "90";
      return {
        title: t("insight_high_occupancy_title"),
        body: t("insight_high_occupancy_body", { pct }),
      };
    }
    case "high_noshow": {
      const match = ins.body.match(/^(\d+)%/);
      const pct = match ? match[1] : "10";
      return {
        title: t("insight_high_noshow_title"),
        body: t("insight_high_noshow_body", { pct }),
      };
    }
    case "revpar":
      return {
        title: t("insight_revpar_title"),
        body: t("insight_revpar_body", { revpar: ins.metric ?? "" }),
      };
    case "alos_long":
      return {
        title: t("insight_alos_long_title"),
        body: t("insight_alos_long_body", { alos: ins.metric?.replace(" nights", "") ?? "" }),
      };
    case "alos_short":
      return {
        title: t("insight_alos_short_title"),
        body: t("insight_alos_short_body", { alos: ins.metric?.replace(" nights", "") ?? "" }),
      };
    default:
      return { title: ins.title, body: ins.body };
  }
}

// ── Main Dashboard ─────────────────────────────────────────────────────────────
export default function DashboardPage() {
  const t = useTranslations("dashboard");
  const locale = useLocale();
  const tcGuest = useTranslations("checkin");
  const tn = useTranslations("nav");
  const tc = useTranslations("common");
  const ts = useTranslations("stay");
  const router = useRouter();
  const api = useApi();
  const { activeHotelId, can, activeRoleCode } = useAuth();
  const showFinanceMetrics = canSeeFinanceMetrics(activeRoleCode);
  const today = localToday();

  // General staff (client 09/2026 staff attendance): no rooms/bookings access
  // means the dashboard is empty for them — their home is My Attendance.
  const isAttendanceOnly =
    !can(PERMISSIONS.roomsView) &&
    !can(PERMISSIONS.bookingsView) &&
    can(PERMISSIONS.staffAttendanceSelf);
  useEffect(() => {
    if (isAttendanceOnly) router.replace("/my-attendance");
  }, [isAttendanceOnly, router]);

  // ── Queries ─────────────────────────────────────────────────────────────────
  const dash = useQuery({
    queryKey: ["smart-dashboard", activeHotelId],
    queryFn: () => api<SmartDashboard>("/api/v1/reports/smart-dashboard"),
    enabled: !!activeHotelId && can(PERMISSIONS.reportsView),
    staleTime: 60_000,
    refetchInterval: 2 * 60_000,
  });

  const todayPayments = useQuery({
    queryKey: ["payment-summary-today", activeHotelId],
    queryFn: () => api<PaymentSummary>(`/api/v1/payments/summary?from_date=${today}&to_date=${today}`),
    enabled: !!activeHotelId && can(PERMISSIONS.paymentsView),
    staleTime: 60_000,
    refetchInterval: 2 * 60_000,
  });

  const inHouse = useQuery({
    queryKey: ["current-guests", activeHotelId, "dashboard"],
    queryFn: () => api<{ items: CurrentGuestOut[]; total: number }>("/api/v1/current-guests?limit=5"),
    enabled: !!activeHotelId && can(PERMISSIONS.guestsView),
    staleTime: 30_000,
    refetchInterval: 60_000,
  });

  // ── Derived ──────────────────────────────────────────────────────────────────
  const d = dash.data;
  const kpis = d?.kpis;
  const today_rev = p(todayPayments.data?.total_collected);
  const todayCash  = p(todayPayments.data?.cash);
  const todayUpi   = p(todayPayments.data?.upi);
  const todayCardAmt = p(todayPayments.data?.card);
  const todayOther = p(todayPayments.data?.other);
  const todayRefunds = p(todayPayments.data?.refunds);
  const cashPct  = today_rev > 0 ? Math.round(todayCash / today_rev * 100) : 0;
  const upiPct   = today_rev > 0 ? Math.round(todayUpi  / today_rev * 100) : 0;
  const cardPct  = today_rev > 0 ? Math.round(todayCardAmt / today_rev * 100) : 0;
  // Remainder ONLY when money was actually collected — the old formula showed
  // a 100% "Others" bar on a ₹0 day (client screenshot 15/09).
  const otherPct = today_rev > 0 ? Math.max(0, 100 - cashPct - upiPct - cardPct) : 0;

  const trendData = useMemo(() =>
    (d?.trend_30d ?? []).map((pt) => ({
      label: shortDate(pt.date),
      revenue: Math.round(p(pt.revenue)),
      checkins: pt.checkins,
      occupancy_pct: Math.round(p(pt.occupancy_pct)),
    })),
    [d]
  );

  const weekData = useMemo(() =>
    (d?.week_pattern ?? []).map((w) => ({
      dow: w.dow,
      revenue: Math.round(p(w.avg_revenue)),
      checkins: Math.round(p(w.avg_checkins)),
    })),
    [d]
  );

  const roomRevData = useMemo(() =>
    (d?.room_type_revenue ?? []).map((r) => ({
      name: r.room_type,
      revenue: Math.round(p(r.revenue)),
      adr: Math.round(p(r.adr)),
    })),
    [d]
  );

  const donutData = useMemo(() => {
    if (!d?.guest_mix) return [];
    return d.guest_mix.filter((g) => g.count > 0);
  }, [d]);

  // When dashboard data isn't available (loading or no REPORTS_VIEW permission),
  // we still render the page — sections are individually guarded and show
  // skeletons while loading, or are hidden when permissions are absent.
  // Do NOT return early with an error message here.

  return (
    <>
      <PartnerHeader title={tn("dashboard")} subtitle={tn("frontDesk")} />
      <main className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-5">

        {/* ── 1. Live room-status cards (top of page per client 09/2026 final order) ── */}
        <RoomStatusCards />

        {/* ── 2. Guest Mix · Payment split · Quick Actions ─────────────────────── */}
        <section className="grid gap-4 lg:grid-cols-3">
          {/* Guest type mix donut */}
          <SectionCard title={t("guestMix")} icon={BookOpen}>
            {dash.isLoading && <Skeleton className="h-44 w-full" />}
            {donutData.length > 0 && (
              <div className="flex items-center gap-3">
                <ResponsiveContainer width={140} height={140}>
                  <PieChart>
                    <Pie data={donutData} dataKey="count" cx="50%" cy="50%" innerRadius={42} outerRadius={68} paddingAngle={2}>
                      {donutData.map((_, i) => (
                        <Cell key={i} fill={GUEST_COLORS[i % GUEST_COLORS.length]} />
                      ))}
                    </Pie>
                    <Tooltip contentStyle={{ fontSize: 12 }} />
                  </PieChart>
                </ResponsiveContainer>
                <ul className="flex-1 space-y-1.5 text-xs min-w-0">
                  {donutData.map((item, i) => {
                    const guestTypeKey = `guestType_${(item.guest_type || "other").toLowerCase()}`;
                    const label = tcGuest.has(guestTypeKey) ? tcGuest(guestTypeKey) : (item.guest_type || "Unknown");
                    return (
                      <li key={item.guest_type} className="flex items-center gap-1.5 truncate">
                        <span className="size-2.5 shrink-0 rounded-full" style={{ background: GUEST_COLORS[i % GUEST_COLORS.length] }} />
                        <span className="text-muted-foreground capitalize truncate">{label}</span>
                        <span className="ml-auto font-semibold tabular-nums">{item.count}</span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
            {!dash.isLoading && donutData.length === 0 && (
              <p className="py-6 text-center text-sm text-muted-foreground">{t("noGuestData")}</p>
            )}
          </SectionCard>

          {/* Cash / UPI split */}
          {can(PERMISSIONS.paymentsView) && (
            <SectionCard title={t("paymentSplitToday")} icon={Wallet}>
              {todayPayments.isLoading && <Skeleton className="h-28" />}
              {todayPayments.data && (
                <div className="space-y-3">
                  {/* All four modes always visible (client 15/09) */}
                  <PaymentBar label={t("cash")} amount={todayCash} pct={cashPct} color="bg-gold-500" />
                  <PaymentBar label={t("upi")} amount={todayUpi} pct={upiPct} color="bg-navy-700" />
                  <PaymentBar label={t("creditDebitCard")} amount={todayCardAmt} pct={cardPct} color="bg-danger" />
                  <PaymentBar label={t("otherMethods")} amount={todayOther} pct={otherPct} color="bg-slate-400" />
                  {todayRefunds > 0 && (
                    <p className="text-label text-muted-foreground">
                      {t("refundsDeducted", { amount: fmtINR(todayRefunds) })}
                    </p>
                  )}
                  <div className="border-t pt-2 flex items-center justify-between text-xs font-semibold">
                    <span>{t("todayTotal")}</span>
                    <span className="tabular-nums text-gold-700">{fmtINR(today_rev)}</span>
                  </div>
                </div>
              )}
            </SectionCard>
          )}

          {/* Quick Actions */}
          <div className="rounded-xl border bg-white p-5 shadow-sm" data-tour="quick-actions">
            <h2 className="mb-4 flex items-center gap-2 text-sm font-semibold">
              <Zap className="size-4 text-gold-600" />
              {t("quickActions")}
            </h2>
            <div className="space-y-2.5">
              {can(PERMISSIONS.checkin) && (
                <Link href="/checkin" className={cn(buttonVariants(), "w-full justify-start gap-2 bg-gold-500 text-navy-900 hover:bg-gold-400")}>
                  <LogIn className="size-4" />{t("newCheckin")}
                </Link>
              )}
              {can(PERMISSIONS.checkout) && (
                <Link href="/checkout" className={cn(buttonVariants(), "w-full justify-start gap-2 bg-navy-900 text-white hover:bg-navy-800")}>
                  <LogOut className="size-4" />{t("processCheckout")}
                </Link>
              )}
              {can(PERMISSIONS.staffAttendanceSelf) && (
                <Link href="/my-attendance" className={cn(buttonVariants({ variant: "outline" }), "w-full justify-start gap-2 border-gold-400 text-gold-700 hover:bg-gold-50")}>
                  <UserCheck className="size-4" />{tn("myAttendance")}
                </Link>
              )}
              {activeRoleCode !== "housekeeping" && can(PERMISSIONS.staffView) && (
                <Link href="/staff" className={cn(buttonVariants({ variant: "outline" }), "w-full justify-start gap-2")}>
                  <Users className="size-4" />{tn("staffList")}
                </Link>
              )}
              <Link href="/rooms" className={cn(buttonVariants({ variant: "outline" }), "w-full justify-start gap-2")}>
                <BedDouble className="size-4" />{t("viewRoomStatus")}
              </Link>
              {can(PERMISSIONS.paymentsView) && (
                <Link href="/payments" className={cn(buttonVariants({ variant: "outline" }), "w-full justify-start gap-2")}>
                  <Wallet className="size-4" />{t("billingHistory")}
                </Link>
              )}
            </div>
          </div>
        </section>

        {/* ── 3. In-House guests table (elevated to row 2 for immediate front-desk visibility) ── */}
        {can(PERMISSIONS.guestsView) && (
          <div data-tour="inhouse">
          <SectionCard
            title={t("inHouseGuests")}
            icon={Building2}
            action={
              <div className="flex items-center gap-3">
                {inHouse.data?.total ? (
                  <span className="rounded-full bg-navy-900 px-2 py-0.5 text-micro font-bold text-white">
                    {inHouse.data.total}
                  </span>
                ) : null}
                <Link href="/current-guests" className="text-xs text-gold-600 font-medium hover:underline">
                  {t("viewAll")}
                </Link>
              </div>
            }
          >
            {inHouse.isLoading && <Skeleton className="h-40" />}
            {inHouse.data && inHouse.data.items.length === 0 && (
              <p className="py-3 text-sm text-muted-foreground">{t("noInHouseGuests")}</p>
            )}
            {inHouse.data && inHouse.data.items.length > 0 && (
              <Table>
                <TableHeader>
                  <TableRow className="bg-navy-900 hover:bg-navy-900">
                    <TableHead className="text-white text-xs">{t("colGuest")}</TableHead>
                    <TableHead className="text-white text-xs">{t("colRoom")}</TableHead>
                    <TableHead className="text-white text-xs">{t("colCheckout")}</TableHead>
                    <TableHead className="text-white text-xs">{t("colPayment")}</TableHead>
                    <TableHead className="w-8" />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {inHouse.data.items.map((guest) => (
                    <TableRow key={guest.booking_id}>
                      <TableCell className="font-medium text-sm">{guest.primary_guest_name}</TableCell>
                      <TableCell className="text-muted-foreground text-xs">{guest.rooms.join(", ")}</TableCell>
                      <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                        {fmtApiDate(guest.check_out_date)}{guest.check_out_time ? `, ${guest.check_out_time}` : ""}
                      </TableCell>
                      <TableCell><PaymentStatusBadge status={guest.payment_status} /></TableCell>
                      <TableCell>
                        <DropdownMenu>
                          <DropdownMenuTrigger className="flex size-7 items-center justify-center rounded-md hover:bg-muted" aria-label={tc("actions")}>
                            <MoreVertical className="size-3.5" />
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem onClick={() => router.push(`/current-guests?view=${guest.booking_id}`)}>
                              <Eye className="size-4" />{tc("view")}
                            </DropdownMenuItem>
                            {can(PERMISSIONS.checkout) && (
                              <DropdownMenuItem variant="destructive" onClick={() => router.push(`/checkout?booking=${guest.booking_id}`)}>
                                <LogOut className="size-4" />{ts("checkOutAction")}
                              </DropdownMenuItem>
                            )}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </SectionCard>
          </div>
        )}

        {/* ── 4. Mid row: Arriving Today · Week pattern ───────────────────── */}
        <section className={cn("grid gap-4", can(PERMISSIONS.bookingsView) ? "lg:grid-cols-2" : "grid-cols-1")}>
          {/* Arrivals Today */}
          {can(PERMISSIONS.bookingsView) && (
            <SectionCard
              title={t("arrivingTodayTitle")}
              icon={BookOpen}
              action={d?.arrivals_today ? (
                <span className="text-xs font-bold text-gold-700">{d.arrivals_today} Total</span>
              ) : undefined}
            >
              {dash.isLoading && <Skeleton className="h-40 w-full" />}
              {!dash.isLoading && (d?.arrivals_today ?? 0) === 0 && (
                <p className="text-sm text-muted-foreground py-6 text-center">{t("noArrivalsToday")}</p>
              )}
              {!dash.isLoading && (d?.arrivals_today ?? 0) > 0 && (
                <div className="space-y-3 py-2">
                  <p className="text-sm text-muted-foreground">
                    {d!.arrivals_today} confirmed guest{d!.arrivals_today > 1 ? "s" : ""} expected today.
                  </p>
                  <Link
                    href="/checkin"
                    className={cn(buttonVariants(), "w-full gap-2 bg-gold-500 text-navy-900 hover:bg-gold-400")}
                  >
                    <CheckSquare className="size-4" />
                    {t("checkInBtn")}
                  </Link>
                </div>
              )}
            </SectionCard>
          )}

          {/* Week pattern — which days are busiest */}
          <SectionCard title={t("weekPattern")} icon={CalendarDays}>
            {dash.isLoading && <Skeleton className="h-40 w-full" />}
            {weekData.length > 0 && (
              <ResponsiveContainer width="100%" height={160}>
                <BarChart data={weekData} margin={{ top: 4, right: 0, left: -10, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" />
                  <XAxis dataKey="dow" tick={{ fontSize: 10, fill: "#94a3b8" }} axisLine={false} tickLine={false} />
                  <YAxis yAxisId="rev" tickFormatter={fmtRev} tick={{ fontSize: 10, fill: "#94a3b8" }} axisLine={false} tickLine={false} width={44} />
                  <YAxis yAxisId="cnt" orientation="right" allowDecimals={false} tick={{ fontSize: 10, fill: "#94a3b8" }} axisLine={false} tickLine={false} width={28} />
                  <Tooltip content={<RevTooltip />} />
                  <Bar yAxisId="rev" dataKey="revenue" name="Avg Revenue" fill="#a08236" radius={[3, 3, 0, 0]} maxBarSize={22} />
                  <Bar yAxisId="cnt" dataKey="checkins" name="Avg Checkins" fill="#1e3a5f" radius={[3, 3, 0, 0]} maxBarSize={22} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </SectionCard>
        </section>

        {/* ── 5. Room-type revenue horizontal bar ───────────────────────────── */}
        {roomRevData.length > 0 && (
          <SectionCard title={t("roomTypeRevenue")} icon={BedDouble}>
            <div className="space-y-2.5">
              {(() => {
                const maxRev = Math.max(...roomRevData.map((r) => r.revenue), 1);
                return roomRevData.map((r) => (
                  <div key={r.name} className="flex items-center gap-3">
                    <p className="w-28 shrink-0 text-xs font-medium truncate">{r.name}</p>
                    <div className="flex-1 h-5 rounded bg-muted overflow-hidden">
                      <div
                        className="h-full rounded bg-gold-500 flex items-center justify-end pr-1.5"
                        style={{ width: `${Math.round(r.revenue / maxRev * 100)}%` }}
                      >
                        {r.revenue / maxRev > 0.3 && (
                          <span className="text-micro font-bold text-navy-900">{fmtRev(r.revenue)}</span>
                        )}
                      </div>
                    </div>
                    {r.revenue / maxRev <= 0.3 && (
                      <span className="text-micro text-muted-foreground tabular-nums">{fmtRev(r.revenue)}</span>
                    )}
                    <p className="w-auto shrink-0 text-right text-label text-muted-foreground">
                      {t("avgDailyRate")}: {fmtRev(r.adr)}
                    </p>
                  </div>
                ));
              })()}
            </div>
          </SectionCard>
        )}

        {/* ── 6. Smart Insights + KPIs + trend (client 09/2026: moved above In-House) ── */}
        {/* Finance/Admin insights hidden from Housekeeping role           */}
        {dash.isLoading && (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {[0, 1, 2].map((i) => <Skeleton key={i} className="h-20 rounded-xl" />)}
          </div>
        )}
        {d?.insights && d.insights.length > 0 && (
          <section>
            <p className="mb-2 text-label font-bold uppercase tracking-widest text-muted-foreground">
              {t("smartInsights")}
            </p>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {d.insights.map((ins) => {
                const style = LEVEL_STYLES[ins.level] ?? LEVEL_STYLES.info;
                const Icon = ICON_MAP[ins.icon] ?? TrendingUp;
                const localized = localizeInsight(ins, t, locale);
                return (
                  <div
                    key={ins.id}
                    className={cn(
                      "rounded-xl border p-4 flex gap-3",
                      style.bg, style.border,
                      ins.link && "cursor-pointer hover:opacity-90 transition-opacity",
                    )}
                    onClick={() => ins.link && router.push(ins.link)}
                    role={ins.link ? "button" : undefined}
                  >
                    <Icon className={cn("size-5 shrink-0 mt-0.5", style.icon)} />
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-foreground">{localized.title}</p>
                      <p className="mt-0.5 text-label leading-relaxed text-foreground/80">
                        {localized.body}
                      </p>
                      {ins.metric && (
                        <p className={cn("mt-1 text-xs font-bold", style.icon)}>{ins.metric}</p>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* ── 7. Hero KPI chips — finance metrics only for Owner/Manager ─── */}
        {showFinanceMetrics && (
          <section className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
            <StatCard tone="white" isLoading={dash.isLoading} label={t("revpar")}       value={fmtINR(p(kpis?.revpar))}                                    subtitle={t("per30days")}          trend={p(kpis?.revpar_wow)} />
            <StatCard tone="white" isLoading={dash.isLoading} label={t("adr")}          value={fmtINR(p(kpis?.adr))}                                       subtitle={t("perOccRoomNight")} />
            <StatCard tone="white" isLoading={dash.isLoading} label={t("alos")}         value={`${p(kpis?.alos).toFixed(1)} ${t("nights")}`}                subtitle={t("avgStay")} />
            <StatCard tone="white" isLoading={dash.isLoading} label={t("leadDays")}     value={`${p(kpis?.lead_days).toFixed(0)} ${t("days")}`}             subtitle={t("bookingLead")} />
            <StatCard tone="white" isLoading={dash.isLoading} label={t("occupancyNow")} value={`${Math.round(p(d?.today_occupancy_pct))}%`}                 subtitle={`${d?.in_house_count ?? 0} in-house · ${d?.available_rooms ?? 0} free`} />
          </section>
        )}

        {/* ── 8. 30-day trend (area + occupancy line, composed) ──────────── */}
        <SectionCard
          title={t("trend30d")}
          icon={TrendingUp}
          action={
            <span className="text-label text-muted-foreground">
              {t("last30days")}
            </span>
          }
        >
          {dash.isLoading && <Skeleton className="h-56 w-full" />}
          {trendData.length > 0 && (
            <ResponsiveContainer width="100%" height={220}>
              <ComposedChart data={trendData} margin={{ top: 4, right: 4, left: 0, bottom: 0 }}>
                <defs>
                  <linearGradient id="revGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#a08236" stopOpacity={0.3} />
                    <stop offset="95%" stopColor="#a08236" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" />
                <XAxis dataKey="label" tick={{ fontSize: 10, fill: "#94a3b8" }} axisLine={false} tickLine={false} interval={4} />
                <YAxis yAxisId="rev" tickFormatter={fmtRev} tick={{ fontSize: 10, fill: "#94a3b8" }} axisLine={false} tickLine={false} width={48} />
                <YAxis yAxisId="occ" orientation="right" domain={[0, 100]} tickFormatter={(v) => `${v}%`} tick={{ fontSize: 10, fill: "#94a3b8" }} axisLine={false} tickLine={false} width={36} />
                <Tooltip content={<RevTooltip />} />
                <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 11, paddingTop: 8 }} />
                <Area yAxisId="rev" type="monotone" dataKey="revenue" name={t("legendRevenue")} fill="url(#revGrad)" stroke="#a08236" strokeWidth={2} dot={false} />
                <Line yAxisId="occ" type="monotone" dataKey="occupancy_pct" name={t("legendOccupancy")} stroke="#1e3a5f" strokeWidth={2} dot={false} strokeDasharray="4 2" />
              </ComposedChart>
            </ResponsiveContainer>
          )}
        </SectionCard>

      </main>
    </>
  );
}
