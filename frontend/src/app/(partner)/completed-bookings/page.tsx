"use client";

import { Suspense, useEffect, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { PartnerHeader } from "@/components/layout/partner-header";
import { fmtApiDate, fmtINR } from "@/lib/formatting";
import { API_BASE, ApiError } from "@/lib/api/client";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DataTable } from "@/components/ui/data-table";
import { DEFAULT_PAGE_SIZE, PaginationFooter } from "@/components/ui/pagination-footer";
import { FilterBar } from "@/components/ui/filter-bar";
import { SegmentedChips } from "@/components/ui/segmented-chips";
import {
  TableCell,
  TableRow,
} from "@/components/ui/table";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  BookingStatusBadge,
  PaymentStatusBadge,
} from "@/components/stay/booking-badges";
import { useApi } from "@/lib/api/use-api";
import { invalidateMoney, invalidateRoomState } from "@/lib/query-invalidation";
import { useAuth } from "@/lib/auth/auth-context";
import { getAccessToken } from "@/lib/auth/session";
import { ChevronDown, ChevronUp, Download, Eye, RotateCcw } from "lucide-react";
import type { ListOut } from "@/types/hotel";
import { GUEST_TYPES, type BookingGuestDocOut, type BookingGuestOut, type BookingOut, type ForeignGuestIn } from "@/types/stay";
import type { ChargeOut, PaymentOut } from "@/types/money";
import { GuestIdNumberDisplay } from "@/components/checkin/reveal-id-button";
import { RequirePermission } from "@/components/auth/require-permission";
import { PERMISSIONS } from "@/lib/permissions";
import { formatStatus } from "@/lib/format-status";
import { formatPaymentMethod } from "@/lib/format-payment-method";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { useRouter, useSearchParams } from "next/navigation";

type CompletedStatus = "checked_out" | "cancelled" | "no_show";
type QuickRange = "all" | "today" | "last5" | "month" | "year";

const PAGE_SIZE = DEFAULT_PAGE_SIZE;

/** `DD/MM/YYYY` plus `, HH:MM` when a time is present (no dangling comma). */
function fmtApiDateTime(date: string, time?: string | null): string {
  return time ? `${fmtApiDate(date)}, ${time}` : fmtApiDate(date);
}

/** Format a Date as local YYYY-MM-DD (avoids UTC off-by-one). */
function toLocalIso(d: Date): string {
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

/** Compute from/to dates for a quick-filter chip. */
function rangeFor(range: QuickRange): { from: string; to: string } {
  const now = new Date();
  const today = toLocalIso(now);
  switch (range) {
    case "today":
      return { from: today, to: today };
    case "last5": {
      const d = new Date(now);
      d.setDate(d.getDate() - 4);
      return { from: toLocalIso(d), to: today };
    }
    case "month":
      return { from: toLocalIso(new Date(now.getFullYear(), now.getMonth(), 1)), to: today };
    case "year":
      return { from: toLocalIso(new Date(now.getFullYear(), 0, 1)), to: today };
    default:
      return { from: "", to: "" };
  }
}

/** "aadhaar" / "Aadhar Card" → readable label. */
function humanizeIdProof(value: string): string {
  return value
    .replace(/_/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * ID document thumbnail. The file endpoint requires Authorization + X-Hotel-Id
 * headers, so a plain <img src> cannot be used — fetch as a blob and render an
 * object URL (same pattern as the check-in page), revoking it on unmount.
 */
function DocThumbnail({ guestId, doc }: { guestId: string; doc: BookingGuestDocOut }) {
  const t = useTranslations("bookings");
  const { activeHotelId } = useAuth();
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  // Clean up blob URL when it is replaced or the component unmounts.
  useEffect(() => {
    return () => { if (url) URL.revokeObjectURL(url); };
  }, [url]);

  useEffect(() => {
    if (url) return;
    let cancelled = false;
    const token = getAccessToken();
    const headers: Record<string, string> = {};
    if (token) headers["Authorization"] = `Bearer ${token}`;
    if (activeHotelId) headers["X-Hotel-Id"] = activeHotelId;
    fetch(`${API_BASE}/api/v1/guests/${guestId}/documents/${doc.id}/file`, {
      headers,
      credentials: "include",
    })
      .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(String(r.status)))))
      .then((blob) => { if (!cancelled) setUrl(URL.createObjectURL(blob)); })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [guestId, doc.id, activeHotelId]);

  const sideLabel =
    doc.side === "front"
      ? t("docFront")
      : doc.side === "back"
        ? t("docBack")
        : doc.side === "selfie"
          ? t("docSelfie")
          : t("docOther");

  return (
    <div className="flex w-24 flex-col items-center gap-1">
      {failed ? (
        <div className="flex h-24 w-24 items-center justify-center rounded-md border bg-muted p-1 text-center text-xs text-muted-foreground">
          {t("docLoadFailed")}
        </div>
      ) : url ? (
        <button
          type="button"
          title={t("openFullImage")}
          onClick={() => window.open(url, "_blank")}
          className="overflow-hidden rounded-md border transition-opacity hover:opacity-80"
        >
          {/* eslint-disable-next-line @next/next/no-img-element -- blob object URL, next/image not applicable */}
          <img src={url} alt={sideLabel} className="h-24 w-24 object-cover" />
        </button>
      ) : (
        <Skeleton className="h-24 w-24 rounded-md" />
      )}
      <span className="text-xs text-muted-foreground">{sideLabel}</span>
    </div>
  );
}

/** One registered guest inside the detail drawer. */
function GuestCard({
  guest,
  foreignGuest = null,
}: {
  guest: BookingGuestOut;
  foreignGuest?: (ForeignGuestIn & { guest_id: string }) | null;
}) {
  const t = useTranslations("bookings");
  const tck = useTranslations("checkin");
  const [showFormC, setShowFormC] = useState(false);
  return (
    <div className="rounded-lg border p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{guest.full_name}</span>
        {guest.is_primary && (
          <span className="rounded-full bg-gold-500 px-2 py-0.5 text-xs font-medium text-navy-900">
            {t("primaryBadge")}
          </span>
        )}
        {foreignGuest && (
          <span className="rounded-full bg-info-bg px-2 py-0.5 text-xs font-medium text-info">
            {t("foreignGuestBadge")}
          </span>
        )}
        {/* Full contact number when the API provides it, masked otherwise. */}
        <span className="text-sm text-muted-foreground">
          {guest.phone ?? guest.phone_masked}
        </span>
      </div>
      <dl className="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1 text-sm">
        <div>
          <dt className="text-xs text-muted-foreground">{t("registrationNumber")}</dt>
          <dd>{guest.registration_number}</dd>
        </div>
        {guest.address && (
          <div className="sm:col-span-2">
            <dt className="text-xs text-muted-foreground">{t("addressLabel")}</dt>
            <dd>
              {guest.address}
              {(guest.city || guest.state) && (
                <span className="text-muted-foreground">
                  {", "}
                  {[guest.city, guest.state, guest.country].filter(Boolean).join(", ")}
                </span>
              )}
            </dd>
          </div>
        )}
        {guest.id_proof_type && (
          <div>
            <dt className="text-xs text-muted-foreground">{t("idProofType")}</dt>
            <dd>{humanizeIdProof(guest.id_proof_type)}</dd>
          </div>
        )}
        <div className="sm:col-span-2">
          <dt className="text-xs text-muted-foreground">{tck("idNumberShort")}</dt>
          <dd className="mt-0.5">
            <GuestIdNumberDisplay
              guestId={guest.guest_id}
              idLast4={guest.id_last4}
              idProofType={guest.id_proof_type}
            />
          </dd>
        </div>
        {guest.purpose_of_visit && (
          <div>
            <dt className="text-xs text-muted-foreground">{t("purposeOfVisit")}</dt>
            <dd>{guest.purpose_of_visit}</dd>
          </div>
        )}
        {guest.company_name && (
          <div>
            <dt className="text-xs text-muted-foreground">{t("companyName")}</dt>
            <dd>{guest.company_name}</dd>
          </div>
        )}
      </dl>
      <div className="mt-3">
        <p className="mb-1.5 text-xs font-medium text-muted-foreground">{t("documentsLabel")}</p>
        {guest.documents.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("noDocuments")}</p>
        ) : (
          <div className="flex flex-wrap gap-3">
            {guest.documents.map((doc) => (
              <DocThumbnail key={doc.id} guestId={guest.guest_id} doc={doc} />
            ))}
          </div>
        )}
      </div>
      {/* Form C (foreign national) toggle */}
      {foreignGuest && (
        <div className="mt-3 border-t pt-2">
          <button
            type="button"
            onClick={() => setShowFormC(!showFormC)}
            className="flex w-full items-center justify-between text-xs font-semibold uppercase tracking-wide text-info hover:text-info"
          >
            {t("formCDetails")}
            {showFormC ? <ChevronUp className="size-4" /> : <ChevronDown className="size-4" />}
          </button>
          {showFormC && (
            <dl className="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-2 text-xs bg-slate-50 p-2.5 rounded-md border border-slate-200">
              {foreignGuest.passport_number && (
                <div><dt className="text-muted-foreground">{tck("passportNumber")}</dt><dd className="font-medium">{foreignGuest.passport_number}</dd></div>
              )}
              {foreignGuest.passport_place_of_issue && (
                <div><dt className="text-muted-foreground">{tck("placeOfIssue")}</dt><dd className="font-medium">{foreignGuest.passport_place_of_issue}</dd></div>
              )}
              {foreignGuest.passport_expiry && (
                <div><dt className="text-muted-foreground">{tck("passportExpiry")}</dt><dd className="font-medium">{foreignGuest.passport_expiry}</dd></div>
              )}
              {foreignGuest.visa_number && (
                <div><dt className="text-muted-foreground">{tck("visaNumber")}</dt><dd className="font-medium">{foreignGuest.visa_number}</dd></div>
              )}
              {foreignGuest.visa_type && (
                <div><dt className="text-muted-foreground">{tck("visaType")}</dt><dd className="font-medium">{foreignGuest.visa_type}</dd></div>
              )}
              {foreignGuest.visa_place_of_issue && (
                <div><dt className="text-muted-foreground">{tck("visaPlaceOfIssue")}</dt><dd className="font-medium">{foreignGuest.visa_place_of_issue}</dd></div>
              )}
              {foreignGuest.visa_expiry && (
                <div><dt className="text-muted-foreground">{tck("visaExpiry")}</dt><dd className="font-medium">{foreignGuest.visa_expiry}</dd></div>
              )}
              {foreignGuest.nationality && (
                <div><dt className="text-muted-foreground">{tck("nationality")}</dt><dd className="font-medium">{foreignGuest.nationality}</dd></div>
              )}
              {foreignGuest.place_of_birth && (
                <div><dt className="text-muted-foreground">{tck("placeOfBirth")}</dt><dd className="font-medium">{foreignGuest.place_of_birth}</dd></div>
              )}
              {foreignGuest.country_of_birth && (
                <div><dt className="text-muted-foreground">{tck("countryOfBirth")}</dt><dd className="font-medium">{foreignGuest.country_of_birth}</dd></div>
              )}
              {foreignGuest.arrived_in_india_on && (
                <div><dt className="text-muted-foreground">{tck("arrivedInIndiaOn")}</dt><dd className="font-medium">{foreignGuest.arrived_in_india_on}</dd></div>
              )}
              {foreignGuest.arrival_place && (
                <div><dt className="text-muted-foreground">{tck("arrivalPlace")}</dt><dd className="font-medium">{foreignGuest.arrival_place}</dd></div>
              )}
              {foreignGuest.coming_from_city && (
                <div><dt className="text-muted-foreground">{tck("comingFromCity")}</dt><dd className="font-medium">{foreignGuest.coming_from_city}</dd></div>
              )}
              {foreignGuest.coming_from_country && (
                <div><dt className="text-muted-foreground">{tck("comingFromCountry")}</dt><dd className="font-medium">{foreignGuest.coming_from_country}</dd></div>
              )}
              {foreignGuest.next_destination && (
                <div><dt className="text-muted-foreground">{tck("nextDestination")}</dt><dd className="font-medium">{foreignGuest.next_destination}</dd></div>
              )}
              {foreignGuest.next_destination_country && (
                <div><dt className="text-muted-foreground">{tck("nextDestinationCountry")}</dt><dd className="font-medium">{foreignGuest.next_destination_country}</dd></div>
              )}
              {foreignGuest.purpose_of_visit && (
                <div className="sm:col-span-2"><dt className="text-muted-foreground">{t("purposeOfVisit")}</dt><dd className="font-medium">{foreignGuest.purpose_of_visit}</dd></div>
              )}
            </dl>
          )}
        </div>
      )}
    </div>
  );
}

/** Label/value row used in the booking summary section. */
function SummaryRow({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 py-1">
      <span className="shrink-0 text-muted-foreground">{label}</span>
      <span className="text-right">{value}</span>
    </div>
  );
}

/** Right-side drawer with the full booking + registered guests + ID documents. */
function BookingDetailSheet({
  bookingId,
  onClose,
}: {
  bookingId: string | null;
  onClose: () => void;
}) {
  const t = useTranslations("bookings");
  const tc = useTranslations("common");
  const tm = useTranslations("money");
  const tck = useTranslations("checkin");
  const api = useApi();
  const { activeHotelId } = useAuth();

  const booking = useQuery({
    queryKey: ["booking-detail", activeHotelId, bookingId],
    queryFn: () => api<BookingOut>(`/api/v1/bookings/${bookingId}`),
    enabled: !!activeHotelId && !!bookingId,
  });

  const guests = useQuery({
    queryKey: ["booking-guests", activeHotelId, bookingId],
    queryFn: () => api<BookingGuestOut[]>(`/api/v1/bookings/${bookingId}/guests`),
    enabled: !!activeHotelId && !!bookingId,
  });

  // Foreign guest (Form C) records for this booking — needed to show the
  // passport/visa details of any foreign national on the booking.
  const foreignGuests = useQuery({
    queryKey: ["booking-foreign-guests", activeHotelId, bookingId],
    queryFn: () => {
      type FGOut = ForeignGuestIn & { guest_id: string };
      return api<FGOut[]>(`/api/v1/bookings/${bookingId}/foreign-guests`);
    },
    enabled: !!activeHotelId && !!bookingId,
  });

  // Payments on this booking → "Payments" list + payment-mode summary line
  // (same pattern as the current-guests StayDetailDialog).
  const payments = useQuery({
    queryKey: ["payments", activeHotelId, bookingId, "booking-drawer"],
    queryFn: () =>
      api<{ items: PaymentOut[]; total: number }>(
        `/api/v1/payments?booking_id=${bookingId}&limit=20`,
      ),
    enabled: !!activeHotelId && !!bookingId,
  });

  // Extra charges (non-voided) added during the stay.
  const charges = useQuery({
    queryKey: ["charges", activeHotelId, bookingId, "booking-drawer"],
    queryFn: () =>
      api<{ items: ChargeOut[]; total: number }>(`/api/v1/charges?booking_id=${bookingId}`),
    enabled: !!activeHotelId && !!bookingId,
  });

  const latestMethod =
    payments.data?.items?.find((p) => p.status === "completed")?.method ??
    payments.data?.items?.[0]?.method;
  const methodLabel = (m: string): string => formatPaymentMethod(m, tm);

  const advancePayments = (payments.data?.items ?? []).filter(
    (p) => p.purpose === "advance" && p.status === "completed",
  );
  const actualAdvance = advancePayments.reduce(
    (sum, p) => sum + Number(p.amount),
    0,
  );

  const completedMethods = Array.from(
    new Set(
      (payments.data?.items ?? [])
        .filter((p) => p.status === "completed")
        .map((p) => methodLabel(p.method)),
    ),
  );
  const paymentModeDisplay =
    completedMethods.length > 0
      ? completedMethods.join(", ")
      : latestMethod
        ? methodLabel(latestMethod)
        : null;

  const activeCharges = (charges.data?.items ?? []).filter((c) => !c.voided_at);
  const b = booking.data;

  return (
    <Sheet open={!!bookingId} onOpenChange={(open) => { if (!open) onClose(); }}>
      <SheetContent side="right" className="overflow-y-auto data-[side=right]:sm:max-w-lg">
        <SheetHeader>
          <SheetTitle>{b ? b.booking_number : t("viewDetails")}</SheetTitle>
          <SheetDescription>{t("bookingSummary")}</SheetDescription>
        </SheetHeader>

        <div className="space-y-6 px-4 pb-6">
          {/* ── Booking summary ── */}
          {booking.isLoading && (
            <div className="space-y-2">
              {Array.from({ length: 6 }).map((_, i) => (
                <Skeleton key={i} className="h-6 w-full" />
              ))}
            </div>
          )}
          {booking.isError && (
            <div className="text-sm text-danger">
              {tc("error")}{" "}
              <button type="button" className="underline" onClick={() => booking.refetch()}>
                {tc("retry")}
              </button>
            </div>
          )}
          {b && (
            <div className="text-sm">
              <div className="mb-2 flex flex-wrap items-center gap-2">
                <BookingStatusBadge status={b.status} />
                <PaymentStatusBadge status={b.payment_status} />
              </div>
              <SummaryRow
                label={t("dates")}
                value={
                  <>
                    {fmtApiDateTime(b.check_in_date, b.check_in_time)} →{" "}
                    {fmtApiDateTime(b.check_out_date, b.check_out_time)}
                  </>
                }
              />
              <SummaryRow
                label={t("roomsCol")}
                value={b.rooms
                  .map((r) => `${r.room_number} · ${r.room_type_name}`)
                  .join(", ")}
              />
              <SummaryRow
                label={`${t("adults")} / ${t("children")}`}
                value={`${b.adults} / ${b.children}`}
              />
              <SummaryRow
                label={tck("guestTypeLabel")}
                value={
                  b.guest_type
                    ? (GUEST_TYPES as readonly string[]).includes(b.guest_type)
                      ? tck(`guestType_${b.guest_type}`)
                      : b.guest_type
                    : "—"
                }
              />
              <SummaryRow
                label={t("total")}
                value={<span className="font-semibold text-foreground tabular-nums">{fmtINR(b.total_amount)}</span>}
              />
              <SummaryRow
                label={t("tax")}
                value={<span className="text-muted-foreground tabular-nums">{fmtINR(b.tax_amount)}</span>}
              />
              <SummaryRow
                label={t("discount")}
                value={
                  Number(b.discount_amount) > 0 ? (
                    <div className="flex flex-col items-end text-right">
                      <span className="font-medium text-emerald-600 tabular-nums">
                        −{fmtINR(b.discount_amount)}
                      </span>
                      {b.discount_reason && (
                        <span
                          className="mt-0.5 text-xs text-muted-foreground font-normal max-w-[240px] break-words"
                          title={b.discount_reason}
                        >
                          {b.discount_reason}
                        </span>
                      )}
                    </div>
                  ) : (
                    <span className="text-muted-foreground tabular-nums">{fmtINR(b.discount_amount)}</span>
                  )
                }
              />
              <SummaryRow
                label={t("advance")}
                value={
                  actualAdvance > 0 ? (
                    <span className="font-medium text-emerald-600 tabular-nums">{fmtINR(actualAdvance)}</span>
                  ) : (
                    <span className="text-muted-foreground tabular-nums">{fmtINR(0)}</span>
                  )
                }
              />
              <SummaryRow
                label={t("securityDeposit")}
                value={
                  Number(b.security_deposit) > 0 ? (
                    <span className="font-medium text-amber-700 dark:text-amber-500 tabular-nums">
                      {fmtINR(b.security_deposit)}
                    </span>
                  ) : (
                    <span className="text-muted-foreground tabular-nums">{fmtINR(b.security_deposit)}</span>
                  )
                }
              />
              <SummaryRow
                label={t("due")}
                value={
                  Number(b.due_amount) > 0 ? (
                    <span className="font-semibold text-danger tabular-nums">{fmtINR(b.due_amount)}</span>
                  ) : (
                    <span className="text-muted-foreground tabular-nums">{fmtINR(b.due_amount)}</span>
                  )
                }
              />
              {paymentModeDisplay && (
                <SummaryRow
                  label={t("paymentMode")}
                  value={paymentModeDisplay}
                />
              )}
              {b.special_requests && (
                <SummaryRow label={t("specialRequests")} value={b.special_requests} />
              )}
              {(b.emergency_contact_name || b.emergency_contact_phone) && (
                <SummaryRow
                  label={t("emergencyContact")}
                  value={[
                    b.emergency_contact_name,
                    b.emergency_contact_relation ? `(${b.emergency_contact_relation})` : null,
                    b.emergency_contact_phone,
                  ]
                    .filter(Boolean)
                    .join(" ")}
                />
              )}
              {(b.vehicle_number || b.vehicle_type) && (
                <SummaryRow
                  label={t("vehicle")}
                  value={[b.vehicle_number, b.vehicle_type, b.parking_slot]
                    .filter(Boolean)
                    .join(" · ")}
                />
              )}
            </div>
          )}

          {/* ── Payments ── */}
          <div>
            <h3 className="mb-2 text-sm font-semibold">{t("paymentsSection")}</h3>
            {payments.isLoading && <Skeleton className="h-16 w-full" />}
            {payments.data && payments.data.items.length === 0 && (
              <p className="text-sm text-muted-foreground">{tm("noPayments")}</p>
            )}
            {payments.data && payments.data.items.length > 0 && (
              <ul className="divide-y rounded-lg border text-sm">
                {payments.data.items.map((p) => (
                  <li key={p.id} className="flex items-center justify-between gap-3 px-3 py-1.5">
                    <span>{methodLabel(p.method)}</span>
                    <span className="text-xs text-muted-foreground">{formatStatus(p.status)}</span>
                    <span className="tabular-nums">{fmtINR(p.amount)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* ── Extra charges (non-voided) ── */}
          <div>
            <h3 className="mb-2 text-sm font-semibold">{t("extraCharges")}</h3>
            {charges.isLoading && <Skeleton className="h-16 w-full" />}
            {charges.data && activeCharges.length === 0 && (
              <p className="text-sm text-muted-foreground">{t("noExtraCharges")}</p>
            )}
            {activeCharges.length > 0 && (
              <ul className="divide-y rounded-lg border text-sm">
                {activeCharges.map((c) => (
                  <li key={c.id} className="flex items-center justify-between gap-3 px-3 py-1.5">
                    <span className="min-w-0 truncate">
                      {c.description.replace(/charges at checkout/gi, "Charges at Checkout")}
                    </span>
                    <span className="tabular-nums">{fmtINR(c.total_amount)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* ── Registered guests + ID documents ── */}
          <div>
            <h3 className="mb-2 text-sm font-semibold">{t("registeredGuests")}</h3>
            {guests.isLoading && (
              <div className="space-y-2">
                {Array.from({ length: 2 }).map((_, i) => (
                  <Skeleton key={i} className="h-24 w-full" />
                ))}
              </div>
            )}
            {guests.isError && (
              <div className="text-sm text-danger">
                {tc("error")}{" "}
                <button type="button" className="underline" onClick={() => guests.refetch()}>
                  {tc("retry")}
                </button>
              </div>
            )}
            {guests.data && guests.data.length === 0 && (
              <p className="text-sm text-muted-foreground">{t("noGuests")}</p>
            )}
            {guests.data && guests.data.length > 0 && (
              <div className="space-y-3">
                {guests.data.map((guest) => {
                  const fgData = foreignGuests.data?.find(
                    (fg) => fg.guest_id === guest.guest_id,
                  );
                  return (
                    <GuestCard
                      key={guest.guest_id}
                      guest={guest}
                      foreignGuest={fgData ?? null}
                    />
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}

/** Checkout reversal dialog — requires CHECKOUT + PAYMENTS_CORRECT (owner/manager). */
function CheckoutReversalDialog({
  booking,
  onClose,
  onDone,
}: {
  readonly booking: BookingOut | null;
  readonly onClose: () => void;
  readonly onDone: () => void;
}) {
  const t = useTranslations("bookings");
  const tc = useTranslations("common");
  const api = useApi();
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);

  const mutation = useMutation({
    mutationFn: () =>
      api(`/api/v1/checkouts/${booking!.id}/reverse`, {
        method: "POST",
        body: { reason: reason.trim() },
      }),
    onSuccess: () => {
      toast.success(t("checkoutReversed"));
      setReason("");
      setError(null);
      onClose();
      onDone();
    },
    onError: (e) => setError(e instanceof ApiError ? e.message : tc("error")),
  });

  return (
    <Dialog open={booking !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <RotateCcw className="size-4 text-warning" aria-hidden />
            {t("reverseCheckout")} — {booking?.booking_number}
          </DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">{t("reverseCheckoutHint")}</p>
        <div className="space-y-1.5">
          <Label htmlFor="rev-reason">{t("reverseReason")}</Label>
          <Input
            id="rev-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder={t("reverseReasonPlaceholder")}
            minLength={3}
          />
        </div>
        {error && (
          <p className="text-sm text-danger" role="alert">{error}</p>
        )}
        <DialogFooter>
          <DialogClose className="inline-flex h-[42px] items-center rounded-lg bg-[#d1d1d1] px-5 text-sm font-medium text-foreground hover:bg-[#bebebe] transition-colors">
            {tc("cancel")}
          </DialogClose>
          <Button
            variant="outline"
            className="border-warning/20 text-warning hover:bg-warning-bg"
            disabled={reason.trim().length < 3 || mutation.isPending}
            onClick={() => mutation.mutate()}
          >
            {mutation.isPending ? tc("saving") : t("confirmReversal")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function CompletedBookingsContent() {
  const t = useTranslations("bookings");
  const tn = useTranslations("nav");
  const tc = useTranslations("common");
  const api = useApi();
  const queryClient = useQueryClient();
  const { activeHotelId, can } = useAuth();
  const searchParams = useSearchParams();
  const router = useRouter();
  // Persist filters in URL search params so refresh/back restores the view.
  const [search, setSearch] = useState(() => searchParams.get("q") ?? "");
  const [fromDate, setFromDate] = useState(() => searchParams.get("from") ?? "");
  const [toDate, setToDate] = useState(() => searchParams.get("to") ?? "");
  const [status, setStatus] = useState<CompletedStatus>(() => {
    const raw = searchParams.get("status");
    if (raw === "cancelled" || raw === "no_show") return "cancelled";
    return "checked_out";
  });
  const [quickRange, setQuickRange] = useState<QuickRange>("all");
  const [page, setPage] = useState(0);
  // Booking id whose detail drawer is open (null = closed).
  const [viewBookingId, setViewBookingId] = useState<string | null>(null);
  const [reversalTarget, setReversalTarget] = useState<BookingOut | null>(null);
  const [isExporting, setIsExporting] = useState(false);
  const canReverse = can(PERMISSIONS.checkout) && can(PERMISSIONS.paymentsCorrect);

  const filterQs =
    (search ? `&q=${encodeURIComponent(search)}` : "") +
    (fromDate ? `&from_date=${fromDate}` : "") +
    (toDate ? `&to_date=${toDate}` : "");

  const exportCsv = async () => {
    try {
      setIsExporting(true);
      const token = getAccessToken();
      const res = await fetch(
        `${API_BASE}/api/v1/bookings/export.csv?status=${statusParam}${filterQs}`,
        {
          headers: {
            Authorization: token ? `Bearer ${token}` : "",
            "X-Hotel-Id": activeHotelId ?? "",
          },
          credentials: "include",
        },
      );
      if (!res.ok) {
        toast.error(tc("error"));
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `completed-bookings-${status}-${toLocalIso(new Date())}.csv`;
      a.click();
      URL.revokeObjectURL(url);
      toast.success(tc("exportSuccess"));
    } catch {
      toast.error(tc("error"));
    } finally {
      setIsExporting(false);
    }
  };

  // Keep URL in sync with filters so refresh/share preserves state.
  useEffect(() => {
    const params = new URLSearchParams();
    if (search) params.set("q", search);
    if (fromDate) params.set("from", fromDate);
    if (toDate) params.set("to", toDate);
    if (status === "cancelled") params.set("status", "cancelled");
    const qs = params.toString();
    const url = qs ? `/completed-bookings?${qs}` : "/completed-bookings";
    router.replace(url, { scroll: false });
  // eslint-disable-next-line react-hooks/exhaustive-deps -- router identity is stable
  }, [search, fromDate, toDate, status]);

  // Sync if searchParams changes from outside (e.g. global search navigation)
  useEffect(() => {
    const q = searchParams.get("q") ?? "";
    const rawStatus = searchParams.get("status");
    const nextStatus: CompletedStatus =
      rawStatus === "cancelled" || rawStatus === "no_show" ? "cancelled" : "checked_out";

    let changed = false;
    if (q !== search) {
      setSearch(q);
      changed = true;
    }
    if (nextStatus !== status) {
      setStatus(nextStatus);
      changed = true;
    }
    if (changed) {
      setPage(0);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);

  // Reset pagination whenever filters change.
  useEffect(() => {
    setPage(0);
  }, [search, fromDate, toDate, status]);

  // Client (9-06): no dedicated No-show tab. No-shows share the Cancelled
  // chip so marked-no-show bookings remain findable (and search deep-links
  // land here via ?status=cancelled).
  const statusParam =
    status === "cancelled" ? "cancelled,no_show" : status;

  const bookings = useQuery({
    queryKey: ["bookings", activeHotelId, statusParam, filterQs, page],
    queryFn: () =>
      api<ListOut<BookingOut>>(
        `/api/v1/bookings?status=${statusParam}&limit=${PAGE_SIZE}&offset=${page * PAGE_SIZE}${filterQs}`,
      ),
    enabled: !!activeHotelId,
    staleTime: 30_000,
    placeholderData: keepPreviousData,
  });

  // When the active tab has 0 matching rows, check the sibling tab
  // (Cancelled / No-show ↔ Checked Out) so staff are guided to matches
  // instead of seeing a dead-end empty screen.
  const otherStatusParam =
    status === "checked_out" ? "cancelled,no_show" : "checked_out";
  const otherTabBookings = useQuery({
    queryKey: ["bookings", activeHotelId, "other-tab-check", otherStatusParam, filterQs],
    queryFn: () =>
      api<ListOut<BookingOut>>(
        `/api/v1/bookings?status=${otherStatusParam}&limit=1${filterQs}`,
      ),
    enabled:
      !!activeHotelId &&
      !bookings.isLoading &&
      !bookings.isError &&
      (bookings.data?.items.length ?? 0) === 0,
    staleTime: 30_000,
  });
  const otherTabTotal = otherTabBookings.data?.total ?? 0;

  const statusChips: { value: CompletedStatus; label: string }[] = [
    { value: "checked_out", label: t("status_checked_out") },
    { value: "cancelled", label: t("status_cancelled_noshow") },
  ];

  const quickChips: { value: QuickRange; label: string }[] = [
    { value: "all", label: t("allTime") },
    { value: "today", label: t("today") },
    { value: "last5", label: t("last5Days") },
    { value: "month", label: t("thisMonth") },
    { value: "year", label: t("thisYear") },
  ];

  return (
    <>
      <PartnerHeader title={t("completedBookingsTitle")} subtitle={tn("frontDesk")} />
      <main className="flex-1 overflow-y-auto p-4 sm:p-6">
        <FilterBar
          className="mb-4"
          searchValue={search}
          onSearchChange={setSearch}
          searchPlaceholder={t("searchPlaceholder")}
          fromDate={fromDate}
          onFromDateChange={(v) => { setQuickRange("all"); setFromDate(v); }}
          fromLabel={t("checkinDate")}
          toDate={toDate}
          onToDateChange={(v) => { setQuickRange("all"); setToDate(v); }}
          toLabel={t("checkoutDate")}
          hasActiveFilters={!!(search || fromDate || toDate)}
          onClear={() => { setSearch(""); setFromDate(""); setToDate(""); setQuickRange("all"); }}
        />

        {/* Quick date-range chips — platform segmented pattern (client 09/2026) */}
        <div className="mb-3">
          <SegmentedChips
            options={quickChips}
            value={quickRange}
            onChange={(v) => {
              setQuickRange(v);
              const { from, to } = rangeFor(v);
              setFromDate(from);
              setToDate(to);
            }}
          />
        </div>

        {/* Status toggle chips and Export CSV */}
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <SegmentedChips options={statusChips} value={status} onChange={setStatus} />
          <Button
            variant="outline"
            className="h-[42px] border-input bg-card font-medium shadow-xs hover:bg-muted"
            onClick={() => void exportCsv()}
            disabled={isExporting}
          >
            <Download className="mr-2 size-4" aria-hidden />
            {isExporting ? tc("loading") : tc("exportCsv")}
          </Button>
        </div>

        <DataTable
          darkHeader
          isLoading={bookings.isLoading}
          isError={bookings.isError}
          onRetry={() => bookings.refetch()}
          isEmpty={bookings.data?.items.length === 0}
          emptyTitle={t("noBookings")}
          emptySubtitle={
            otherTabTotal > 0
              ? status === "checked_out"
                ? t("foundInCancelledNoShow", { count: otherTabTotal })
                : t("foundInCheckedOut", { count: otherTabTotal })
              : undefined
          }
          emptyAction={
            otherTabTotal > 0 ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() =>
                  setStatus(status === "checked_out" ? "cancelled" : "checked_out")
                }
              >
                {status === "checked_out"
                  ? t("viewCancelledNoShow")
                  : t("viewCheckedOut")}
              </Button>
            ) : undefined
          }
          columns={[
            t("bookingNumber"), t("guest"), t("roomsCol"),
            t("dates"), t("total"), t("statusCol"), t("payment"),
            <span key="act" className="sr-only">{tc("actions")}</span>,
          ]}
        >
          {/* No <TableBody> wrapper — DataTable provides it (nested tbody breaks layout) */}
          {bookings.data &&
              bookings.data.items.map((booking) => (
                  <TableRow key={booking.id}>
                    <TableCell className="font-medium">{booking.booking_number}</TableCell>
                    <TableCell>{booking.primary_guest_name ?? "—"}</TableCell>
                    <TableCell>
                      {booking.rooms.map((r) => r.room_number).join(", ")}
                    </TableCell>
                    <TableCell className="text-muted-foreground text-xs">
                      <span className="whitespace-nowrap">{fmtApiDateTime(booking.check_in_date, booking.check_in_time)}</span>
                      {" → "}
                      <span className="whitespace-nowrap">{fmtApiDateTime(booking.check_out_date, booking.check_out_time)}</span>
                    </TableCell>
                    <TableCell className="tabular-nums">{fmtINR(booking.total_amount)}</TableCell>
                    <TableCell>
                      <BookingStatusBadge status={booking.status} />
                    </TableCell>
                    <TableCell>
                      <PaymentStatusBadge status={booking.payment_status} />
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center gap-1">
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          aria-label={t("viewDetails")}
                          title={t("viewDetails")}
                          onClick={() => setViewBookingId(booking.id)}
                        >
                          <Eye className="h-4 w-4" />
                        </Button>
                        {/* Checkout reversal — restricted to owner/manager
                            (CHECKOUT + PAYMENTS_CORRECT). Only offered for
                            checked_out bookings (not cancelled/no-show). */}
                        {canReverse && booking.status === "checked_out" && (
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            aria-label={t("reverseCheckout")}
                            title={t("reverseCheckout")}
                            className="text-warning hover:bg-warning-bg"
                            onClick={() => setReversalTarget(booking)}
                          >
                            <RotateCcw className="h-4 w-4" />
                          </Button>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
        </DataTable>

        {bookings.data && bookings.data.total > PAGE_SIZE && (
          <div className="mt-2 rounded-lg border bg-card">
            <PaginationFooter
              page={page + 1}
              total={bookings.data.total}
              pageSize={PAGE_SIZE}
              onPageChange={(p) => setPage(p - 1)}
            />
          </div>
        )}

        <BookingDetailSheet
          bookingId={viewBookingId}
          onClose={() => setViewBookingId(null)}
        />
        <CheckoutReversalDialog
          booking={reversalTarget}
          onClose={() => setReversalTarget(null)}
          onDone={() => {
            // Reversal reopens the stay AND cancels the invoice — refresh
            // both room-state and money families (plan Part 6).
            invalidateRoomState(queryClient);
            invalidateMoney(queryClient);
          }}
        />
      </main>
    </>
  );
}

export default function CompletedBookingsPage() {
  return (
    <RequirePermission permission={PERMISSIONS.bookingsView}>
      {/* Suspense is required by Next.js App Router for useSearchParams() */}
      <Suspense fallback={<div className="flex-1 p-6"><Skeleton className="h-10 w-full" /></div>}>
        <CompletedBookingsContent />
      </Suspense>
    </RequirePermission>
  );
}

