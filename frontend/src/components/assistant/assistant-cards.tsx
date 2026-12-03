"use client";

import type { MouseEvent as ReactMouseEvent } from "react";
import { useRouter } from "next/navigation";
import { ArrowUpRight } from "lucide-react";
import { useTranslations } from "next-intl";
import type { AssistantCardItem } from "@/lib/assistant/use-assistant-stream";
import { formatStatus } from "@/lib/format-status";
import { fmtINR } from "@/lib/formatting";

function handleSheenMove(e: ReactMouseEvent<HTMLElement>) {
  const rect = e.currentTarget.getBoundingClientRect();
  e.currentTarget.style.setProperty("--mx", `${e.clientX - rect.left}px`);
  e.currentTarget.style.setProperty("--my", `${e.clientY - rect.top}px`);
}

function bucketColors(bucket: string): { bg: string; text: string } {
  switch (bucket) {
    case "available":
      return { bg: "rgba(18, 120, 75, 0.14)", text: "#12784B" };
    case "cleaning":
      return { bg: "rgba(166, 96, 8, 0.14)", text: "#A66008" };
    case "maintenance":
      return { bg: "rgba(190, 50, 42, 0.14)", text: "#BE322A" };
    default:
      return { bg: "rgba(23, 94, 119, 0.14)", text: "#175E77" };
  }
}

export function AssistantCards({
  cards,
  onNavigate,
}: {
  readonly cards: readonly AssistantCardItem[];
  readonly onNavigate?: () => void;
}) {
  const t = useTranslations("assistant");
  const router = useRouter();

  if (cards.length === 0) return null;

  const go = (href: string) => {
    router.push(href);
    onNavigate?.();
  };

  return (
    <div className="space-y-2.5">
      {cards.map((card, idx) => {
        if (card.kind === "folio_summary") {
          const d = card.data as {
            booking_id?: string;
            booking_number?: string;
            guest_name?: string;
            due?: string | number;
            effective_paid?: string | number;
            final_total?: string | number;
            gst_amount?: string | number;
            deep_link?: string;
          };
          return (
            <div
              key={`${card.kind}-${idx}`}
              onMouseMove={handleSheenMove}
              className="pg-liquid-card pg-sheen-card rounded-3xl p-4 flex items-center justify-between gap-3"
            >
              <div className="min-w-0">
                <div className="text-[11px] font-medium text-[#4E4D48] truncate">
                  {d.booking_number ?? "Folio"} · {d.guest_name ?? "Guest"}
                </div>
                <div className="mt-0.5 flex flex-wrap items-baseline gap-2">
                  <span className="font-display text-2xl font-semibold font-tabular text-[#121211]">
                    {fmtINR(d.due ?? 0)}
                  </span>
                  <span className="rounded-full bg-[#12784B]/12 px-2 py-0.5 text-[10px] font-semibold text-[#12784B]">
                    {fmtINR(d.effective_paid ?? 0)} {t("paid")}
                  </span>
                </div>
                <div className="mt-0.5 text-[10.5px] text-[#83817A] font-tabular">
                  {t("totalLabel")}: {fmtINR(d.final_total ?? 0)} · GST: {fmtINR(d.gst_amount ?? 0)}
                </div>
              </div>
              {d.deep_link && (
                <button
                  type="button"
                  onClick={() => go(d.deep_link!)}
                  className="pg-press shrink-0 inline-flex items-center gap-1 rounded-full bg-[#121211] px-3.5 py-2 text-xs font-semibold text-white shadow-md"
                >
                  <span>{t("openCheckout")}</span>
                  <ArrowUpRight className="size-3.5" aria-hidden />
                </button>
              )}
            </div>
          );
        }

        if (card.kind === "room_carousel") {
          const items = (card.data.items as Array<{
            room_id: string;
            room_number: string;
            room_type?: string;
            floor?: string | null;
            rate?: string;
            status: string;
            bucket: string;
            deep_link?: string;
          }>) ?? [];
          if (items.length === 0) return null;

          return (
            <div
              key={`${card.kind}-${idx}`}
              className="flex gap-2.5 overflow-x-auto pb-1.5 -mx-1 px-1 snap-x"
            >
              {items.map((rm) => {
                const badge = bucketColors(rm.bucket);
                return (
                  <div
                    key={rm.room_id}
                    onMouseMove={handleSheenMove}
                    className="pg-liquid-card pg-sheen-card snap-start shrink-0 w-[188px] rounded-2xl p-3.5 flex flex-col justify-between gap-2.5"
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-xs font-semibold text-[#121211]">
                        {t("roomPrefix")} {rm.room_number}
                      </span>
                      <span
                        className="rounded-full px-2 py-0.5 text-[10px] font-semibold"
                        style={{ backgroundColor: badge.bg, color: badge.text }}
                      >
                        {formatStatus(rm.bucket)}
                      </span>
                    </div>
                    <div>
                      <div className="truncate text-[11px] text-[#4E4D48]">
                        {rm.room_type ?? "Room"}
                        {rm.floor ? ` · ${rm.floor}` : ""}
                      </div>
                      <div className="mt-0.5 text-sm font-semibold font-tabular text-[#121211]">
                        {fmtINR(rm.rate ?? 0)}{" "}
                        <span className="text-[11px] font-normal text-[#83817A]">
                          / {t("night")}
                        </span>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => go(rm.deep_link ?? "/rooms")}
                      className="pg-press inline-flex h-8 w-full items-center justify-center gap-1 rounded-full bg-white/80 border border-black/10 text-[11px] font-semibold text-[#121211]"
                    >
                      <span>{rm.bucket === "available" ? t("openCheckin") : t("viewRoom")}</span>
                      <ArrowUpRight className="size-3" aria-hidden />
                    </button>
                  </div>
                );
              })}
            </div>
          );
        }

        if (card.kind === "ops_snapshot") {
          const metrics = (card.data.metrics as Array<{ label: string; value: string }>) ?? [];
          const deepLink = card.data.deep_link as string | undefined;
          return (
            <div
              key={`${card.kind}-${idx}`}
              onMouseMove={handleSheenMove}
              className="pg-liquid-card pg-sheen-card rounded-2xl p-3.5 space-y-2.5"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-[#4E4D48]">
                  {card.title ?? t("snapshotTitle")}
                </span>
                {deepLink && (
                  <button
                    type="button"
                    onClick={() => go(deepLink)}
                    className="pg-press inline-flex items-center gap-0.5 text-[11px] font-semibold text-[#B88628]"
                  >
                    <span>{t("openPage")}</span>
                    <ArrowUpRight className="size-3" aria-hidden />
                  </button>
                )}
              </div>
              <div className="grid grid-cols-2 gap-2">
                {metrics.map((m) => (
                  <div
                    key={m.label}
                    className="rounded-xl bg-white/60 px-3 py-2 border border-black/[0.05]"
                  >
                    <div className="text-[10px] text-[#83817A]">{m.label}</div>
                    <div className="text-xs font-semibold font-tabular text-[#121211] mt-0.5">
                      {m.value}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          );
        }

        if (card.kind === "bookings_list") {
          const items = (card.data.items as Array<{
            booking_id: string;
            booking_number: string;
            guest_name: string;
            rooms: string;
            due_amount: string;
            payment_status: string;
            deep_link?: string;
          }>) ?? [];
          if (items.length === 0) return null;
          return (
            <div
              key={`${card.kind}-${idx}`}
              onMouseMove={handleSheenMove}
              className="pg-liquid-card pg-sheen-card rounded-2xl p-3 space-y-1.5"
            >
              {card.title && (
                <div className="px-1 text-[11px] font-semibold uppercase tracking-wider text-[#4E4D48]">
                  {card.title}
                </div>
              )}
              {items.slice(0, 5).map((b) => (
                <button
                  key={b.booking_id}
                  type="button"
                  onClick={() => go(b.deep_link ?? "/current-guests")}
                  className="pg-press w-full rounded-xl bg-white/55 hover:bg-white/85 px-3 py-2 flex items-center justify-between gap-2 text-left border border-black/[0.05]"
                >
                  <div className="min-w-0">
                    <div className="truncate text-xs font-semibold text-[#121211]">
                      {b.guest_name} · {b.booking_number}
                    </div>
                    <div className="truncate text-[10.5px] text-[#4E4D48]">
                      {t("roomPrefix")} {b.rooms || "—"} · {formatStatus(b.payment_status)}
                    </div>
                  </div>
                  <div className="shrink-0 flex items-center gap-1">
                    <span className="text-xs font-semibold font-tabular text-[#121211]">
                      {fmtINR(b.due_amount)}
                    </span>
                    <ArrowUpRight className="size-3.5 text-[#83817A]" aria-hidden />
                  </div>
                </button>
              ))}
            </div>
          );
        }

        return null;
      })}
    </div>
  );
}
