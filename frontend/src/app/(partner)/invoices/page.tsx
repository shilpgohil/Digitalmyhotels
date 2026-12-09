"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Download, FileText, MessageCircle, Printer, Search, Share2, X } from "lucide-react";
import { PartnerHeader } from "@/components/layout/partner-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EmptyState } from "@/components/ui/empty-state";
import { Label } from "@/components/ui/label";
import { ConfirmDialog, useConfirmDialog } from "@/components/ui/confirm-dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { DEFAULT_PAGE_SIZE, PaginationFooter } from "@/components/ui/pagination-footer";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { StatusBadge } from "@/components/feedback/status-badge";
import { useApi } from "@/lib/api/use-api";
import { useAuth } from "@/lib/auth/auth-context";
import { fmtApiDate, fmtApiDateTime, fmtINR } from "@/lib/formatting";
import { API_BASE, ApiError } from "@/lib/api/client";
import { getAccessToken } from "@/lib/auth/session";
import {
  buildInvoiceWhatsAppMessage,
  downloadPdfBlob,
  getAbsolutePublicUrl,
  normalizeWhatsAppPhone,
  openWhatsAppToCustomer,
  sharePdfFileViaNative,
} from "@/lib/whatsapp-share";
import { WhatsAppPhoneDialog } from "@/components/stay/whatsapp-phone-dialog";
import type { GstSettingsOut, HotelOut, ListOut } from "@/types/hotel";
import type { BookingOut } from "@/types/stay";
import type { InvoiceOut } from "@/types/money";
import { RequirePermission } from "@/components/auth/require-permission";
import { PERMISSIONS } from "@/lib/permissions";

function InvoicesContent() {
  const t = useTranslations("invoices");
  const tp = useTranslations("invoicePreview");
  const tn = useTranslations("nav");
  const tc = useTranslations("common");
  const api = useApi();
  const { activeHotelId } = useAuth();
  const queryClient = useQueryClient();
  const [cancelTarget, setCancelTarget] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const cancelConfirm = useConfirmDialog();
  const searchParams = useSearchParams();
  const router = useRouter();
  const bookingParam =
    searchParams.get("booking_id") ||
    searchParams.get("booking_invoice") ||
    searchParams.get("booking") ||
    "";
  const urlQuery = searchParams.get("q") ?? "";
  const [search, setSearch] = useState(urlQuery);
  const [debouncedSearch, setDebouncedSearch] = useState(urlQuery);

  // Debounce search so typing feels responsive without firing a query per keystroke.
  useEffect(() => {
    if (!search) {
      setDebouncedSearch("");
      return;
    }
    const timer = setTimeout(() => setDebouncedSearch(search), 250);
    return () => clearTimeout(timer);
  }, [search]);

  // Reflect external URL ?q= updates into local input.
  useEffect(() => {
    if (urlQuery !== search) {
      setSearch(urlQuery);
      setDebouncedSearch(urlQuery);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only respond to external URL changes
  }, [urlQuery]);

  // Keep ?q= synchronized with debounced search without clobbering booking_id.
  useEffect(() => {
    const trimmed = debouncedSearch.trim();
    const current = (searchParams.get("q") ?? "").trim();
    if (trimmed === current) return;
    const params = new URLSearchParams(searchParams.toString());
    if (trimmed) {
      params.set("q", trimmed);
    } else {
      params.delete("q");
    }
    const qs = params.toString();
    router.replace(qs ? `/invoices?${qs}` : "/invoices", { scroll: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- router identity is stable
  }, [debouncedSearch]);

  // Selected invoice for the styled preview card.
  const [selectedId, setSelectedId] = useState("");
  const [sharingPdf, setSharingPdf] = useState(false);
  const [waDialogState, setWaDialogState] = useState<{
    open: boolean;
    phone?: string | null;
    guestName?: string | null;
    documentTitle: string;
    message: string;
  }>({
    open: false,
    documentTitle: "Tax Invoice",
    message: "",
  });
  /** Scroll target for the preview card. */
  const previewRef = useRef<HTMLDivElement>(null);

  const trimmedSearch = debouncedSearch.trim();

  useEffect(() => {
    setPage(1);
  }, [bookingParam, trimmedSearch]);

  const invoices = useQuery({
    queryKey: ["invoices", activeHotelId, bookingParam, trimmedSearch, page],
    queryFn: () =>
      api<ListOut<InvoiceOut>>(
        `/api/v1/invoices?limit=${DEFAULT_PAGE_SIZE}&offset=${(page - 1) * DEFAULT_PAGE_SIZE}${bookingParam ? `&booking_id=${bookingParam}` : ""}${trimmedSearch ? `&q=${encodeURIComponent(trimmedSearch)}` : ""}`,
      ),
    enabled: !!activeHotelId,
    placeholderData: keepPreviousData,
  });

  useEffect(() => {
    if (invoices.data === undefined) return;
    const total = invoices.data.total ?? 0;
    const totalPages = Math.max(1, Math.ceil(total / DEFAULT_PAGE_SIZE));
    if (page > totalPages) setPage(totalPages);
  }, [invoices.data, page]);

  const hotel = useQuery({
    queryKey: ["hotel", activeHotelId],
    queryFn: () => api<HotelOut>("/api/v1/hotels/me"),
    enabled: !!activeHotelId,
  });

  // Branding toggle for the card footer (plan §3.8).
  const hotelSettings = useQuery({
    queryKey: ["hotel-settings", activeHotelId],
    queryFn: () => api<{ show_powered_by: boolean }>("/api/v1/hotels/me/settings"),
    enabled: !!activeHotelId,
    staleTime: 300_000,
  });

  const gst = useQuery({
    queryKey: ["gst-settings", activeHotelId],
    queryFn: () => api<GstSettingsOut>("/api/v1/hotels/me/gst"),
    enabled: !!activeHotelId,
    retry: false,
  });

  // Auto-select invoice once the list loads. Prefer booking-specific invoice
  // when deep-linked from Current Guests (?booking_id=<booking_id>).
  useEffect(() => {
    if (!invoices.data) return;
    if (invoices.data.items.length === 0) return;
    if (bookingParam) {
      const match =
        invoices.data.items.find(
          (inv) => inv.booking_id === bookingParam || inv.id === bookingParam,
        ) ?? invoices.data.items[0];
      if (match) {
        setSelectedId(match.id);
        setTimeout(() => {
          previewRef.current?.scrollIntoView({
            behavior: "smooth",
            block: "start",
          });
        }, 100);
        return;
      }
    }
    const items = invoices.data.items;
    setSelectedId((prev) =>
      prev && items.some((inv) => inv.id === prev) ? prev : items[0].id,
    );
  }, [invoices.data, bookingParam]);

  const clearBookingFilter = () => {
    const params = new URLSearchParams(searchParams.toString());
    params.delete("booking_id");
    params.delete("booking_invoice");
    params.delete("booking");
    const qs = params.toString();
    router.push(qs ? `/invoices?${qs}` : "/invoices");
  };

  const invoice = invoices.data?.items.find((inv) => inv.id === selectedId);

  const booking = useQuery({
    queryKey: ["booking", activeHotelId, invoice?.booking_id],
    queryFn: () => api<BookingOut>(`/api/v1/bookings/${invoice!.booking_id}`),
    enabled: !!activeHotelId && !!invoice,
  });

  const gstTotal = invoice
    ? Number(invoice.cgst_amount) +
      Number(invoice.sgst_amount) +
      Number(invoice.igst_amount)
    : 0;

  const showExGst =
    gst.data?.gst_mode === "included_by_customer" ||
    (!gst.data?.gst_mode && gstTotal > 0);

  const hotelAddress = hotel.data
    ? [
        hotel.data.address_line1,
        hotel.data.address_line2,
        hotel.data.city,
        hotel.data.state,
        hotel.data.postal_code,
      ]
        .filter(Boolean)
        .join(", ")
    : "";

  const guestPhone = invoice?.guest_phone || booking.data?.primary_guest_phone || null;

  const shareInvoiceWhatsApp = () => {
    if (!invoice) return;
    const phone = guestPhone;

    const roomNumbers =
      booking.data?.rooms
        ?.filter((r) => r.is_current)
        .map((r) => r.room_number)
        .join(", ") || "";
    const nights =
      booking.data?.check_in_date && booking.data?.check_out_date
        ? Math.max(
            1,
            Math.round(
              (new Date(booking.data.check_out_date).getTime() -
                new Date(booking.data.check_in_date).getTime()) /
                86400000,
            ),
          )
        : undefined;

    const pdfUrl = getAbsolutePublicUrl(`/invoice/${invoice.id}`);

    const message = buildInvoiceWhatsAppMessage({
      hotelName: hotel.data?.name || "Hotel",
      hotelPhone: hotel.data?.phone,
      hotelAddress,
      guestName: invoice.guest_name,
      guestPhone: phone,
      invoiceNumber: invoice.invoice_number,
      bookingNumber: invoice.booking_number || booking.data?.booking_number,
      roomNumbers,
      checkInDate: booking.data ? fmtApiDate(booking.data.check_in_date) : undefined,
      checkInTime: booking.data?.check_in_time,
      checkOutDate: booking.data ? fmtApiDate(booking.data.check_out_date) : undefined,
      checkOutTime: booking.data?.check_out_time,
      nights,
      gstTotal: gstTotal > 0 ? gstTotal.toFixed(2) : undefined,
      totalAmount: invoice.total_amount,
      paidAmount: invoice.paid_amount,
      dueAmount: invoice.due_amount,
      pdfUrl,
    });

    if (normalizeWhatsAppPhone(phone)) {
      openWhatsAppToCustomer(phone, message);
      toast.success(
        `WhatsApp opened for ${invoice.guest_name || phone}!`,
      );
    } else {
      setWaDialogState({
        open: true,
        phone: phone || "",
        guestName: invoice.guest_name,
        documentTitle: `Tax Invoice (${invoice.invoice_number})`,
        message,
      });
    }
  };

  const shareInvoiceNativeFile = async () => {
    if (!invoice) return;
    setSharingPdf(true);
    try {
      const token = getAccessToken();
      const res = await fetch(`${API_BASE}/api/v1/invoices/${invoice.id}/pdf`, {
        headers: {
          Authorization: token ? `Bearer ${token}` : "",
          "X-Hotel-Id": activeHotelId ?? "",
        },
        credentials: "include",
      });
      if (!res.ok) {
        toast.error(tc("error"));
        return;
      }
      const blob = await res.blob();
      const guestClean = (invoice.guest_name || "Guest")
        .replace(/[^\w\s-]/g, "")
        .trim()
        .replace(/\s+/g, "_");
      const filename = `Invoice_${invoice.invoice_number}_${guestClean}.pdf`;
      const pdfUrl = getAbsolutePublicUrl(`/invoice/${invoice.id}`);
      const message = buildInvoiceWhatsAppMessage({
        hotelName: hotel.data?.name || "Hotel",
        hotelPhone: hotel.data?.phone,
        hotelAddress,
        guestName: invoice.guest_name,
        guestPhone,
        invoiceNumber: invoice.invoice_number,
        bookingNumber: invoice.booking_number || booking.data?.booking_number,
        totalAmount: invoice.total_amount,
        paidAmount: invoice.paid_amount,
        dueAmount: invoice.due_amount,
        pdfUrl,
      });

      const shared = await sharePdfFileViaNative(
        blob,
        filename,
        `${hotel.data?.name || "Hotel"} Invoice ${invoice.invoice_number}`,
        message,
      );
      if (!shared) {
        downloadPdfBlob(blob, filename);
        if (normalizeWhatsAppPhone(guestPhone)) {
          openWhatsAppToCustomer(guestPhone, message);
        } else {
          setWaDialogState({
            open: true,
            phone: guestPhone || "",
            guestName: invoice.guest_name,
            documentTitle: `Tax Invoice (${invoice.invoice_number})`,
            message,
          });
        }
      }
    } catch {
      toast.error(tc("error"));
    } finally {
      setSharingPdf(false);
    }
  };

  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: ["invoices", activeHotelId] });

  const cancelMutation = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) =>
      api(`/api/v1/invoices/${id}/cancel`, { method: "POST", body: { reason } }),
    onSuccess: () => {
      toast.success(t("cancelled"));
      invalidate();
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : tc("error")),
  });

  const downloadPdf = async (id: string) => {
    const token = getAccessToken();
    const res = await fetch(`${API_BASE}/api/v1/invoices/${id}/pdf`, {
      headers: {
        Authorization: token ? `Bearer ${token}` : "",
        "X-Hotel-Id": activeHotelId ?? "",
      },
      credentials: "include",
    });
    if (!res.ok) {
      toast.error(tc("error"));
      return;
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    window.open(url, "_blank");
  };

  return (
    <>
      {/* Print stylesheet: isolate the invoice card when printing and prevent blank page */}
      <style>{`
        @media print {
          @page {
            margin: 8mm;
            size: A4 portrait;
          }
          body * { visibility: hidden !important; }
          #invoice-print-area, #invoice-print-area * { visibility: visible !important; }
          #invoice-print-area {
            position: absolute !important;
            inset: 0 auto auto 0 !important;
            width: 100% !important;
            margin: 0 !important;
            box-shadow: none !important;
            border: none !important;
            break-inside: avoid !important;
            page-break-inside: avoid !important;
          }
        }
      `}</style>
      <PartnerHeader title={t("title")} subtitle={tn("money")} />
      <main className="flex-1 overflow-y-auto p-4 sm:p-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="relative w-full sm:w-auto sm:min-w-[320px] sm:max-w-md sm:flex-1">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden
            />
            <Input
              className="h-[42px] bg-white pl-9 pr-9"
              placeholder={t("searchPlaceholder")}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label={t("searchPlaceholder")}
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch("")}
                aria-label={tc("clear")}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground"
              >
                <X className="size-4" aria-hidden />
              </button>
            )}
          </div>
          <div className="shrink-0">
            <GenerateDialog onDone={invalidate} />
          </div>
        </div>
        {/* Filtered by booking banner */}
        {bookingParam && (
          <div className="mb-4 flex items-center justify-between rounded-lg border border-primary/20 bg-primary/5 px-4 py-3 text-sm">
            <div className="flex items-center gap-2">
              <FileText className="size-4 text-primary shrink-0" />
              <span>
                <strong className="text-primary">{t("filteredByBooking")}:</strong>{" "}
                <span className="font-mono">{invoices.data?.items[0]?.booking_number ?? bookingParam}</span>
                {invoices.data?.items[0]?.guest_name && (
                  <span className="text-muted-foreground"> ({invoices.data.items[0].guest_name})</span>
                )}
              </span>
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={clearBookingFilter}
              className="h-8 text-xs"
            >
              {t("showAllInvoices")}
            </Button>
          </div>
        )}

        <div className="rounded-lg border bg-card">
          {invoices.isLoading && <Skeleton className="h-48" />}
          {invoices.isError && (
            <p className="rounded-lg border border-danger/20 bg-danger-bg px-3 py-2 text-sm text-danger">
              {tc("error")}{" "}
              <button type="button" className="underline" onClick={() => invoices.refetch()}>
                {tc("retry")}
              </button>
            </p>
          )}
          {invoices.data?.items.length === 0 && (
            <EmptyState
              icon={FileText}
              title={t("noInvoices")}
              subtitle={trimmedSearch ? undefined : t("noInvoicesHint")}
              action={
                trimmedSearch ? (
                  <Button variant="outline" size="sm" onClick={() => setSearch("")}>
                    {tc("clear")}
                  </Button>
                ) : undefined
              }
            />
          )}
          {invoices.data && invoices.data.items.length > 0 && (
            <Table className="min-w-[820px]">
              <TableHeader>
                <TableRow>
                  {/* Booking No. alongside Invoice No. so staff can correlate
                      INV-00013 ↔ BH-0013 (ss12: "Invoice ID wrong") */}
                  <TableHead>{t("invoiceNumber")}</TableHead>
                  <TableHead className="hidden sm:table-cell">{t("bookingNo")}</TableHead>
                  <TableHead>{t("guest")}</TableHead>
                  <TableHead>{t("total")}</TableHead>
                  <TableHead>{t("due")}</TableHead>
                  <TableHead>{t("statusCol")}</TableHead>
                  <TableHead>{tc("actions")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {invoices.data.items.map((inv) => (
                  <TableRow
                    key={inv.id}
                    className={inv.id === selectedId ? "bg-muted/50" : undefined}
                  >
                    <TableCell className="font-medium">{inv.invoice_number}</TableCell>
                    <TableCell className="hidden sm:table-cell text-muted-foreground text-sm">
                      {inv.booking_number ?? "—"}
                    </TableCell>
                    <TableCell>{inv.guest_name}</TableCell>
                    <TableCell className="tabular-nums">{fmtINR(inv.total_amount)}</TableCell>
                    <TableCell className="tabular-nums">{fmtINR(inv.due_amount)}</TableCell>
                    <TableCell>
                      <StatusBadge tone={inv.status === "cancelled" ? "danger" : "info"}>
                        {t(`status_${inv.status}`)}
                      </StatusBadge>
                      {/* WHY it was cancelled (client 16/09 screenshot): a bare
                          CANCELLED next to its replacement invoice read as a
                          bug — surface the stored reason (e.g. superseded at
                          checkout / checkout reversed). */}
                      {inv.status === "cancelled" && inv.cancel_reason && (
                        <p className="mt-0.5 max-w-[220px] truncate text-micro text-muted-foreground" title={inv.cancel_reason}>
                          {inv.cancel_reason}
                        </p>
                      )}
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center gap-2 whitespace-nowrap">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            setSelectedId(inv.id);
                            // Bring the preview card into view (plan §3.4).
                            setTimeout(() => {
                              previewRef.current?.scrollIntoView({
                                behavior: "smooth",
                                block: "start",
                              });
                            }, 50);
                          }}
                        >
                          {tc("view")}
                        </Button>
                        <Button variant="outline" size="sm" onClick={() => downloadPdf(inv.id)}>
                          {t("downloadPdf")}
                        </Button>
                        {inv.status !== "cancelled" && (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => {
                              setCancelTarget(inv.id);
                              cancelConfirm.show();
                            }}
                          >
                            {t("cancelInvoice")}
                          </Button>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          {invoices.data && invoices.data.items.length > 0 && (
            <PaginationFooter
              page={page}
              total={invoices.data.total}
              pageSize={DEFAULT_PAGE_SIZE}
              onPageChange={setPage}
            />
          )}
        </div>

        {/* ── Styled invoice preview (the ONE proper invoice design) ── */}
        {invoice && (
          <div className="mt-6 scroll-mt-4" ref={previewRef}>
            <div className="mx-auto mb-3 flex flex-wrap max-w-3xl items-center sm:justify-end gap-2">
              <Button
                variant="outline"
                size="sm"
                className="flex-1 min-w-[110px] sm:flex-initial sm:w-auto whitespace-normal text-center leading-tight h-auto min-h-8 py-1.5"
                onClick={() => {
                  const prevTitle = document.title;
                  document.title = `${invoice.guest_name || "Guest"} (${invoice.invoice_number}) - ${hotel.data?.name || "Hotel"}`;
                  window.print();
                  setTimeout(() => {
                    document.title = prevTitle;
                  }, 1000);
                }}
              >
                <Printer className="size-4 shrink-0" aria-hidden />
                {tp("print")}
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="flex-1 min-w-[125px] sm:flex-initial sm:w-auto whitespace-normal text-center leading-tight h-auto min-h-8 py-1.5"
                onClick={() => void downloadPdf(invoice.id)}
              >
                <Download className="size-4 shrink-0" aria-hidden />
                {t("downloadPdf")}
              </Button>
              <Button
                variant="default"
                size="sm"
                className="flex-1 min-w-[125px] sm:flex-initial sm:w-auto whitespace-normal text-center leading-tight h-auto min-h-8 py-1.5"
                disabled={sharingPdf}
                onClick={() => void shareInvoiceWhatsApp()}
              >
                <MessageCircle className="size-4 shrink-0" aria-hidden />
                {sharingPdf ? tp("preparingPdf") : tp("whatsapp")}
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="flex-1 min-w-[130px] sm:flex-initial sm:w-auto whitespace-normal text-center leading-tight h-auto min-h-8 py-1.5"
                disabled={sharingPdf}
                onClick={() => void shareInvoiceNativeFile()}
                title="Attach PDF file to WhatsApp or apps"
              >
                <Share2 className="size-4 shrink-0" aria-hidden />
                Share PDF File
              </Button>
            </div>
            <div
              id="invoice-print-area"
              className="relative mx-auto max-w-3xl overflow-hidden rounded-lg border bg-card shadow-sm"
            >
              {/* Cancelled watermark — diagonal stamp across the invoice */}
              {invoice.status === "cancelled" && (
                <div
                  className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center"
                  aria-hidden
                >
                  <p
                    className="rotate-[-15deg] whitespace-nowrap rounded border-4 border-danger/60 px-6 py-2 text-4xl font-black uppercase tracking-widest text-danger/50 opacity-70"
                  >
                    {tp("cancelledWatermark")}
                  </p>
                </div>
              )}
              {/* Header */}
              <div className="bg-navy-900 p-6 text-white">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div>
                    <p className="text-xl font-semibold">{hotel.data?.name ?? "—"}</p>
                    {hotelAddress && (
                      <p className="mt-1 max-w-sm text-xs opacity-80">{hotelAddress}</p>
                    )}
                    {gst.data?.gstin && (
                      <p className="mt-1 text-xs opacity-80">GSTIN: {gst.data.gstin}</p>
                    )}
                  </div>
                  <div className="text-right">
                    <p className="text-micro font-semibold uppercase tracking-widest opacity-70">
                      {t("invoiceNumber")}
                    </p>
                    <p className="text-sm font-semibold">{invoice.invoice_number}</p>
                    <p className="mt-1 text-xs opacity-80">
                      {fmtApiDate(invoice.invoice_date)}
                    </p>
                  </div>
                </div>
              </div>

              {/* Billed to + stay details */}
              <div className="grid gap-6 p-6 sm:grid-cols-2">
                <div>
                  <p className="text-micro font-semibold uppercase tracking-widest text-muted-foreground">
                    {tp("billedTo")}
                  </p>
                  <p className="mt-1.5 text-sm font-medium">{invoice.guest_name}</p>
                  {guestPhone && (
                    <p className="text-sm text-muted-foreground">{guestPhone}</p>
                  )}
                  {/* Guest address intentionally omitted (client 09/2026) */}
                </div>
                <div>
                  <p className="text-micro font-semibold uppercase tracking-widest text-muted-foreground">
                    {tp("stayDetails")}
                  </p>
                  {booking.isLoading && <Skeleton className="mt-1.5 h-10" />}
                  {booking.data && (
                    <>
                      <p className="mt-1.5 text-sm font-medium">
                        {booking.data.rooms
                          .map((r) => `${r.room_number} (${r.room_type_name})`)
                          .join(", ") || "—"}
                      </p>
                      <p className="text-sm text-muted-foreground">
                        {fmtApiDateTime(booking.data.check_in_date, booking.data.check_in_time)} →{" "}
                        {fmtApiDateTime(booking.data.check_out_date, booking.data.check_out_time)}
                      </p>
                      {/* Booking number (client 15/09: "Add below … BK-0023") */}
                      <p className="text-sm font-medium tabular-nums text-muted-foreground">
                        {booking.data.booking_number}
                      </p>
                    </>
                  )}
                </div>
              </div>

              {/* Line items */}
              <div className="px-6">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b text-left">
                      <th className="py-2 text-micro font-semibold uppercase tracking-widest text-muted-foreground">
                        {tp("colDescription")}
                      </th>
                      <th className="py-2 text-right text-micro font-semibold uppercase tracking-widest text-muted-foreground">
                        {tp("colAmount")}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {invoice.items.map((item) => (
                      <tr key={item.id} className="border-b last:border-b-0">
                        {/* First letter capital (covers pre-existing items) */}
                        <td className="py-2">
                          {(item.description.charAt(0).toUpperCase() + item.description.slice(1)).replace(/charges at checkout/gi, "Charges at Checkout")}
                          {item.quantity > 1 && !/night/i.test(item.description) ? ` × ${item.quantity}` : ""}
                        </td>
                        <td className="py-2 text-right tabular-nums">
                          {fmtINR(showExGst ? item.taxable_amount : item.total_amount)}
                        </td>
                      </tr>
                    ))}
                    {invoice.items.length === 0 && (
                      <tr>
                        <td colSpan={2} className="py-3 text-muted-foreground">
                          {tp("noLineItems")}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>

              {/* Totals — GST row rules (client 09/2026 modes):
                  included_by_customer → Subtotal (ex-tax) + GST row;
                  included_by_hotel    → GST hidden, Subtotal shown GROSS;
                  no_gst               → GST hidden, tax is zero anyway. */}
              <div className="flex justify-end p-6">
                <div className="w-full max-w-xs space-y-1.5 text-sm">
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">{tp("subtotal")}</span>
                    <span className="tabular-nums">
                      {fmtINR(
                        showExGst
                          ? invoice.subtotal
                          : Number(invoice.subtotal) + gstTotal,
                      )}
                    </span>
                  </div>
                  {showExGst && gstTotal > 0 && (
                    <>
                      {/* Show CGST + SGST (or IGST) separately when non-zero */}
                      {Number(invoice.cgst_amount) > 0 && (
                        <div className="flex justify-between">
                          <span className="text-muted-foreground">
                            {tp("cgst")}{gst.data?.default_cgst_rate ? ` (${gst.data.default_cgst_rate}%)` : ""}
                          </span>
                          <span className="tabular-nums">{fmtINR(invoice.cgst_amount)}</span>
                        </div>
                      )}
                      {Number(invoice.sgst_amount) > 0 && (
                        <div className="flex justify-between">
                          <span className="text-muted-foreground">
                            {tp("sgst")}{gst.data?.default_sgst_rate ? ` (${gst.data.default_sgst_rate}%)` : ""}
                          </span>
                          <span className="tabular-nums">{fmtINR(invoice.sgst_amount)}</span>
                        </div>
                      )}
                      {Number(invoice.igst_amount) > 0 && (
                        <div className="flex justify-between">
                          <span className="text-muted-foreground">{tp("igst")}</span>
                          <span className="tabular-nums">{fmtINR(invoice.igst_amount)}</span>
                        </div>
                      )}
                      {/* Fallback combined GST row when split data is missing */}
                      {Number(invoice.cgst_amount) === 0 && Number(invoice.igst_amount) === 0 && (
                        <div className="flex justify-between">
                          <span className="text-muted-foreground">{tp("gst")}</span>
                          <span className="tabular-nums">{fmtINR(gstTotal)}</span>
                        </div>
                      )}
                    </>
                  )}
                  {Number(invoice.discount_amount) > 0 && (
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">{tp("discount")}</span>
                      <span className="tabular-nums">−{fmtINR(invoice.discount_amount)}</span>
                    </div>
                  )}
                  {/* Payment deduction: only shown when there is a remaining balance and an advance was paid */}
                  {Number(invoice.due_amount) > 0 && Number(invoice.paid_amount) > 0 && (
                    <div className="flex justify-between font-medium text-info">
                      <span>{tp("advancePaid")}</span>
                      <span className="tabular-nums">−{fmtINR(invoice.paid_amount)}</span>
                    </div>
                  )}
                  {/* Cancelled reason note */}
                  {invoice.status === "cancelled" && invoice.cancel_reason && (
                    <div className="mt-1 rounded-lg border border-danger/30 bg-danger-bg px-3 py-2 text-xs text-danger">
                      {tp("cancelledReason", { reason: invoice.cancel_reason })}
                    </div>
                  )}
                  {Number(invoice.due_amount) <= 0 ? (
                    <div className="mt-2 border-t pt-2 space-y-1">
                      <div className="flex items-center justify-between text-emerald-700 dark:text-emerald-400">
                        <span className="text-xs font-semibold uppercase tracking-widest">
                          {tp("totalPaid")}
                        </span>
                        <span className="text-xl font-semibold tabular-nums">
                          {fmtINR(invoice.total_amount)}
                        </span>
                      </div>
                    </div>
                  ) : (
                    <div className="mt-2 flex items-center justify-between border-t pt-2 text-amber-700 dark:text-amber-400">
                      <span className="text-xs font-semibold uppercase tracking-widest">
                        {tp("totalDue")}
                      </span>
                      <span className="text-xl font-semibold tabular-nums">
                        {fmtINR(invoice.due_amount)}
                      </span>
                    </div>
                  )}
                </div>
              </div>

              {/* "Powered by DigitalMyHotels" — per-hotel super-admin toggle
                  (client 15/09, plan §3.8). Default ON. */}
              {hotelSettings.data?.show_powered_by !== false && (
                <p className="border-t px-6 py-3 text-center text-xs italic text-muted-foreground">
                  Powered by DigitalMyHotels
                </p>
              )}
            </div>
          </div>
        )}
        <ConfirmDialog
          open={cancelConfirm.open}
          title={t("cancelInvoice")}
          requireText
          textLabel={t("cancelReason")}
          textPlaceholder={t("cancelReason")}
          confirmLabel={t("cancelInvoice")}
          confirmVariant="destructive"
          isPending={cancelMutation.isPending}
          onConfirm={(reason) => {
            if (cancelTarget) {
              cancelMutation.mutate({ id: cancelTarget, reason });
              cancelConfirm.hide();
              setCancelTarget(null);
            }
          }}
          onCancel={() => {
            cancelConfirm.hide();
            setCancelTarget(null);
          }}
        />
        <WhatsAppPhoneDialog
          open={waDialogState.open}
          onClose={() => setWaDialogState((prev) => ({ ...prev, open: false }))}
          initialPhone={waDialogState.phone}
          guestName={waDialogState.guestName}
          documentTitle={waDialogState.documentTitle}
          message={waDialogState.message}
        />
      </main>
    </>
  );
}

function GenerateDialog({ onDone }: { onDone: () => void }) {
  const t = useTranslations("invoices");
  const tc = useTranslations("common");
  const api = useApi();
  const { activeHotelId } = useAuth();
  const [open, setOpen] = useState(false);
  const [bookingId, setBookingId] = useState("");
  const [interstate, setInterstate] = useState(false);

  const bookings = useQuery({
    queryKey: ["bookings", activeHotelId],
    queryFn: () => api<ListOut<BookingOut>>("/api/v1/bookings?limit=50"),
    enabled: open && !!activeHotelId,
  });

  const mutation = useMutation({
    mutationFn: () =>
      api("/api/v1/invoices", {
        method: "POST",
        body: { booking_id: bookingId, interstate },
      }),
    onSuccess: () => {
      toast.success(t("generated"));
      setOpen(false);
      onDone();
    },
    onError: (e) => {
      // Friendly conflict (plan §10.4): an existing invoice is a SUCCESS
      // state, not an error — checkout now auto-generates them (§3.4).
      if (e instanceof ApiError && e.code === "invoice_exists") {
        toast.info(t("alreadyExists"));
        setOpen(false);
        onDone();
        return;
      }
      toast.error(e instanceof ApiError ? e.message : tc("error"));
    },
  });

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger className="inline-flex h-[42px] w-full sm:w-auto items-center justify-center rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/85">
        {t("generate")}
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("generate")}</DialogTitle>
        </DialogHeader>
        <div className="grid gap-3">
          <div>
            <Label htmlFor="inv-booking">{t("bookingLabel")}</Label>
            <select
              id="inv-booking"
              className="mt-1 h-[42px] w-full rounded-lg border px-2.5 text-sm"
              value={bookingId}
              onChange={(e) => setBookingId(e.target.value)}
            >
              <option value="">—</option>
              {bookings.data?.items.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.booking_number}
                </option>
              ))}
            </select>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={interstate}
              onChange={(e) => setInterstate(e.target.checked)}
            />
            {t("interstate")}
          </label>
        </div>
        <DialogFooter>
          <DialogClose className="inline-flex h-[42px] items-center rounded-lg bg-[#d1d1d1] px-5 text-sm font-medium text-foreground hover:bg-[#bebebe] transition-colors">
            {tc("cancel")}
          </DialogClose>
          <Button disabled={!bookingId || mutation.isPending} onClick={() => mutation.mutate()}>
            {t("generate")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function InvoicesPage() {
  return (
    <RequirePermission permission={PERMISSIONS.invoicesManage}>
      {/* Suspense is required by Next.js App Router for useSearchParams() */}
      <Suspense fallback={<div className="flex-1 p-6"><Skeleton className="h-10 w-full" /></div>}>
        <InvoicesContent />
      </Suspense>
    </RequirePermission>
  );
}

