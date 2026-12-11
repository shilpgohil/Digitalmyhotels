"use client";

/**
 * Super Admin plan management (client 9-08 item 27).
 *
 * - Lists every plan with active/inactive state.
 * - Inline edit: name, price, duration, trial days.
 * - Activate / deactivate — a deactivated plan disappears from the renewal
 *   "Choose Plan" list but is never deleted (existing subscriptions keep it).
 */

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Eye, EyeOff, Pencil, Power, Search, SlidersHorizontal, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { apiFetch, ApiError } from "@/lib/api/client";
import { fmtINR } from "@/lib/formatting";
import type { PlanHotelVisibilityOut, SubscriptionPlanOut } from "@/types/money";

export default function AdminPlansPage() {
  const t = useTranslations("admin");
  const tc = useTranslations("common");
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<SubscriptionPlanOut | null>(null);
  const [visibilityTarget, setVisibilityTarget] = useState<SubscriptionPlanOut | null>(null);

  const plans = useQuery({
    queryKey: ["admin-plans", "all"],
    queryFn: () =>
      apiFetch<SubscriptionPlanOut[]>("/api/v1/super-admin/plans?include_inactive=true"),
  });

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["admin-plans"] });
    queryClient.invalidateQueries({ queryKey: ["admin-plan-visibility"] });
    queryClient.invalidateQueries({ queryKey: ["subscription-plans"] });
    queryClient.invalidateQueries({ queryKey: ["subscription-me"] });
  };

  const toggleMutation = useMutation({
    mutationFn: (plan: SubscriptionPlanOut) =>
      apiFetch<SubscriptionPlanOut>(`/api/v1/super-admin/plans/${plan.id}`, {
        method: "PATCH",
        body: { is_active: !plan.is_active },
      }),
    onSuccess: (updated) => {
      toast.success(updated.is_active ? t("planActivated") : t("planDeactivated"));
      invalidate();
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : tc("error")),
  });

  return (
    <main className="p-4 space-y-6 sm:p-6">
      <div>
        <p className="text-micro font-semibold uppercase tracking-widest text-gold-600">
          {t("portal")}
        </p>
        <h1 className="text-xl font-bold text-foreground sm:text-2xl">{t("plans")}</h1>
      </div>
      <div>
        {plans.isLoading && (
          <div className="grid gap-3 md:grid-cols-2">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-40 rounded-lg" />
            ))}
          </div>
        )}
        {plans.isError && (
          <p className="p-8 text-center text-sm text-danger">
            {plans.error instanceof ApiError ? plans.error.message : tc("error")}{" "}
            <button type="button" className="underline" onClick={() => plans.refetch()}>
              {tc("retry")}
            </button>
          </p>
        )}
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {plans.data?.map((p) => (
            <div
              key={p.id}
              className={`rounded-lg border bg-card p-5 ${p.is_active ? "" : "opacity-60"}`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-display text-xl capitalize">{p.name}</p>
                  {/* First letter uppercase (client 09/2026 common change) */}
                  <p className="mt-1 text-sm text-muted-foreground capitalize">{p.code}</p>
                </div>
                <div className="flex flex-wrap items-center justify-end gap-1.5 shrink-0">
                  <span
                    className={`rounded-full px-2 py-0.5 text-label font-semibold ${
                      (p.hidden_hotel_count ?? 0) === 0
                        ? "bg-muted text-muted-foreground"
                        : "bg-warning-bg text-warning"
                    }`}
                  >
                    {(p.hidden_hotel_count ?? 0) === 0
                      ? t("visibilityAllHotels")
                      : t("visibilityHiddenCount", { count: p.hidden_hotel_count ?? 0 })}
                  </span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-label font-semibold ${
                      p.is_active
                        ? "bg-success-bg text-success"
                        : "bg-muted text-muted-foreground"
                    }`}
                  >
                    {p.is_active ? t("planActive") : t("planInactive")}
                  </span>
                </div>
              </div>
              <div className="mt-3 flex items-baseline gap-2">
                {p.mrp_price && Number(p.mrp_price) > Number(p.price) && (
                  <span className="text-sm text-muted-foreground line-through">{fmtINR(p.mrp_price)}</span>
                )}
                <span className="text-xl font-semibold tabular-nums text-gold-600">{fmtINR(p.price)}</span>
                {p.mrp_price && Number(p.mrp_price) > Number(p.price) && (
                  <span className="rounded-full bg-success-bg px-2 py-0.5 text-label font-semibold text-success">
                    Save {Math.round((Number(p.mrp_price) - Number(p.price)) / Number(p.mrp_price) * 100)}%
                  </span>
                )}
              </div>
              <p className="text-sm text-muted-foreground">
                {p.duration_days} {t("days")} · {p.trial_days} {t("trialDays")}
              </p>
              <div className="mt-4 flex flex-wrap gap-2">
                <Button size="sm" variant="outline" onClick={() => setEditing(p)}>
                  <Pencil className="size-3.5" aria-hidden />
                  {tc("edit")}
                </Button>
                <Button size="sm" variant="outline" onClick={() => setVisibilityTarget(p)}>
                  <SlidersHorizontal className="size-3.5" aria-hidden />
                  {t("hotelVisibility")}
                </Button>
                <Button
                  size="sm"
                  variant={p.is_active ? "outline" : "default"}
                  className={p.is_active ? "text-danger hover:text-danger" : ""}
                  disabled={toggleMutation.isPending}
                  onClick={() => toggleMutation.mutate(p)}
                >
                  <Power className="size-3.5" aria-hidden />
                  {p.is_active ? t("deactivatePlan") : t("activatePlan")}
                </Button>
              </div>
            </div>
          ))}
        </div>
        <EditPlanDialog
          plan={editing}
          onClose={() => setEditing(null)}
          onDone={invalidate}
        />
        <HotelVisibilityDialog
          plan={visibilityTarget}
          onClose={() => setVisibilityTarget(null)}
          onDone={invalidate}
        />
      </div>
    </main>
  );
}

/** Parse *text* / **text** inline markdown → bold React nodes. */
function parseBold(text: string): React.ReactNode {
  const parts = text.split(/(\*\*?[^*\n]+\*\*?)/g);
  return parts.map((p, i) => {
    if (/^\*\*[^*]+\*\*$/.test(p)) return <strong key={i}>{p.slice(2, -2)}</strong>;
    if (/^\*[^*]+\*$/.test(p))     return <strong key={i}>{p.slice(1, -1)}</strong>;
    return p;
  });
}

function EditPlanDialog({
  plan,
  onClose,
  onDone,
}: {
  readonly plan: SubscriptionPlanOut | null;
  readonly onClose: () => void;
  readonly onDone: () => void;
}) {
  const t = useTranslations("admin");
  const tc = useTranslations("common");
  const [error, setError] = useState<string | null>(null);
  const [featText, setFeatText] = useState<string>("");
  const [showPreview, setShowPreview] = useState(false);

  // Seed and clear modal state whenever opened plan changes
  const planKey = plan?.id ?? "none";
  useEffect(() => {
    setError(null);
    setShowPreview(false);
    setFeatText(plan?.description ?? "");
  }, [plan]);

  const mutation = useMutation({
    mutationFn: ({ id, body }: { id: string; body: Record<string, unknown> }) =>
      apiFetch<SubscriptionPlanOut>(`/api/v1/super-admin/plans/${id}`, {
        method: "PATCH",
        body,
      }),
    onSuccess: () => {
      toast.success(t("planUpdated"));
      setError(null);
      onClose();
      onDone();
    },
    onError: (e) => setError(e instanceof ApiError ? e.message : tc("error")),
  });

  return (
    <Dialog open={plan !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {tc("edit")} — {plan?.name}
          </DialogTitle>
        </DialogHeader>
        <form
          key={planKey}
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!plan) return;
            const form = new FormData(e.currentTarget);
            const mrpRaw = String(form.get("mrp_price") || "").trim();
            mutation.mutate({
              id: plan.id,
              body: {
                name: String(form.get("name") || plan.name),
                price: String(form.get("price") || plan.price),
                mrp_price: mrpRaw !== "" ? mrpRaw : null,
                duration_days: Number(form.get("duration_days") || plan.duration_days),
                trial_days: Number(form.get("trial_days") ?? plan.trial_days),
                description: String(form.get("description") ?? ""),
              },
            });
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="pl-name">{t("planName")}</Label>
            <Input id="pl-name" name="name" defaultValue={plan?.name ?? ""} required minLength={2} />
          </div>

          {/* Pricing: MRP + Discounted price side by side.
              Labels are intentionally short (single line) so both inputs
              stay at the same vertical position in the grid. */}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <div className="flex items-center gap-1">
                <Label htmlFor="pl-mrp">MRP Price (₹)</Label>
                <span className="text-xs text-muted-foreground">(optional)</span>
              </div>
              <Input
                id="pl-mrp"
                name="mrp_price"
                type="number"
                min={0}
                step="0.01"
                placeholder="e.g. 699"
                defaultValue={plan?.mrp_price ? String(Math.round(Number(plan.mrp_price))) : ""}
              />
              <p className="text-xs text-muted-foreground">Shown as ~~strikethrough~~</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="pl-price">Actual Price (₹) *</Label>
              <Input
                id="pl-price"
                name="price"
                type="number"
                min={0}
                step="0.01"
                defaultValue={plan ? String(Math.round(Number(plan.price))) : ""}
                required
              />
              <p className="text-xs text-muted-foreground">Price hotel pays</p>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="pl-days">{t("days")}</Label>
              <Input
                id="pl-days"
                name="duration_days"
                type="number"
                min={1}
                max={3650}
                defaultValue={plan?.duration_days ?? ""}
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="pl-trial">{t("trialDays")}</Label>
              <Input
                id="pl-trial"
                name="trial_days"
                type="number"
                min={0}
                max={365}
                defaultValue={plan?.trial_days ?? 0}
              />
            </div>
          </div>

          {/* Feature list with live preview toggle */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label htmlFor="pl-features">{t("planFeatures")}</Label>
              <button
                type="button"
                className="inline-flex items-center gap-1 text-xs text-gold-600 hover:text-gold-700 font-medium"
                onClick={() => setShowPreview((v) => !v)}
              >
                {showPreview ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
                {showPreview ? "Edit" : "Preview"}
              </button>
            </div>
            {showPreview ? (
              /* Rendered preview showing how *bold* looks on the hotel page */
              <div className="min-h-[120px] rounded-lg border border-input bg-muted/20 px-2.5 py-2 text-sm space-y-1">
                {(featText || plan?.description || "").split("\n").filter(Boolean).map((line, i) => (
                  <p key={i} className="flex items-start gap-2">
                    <span className="mt-0.5 text-gold-600">✓</span>
                    <span>{parseBold(line)}</span>
                  </p>
                ))}
                {(featText || plan?.description || "").trim() === "" && (
                  <p className="text-muted-foreground italic">No features entered yet</p>
                )}
              </div>
            ) : (
              <textarea
                id="pl-features"
                name="description"
                defaultValue={plan?.description ?? ""}
                rows={6}
                placeholder={"One feature per line.\nUse *text* or **text** for bold.\ne.g. *Guest Management*"}
                className="w-full rounded-lg border border-input bg-background px-2.5 py-2 text-sm placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-gold-500/30"
                onChange={(e) => setFeatText(e.target.value)}
              />
            )}
            <p className="text-xs text-muted-foreground">
              One feature per line. Use <code className="bg-muted px-1 rounded">*text*</code> or <code className="bg-muted px-1 rounded">**text**</code> for <strong>bold</strong>. Click Preview to verify.
            </p>
          </div>

          {error && (
            <p className="text-sm text-danger" role="alert">
              {error}
            </p>
          )}
          <DialogFooter>
            <DialogClose className="inline-flex h-[42px] items-center rounded-lg bg-[#d1d1d1] px-5 text-sm font-medium text-foreground hover:bg-[#bebebe] transition-colors">
              {tc("cancel")}
            </DialogClose>
            <Button type="submit" disabled={mutation.isPending}>
              {mutation.isPending ? tc("saving") : tc("save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function HotelVisibilityDialog({
  plan,
  onClose,
  onDone,
}: {
  readonly plan: SubscriptionPlanOut | null;
  readonly onClose: () => void;
  readonly onDone: () => void;
}) {
  const t = useTranslations("admin");
  const tc = useTranslations("common");
  const [search, setSearch] = useState("");
  const [hiddenIds, setHiddenIds] = useState<Set<string>>(() => new Set());
  const [error, setError] = useState<string | null>(null);
  const seededForRef = useRef<string | null>(null);

  const hotelsQuery = useQuery({
    queryKey: ["admin-plan-visibility", plan?.id],
    queryFn: () =>
      apiFetch<PlanHotelVisibilityOut>(`/api/v1/super-admin/plans/${plan!.id}/hotels`),
    enabled: !!plan,
    staleTime: 0,
    refetchOnWindowFocus: false,
  });

  useEffect(() => {
    if (!plan?.id) {
      seededForRef.current = null;
      setSearch("");
      setError(null);
      setHiddenIds(new Set());
      return;
    }
    if (seededForRef.current !== plan.id) {
      seededForRef.current = null;
      setSearch("");
      setError(null);
    }
    if (hotelsQuery.data && seededForRef.current !== plan.id) {
      seededForRef.current = plan.id;
      setHiddenIds(
        new Set(
          hotelsQuery.data.items.filter((h) => !h.is_visible).map((h) => h.hotel_id),
        ),
      );
    }
  }, [plan?.id, hotelsQuery.data]);

  const saveMutation = useMutation({
    mutationFn: () =>
      apiFetch<PlanHotelVisibilityOut>(
        `/api/v1/super-admin/plans/${plan!.id}/visibility`,
        {
          method: "PUT",
          body: { hidden_hotel_ids: Array.from(hiddenIds) },
        },
      ),
    onSuccess: () => {
      toast.success(t("visibilitySaved"));
      onDone();
      onClose();
    },
    onError: (e) => setError(e instanceof ApiError ? e.message : tc("error")),
  });

  const allItems = hotelsQuery.data?.items ?? [];
  const q = search.trim().toLowerCase();
  const filtered = allItems.filter(
    (h) =>
      !q ||
      h.hotel_name.toLowerCase().includes(q) ||
      (h.city ?? "").toLowerCase().includes(q),
  );
  const shownCount = allItems.length - hiddenIds.size;

  const toggleHotel = (hotelId: string) => {
    setHiddenIds((prev) => {
      const next = new Set(prev);
      if (next.has(hotelId)) next.delete(hotelId);
      else next.add(hotelId);
      return next;
    });
  };

  return (
    <Dialog open={!!plan} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="w-[calc(100vw-1rem)] sm:w-[calc(100vw-2rem)] sm:max-w-lg max-h-[88dvh] flex flex-col p-0 gap-0 overflow-y-auto overflow-x-hidden">
        <div className="sticky top-0 z-10 bg-white border-b shrink-0">
          <DialogHeader className="p-3.5 sm:p-5 pb-2.5 sm:pb-3 pr-12 mb-0 border-b">
            <DialogTitle className="capitalize">
              {plan ? t("visibilityModalTitle", { name: plan.name }) : ""}
            </DialogTitle>
            {plan && (
              <p className="text-xs text-muted-foreground">
                {fmtINR(plan.price)} · {plan.duration_days} {t("days")}
              </p>
            )}
          </DialogHeader>

          <div className="p-3.5 sm:p-5 py-2.5 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative flex-1 min-w-[180px]">
                <Search
                  className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
                  aria-hidden
                />
                <Input
                  type="search"
                  inputMode="search"
                  autoComplete="off"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={t("visibilitySearchPlaceholder")}
                  className="h-10 sm:h-9 pl-8 pr-8 text-base sm:text-sm"
                />
                {search && (
                  <button
                    type="button"
                    onClick={() => setSearch("")}
                    aria-label={tc("clear")}
                    className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:text-foreground"
                  >
                    <X className="size-3.5" aria-hidden />
                  </button>
                )}
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={hotelsQuery.isLoading || filtered.length === 0}
                  onClick={() => {
                    setHiddenIds((prev) => {
                      const next = new Set(prev);
                      for (const h of filtered) next.delete(h.hotel_id);
                      return next;
                    });
                  }}
                >
                  {t("visibilityShowAll")}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={hotelsQuery.isLoading || filtered.length === 0}
                  onClick={() => {
                    setHiddenIds((prev) => {
                      const next = new Set(prev);
                      for (const h of filtered) next.add(h.hotel_id);
                      return next;
                    });
                  }}
                >
                  {t("visibilityHideAll")}
                </Button>
              </div>
            </div>
          </div>
        </div>

        <div className="flex-1 px-3.5 sm:px-5 py-3">
          {hotelsQuery.isLoading && (
            <div className="space-y-2">
              {Array.from({ length: 5 }).map((_, i) => (
                <Skeleton key={i} className="h-12 w-full rounded-lg" />
              ))}
            </div>
          )}
          {hotelsQuery.isError && (
            <p className="py-6 text-center text-sm text-danger">
              {hotelsQuery.error instanceof ApiError ? hotelsQuery.error.message : tc("error")}{" "}
              <button
                type="button"
                className="underline"
                onClick={() => hotelsQuery.refetch()}
              >
                {tc("retry")}
              </button>
            </p>
          )}
          {hotelsQuery.data && filtered.length === 0 && (
            <p className="py-8 text-center text-sm text-muted-foreground">
              {t("visibilityNoHotels")}
            </p>
          )}
          {hotelsQuery.data && filtered.length > 0 && (
            <div className="divide-y rounded-lg border">
              {filtered.map((h) => {
                const shown = !hiddenIds.has(h.hotel_id);
                return (
                  <div
                    key={h.hotel_id}
                    className={`flex items-center justify-between gap-3 px-3.5 py-2.5 transition-colors ${
                      shown ? "bg-card" : "bg-muted/30"
                    }`}
                  >
                    <div className="min-w-0">
                      <p
                        className={`truncate text-sm font-medium ${
                          shown ? "text-foreground" : "text-muted-foreground line-through"
                        }`}
                      >
                        {h.hotel_name}
                      </p>
                      {h.city && (
                        <p className="truncate text-xs text-muted-foreground">{h.city}</p>
                      )}
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={shown}
                      onClick={() => toggleHotel(h.hotel_id)}
                      className="inline-flex min-h-[44px] shrink-0 touch-manipulation items-center gap-2 rounded-md px-1.5 text-xs font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <span className={shown ? "text-success" : "text-muted-foreground"}>
                        {shown ? t("visibilityShown") : t("visibilityHidden")}
                      </span>
                      <span
                        aria-hidden
                        className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
                          shown ? "bg-success" : "bg-slate-300"
                        }`}
                      >
                        <span
                          className={`inline-block size-4 rounded-full bg-white shadow-xs transition-transform ${
                            shown ? "translate-x-6" : "translate-x-1"
                          }`}
                        />
                      </span>
                    </button>
                  </div>
                );
              })}
            </div>
          )}
          {error && (
            <p className="mt-3 text-sm text-danger" role="alert">
              {error}
            </p>
          )}
        </div>

        <DialogFooter className="sticky bottom-0 z-10 m-0 p-4 sm:p-5 pt-3 pb-[max(1rem,env(safe-area-inset-bottom,0px))] border-t bg-white/95 backdrop-blur-xs shrink-0 flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
          <span className="text-xs text-muted-foreground">
            {hotelsQuery.data
              ? t("visibilitySummary", { shown: shownCount, total: allItems.length })
              : ""}
          </span>
          <div className="flex w-full sm:w-auto justify-end gap-2">
            <DialogClose className="inline-flex h-[42px] items-center rounded-lg bg-[#d1d1d1] px-5 text-sm font-medium text-foreground hover:bg-[#bebebe] transition-colors">
              {tc("cancel")}
            </DialogClose>
            <Button
              type="button"
              disabled={hotelsQuery.isLoading || saveMutation.isPending}
              onClick={() => saveMutation.mutate()}
            >
              {saveMutation.isPending ? tc("saving") : tc("save")}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}


