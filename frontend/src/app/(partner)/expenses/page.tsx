"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { CalendarDays, CalendarRange, Download, ListChecks, Paperclip, Plus, Wallet, X as XIcon } from "lucide-react";
import { fmtApiDate, fmtINR, localToday } from "@/lib/formatting";
import { PartnerHeader } from "@/components/layout/partner-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DatePicker } from "@/components/ui/date-picker";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { StatCard, StatCardGrid } from "@/components/ui/stat-card";
import { DataTable } from "@/components/ui/data-table";
import { DEFAULT_PAGE_SIZE, PaginationFooter } from "@/components/ui/pagination-footer";
import { FilterBar } from "@/components/ui/filter-bar";
import {
  PERIODS,
  periodRange,
  SegmentedChips,
  type Period,
} from "@/components/ui/segmented-chips";
// TableBody and TableRow used inside DataTable children
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { TableCell, TableRow } from "@/components/ui/table";
import { StatusBadge } from "@/components/feedback/status-badge";
import { useApi } from "@/lib/api/use-api";
import { useAuth } from "@/lib/auth/auth-context";
import { API_BASE, ApiError, apiUpload } from "@/lib/api/client";
import { getAccessToken } from "@/lib/auth/session";
import { compressReceipt } from "@/lib/compress-image";
import { useImageEditor } from "@/components/media/image-editor";
import { ConfirmDialog, useConfirmDialog } from "@/components/ui/confirm-dialog";
import { PERMISSIONS } from "@/lib/permissions";
import { sanitizePhone, liveNameCase } from "@/lib/input-discipline";
import type { ListOut } from "@/types/hotel";
import type {
  ExpenseCategoryOut,
  ExpenseOut,
  ExpenseSummaryOut,
  RecurringExpenseOut,
} from "@/types/money";
import { RequirePermission } from "@/components/auth/require-permission";
import { RequireAccessMode } from "@/components/auth/require-access-mode";

interface VendorOut {
  id: string;
  name: string;
  phone: string | null;
  gstin: string | null;
  is_active: boolean;
}

// Time-period chips above the stat cards — shared platform pattern.

const TONE: Record<string, "neutral" | "info" | "success" | "danger" | "warning"> = {
  draft: "neutral",
  submitted: "info",
  approved: "success",
  paid: "success",
  rejected: "danger",
};

function ExpensesContent() {
  const t = useTranslations("expenses");
  const tn = useTranslations("nav");
  const tc = useTranslations("common");
  const api = useApi();
  const { activeHotelId, can } = useAuth();
  const queryClient = useQueryClient();
  const searchParams = useSearchParams();
  const router = useRouter();
  const urlQuery = searchParams.get("q") ?? "";
  const [rejectTarget, setRejectTarget] = useState<string | null>(null);
  const rejectConfirm = useConfirmDialog();
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [filterCategoryId, setFilterCategoryId] = useState("");
  const [filterMethod, setFilterMethod] = useState("");
  const [search, setSearch] = useState(urlQuery);
  const [debouncedSearch, setDebouncedSearch] = useState(urlQuery);
  // Which time-period chip is active; null = manual dates entered.
  const [period, setPeriod] = useState<Period | null>("all");
  const [page, setPage] = useState(1);

  useEffect(() => {
    if (!search) {
      setDebouncedSearch("");
      return;
    }
    const timer = setTimeout(() => setDebouncedSearch(search), 250);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    if (urlQuery !== search) {
      setSearch(urlQuery);
      setDebouncedSearch(urlQuery);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only respond to external URL changes
  }, [urlQuery]);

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
    router.replace(qs ? `/expenses?${qs}` : "/expenses", { scroll: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- router identity is stable
  }, [debouncedSearch]);

  const selectPeriod = (p: Period) => {
    setPeriod(p);
    const { from, to } = periodRange(p);
    setFromDate(from);
    setToDate(to);
    setPage(1);
  };
  // Manual date edits deselect the chips.
  const setFromDateManual = (v: string) => {
    setFromDate(v);
    setPeriod(null);
    setPage(1);
  };
  const setToDateManual = (v: string) => {
    setToDate(v);
    setPeriod(null);
    setPage(1);
  };

  const trimmedSearch = debouncedSearch.trim();

  useEffect(() => {
    setPage(1);
  }, [fromDate, toDate, filterCategoryId, filterMethod, trimmedSearch]);

  const filterQs = [
    fromDate && `from_date=${fromDate}`,
    toDate && `to_date=${toDate}`,
    filterCategoryId && `category_id=${filterCategoryId}`,
    filterMethod && `payment_method=${filterMethod}`,
    trimmedSearch && `q=${encodeURIComponent(trimmedSearch)}`,
  ]
    .filter(Boolean)
    .join("&");

  const categories = useQuery({
    queryKey: ["expense-categories", activeHotelId],
    queryFn: () => api<ExpenseCategoryOut[]>("/api/v1/expenses/categories"),
    enabled: !!activeHotelId && can(PERMISSIONS.expensesCreate),
  });

  // Stat cards follow the active date window (time chips / manual dates) so
  // they always mirror the filtered ledger below (client 09/2026).
  const summaryQs = [
    fromDate && `from_date=${fromDate}`,
    toDate && `to_date=${toDate}`,
  ]
    .filter(Boolean)
    .join("&");
  const summary = useQuery({
    // Prefixed with ["expenses", hotelId] so invalidate() refreshes it too.
    queryKey: ["expenses", activeHotelId, "summary", summaryQs],
    queryFn: () =>
      api<ExpenseSummaryOut>(`/api/v1/expenses/summary${summaryQs ? `?${summaryQs}` : ""}`),
    enabled: !!activeHotelId,
  });

  const expenses = useQuery({
    queryKey: ["expenses", activeHotelId, filterQs, page],
    queryFn: () =>
      api<ListOut<ExpenseOut>>(
        `/api/v1/expenses?limit=${DEFAULT_PAGE_SIZE}&offset=${(page - 1) * DEFAULT_PAGE_SIZE}${filterQs ? `&${filterQs}` : ""}`,
      ),
    enabled: !!activeHotelId,
    placeholderData: keepPreviousData,
  });

  useEffect(() => {
    if (expenses.data === undefined) return;
    const total = expenses.data.total ?? 0;
    const totalPages = Math.max(1, Math.ceil(total / DEFAULT_PAGE_SIZE));
    if (page > totalPages) setPage(totalPages);
  }, [expenses.data, page]);
  const recurring = useQuery({
    queryKey: ["recurring", activeHotelId],
    queryFn: () => api<RecurringExpenseOut[]>("/api/v1/expenses/recurring"),
    enabled: !!activeHotelId,
  });

  // Vendors are loaded once and used both in the Add form and the table's
  // Vendor Name column (client 9-10 issue #10: vendor name missing from table).
  const allVendors = useQuery({
    queryKey: ["expense-vendors", activeHotelId],
    queryFn: () => api<VendorOut[]>("/api/v1/expenses/vendors"),
    enabled: !!activeHotelId,
    staleTime: 60_000, // reduced so invalidation takes effect quickly
  });
  // Vendor detail modal (client 15/09: "Vendor Detail show in Modal popup").
  const [vendorDetail, setVendorDetail] = useState<VendorOut | null>(null);

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["expenses", activeHotelId] });
    queryClient.invalidateQueries({ queryKey: ["recurring", activeHotelId] });
    // Refresh vendor list so newly-added vendors appear in the dropdown
    // immediately without requiring a page reload (client 17/09 report).
    queryClient.invalidateQueries({ queryKey: ["expense-vendors", activeHotelId] });
    queryClient.invalidateQueries({ queryKey: ["closing-today", activeHotelId] });
    queryClient.invalidateQueries({ queryKey: ["closings", activeHotelId] });
    queryClient.invalidateQueries({ queryKey: ["smart-dashboard", activeHotelId] });
  };

  const act = useMutation({
    mutationFn: ({ id, action, reason }: { id: string; action: string; reason?: string }) =>
      api(`/api/v1/expenses/${id}/${action}`, {
        method: "POST",
        body: reason ? { reason } : undefined,
      }),
    onSuccess: () => {
      toast.success(t("updated"));
      invalidate();
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : tc("error")),
  });

  const runRecurring = useMutation({
    mutationFn: () => api<ListOut<ExpenseOut>>("/api/v1/expenses/recurring/run", { method: "POST" }),
    onSuccess: (data) => {
      toast.success(t("recurringGenerated", { count: data.total }));
      invalidate();
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : tc("error")),
  });

  const [isExporting, setIsExporting] = useState(false);

  const exportCsv = async () => {
    try {
      setIsExporting(true);
      const token = getAccessToken();
      const qs = filterQs ? `?${filterQs}` : "";
      const res = await fetch(
        `${API_BASE}/api/v1/expenses/export.csv${qs}`,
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
      a.download = `expenses-${localToday()}.csv`;
      a.click();
      URL.revokeObjectURL(url);
      toast.success(tc("exportSuccess"));
    } catch {
      toast.error(tc("error"));
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <>
      <PartnerHeader title={t("title")} subtitle={tn("property")} />
      <main className="flex-1 overflow-y-auto p-4 sm:p-6">
        <div className="mb-4 flex flex-wrap justify-end gap-2">
          <Button
            variant="outline"
            className="h-[42px] rounded-md border-input bg-card px-3.5 font-medium shadow-xs hover:bg-muted"
            onClick={() => void exportCsv()}
            disabled={isExporting}
          >
            <Download className="mr-2 size-4" aria-hidden />
            {isExporting ? tc("loading") : tc("exportCsv")}
          </Button>
          {can(PERMISSIONS.expensesApprove) && (
            <>
              {/* Client 09/2026: 42px styled header actions (were bare 32px) */}
              <AddVendorDialog onDone={invalidate} />
              <AddRecurringDialog onDone={invalidate} />
              <Button
                variant="outline"
                className="h-[42px] rounded-md border-input bg-white px-3.5 font-medium"
                onClick={() => runRecurring.mutate()}
              >
                {t("runRecurring")}
              </Button>
            </>
          )}
        </div>

        {/* Time-period chips (per Figma) — set the from/to filter dates */}
        <SegmentedChips
          className="mb-4"
          options={PERIODS.map((p) => ({ value: p, label: t(`period_${p}`) }))}
          value={period}
          onChange={selectPeriod}
        />

        {/* Stat cards — 6 per Figma: Total / Pending / Month / Cash / UPI / Entries */}
        <StatCardGrid className="mb-4" cols={6}>
          <StatCard
            label={t("statTotal")}
            value={fmtINR(summary.data?.total_amount ?? 0)}
            subtitle={t("subApprovedPaid")}
            icon={Wallet}
            tone="navy"
            isLoading={summary.isLoading}
          />
          <StatCard
            label={t("statPending")}
            value={fmtINR(summary.data?.pending_amount ?? 0)}
            subtitle={t("subAwaitingApproval")}
            icon={CalendarDays}
            tone="amber"
            isLoading={summary.isLoading}
          />
          <StatCard
            label={t("statMonth")}
            value={fmtINR(summary.data?.month_amount ?? 0)}
            subtitle={t("subThisMonth")}
            icon={CalendarRange}
            tone="gold"
            isLoading={summary.isLoading}
          />
          {/* CASH / UPI breakdown — client Figma 09/2026 */}
          <StatCard
            label={t("mode_cash")}
            value={fmtINR(summary.data?.cash_amount ?? 0)}
            subtitle={t("paidByCash")}
            icon={Wallet}
            tone="gold"
            isLoading={summary.isLoading}
          />
          <StatCard
            label={t("mode_upi")}
            value={fmtINR(summary.data?.upi_amount ?? 0)}
            subtitle={t("paidByUpi")}
            icon={Wallet}
            tone="info"
            isLoading={summary.isLoading}
          />
          {/* Credit/Debit Card + Others (client 15/09) */}
          <StatCard
            label={t("mode_card")}
            value={fmtINR(summary.data?.card_amount ?? 0)}
            subtitle={t("paidByCardSub")}
            icon={Wallet}
            tone="danger"
            isLoading={summary.isLoading}
          />
          <StatCard
            label={t("mode_other")}
            value={fmtINR(summary.data?.other_amount ?? 0)}
            subtitle={t("subOtherModes")}
            icon={Wallet}
            tone="navy"
            isLoading={summary.isLoading}
          />
          <StatCard
            label={t("statEntries")}
            value={String(summary.data?.entries ?? 0)}
            subtitle={t("subAllEntries")}
            icon={ListChecks}
            tone="navy2"
            isLoading={summary.isLoading}
          />
        </StatCardGrid>

        {/* Inline add-expense card (replaces the old dialog, per Figma) */}
        {can(PERMISSIONS.expensesCreate) && <InlineAddExpense onDone={invalidate} />}

        {/* Ledger filters */}
        <FilterBar
          className="mb-4"
          fromDate={fromDate}
          onFromDateChange={setFromDateManual}
          fromLabel={t("fromDate")}
          toDate={toDate}
          onToDateChange={setToDateManual}
          toLabel={t("toDate")}
          selectValue={filterCategoryId}
          onSelectChange={setFilterCategoryId}
          selectOptions={(categories.data ?? []).map((c) => ({ value: c.id, label: c.name }))}
          selectPlaceholder={t("allCategories")}
          selectLabel={t("category")}
          select2Value={filterMethod}
          onSelect2Change={setFilterMethod}
          select2Options={FILTER_MODES.map((m) => ({ value: m, label: t(`mode_${m}`) }))}
          select2Placeholder={t("allMethods")}
          select2Label={t("paymentMode")}
          searchValue={search}
          onSearchChange={setSearch}
          searchPlaceholder={t("searchPlaceholder")}
          hasActiveFilters={!!(fromDate || toDate || filterCategoryId || filterMethod || search)}
          onClear={() => {
            setFromDate("");
            setToDate("");
            setFilterCategoryId("");
            setFilterMethod("");
            setSearch("");
            setPeriod("all");
            setPage(1);
          }}
        />

        <DataTable
          darkHeader
          isLoading={expenses.isLoading}
          isError={expenses.isError}
          onRetry={() => expenses.refetch()}
          isEmpty={expenses.data?.items.length === 0}
          emptyTitle={t("noExpenses")}
          columns={[
            t("expenseDate"),
            t("amount"),
            t("description"),
            t("vendorName"),
            t("paymentMode"),
            t("statusCol"),
            tc("actions"),
          ]}
        >
          {expenses.data?.items.map((ex) => (
            <TableRow key={ex.id}>
              <TableCell>{fmtApiDate(ex.expense_date)}</TableCell>
              <TableCell className="tabular-nums">{fmtINR(ex.amount)}</TableCell>
              <TableCell>{ex.description ?? "—"}</TableCell>
              <TableCell className="text-muted-foreground">
                {/* Vendor detail modal on click (client 15/09: "Vendor Detail
                    show in Modal popup") */}
                {(() => {
                  const vendor = allVendors.data?.find((v) => v.id === ex.vendor_id);
                  if (!vendor) return "—";
                  return (
                    <button
                      type="button"
                      className="underline decoration-dotted underline-offset-2 hover:text-foreground"
                      onClick={() => setVendorDetail(vendor)}
                    >
                      {vendor.name}
                    </button>
                  );
                })()}
              </TableCell>
              <TableCell>
                {FILTER_MODES.includes(ex.payment_method)
                  ? t(`mode_${ex.payment_method}`)
                  : ex.payment_method === "card"
                    ? t("mode_card")
                    : ex.payment_method}
              </TableCell>
              <TableCell>
                <StatusBadge tone={TONE[ex.status] ?? "neutral"}>
                  {t(`status_${ex.status}`)}
                </StatusBadge>
              </TableCell>
              <TableCell>
                <div className="flex items-center gap-1.5 whitespace-nowrap">
                  {ex.has_attachment && <ViewReceiptButton expenseId={ex.id} />}
                  {ex.status === "draft" && can(PERMISSIONS.expensesCreate) && (
                    <Button size="sm" variant="outline" onClick={() => act.mutate({ id: ex.id, action: "submit" })}>
                      {t("submit")}
                    </Button>
                  )}
                  {ex.status === "submitted" && can(PERMISSIONS.expensesApprove) && (
                    <>
                      <Button size="sm" onClick={() => act.mutate({ id: ex.id, action: "approve" })}>
                        {t("approve")}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          setRejectTarget(ex.id);
                          rejectConfirm.show();
                        }}
                      >
                        {t("reject")}
                      </Button>
                    </>
                  )}
                  {ex.status === "approved" && can(PERMISSIONS.expensesApprove) && (
                    <Button size="sm" onClick={() => act.mutate({ id: ex.id, action: "mark-paid" })}>
                      {t("markPaid")}
                    </Button>
                  )}
                </div>
              </TableCell>
            </TableRow>
          ))}
        </DataTable>
        {expenses.data && expenses.data.total > DEFAULT_PAGE_SIZE && (
          <div className="mt-2 rounded-lg border bg-card">
            <PaginationFooter
              page={page}
              total={expenses.data.total}
              pageSize={DEFAULT_PAGE_SIZE}
              onPageChange={setPage}
            />
          </div>
        )}
        {recurring.data && recurring.data.length > 0 && (
          <p className="mt-4 text-sm text-muted-foreground">
            {t("recurring")}: {recurring.data.map((r) => `${r.name} (${FILTER_MODES.includes(r.payment_method) ? t(`mode_${r.payment_method}`) : r.payment_method === "card" ? t("mode_card") : r.payment_method || t("mode_cash")})`).join(", ")}
          </p>
        )}

        <ConfirmDialog
          open={rejectConfirm.open}
          title={t("reject")}
          requireText
          textLabel={t("rejectReason")}
          textPlaceholder={t("rejectReason")}
          confirmLabel={t("reject")}
          confirmVariant="destructive"
          isPending={act.isPending}
          onConfirm={(reason) => {
            if (rejectTarget) {
              act.mutate({ id: rejectTarget, action: "reject", reason });
              rejectConfirm.hide();
              setRejectTarget(null);
            }
          }}
          onCancel={() => {
            rejectConfirm.hide();
            setRejectTarget(null);
          }}
        />

        {/* Vendor detail modal (client 15/09) */}
        <Dialog open={!!vendorDetail} onOpenChange={(open) => !open && setVendorDetail(null)}>
          <DialogContent className="sm:max-w-sm">
            <DialogHeader>
              <DialogTitle>{t("vendorDetailTitle")}</DialogTitle>
            </DialogHeader>
            {vendorDetail && (
              <dl className="space-y-2 text-sm">
                <div className="flex justify-between gap-4">
                  <dt className="text-muted-foreground">{t("vendorName")}</dt>
                  <dd className="font-medium">{vendorDetail.name}</dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt className="text-muted-foreground">{t("vendorPhone")}</dt>
                  <dd className="font-medium tabular-nums">
                    {vendorDetail.phone ? (
                      <a href={`tel:${vendorDetail.phone}`} className="hover:underline">
                        {vendorDetail.phone}
                      </a>
                    ) : (
                      "—"
                    )}
                  </dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt className="text-muted-foreground">GSTIN</dt>
                  <dd className="font-medium">{vendorDetail.gstin ?? "—"}</dd>
                </div>
              </dl>
            )}
          </DialogContent>
        </Dialog>
      </main>
    </>
  );
}

function AddVendorDialog({ onDone }: { onDone: () => void }) {
  const t = useTranslations("expenses");
  const tc = useTranslations("common");
  const api = useApi();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [gstin, setGstin] = useState("");

  const mutation = useMutation({
    mutationFn: () =>
      api<VendorOut>("/api/v1/expenses/vendors", {
        method: "POST",
        body: { name, phone: phone || null, gstin: gstin || null },
      }),
    onSuccess: () => {
      toast.success(t("vendorCreated"));
      setOpen(false);
      setName("");
      setPhone("");
      setGstin("");
      onDone();
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : tc("error")),
  });

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger className="inline-flex h-[42px] items-center rounded-md border border-input bg-white px-3.5 text-sm font-medium transition-colors hover:bg-muted">
        {t("addVendor")}
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("addVendor")}</DialogTitle>
        </DialogHeader>
        <div className="grid gap-3">
          <div>
            <Label htmlFor="vendor-name">{t("vendorName")}</Label>
            <Input
              id="vendor-name"
              className="mt-1"
              value={name}
              onChange={(e) => setName(liveNameCase(e.target.value))}
            />
          </div>
          <div>
            <Label htmlFor="vendor-phone">{t("vendorPhone")}</Label>
            <Input id="vendor-phone" className="mt-1" value={phone} maxLength={10} inputMode="tel" onChange={(e) => setPhone(sanitizePhone(e.target.value))} />
          </div>
          <div>
            <Label htmlFor="vendor-gstin">GSTIN</Label>
            <Input id="vendor-gstin" className="mt-1" value={gstin} onChange={(e) => setGstin(e.target.value)} />
          </div>
        </div>
        <DialogFooter>
          <DialogClose className="inline-flex h-[42px] items-center rounded-lg bg-[#d1d1d1] px-5 text-sm font-medium text-foreground hover:bg-[#bebebe] transition-colors">
            {tc("cancel")}
          </DialogClose>
          <Button disabled={name.length < 2 || mutation.isPending} onClick={() => mutation.mutate()}>
            {t("addVendor")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Canonical payment modes — same list used by check-in, checkout, advance
 *  booking, and payments. Matches the backend CHECK constraint exactly
 *  (minus legacy 'card', which the UI no longer offers — client 09/2026). */
const PAYMENT_MODES = ["cash", "upi", "credit_card", "debit_card", "bank_transfer", "other"] as const;

/** Ledger filter uses the same canonical list. Legacy 'card' rows are
 *  still visible under "All Payment Modes" — they just can't be filtered
 *  individually (client found the extra 'Card' option confusing). */
const FILTER_MODES: string[] = [...PAYMENT_MODES];

function AddRecurringDialog({ onDone }: { onDone: () => void }) {
  const t = useTranslations("expenses");
  const tc = useTranslations("common");
  const api = useApi();
  const { activeHotelId } = useAuth();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [amount, setAmount] = useState("");
  const [frequency, setFrequency] = useState("monthly");
  // Interval in days — only used when frequency === "custom" (backend 1–365).
  const [customDays, setCustomDays] = useState("30");
  const [startDate, setStartDate] = useState(localToday);
  const [categoryId, setCategoryId] = useState("");
  const [paymentMethod, setPaymentMethod] = useState<string>("cash");

  const categories = useQuery({
    queryKey: ["expense-categories", activeHotelId],
    queryFn: () => api<ExpenseCategoryOut[]>("/api/v1/expenses/categories"),
    enabled: open && !!activeHotelId,
  });

  const mutation = useMutation({
    mutationFn: () =>
      api<RecurringExpenseOut>("/api/v1/expenses/recurring", {
        method: "POST",
        body: {
          name,
          amount,
          frequency,
          payment_method: paymentMethod,
          custom_interval_days:
            frequency === "custom" ? Number.parseInt(customDays, 10) || 30 : null,
          start_date: startDate,
          category_id: categoryId || null,
        },
      }),
    onSuccess: () => {
      toast.success(t("recurringCreated"));
      setOpen(false);
      setName("");
      setAmount("");
      setFrequency("monthly");
      setCustomDays("30");
      setStartDate(localToday());
      setCategoryId("");
      setPaymentMethod("cash");
      onDone();
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : tc("error")),
  });

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger className="inline-flex h-[42px] items-center rounded-md border border-input bg-white px-3.5 text-sm font-medium transition-colors hover:bg-muted">
        {t("addRecurring")}
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("addRecurring")}</DialogTitle>
        </DialogHeader>
        <div className="grid gap-3">
          <div>
            <Label htmlFor="rec-name">{t("name")}</Label>
            <Input id="rec-name" className="mt-1" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <Label htmlFor="rec-amount">{t("amount")}</Label>
              <Input id="rec-amount" className="mt-1" value={amount} onChange={(e) => setAmount(e.target.value)} />
            </div>
            <div>
              <Label htmlFor="rec-frequency">{t("frequency")}</Label>
              <select
                id="rec-frequency"
                className="mt-1 h-[42px] w-full rounded-md border border-input bg-white px-2.5 text-sm"
                value={frequency}
                onChange={(e) => setFrequency(e.target.value)}
              >
                {["monthly", "quarterly", "yearly", "custom"].map((f) => (
                  <option key={f} value={f}>
                    {t(`freq_${f}`)}
                  </option>
                ))}
              </select>
            </div>
          </div>
          {/* Custom interval — only for frequency === "custom" (backend 1–365 days) */}
          {frequency === "custom" && (
            <div>
              <Label htmlFor="rec-custom-days">{t("customIntervalDays")}</Label>
              <Input
                id="rec-custom-days"
                className="mt-1"
                type="number"
                min={1}
                max={365}
                value={customDays}
                onChange={(e) => setCustomDays(e.target.value)}
              />
            </div>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <Label htmlFor="rec-start">{t("startDate")}</Label>
              <DatePicker
                id="rec-start"
                className="mt-1"
                value={startDate}
                onChange={setStartDate}
              />
            </div>
            <div>
              <Label htmlFor="rec-category">{t("category")}</Label>
              <select
                id="rec-category"
                className="mt-1 h-[42px] w-full rounded-md border border-input bg-white px-2.5 text-sm"
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
              >
                <option value="">{t("selectCategory")}</option>
                {categories.data?.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div>
            <Label htmlFor="rec-payment-method">{t("paymentMode")}</Label>
            <select
              id="rec-payment-method"
              className="mt-1 h-[42px] w-full rounded-md border border-input bg-white px-2.5 text-sm"
              value={paymentMethod}
              onChange={(e) => setPaymentMethod(e.target.value)}
            >
              {PAYMENT_MODES.map((mode) => (
                <option key={mode} value={mode}>
                  {t(`mode_${mode}`)}
                </option>
              ))}
            </select>
          </div>
        </div>
        <DialogFooter>
          <DialogClose className="inline-flex h-[42px] items-center rounded-lg bg-[#d1d1d1] px-5 text-sm font-medium text-foreground hover:bg-[#bebebe] transition-colors">
            {tc("cancel")}
          </DialogClose>
          <Button
            disabled={name.length < 2 || !amount || mutation.isPending}
            onClick={() => mutation.mutate()}
          >
            {t("addRecurring")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Fetches the receipt with auth headers and opens it in a new tab. */
function ViewReceiptButton({ expenseId }: { expenseId: string }) {
  const t = useTranslations("expenses");
  const { activeHotelId } = useAuth();
  const [loading, setLoading] = useState(false);

  const openReceipt = async () => {
    setLoading(true);
    try {
      const headers: Record<string, string> = {};
      const token = getAccessToken();
      if (token) headers["Authorization"] = `Bearer ${token}`;
      if (activeHotelId) headers["X-Hotel-Id"] = activeHotelId;
      const res = await fetch(`${API_BASE}/api/v1/expenses/${expenseId}/attachment`, {
        headers,
        credentials: "include",
      });
      if (!res.ok) throw new Error(String(res.status));
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.target = "_blank";
      a.rel = "noopener";
      a.click();
      // Give the new tab time to load the blob before revoking.
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch {
      toast.error(t("receiptOpenFailed"));
    } finally {
      setLoading(false);
    }
  };

  return (
    <Button
      size="sm"
      variant="ghost"
      disabled={loading}
      onClick={openReceipt}
      aria-label={t("viewReceipt")}
      title={t("viewReceipt")}
    >
      <Paperclip className="size-3.5" aria-hidden />
    </Button>
  );
}

function InlineAddExpense({ onDone }: { onDone: () => void }) {
  const t = useTranslations("expenses");
  const tc = useTranslations("common");
  const api = useApi();
  const { activeHotelId } = useAuth();
  const { edit } = useImageEditor();
  const [amount, setAmount] = useState("");
  const [description, setDescription] = useState("");
  const [expenseDate, setExpenseDate] = useState(localToday);
  const [categoryId, setCategoryId] = useState("");
  const [paymentMethod, setPaymentMethod] = useState<string>("cash");
  const [vendorId, setVendorId] = useState("");
  const [receiptFile, setReceiptFile] = useState<File | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const categories = useQuery({
    queryKey: ["expense-categories", activeHotelId],
    queryFn: () => api<ExpenseCategoryOut[]>("/api/v1/expenses/categories"),
    enabled: !!activeHotelId,
  });

  const vendors = useQuery({
    queryKey: ["expense-vendors", activeHotelId],
    queryFn: () => api<VendorOut[]>("/api/v1/expenses/vendors"),
    enabled: !!activeHotelId,
  });

  const mutation = useMutation({
    mutationFn: async () => {
      const expense = await api<{ id: string }>("/api/v1/expenses", {
        method: "POST",
        body: {
          amount,
          description: description || null,
          expense_date: expenseDate,
          category_id: categoryId || null,
          vendor_id: vendorId || null,
          payment_method: paymentMethod,
          submit: true,
        },
      });
      // The expense is created either way — a failed upload must not undo it,
      // so surface upload errors as a separate toast instead of failing the mutation.
      if (receiptFile) {
        try {
          const upload =
            receiptFile.type === "application/pdf"
              ? receiptFile
              : await compressReceipt(receiptFile);
          const form = new FormData();
          form.append("file", upload);
          await apiUpload(`/api/v1/expenses/${expense.id}/attachment`, form, {
            method: "PUT",
            hotelId: activeHotelId ?? undefined,
          });
        } catch (err) {
          // Keep the "expense saved" context AND the API's specific reason.
          toast.error(
            err instanceof ApiError
              ? `${t("receiptUploadFailed")} — ${err.message}`
              : t("receiptUploadFailed"),
          );
        }
      }
      return expense;
    },
    onSuccess: () => {
      toast.success(t("created"));
      setAmount("");
      setDescription("");
      setExpenseDate(localToday());
      setCategoryId("");
      setPaymentMethod("cash");
      setVendorId("");
      setReceiptFile(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
      onDone();
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : tc("error")),
  });

  return (
    <section className="mb-4 rounded-lg border bg-card p-4">
      <h2 className="mb-3 text-sm font-semibold">{t("addExpense")}</h2>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6 [&>div]:min-w-0">
        <div>
          <Label htmlFor="exp-date">{t("expenseDate")}</Label>
          <DatePicker id="exp-date" className="mt-1" value={expenseDate} onChange={setExpenseDate} />
        </div>
        <div>
          <Label htmlFor="exp-category">{t("category")}</Label>
          <select
            id="exp-category"
            className="mt-1 h-[42px] w-full rounded-lg border border-input bg-transparent px-2.5 text-sm"
            value={categoryId}
            onChange={(e) => setCategoryId(e.target.value)}
          >
            <option value="">{t("selectCategory")}</option>
            {categories.data?.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <Label htmlFor="exp-description">{t("description")}</Label>
          <Input
            id="exp-description"
            className="mt-1"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </div>
        <div>
          <Label htmlFor="exp-amount">{t("amount")}</Label>
          <Input
            id="exp-amount"
            className="mt-1"
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
        </div>
        <div>
          <Label htmlFor="exp-method">{t("paymentMode")}</Label>
          <select
            id="exp-method"
            className="mt-1 h-[42px] w-full rounded-lg border border-input bg-transparent px-2.5 text-sm"
            value={paymentMethod}
            onChange={(e) => setPaymentMethod(e.target.value)}
          >
            {PAYMENT_MODES.map((mode) => (
              <option key={mode} value={mode}>
                {t(`mode_${mode}`)}
              </option>
            ))}
          </select>
        </div>
        <div>
          <Label htmlFor="exp-vendor">{t("paidTo")}</Label>
          <select
            id="exp-vendor"
            className="mt-1 h-[42px] w-full rounded-lg border border-input bg-transparent px-2.5 text-sm"
            value={vendorId}
            onChange={(e) => setVendorId(e.target.value)}
          >
            <option value="">{t("selectVendor")}</option>
            {vendors.data?.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </select>
        </div>
        <div className="col-span-2 md:col-span-3 xl:col-span-2">
          <Label htmlFor="exp-receipt">{t("receiptOptional")}</Label>
          <input
            id="exp-receipt"
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,application/pdf"
            className="mt-1 block w-full min-w-0 text-sm text-muted-foreground file:mr-3 file:h-[38px] file:rounded-md file:border file:border-input file:bg-white file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-foreground"
            onChange={(e) => {
              const f = e.target.files?.[0] ?? null;
              e.target.value = "";
              // PDFs bypass client-side compression, so enforce the backend's
              // 5 MB attachment cap here for an immediate, clear error instead
              // of a failed upload after the expense is already created.
              if (f && f.type === "application/pdf" && f.size > 5 * 1024 * 1024) {
                toast.error(t("receiptTooLarge"));
                setReceiptFile(null);
                return;
              }
              if (f && f.type.startsWith("image/")) {
                // "free" aspect — receipts come in all orientations; cropping to
                // a fixed ratio cuts the bottom of portrait or top of landscape
                // bills (client 9-10 issue #9: bill image cut when viewing).
                void edit(f, { aspect: "free", maxDimension: 1400 }).then((framed) => {
                  if (framed) setReceiptFile(framed);
                });
                return;
              }
              setReceiptFile(f);
            }}
          />
          {/* Show selected file name so staff confirm the right file was picked
              (client 9-10 issue #10: file name not displayed after upload). */}
          {receiptFile && (
            <p className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
              <span className="truncate max-w-xs">{receiptFile.name}</span>
              <button
                type="button"
                className="ml-1.5 inline-flex size-5 items-center justify-center rounded text-danger hover:opacity-70"
                onClick={() => setReceiptFile(null)}
                aria-label="Remove file"
              >
                <XIcon className="size-4" aria-hidden />
              </button>
            </p>
          )}
        </div>
      </div>
      <Button
        className="mt-4 w-full bg-gold-500 text-navy-900 hover:bg-gold-400"
        disabled={!amount || mutation.isPending}
        onClick={() => mutation.mutate()}
      >
        <Plus className="size-4" aria-hidden />
        {mutation.isPending ? tc("saving") : t("addExpense")}
      </Button>
    </section>
  );
}

export default function ExpensesPage() {
  return (
    <RequireAccessMode mode="checkin_expense">
      <RequirePermission permission={PERMISSIONS.expensesView}>
        {/* Suspense is required by Next.js App Router for useSearchParams() */}
        <Suspense fallback={<div className="flex-1 p-6"><Skeleton className="h-10 w-full" /></div>}>
          <ExpensesContent />
        </Suspense>
      </RequirePermission>
    </RequireAccessMode>
  );
}

