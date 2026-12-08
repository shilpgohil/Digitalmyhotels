"use client";

/**
 * Advance Booking Confirmation & Receipt Voucher Modal.
 *
 * Provides a legally compliant hospitality payment proof for guests who
 * pay advance money during advance reservations.
 *
 * In accordance with Section 31(3)(d) of the Central Goods and Services
 * Tax (CGST) Act, 2017, a Receipt Voucher is the statutory document for
 * advance receipts prior to the supply of accommodation service. Final Tax
 * Invoices are generated at guest stay / check-out.
 */

import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  Share2,
  Copy,
  Check,
  CheckCircle2,
  FileCheck,
  Calendar,
  User,
  Phone,
  BedDouble,
  ShieldCheck,
  Download,
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { fmtApiDate, fmtINR, fmtInvoiceINR } from "@/lib/formatting";
import { formatPaymentMethod } from "@/lib/format-payment-method";
import { useApi } from "@/lib/api/use-api";
import { API_BASE } from "@/lib/api/client";
import { getAccessToken } from "@/lib/auth/session";
import { useAuth } from "@/lib/auth/auth-context";
import {
  buildAdvanceBookingWhatsAppMessage,
  downloadPdfBlob,
  getAbsolutePublicUrl,
  normalizeWhatsAppPhone,
  openWhatsAppToCustomer,
  sharePdfFileViaNative,
} from "@/lib/whatsapp-share";
import { WhatsAppPhoneDialog } from "@/components/stay/whatsapp-phone-dialog";
import { GuestIdNumberDisplay } from "@/components/checkin/reveal-id-button";
import type { BookingOut } from "@/types/stay";
import type { HotelOut } from "@/types/hotel";

interface AdvanceBookingVoucherModalProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly booking: BookingOut | null;
  /** Optional payment details if known at advance creation time */
  readonly paymentInfo?: {
    amount: string;
    method: string;
  } | null;
}

export function AdvanceBookingVoucherModal({
  open,
  onClose,
  booking,
  paymentInfo,
}: AdvanceBookingVoucherModalProps) {
  const api = useApi();
  const { activeHotelId } = useAuth();
  const [copied, setCopied] = useState(false);
  const [waDialogState, setWaDialogState] = useState<{
    open: boolean;
    phone?: string | null;
    guestName?: string | null;
    documentTitle: string;
    message: string;
  }>({
    open: false,
    documentTitle: "Booking Voucher",
    message: "",
  });
  const printRef = useRef<HTMLDivElement>(null);

  const hotelQuery = useQuery({
    queryKey: ["hotel-profile", activeHotelId],
    queryFn: () => api<HotelOut>("/api/v1/hotels/me"),
    enabled: !!activeHotelId && open,
    staleTime: 300_000,
  });

  const gstQuery = useQuery({
    queryKey: ["hotel-gst", activeHotelId],
    queryFn: () => api<{ gstin: string | null }>("/api/v1/hotels/me/gst"),
    enabled: !!activeHotelId && open,
    staleTime: 300_000,
  });

  if (!booking) return null;

  const hotel = hotelQuery.data;
  const gstin = gstQuery.data?.gstin;
  const advancePaid = paymentInfo?.amount ?? booking.advance_amount ?? "0";
  const payMethod = paymentInfo?.method
    ? formatPaymentMethod(paymentInfo.method)
    : "Cash / UPI";
  const specialReq = booking.special_requests?.trim() || "";

  // Prevent duplicate prefix when booking_number is already formatted like "BK-0052"
  const rawNum = booking.booking_number || "";
  const voucherRef = rawNum.startsWith("BK-") ? rawNum : `BK-${rawNum}`;

  const buildSummaryText = () => {
    const hotelName = hotel?.name || "Hotel Reservation";
    const guestName = booking.primary_guest_name || "Guest";
    const roomList =
      booking.rooms?.map((r) => r.room_number).join(", ") || "Assigned at check-in";
    const lines = [
      `*${hotelName} — Advance Booking Confirmation*`,
      `Dear ${guestName}, your room booking is confirmed!`,
      ``,
      `*Voucher Ref:* ${voucherRef}`,
      `*Check-in:* ${fmtApiDate(booking.check_in_date)}${booking.check_in_time ? ` (${booking.check_in_time})` : ""}`,
      `*Check-out:* ${fmtApiDate(booking.check_out_date)}${booking.check_out_time ? ` (${booking.check_out_time})` : ""}`,
      `*Room(s):* ${roomList}`,
      `*Guests:* ${booking.adults} Adults${booking.children ? `, ${booking.children} Children` : ""}`,
      specialReq ? `*Special Instructions:* ${specialReq}` : "",
      ``,
      `*Financial Details:*`,
      `Estimated Tariff: ${fmtInvoiceINR(booking.total_amount)}`,
      `Advance Received: ${fmtInvoiceINR(advancePaid)} (${payMethod.toUpperCase()})`,
      `Balance at Check-in: ${fmtInvoiceINR(booking.due_amount)}`,
      ``,
      `*Notice:* This is an Advance Booking Confirmation & Receipt Voucher. The final Tax Invoice with GST breakdown will be issued at check-out.`,
      `We look forward to welcoming you!`,
      hotel?.phone ? `Contact: ${hotel.phone}` : "",
      hotel?.city ? `${hotel.city}` : "",
    ];
    return lines.filter(Boolean).join("\n");
  };

  const handleCopy = () => {
    const text = buildSummaryText();
    navigator.clipboard.writeText(text);
    setCopied(true);
    toast.success("Voucher details copied to clipboard!");
    setTimeout(() => setCopied(false), 2000);
  };

  const handleDownloadPdf = async () => {
    try {
      const token = getAccessToken();
      const res = await fetch(`${API_BASE}/api/v1/bookings/${booking.id}/voucher/pdf`, {
        headers: {
          Authorization: token ? `Bearer ${token}` : "",
          "X-Hotel-Id": activeHotelId ?? "",
        },
        credentials: "include",
      });
      if (!res.ok) {
        toast.error("Failed to generate voucher PDF");
        return;
      }
      const blob = await res.blob();
      const guestClean = (booking.primary_guest_name || "Guest")
        .replace(/[^\w\s-]/g, "")
        .trim()
        .replace(/\s+/g, "_");
      downloadPdfBlob(blob, `Booking_Voucher_${voucherRef}_${guestClean}.pdf`);
      toast.success("Voucher PDF downloaded!");
    } catch {
      toast.error("Failed to download voucher PDF");
    }
  };

  const handleWhatsApp = () => {
    const hotelAddr = hotel
      ? [hotel.address_line1, hotel.city, hotel.state].filter(Boolean).join(", ")
      : "";
    const roomList =
      booking.rooms?.map((r) => r.room_number).join(", ") || "Assigned at check-in";
    const nights =
      booking.check_in_date && booking.check_out_date
        ? Math.max(
            1,
            Math.round(
              (new Date(booking.check_out_date).getTime() -
                new Date(booking.check_in_date).getTime()) /
                86400000,
            ),
          )
        : undefined;

    const message = buildAdvanceBookingWhatsAppMessage({
      hotelName: hotel?.name || "Hotel Reservation",
      hotelPhone: hotel?.phone,
      hotelAddress: hotelAddr,
      guestName: booking.primary_guest_name || "Guest",
      guestPhone: booking.primary_guest_phone,
      voucherNumber: voucherRef,
      checkInDate: fmtApiDate(booking.check_in_date),
      checkInTime: booking.check_in_time,
      checkOutDate: fmtApiDate(booking.check_out_date),
      checkOutTime: booking.check_out_time,
      nights,
      roomNumbersOrType: roomList,
      adults: booking.adults,
      children: booking.children,
      totalEstimatedTariff: booking.total_amount,
      advancePaid,
      paymentMethod: payMethod,
      balanceDue: booking.due_amount,
      pdfUrl: getAbsolutePublicUrl(`/voucher/${booking.id}`),
    });

    if (normalizeWhatsAppPhone(booking.primary_guest_phone)) {
      openWhatsAppToCustomer(booking.primary_guest_phone, message);
      toast.success(
        `WhatsApp opened for ${booking.primary_guest_name || booking.primary_guest_phone}!`,
      );
    } else {
      setWaDialogState({
        open: true,
        phone: booking.primary_guest_phone || "",
        guestName: booking.primary_guest_name,
        documentTitle: `Booking Voucher (${voucherRef})`,
        message,
      });
    }
  };

  const handleShareNative = async () => {
    try {
      const token = getAccessToken();
      const res = await fetch(`${API_BASE}/api/v1/bookings/${booking.id}/voucher/pdf`, {
        headers: {
          Authorization: token ? `Bearer ${token}` : "",
          "X-Hotel-Id": activeHotelId ?? "",
        },
        credentials: "include",
      });
      if (!res.ok) {
        toast.error("Failed to generate voucher PDF");
        return;
      }
      const blob = await res.blob();
      const guestClean = (booking.primary_guest_name || "Guest")
        .replace(/[^\w\s-]/g, "")
        .trim()
        .replace(/\s+/g, "_");
      const filename = `Booking_Voucher_${voucherRef}_${guestClean}.pdf`;
      const pdfUrl = getAbsolutePublicUrl(`/voucher/${booking.id}`);
      const hotelAddr = hotel
        ? [hotel.address_line1, hotel.city, hotel.state].filter(Boolean).join(", ")
        : "";
      const roomList =
        booking.rooms?.map((r) => r.room_number).join(", ") || "Assigned at check-in";
      const nights =
        booking.check_in_date && booking.check_out_date
          ? Math.max(
              1,
              Math.round(
                (new Date(booking.check_out_date).getTime() -
                  new Date(booking.check_in_date).getTime()) /
                  86400000,
              ),
            )
          : undefined;

      const message = buildAdvanceBookingWhatsAppMessage({
        hotelName: hotel?.name || "Hotel Reservation",
        hotelPhone: hotel?.phone,
        hotelAddress: hotelAddr,
        guestName: booking.primary_guest_name || "Guest",
        guestPhone: booking.primary_guest_phone,
        voucherNumber: voucherRef,
        checkInDate: fmtApiDate(booking.check_in_date),
        checkInTime: booking.check_in_time,
        checkOutDate: fmtApiDate(booking.check_out_date),
        checkOutTime: booking.check_out_time,
        nights,
        roomNumbersOrType: roomList,
        adults: booking.adults,
        children: booking.children,
        totalEstimatedTariff: booking.total_amount,
        advancePaid,
        paymentMethod: payMethod,
        balanceDue: booking.due_amount,
        pdfUrl,
      });

      const shared = await sharePdfFileViaNative(
        blob,
        filename,
        `${hotel?.name || "Hotel"} Booking Voucher ${voucherRef}`,
        message,
      );
      if (!shared) {
        downloadPdfBlob(blob, filename);
        if (normalizeWhatsAppPhone(booking.primary_guest_phone)) {
          openWhatsAppToCustomer(booking.primary_guest_phone, message);
        } else {
          setWaDialogState({
            open: true,
            phone: booking.primary_guest_phone || "",
            guestName: booking.primary_guest_name,
            documentTitle: `Booking Voucher (${voucherRef})`,
            message,
          });
        }
      }
    } catch {
      toast.error("Failed to share voucher");
    }
  };

  return (
    <>
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="w-[calc(100vw-1rem)] sm:w-[calc(100vw-2rem)] sm:max-w-[860px] max-h-[92dvh] flex flex-col p-0 overflow-hidden gap-0 border border-slate-200 shadow-2xl">
        {/* Scoped print styles for crystal-clear A4 paper vouchers */}
        <style>{`
          @media print {
            @page {
              margin: 10mm 12mm;
              size: A4 portrait;
            }
            body, html {
              overflow: visible !important;
              height: auto !important;
              background: #ffffff !important;
            }
            [data-radix-portal],
            [data-radix-portal] > div,
            div[role="dialog"],
            div[role="dialog"] > div {
              position: static !important;
              transform: none !important;
              max-height: none !important;
              max-width: 100% !important;
              width: 100% !important;
              height: auto !important;
              overflow: visible !important;
              border: none !important;
              box-shadow: none !important;
              padding: 0 !important;
              margin: 0 !important;
              background: #ffffff !important;
            }
            body * { visibility: hidden !important; }
            #advance-voucher-print-area, #advance-voucher-print-area * { visibility: visible !important; }
            #advance-voucher-print-area {
              position: static !important;
              width: 100% !important;
              max-width: 100% !important;
              margin: 0 !important;
              padding: 0 !important;
              box-shadow: none !important;
              border: none !important;
              page-break-inside: avoid !important;
              background: #ffffff !important;
            }
          }
        `}</style>

        <DialogHeader className="p-3 sm:p-4 pb-2.5 sm:pb-3 pr-12 mb-0 border-b bg-muted/20 shrink-0">
          <div className="flex items-center gap-2 sm:gap-2.5 min-w-0">
            <div className="flex size-8 sm:size-9 items-center justify-center rounded-lg bg-navy-900 text-white shadow-sm shrink-0">
              <FileCheck className="size-4" />
            </div>
            <div className="min-w-0">
              <DialogTitle className="text-sm sm:text-base font-bold text-navy-900 leading-snug">
                Advance Booking Confirmation & Receipt Voucher
              </DialogTitle>
              <p className="text-[11px] sm:text-xs text-muted-foreground truncate sm:whitespace-normal">
                Statutory payment proof under CGST Act Sec 31(3)(d)
              </p>
            </div>
          </div>
        </DialogHeader>

        {/* Printable Voucher Paper */}
        <div
          className="flex-1 overflow-y-auto overflow-x-hidden p-3.5 sm:p-8 space-y-4 sm:space-y-5 bg-white min-h-0 print:p-0 print:space-y-4"
          id="advance-voucher-print-area"
          ref={printRef}
        >
          {/* Header with Hotel Branding */}
          <div className="flex flex-col sm:flex-row justify-between items-start gap-2.5 sm:gap-4 border-b pb-3.5 sm:pb-4 print:flex-row print:justify-between">
            <div className="space-y-0.5 sm:space-y-1 min-w-0">
              <h2 className="text-lg sm:text-2xl font-bold tracking-tight text-navy-900 break-words">
                {hotel?.name || "Hotel Reservation"}
              </h2>
              <div className="text-[11px] sm:text-xs text-muted-foreground space-y-0.5">
                {hotel?.address_line1 && <p className="break-words">{hotel.address_line1}</p>}
                {(hotel?.city || hotel?.state) && (
                  <p>
                    {[hotel.city, hotel.state, hotel.postal_code]
                      .filter(Boolean)
                      .join(", ")}
                  </p>
                )}
                {hotel?.phone && (
                  <p className="flex items-center gap-1.5 pt-0.5">
                    <Phone className="size-3 shrink-0" /> {hotel.phone}
                  </p>
                )}
                {gstin && (
                  <p className="pt-0.5 font-semibold tracking-wide text-foreground">
                    GSTIN: <span className="text-navy-900">{gstin}</span>
                  </p>
                )}
              </div>
            </div>

            <div className="flex sm:flex-col items-center sm:items-end justify-between w-full sm:w-auto gap-1.5 shrink-0 pt-2 sm:pt-0 border-t sm:border-0 border-slate-100 print:border-0">
              <div className="inline-flex items-center gap-1.5 rounded-full bg-emerald-100/90 text-emerald-800 px-2.5 sm:px-3.5 py-0.5 sm:py-1 text-[11px] sm:text-xs font-semibold">
                <CheckCircle2 className="size-3 sm:size-3.5" />
                Confirmed Reservation
              </div>
              <div className="text-right text-[11px] sm:text-xs text-muted-foreground">
                <p>Voucher Ref: <span className="font-semibold tracking-wide text-foreground">{voucherRef}</span></p>
                <p>Date: <span className="font-medium text-foreground">{fmtApiDate(booking.created_at)}</span></p>
              </div>
            </div>
          </div>

          {/* Guest and Stay Details Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4 rounded-xl border border-slate-200 bg-slate-50/60 p-3 sm:p-4 text-xs print:grid-cols-2">
            <div className="space-y-1.5 sm:space-y-2 min-w-0">
              <span className="font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5 text-micro">
                <User className="size-3.5 text-navy-800 shrink-0" /> Guest Information
              </span>
              <p className="font-bold text-sm text-navy-900 break-words">
                {booking.primary_guest_name || "—"}
              </p>
              <p className="text-muted-foreground text-[11px] sm:text-xs">
                Mobile: <span className="font-medium text-foreground">{booking.primary_guest_phone || "—"}</span>
              </p>
              <p className="text-muted-foreground text-[11px] sm:text-xs">
                Occupancy: <span className="font-medium text-foreground">{booking.adults} Adults{booking.children ? `, ${booking.children} Children` : ""}</span>
              </p>
              {booking.guest_type && (
                <p className="text-muted-foreground text-[11px] sm:text-xs">
                  Guest Type: <span className="font-medium text-foreground capitalize">{booking.guest_type}</span>
                </p>
              )}
              {booking.primary_guest_id && (booking.primary_guest_id_proof_type || booking.primary_guest_id_last4) && (
                <div className="text-muted-foreground text-[11px] sm:text-xs flex flex-wrap items-center gap-1.5">
                  <span>{booking.primary_guest_id_proof_type || "ID Number"}:</span>
                  <GuestIdNumberDisplay
                    guestId={booking.primary_guest_id}
                    idLast4={booking.primary_guest_id_last4}
                    idProofType={booking.primary_guest_id_proof_type}
                  />
                </div>
              )}
            </div>

            <div className="space-y-1.5 sm:space-y-2 pt-2.5 sm:pt-0 border-t sm:border-0 border-slate-200/70 min-w-0 print:border-0">
              <span className="font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5 text-micro">
                <Calendar className="size-3.5 text-navy-800 shrink-0" /> Stay Period & Rooms
              </span>
              <div className="flex items-center justify-between text-[11px] sm:text-xs">
                <span className="text-muted-foreground">Check-in:</span>
                <span className="font-semibold text-foreground">
                  {fmtApiDate(booking.check_in_date)}
                  {booking.check_in_time ? ` @ ${booking.check_in_time}` : ""}
                </span>
              </div>
              <div className="flex items-center justify-between text-[11px] sm:text-xs">
                <span className="text-muted-foreground">Check-out:</span>
                <span className="font-semibold text-foreground">
                  {fmtApiDate(booking.check_out_date)}
                  {booking.check_out_time ? ` @ ${booking.check_out_time}` : ""}
                </span>
              </div>
              <div className="flex items-center justify-between text-[11px] sm:text-xs">
                <span className="text-muted-foreground flex items-center gap-1">
                  <BedDouble className="size-3 text-muted-foreground shrink-0" /> Room(s):
                </span>
                <span className="font-semibold text-navy-900">
                  {booking.rooms?.map((r) => r.room_number).join(", ") || "Assigned on arrival"}
                </span>
              </div>
            </div>
          </div>

          {/* Financial Breakdown Table */}
          <div className="rounded-xl border border-slate-200 overflow-hidden shadow-xs">
            <table className="w-full text-xs">
              <thead className="bg-slate-100/70 border-b border-slate-200">
                <tr>
                  <th className="py-2 sm:py-2.5 px-3 sm:px-4 text-left font-semibold text-muted-foreground text-[11px] sm:text-xs">
                    Description
                  </th>
                  <th className="py-2 sm:py-2.5 px-3 sm:px-4 text-right font-semibold text-muted-foreground text-[11px] sm:text-xs whitespace-nowrap">
                    Amount (INR)
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                <tr>
                  <td className="py-2 sm:py-2.5 px-3 sm:px-4 min-w-0">
                    <p className="font-medium text-foreground text-[11px] sm:text-xs">Estimated Accommodation Charges</p>
                    <p className="text-muted-foreground text-[10px] sm:text-micro">
                      {booking.rooms?.length ?? 1} Room(s) • Final taxes calculated upon check-out
                    </p>
                  </td>
                  <td className="py-2 sm:py-2.5 px-3 sm:px-4 text-right font-semibold tabular-nums text-foreground text-xs sm:text-sm whitespace-nowrap">
                    {fmtINR(booking.total_amount)}
                  </td>
                </tr>

                <tr className="bg-emerald-50/60">
                  <td className="py-2 sm:py-2.5 px-3 sm:px-4 min-w-0">
                    <p className="font-medium text-emerald-950 text-[11px] sm:text-xs">
                      Advance Payment Received
                    </p>
                    <p className="text-emerald-700 text-[10px] sm:text-micro break-words">
                      Mode: {payMethod.toUpperCase()} • Receipt Voucher under Sec 31(3)(d) CGST Act
                    </p>
                  </td>
                  <td className="py-2 sm:py-2.5 px-3 sm:px-4 text-right font-bold tabular-nums text-emerald-700 text-xs sm:text-sm whitespace-nowrap">
                    −{fmtINR(advancePaid)}
                  </td>
                </tr>

                <tr className="bg-slate-100/70 font-semibold border-t border-slate-200">
                  <td className="py-2 sm:py-2.5 px-3 sm:px-4 text-navy-900 font-bold text-[11px] sm:text-xs">
                    Balance Payable at Check-in
                  </td>
                  <td className="py-2 sm:py-2.5 px-3 sm:px-4 text-right tabular-nums text-xs sm:text-sm font-bold text-navy-900 whitespace-nowrap">
                    {fmtINR(booking.due_amount)}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          {specialReq && (
            <div className="rounded-lg border border-slate-200 bg-slate-50/80 px-3 py-2.5 text-xs">
              <p className="font-semibold uppercase tracking-wider text-muted-foreground text-micro">
                Special Instructions
              </p>
              <p className="mt-1 text-foreground whitespace-pre-wrap break-words">{specialReq}</p>
            </div>
          )}

          {/* Statutory Disclosure & Signature */}
          <div className="space-y-3 sm:space-y-4 pt-1">
            <div className="rounded-lg border border-amber-300/80 bg-amber-50/50 p-2.5 sm:p-3 text-[10px] sm:text-micro text-amber-950 flex items-start gap-2 sm:gap-2.5">
              <ShieldCheck className="size-3.5 sm:size-4 shrink-0 text-amber-700 mt-0.5" />
              <div>
                <p className="font-bold">GST Statutory Compliance Note:</p>
                <p className="mt-0.5 leading-relaxed text-amber-900/90 text-[10px] sm:text-micro">
                  In compliance with Section 31(3)(d) of the CGST Act, 2017, this document is a
                  Receipt Voucher acknowledging advance consideration. Final Tax Invoice with
                  detailed HSN/SAC and GST breakdown will be issued upon check-out when the
                  hospitality service is rendered.
                </p>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row justify-between items-start sm:items-end gap-3 sm:gap-0 pt-3 sm:pt-4 border-t border-slate-200 text-[10px] sm:text-micro text-muted-foreground print:flex-row print:justify-between">
              <div>
                <p className="font-medium text-foreground">Generated by DigitalMyHotels Operations Desk</p>
                <p>{new Date().toLocaleString("en-IN")}</p>
              </div>
              <div className="text-left sm:text-center self-end sm:self-auto">
                <div className="h-6 sm:h-8 border-b border-muted-foreground/30 w-32 sm:w-40 mb-1" />
                <p className="font-medium text-foreground">Authorized Signatory</p>
              </div>
            </div>
          </div>
        </div>

        {/* Action Controls Bar */}
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between p-3 sm:p-4 pb-[max(0.75rem,env(safe-area-inset-bottom,0px))] sm:pb-4 border-t bg-muted/20 shrink-0">
          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 w-full sm:w-auto min-w-0">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleCopy}
              className="gap-1.5 text-xs h-auto min-h-9 py-1.5 px-2.5 sm:px-3 flex-1 min-w-[124px] sm:flex-initial sm:w-auto whitespace-normal text-center leading-tight"
            >
              {copied ? <Check className="size-3.5 text-emerald-600 shrink-0" /> : <Copy className="size-3.5 shrink-0" />}
              <span>{copied ? "Copied" : "Copy Details"}</span>
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleWhatsApp}
              className="gap-1.5 text-emerald-700 hover:text-emerald-800 text-xs h-auto min-h-9 py-1.5 px-2.5 sm:px-3 flex-1 min-w-[128px] sm:flex-initial sm:w-auto whitespace-normal text-center leading-tight"
            >
              <Share2 className="size-3.5 shrink-0" />
              <span>WhatsApp Guest</span>
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleShareNative}
              className="gap-1.5 text-xs h-auto min-h-9 py-1.5 px-2.5 sm:px-3 flex-1 min-w-[124px] sm:flex-initial sm:w-auto whitespace-normal text-center leading-tight"
              title="Attach PDF file to WhatsApp or apps"
            >
              <Share2 className="size-3.5 shrink-0" />
              <span>Share PDF File</span>
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleDownloadPdf}
              className="gap-1.5 text-xs h-auto min-h-9 py-1.5 px-2.5 sm:px-3 flex-1 min-w-[124px] sm:flex-initial sm:w-auto whitespace-normal text-center leading-tight"
            >
              <Download className="size-3.5 shrink-0" />
              <span>Download PDF</span>
            </Button>
          </div>

          <div className="flex items-center gap-2 w-full sm:w-auto sm:ml-auto">
            <Button
              type="button"
              size="sm"
              onClick={onClose}
              className="bg-navy-900 text-white hover:bg-navy-800 text-xs h-9 px-4 w-full sm:w-auto"
            >
              Done
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>

    <WhatsAppPhoneDialog
      open={waDialogState.open}
      onClose={() => setWaDialogState((prev) => ({ ...prev, open: false }))}
      initialPhone={waDialogState.phone}
      guestName={waDialogState.guestName}
      documentTitle={waDialogState.documentTitle}
      message={waDialogState.message}
    />
  </>
  );
}
