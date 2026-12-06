"use client";

/**
 * Plan & Subscription — Figma "Choose Your Plan" redesign.
 *
 * 4 duration-tier cards (sorted by duration from the API — prices are never
 * hardcoded here), a "Best Value" ribbon on the longest plan, and a
 * "Complete Your Payment" Scan & Pay modal that pays the PLATFORM collection
 * UPI (not the hotel's own) and then files a renewal request the super admin
 * verifies and approves.
 */

import { useState } from "react";
import { useTranslations } from "next-intl";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { BadgeCheck, CheckCircle2, Copy, Crown, Hourglass } from "lucide-react";
import { fmtApiDate, fmtINR } from "@/lib/formatting";
import { PartnerHeader } from "@/components/layout/partner-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/feedback/status-badge";
import { useSubscription } from "@/components/subscription/subscription-gate";
import { useApi } from "@/lib/api/use-api";
import { useAuth } from "@/lib/auth/auth-context";
import { formatStatus } from "@/lib/format-status";
import { API_BASE, ApiError } from "@/lib/api/client";
import { getAccessToken } from "@/lib/auth/session";
import { PERMISSIONS } from "@/lib/permissions";
import { cn } from "@/lib/utils";
import type {
  RenewalRequestOut,
  SubscriptionPaymentInfoOut,
  SubscriptionPlanOut,
} from "@/types/money";
import { RequirePermission } from "@/components/auth/require-permission";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

/** Whole months for a plan duration (30 → 1, 90 → 3, 365 → 12). */
function monthsOf(plan: SubscriptionPlanOut): number {
  return Math.max(1, Math.round(plan.duration_days / 30.4));
}

/**
 * Parse *text* / **text** inline markdown → bold React nodes.
 * All other text renders as-is, asterisks stripped from wrapped words.
 */
function parseBold(text: string): React.ReactNode {
  const parts = text.split(/(\*\*?[^*\n]+\*\*?)/g);
  return parts.map((p, i) => {
    if (/^\*\*[^*]+\*\*$/.test(p)) return <strong key={`b-${p}-${i}`}>{p.slice(2, -2)}</strong>;
    if (/^\*[^*]+\*$/.test(p)) return <strong key={`i-${p}-${i}`}>{p.slice(1, -1)}</strong>;
    return p;
  });
}

/** Nearest feature tier defined in i18n for a plan's month count. */
function featureTier(months: number): "m1" | "m3" | "m6" | "m12" {
  if (months >= 12) return "m12";
  if (months >= 6) return "m6";
  if (months >= 3) return "m3";
  return "m1";
}

function PaymentModeSelector({
  payMode,
  setPayMode,
  t,
}: {
  readonly payMode: "upi" | "cash" | "bank_transfer" | "card" | "other";
  readonly setPayMode: (mode: "upi" | "cash" | "bank_transfer" | "card" | "other") => void;
  readonly t: (key: string) => string;
}) {
  const modes = ["upi", "cash", "bank_transfer", "card", "other"] as const;
  return (
    <div className="space-y-1.5">
      <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        {t("paymentMode")}
      </p>
      <div className="grid grid-cols-3 gap-2">
        {modes.map((m) => (
          <button
            key={m}
            type="button"
            onClick={() => setPayMode(m)}
            className={[
              "h-[42px] rounded-lg border text-xs font-semibold transition-colors",
              payMode === m
                ? "bg-navy-900 text-white border-navy-900"
                : "bg-muted/30 text-foreground border-border hover:bg-muted",
            ].join(" ")}
          >
            {t(`payMode_${m}`)}
          </button>
        ))}
      </div>
    </div>
  );
}

function UpiPaymentSection({
  info,
  qrData,
  onCopyUpi,
  t,
}: {
  readonly info: SubscriptionPaymentInfoOut | undefined;
  readonly qrData: string | null | undefined;
  readonly onCopyUpi: () => void;
  readonly t: (key: string) => string;
}) {
  if (!info?.configured) {
    return (
      <p className="rounded-lg border border-warning/20 bg-warning-bg px-3 py-2 text-center text-sm text-warning">
        {t("contactTeam")}
      </p>
    );
  }

  return (
    <div className="flex flex-col items-center gap-2">
      <p className="text-sm font-semibold">{t("scanPay")}</p>
      {qrData ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={qrData}
          alt={t("scanPay")}
          className="size-44 rounded-lg border p-1"
        />
      ) : (
        <Skeleton className="size-44 rounded-lg" />
      )}
      <button
        type="button"
        onClick={onCopyUpi}
        className="inline-flex items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 hover:bg-amber-100 transition-colors"
      >
        <span className="text-[11px] font-medium text-amber-600 shrink-0 tracking-wide">
          {t("upiIdLabel")}
        </span>
        <span className="text-sm font-normal text-gray-800">
          {info.upi_id}
        </span>
        <Copy className="size-3.5 text-amber-500 shrink-0" aria-hidden />
      </button>
    </div>
  );
}

function PaymentModal({
  plan,
  open,
  onClose,
}: {
  readonly plan: SubscriptionPlanOut;
  readonly open: boolean;
  readonly onClose: () => void;
}) {
  const t = useTranslations("plan");
  const tc = useTranslations("common");
  const api = useApi();
  const { activeHotelId } = useAuth();
  const queryClient = useQueryClient();
  const [submitted, setSubmitted] = useState(false);
  const months = monthsOf(plan);

  const info = useQuery({
    queryKey: ["sub-payment-info", activeHotelId],
    queryFn: () => api<SubscriptionPaymentInfoOut>("/api/v1/subscriptions/payment-info"),
    enabled: open && !!activeHotelId,
    staleTime: 300_000,
  });

  const qr = useQuery({
    queryKey: ["sub-payment-qr", activeHotelId, plan.id],
    queryFn: async () => {
      const token = getAccessToken();
      // ?v=timestamp + Cache-Control: no-cache ensures every open of the
      // modal fetches a fresh QR — logo or UPI changes are instant.
      const cacheBuster = Date.now();
      const resp = await fetch(
        `${API_BASE}/api/v1/subscriptions/payment-qr?plan_id=${plan.id}&v=${cacheBuster}`,
        {
          headers: {
            Authorization: `Bearer ${token ?? ""}`,
            "X-Hotel-Id": activeHotelId ?? "",
            "Cache-Control": "no-cache",
          },
          credentials: "include",
        },
      );
      if (!resp.ok) return null;
      const blob = await resp.blob();
      return URL.createObjectURL(blob);
    },
    enabled: open && !!activeHotelId && info.data?.configured === true,
    staleTime: 0,             // always re-fetch when modal opens
    refetchOnMount: "always",
  });

  // UPI transaction/reference id (Part 9, client: "store the Payment ID/
  // Transaction ID … sent to the Super Admin for verification").
  // Payment mode selected by hotel staff — drives whether to show QR or not.
  // Canonical values match the SA billing history: upi|cash|bank_transfer|card|other.
  const [payMode, setPayMode] = useState<"upi" | "cash" | "bank_transfer" | "card" | "other">("upi");
  const [txnRef, setTxnRef] = useState("");

  const submit = useMutation({
    mutationFn: () =>
      api("/api/v1/subscriptions/renewal-requests", {
        method: "POST",
        body: {
          plan_id: plan.id,
          payment_mode: payMode,
          note: txnRef.trim() ? `Txn: ${txnRef.trim()}` : undefined,
        },
      }),
    onSuccess: () => {
      setSubmitted(true);
      void queryClient.invalidateQueries({ queryKey: ["renewal-request-mine"] });
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : tc("error")),
  });

  const copyUpi = async () => {
    if (!info.data?.upi_id) return;
    try {
      await navigator.clipboard.writeText(info.data.upi_id);
      toast.success(t("copied"));
    } catch {
      toast.error(tc("error"));
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-md">
        {submitted ? (
          <div className="flex flex-col items-center gap-3 py-6 text-center">
            <CheckCircle2 className="size-12 text-success" aria-hidden />
            <h2 className="font-display text-xl">{t("verifyTitle")}</h2>
            <p className="text-sm text-muted-foreground">{t("verifyBody")}</p>
            <Button className="mt-2" onClick={onClose}>
              {tc("close")}
            </Button>
          </div>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle className="text-center font-display text-xl">
                {t("payTitle")}
              </DialogTitle>
              <p className="text-center text-xs text-muted-foreground">
                {t("paySubtitle", { name: plan.name })}
              </p>
            </DialogHeader>

            <div className="rounded-lg border bg-muted/30 p-3 text-sm">
              <div className="flex justify-between py-0.5">
                <span className="text-muted-foreground">{t("selectedPlan")}</span>
                <span className="font-medium">{plan.name}</span>
              </div>
              <div className="flex justify-between py-0.5">
                <span className="text-muted-foreground">{t("duration")}</span>
                <span className="font-medium">{t("monthsLabel", { months })}</span>
              </div>
              <div className="flex justify-between py-0.5">
                <span className="text-muted-foreground">{t("amount")}</span>
                <span className="font-medium">{fmtINR(plan.price)}</span>
              </div>
            </div>

            {/* ── Payment mode selector ──────────────────────────────── */}
            <PaymentModeSelector payMode={payMode} setPayMode={setPayMode} t={t} />

            {/* ── UPI: show QR + UPI ID ──────────────────────────────── */}
            {payMode === "upi" && (
              <UpiPaymentSection
                info={info.data}
                qrData={qr.data}
                onCopyUpi={copyUpi}
                t={t}
              />
            )}

            {/* ── Non-UPI: show transfer instructions ───────────────── */}
            {payMode !== "upi" && (
              <div className="rounded-lg border border-info/20 bg-info/5 px-4 py-3 text-sm text-foreground space-y-1">
                <p className="font-medium">{t("offlinePayNote")}</p>
                <p className="text-muted-foreground text-xs">{t("offlinePayHint")}</p>
              </div>
            )}

            <div className="flex items-center justify-between border-t pt-3 text-sm">
              <span className="font-medium">{t("totalPayable")}</span>
              <span className="text-lg font-semibold text-gold-600">
                {fmtINR(plan.price)}
              </span>
            </div>

            {/* Transaction / reference ID — helps SA verify the payment */}
            <div className="space-y-1.5">
              <Label htmlFor="pay-txn-ref">
                {payMode === "upi" ? `${t("txnRefLabel")} *` : t("refLabel")}
              </Label>
              <Input
                id="pay-txn-ref"
                value={txnRef}
                maxLength={40}
                onChange={(e) =>
                  setTxnRef(e.target.value.replace(/[^a-zA-Z0-9]/g, "").toUpperCase())
                }
                placeholder={payMode === "upi" ? t("txnRefPlaceholder") : t("refPlaceholder")}
                autoComplete="off"
              />
              <p className="text-label text-muted-foreground">
                {payMode === "upi" ? t("txnRefHint") : t("refHint")}
              </p>
            </div>
            <p className="text-center text-xs text-muted-foreground">{t("payNote")}</p>

            <DialogFooter>
              <Button variant="outline" onClick={onClose}>
                {tc("cancel")}
              </Button>
              <Button
                className="bg-navy-900 text-white hover:bg-navy-800"
                disabled={submit.isPending || (payMode === "upi" && txnRef.trim().length < 6)}
                onClick={() => submit.mutate()}
              >
                {t("completedPayment")}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function PlanContent() {
  const t = useTranslations("plan");
  const tn = useTranslations("nav");
  const tc = useTranslations("common");
  const api = useApi();
  const { activeHotelId, can } = useAuth();
  const sub = useSubscription();
  const [selected, setSelected] = useState<SubscriptionPlanOut | null>(null);

  const plans = useQuery({
    queryKey: ["plans", activeHotelId],
    queryFn: () => api<SubscriptionPlanOut[]>("/api/v1/subscriptions/plans"),
    enabled: !!activeHotelId,
  });

  const mine = useQuery({
    queryKey: ["renewal-request-mine", activeHotelId],
    queryFn: () =>
      api<RenewalRequestOut | null>("/api/v1/subscriptions/renewal-requests/mine"),
    enabled: !!activeHotelId,
  });

  const status = sub.data?.status;
  let tone: "danger" | "warning" | "success" = "success";
  if (status === "expired" || status === "suspended") {
    tone = "danger";
  } else if (status === "expiring_soon") {
    tone = "warning";
  }

  const visiblePlans = (plans.data ?? [])
    .filter((p) => p.is_active && Number.parseFloat(p.price) > 0)
    .sort((a, b) => a.duration_days - b.duration_days);

  // Savings baseline: the shortest (monthly) plan's price × months.
  const monthlyPlan = visiblePlans.find((p) => monthsOf(p) === 1);
  const monthlyPrice = monthlyPlan ? Number.parseFloat(monthlyPlan.price) : null;

  const pending = mine.data?.status === "pending";
  const canRequest = can(PERMISSIONS.hotelManageSettings);

  return (
    <>
      <PartnerHeader title={t("title")} subtitle={tn("overview")} />
      <main className="flex-1 overflow-y-auto p-4 sm:p-6">
        <div className="mx-auto max-w-6xl">
          <div className="text-center">
            <h1 className="font-display text-3xl">{t("chooseTitle")}</h1>
            <p className="mt-2 text-sm text-muted-foreground">{t("chooseSubtitle")}</p>
          </div>

          {sub.isError && (
            <p className="mx-auto mt-6 max-w-md rounded-lg border border-danger/20 bg-danger-bg px-3 py-2 text-sm text-danger">
              {tc("error")}
            </p>
          )}

          {/* Current subscription summary card */}
          {sub.data ? (
            (() => {
              const matchedPlan = visiblePlans.find((p) => p.id === sub.data?.plan_id);
              const planLabel =
                sub.data.plan_name ?? matchedPlan?.name ?? t("currentPlanFallback");
              const planPrice =
                sub.data.plan_price != null && Number(sub.data.plan_price) > 0
                  ? fmtINR(sub.data.plan_price)
                  : matchedPlan && Number(matchedPlan.price) > 0
                    ? fmtINR(matchedPlan.price)
                    : null;
              const nowLocal = new Date();
              const todayMidnight = new Date(
                nowLocal.getFullYear(),
                nowLocal.getMonth(),
                nowLocal.getDate(),
              ).getTime();
              const [ey, em, ed] = sub.data.expiry_date.split("-").map(Number);
              const expMidnight =
                ey && em && ed ? new Date(ey, em - 1, ed).getTime() : todayMidnight;
              const diffDays = Math.round((expMidnight - todayMidnight) / 86_400_000);
              const remainingText =
                diffDays > 0
                  ? t("daysRemaining", { days: diffDays })
                  : diffDays === 0
                    ? t("expiresToday")
                    : t("expiredDaysAgo", { days: Math.abs(diffDays) });

              return (
                <div className="mx-auto mt-6 max-w-2xl rounded-xl border border-navy-900/15 bg-card px-5 py-4 shadow-xs">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="space-y-1 text-left">
                      <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                        {t("currentPlan")}
                      </p>
                      <div className="flex flex-wrap items-baseline gap-2">
                        <h2 className="font-display text-xl font-semibold text-foreground">
                          {planLabel}
                        </h2>
                        {planPrice && (
                          <span className="text-sm font-semibold text-gold-600 tabular-nums">
                            ({planPrice})
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {t("startedOn", { date: fmtApiDate(sub.data.start_date) })} ·{" "}
                        {t("validUntil")} {fmtApiDate(sub.data.expiry_date)}
                      </p>
                    </div>
                    <div className="flex flex-col items-start sm:items-end gap-1.5">
                      <StatusBadge tone={tone}>{formatStatus(status)}</StatusBadge>
                      <span
                        className={cn(
                          "text-xs font-semibold tabular-nums",
                          diffDays < 0
                            ? "text-danger"
                            : diffDays <= 7
                              ? "text-warning"
                              : "text-success",
                        )}
                      >
                        {remainingText}
                      </span>
                    </div>
                  </div>
                </div>
              );
            })()
          ) : (
            !sub.isLoading &&
            !sub.isError && (
              <div className="mx-auto mt-6 max-w-2xl rounded-xl border bg-card px-5 py-4 text-center">
                <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  {t("currentPlan")}
                </p>
                <p className="mt-1 font-display text-lg font-semibold text-foreground">
                  {t("noPlanAssigned")}
                </p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {t("noPlanAssignedHint")}
                </p>
              </div>
            )
          )}

          {pending && (
            <div className="mx-auto mt-4 flex max-w-2xl items-center gap-2 rounded-lg border border-warning/20 bg-warning-bg px-4 py-3 text-sm text-warning">
              <Hourglass className="size-4 shrink-0" aria-hidden />
              {t("pendingBanner")}
            </div>
          )}

          {plans.isLoading && (
            <div className="mt-8 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
              {Array.from({ length: 4 }).map((_, i) => (
                <Skeleton key={i} className="h-96 rounded-lg" />
              ))}
            </div>
          )}

          {plans.isError && (
            <p className="mt-8 rounded-lg border border-danger/20 bg-danger-bg px-3 py-2 text-sm text-danger">
              {tc("error")}
            </p>
          )}

          {plans.data && visiblePlans.length === 0 && (
            <p className="mt-8 py-6 text-center text-sm text-muted-foreground">
              {t("noPlans")}
            </p>
          )}

          {/* grid-cols-3 ensures up to 3 plans sit centred; xl:grid-cols-3
              avoids the 4-column layout that left-aligned 3 cards (empty 4th slot). */}
          <div className="mt-8 grid items-stretch gap-4 sm:grid-cols-2 xl:grid-cols-3 xl:max-w-5xl xl:mx-auto">
            {visiblePlans.map((plan, index) => {
              const best = index === visiblePlans.length - 1 && visiblePlans.length > 1;
              const isCurrent = sub.data?.plan_id === plan.id;
              const months = monthsOf(plan);
              const durationLabel =
                months === 1
                  ? t("perMonth")
                  : months >= 12
                    ? t("perYear")
                    : t("perMonths", { months });
              const savings =
                monthlyPrice !== null && months > 1
                  ? Math.round(monthlyPrice * months - Number.parseFloat(plan.price))
                  : 0;
              // Super Admin-managed feature list (plan.description, one per
              // line) wins; the i18n defaults remain as fallback so old plans
              // without content still render (client: plans fully customizable
              // from the admin, reflected here).
              const adminFeatures = (plan.description ?? "")
                .split("\n")
                .map((line) => line.trim())
                .filter(Boolean);
              const features =
                adminFeatures.length > 0
                  ? adminFeatures
                  : (t.raw(`features.${featureTier(months)}`) as string[]);
              return (
                <div
                  key={plan.id}
                  className={cn(
                    "relative flex flex-col rounded-lg border bg-card p-6",
                    best && "border-gold-500 shadow-md",
                    isCurrent && "border-navy-900 ring-1 ring-navy-900/15 shadow-sm",
                  )}
                >
                  {isCurrent && (
                    <span className="absolute -top-3 left-4 inline-flex items-center gap-1 rounded-full bg-navy-900 px-2.5 py-0.5 text-micro font-bold uppercase text-white">
                      {t("activePlanBadge")}
                    </span>
                  )}
                  {best && (
                    <span className="absolute -top-3 right-4 inline-flex items-center gap-1 rounded-full bg-gold-500 px-2.5 py-0.5 text-micro font-bold uppercase text-navy-900">
                      <Crown className="size-3" aria-hidden />
                      {t("bestValue")}
                    </span>
                  )}
                  <h2 className="font-display text-xl">{plan.name}</h2>
                  <div className="mt-2">
                    {/* MRP strikethrough + discounted price + Save % badge */}
                    {plan.mrp_price && Number(plan.mrp_price) > Number(plan.price) ? (
                      <>
                        <div className="flex items-center gap-2">
                          <span className="text-sm text-muted-foreground line-through">
                            {fmtINR(plan.mrp_price)}
                          </span>
                          <span className="rounded-full bg-success-bg px-2 py-0.5 text-label font-bold text-success">
                            Save {Math.round((Number(plan.mrp_price) - Number(plan.price)) / Number(plan.mrp_price) * 100)}%
                          </span>
                        </div>
                        <p>
                          <span className="text-3xl font-semibold text-gold-600">
                            {fmtINR(plan.price)}
                          </span>
                          <span className="text-sm text-muted-foreground"> {durationLabel}</span>
                        </p>
                      </>
                    ) : (
                      <p>
                        <span className="text-3xl font-semibold text-gold-600">
                          {fmtINR(plan.price)}
                        </span>
                        <span className="text-sm text-muted-foreground"> {durationLabel}</span>
                      </p>
                    )}
                  </div>
                  <p
                    className={cn(
                      "mt-2 min-h-6 text-sm",
                      best ? "font-medium text-gold-600" : "text-muted-foreground",
                    )}
                  >
                    {months === 1
                      ? t("monthlyTagline")
                      : savings > 0
                        ? t("saveLine", { amount: fmtINR(savings) })
                        : ""}
                  </p>
                  <hr className="my-4" />
                  <ul className="flex-1 space-y-2 text-sm">
                    {features.map((feature, fi) => (
                      <li key={fi} className="flex items-start gap-2">
                        <BadgeCheck
                          className="mt-0.5 size-4 shrink-0 text-gold-600"
                          aria-hidden
                        />
                        {/* parseBold converts *text* / **text** → <strong>.
                            Bold comes ONLY from explicit markers, never from
                            line position — the old fi===0 hardcoded bold has
                            been removed (client 21/09/2026). */}
                        <span>{parseBold(feature)}</span>
                      </li>
                    ))}
                  </ul>
                  {canRequest && (
                    /* 42px + proper styling (client 15/09: "Button: 42px and
                       need styling for button") */
                    <Button
                      className={cn(
                        "mt-6 h-[42px] w-full font-semibold",
                        best
                          ? "bg-gold-500 text-navy-900 hover:bg-gold-400"
                          : "border-gold-500 text-gold-700 hover:bg-gold-50",
                      )}
                      variant={best ? "default" : "outline"}
                      disabled={pending}
                      onClick={() => setSelected(plan)}
                    >
                      {isCurrent
                        ? t("renewCurrentPlan")
                        : months === 1
                          ? t("getStarted")
                          : t("chooseMonths", { months })}
                    </Button>
                  )}
                </div>
              );
            })}
          </div>

          <p className="mt-6 text-center text-xs text-muted-foreground">{t("renewHint")}</p>
        </div>
      </main>
      {selected && (
        <PaymentModal plan={selected} open onClose={() => setSelected(null)} />
      )}
    </>
  );
}

export default function PlanPage() {
  return (
    <RequirePermission permission={PERMISSIONS.hotelView}>
      <PlanContent />
    </RequirePermission>
  );
}
