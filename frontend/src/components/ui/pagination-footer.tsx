"use client";

import { useEffect, useLayoutEffect, useRef } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export const DEFAULT_PAGE_SIZE = 20;

function findScrollContainer(el: HTMLElement): HTMLElement | null {
  let cur: HTMLElement | null = el.parentElement;
  while (cur) {
    const style = window.getComputedStyle(cur);
    const overflowY = style.overflowY;
    if ((overflowY === "auto" || overflowY === "scroll") && cur.scrollHeight > cur.clientHeight) {
      return cur;
    }
    cur = cur.parentElement;
  }
  return (document.scrollingElement as HTMLElement | null) ?? null;
}

/**
 * Slice a full client-side list down to the rows for a (1-based) page.
 * Out-of-range pages are clamped to the last available page.
 */
export function paginate<T>(
  items: T[],
  page: number,
  pageSize: number = DEFAULT_PAGE_SIZE,
): T[] {
  const totalPages = Math.max(1, Math.ceil(items.length / pageSize));
  const current = Math.min(Math.max(1, page), totalPages);
  return items.slice((current - 1) * pageSize, current * pageSize);
}

/**
 * Client-side or server-backed pagination footer —
 * "Showing X to Y of Z entries" + Previous / Page N of M / Next.
 * Renders nothing when total fits on a single page (<= pageSize).
 */
export function PaginationFooter({
  page,
  total,
  pageSize = DEFAULT_PAGE_SIZE,
  onPageChange,
  className,
}: {
  /** 1-based current page (clamped internally when out of range). */
  page: number;
  /** Total number of rows across all pages. */
  total: number;
  pageSize?: number;
  onPageChange: (page: number) => void;
  className?: string;
}) {
  const tc = useTranslations("common");
  const tm = useTranslations("money");
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const currentPage = Math.min(Math.max(1, page), totalPages);
  const footerRef = useRef<HTMLDivElement | null>(null);
  const anchorRef = useRef<{ scroller: HTMLElement; top: number; expiresAt: number } | null>(null);

  useEffect(() => {
    const clear = () => {
      anchorRef.current = null;
    };
    window.addEventListener("wheel", clear, { passive: true });
    window.addEventListener("touchmove", clear, { passive: true });
    return () => {
      window.removeEventListener("wheel", clear);
      window.removeEventListener("touchmove", clear);
    };
  }, []);

  const from = (currentPage - 1) * pageSize + 1;
  const to = Math.min(currentPage * pageSize, total);

  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    const el = footerRef.current;
    if (!anchor || !el) return;
    if (Date.now() > anchor.expiresAt) {
      anchorRef.current = null;
      return;
    }
    const delta = el.getBoundingClientRect().top - anchor.top;
    if (Math.abs(delta) >= 2) {
      anchor.scroller.scrollTop += delta;
    }
  }, [currentPage, from, to, total]);

  if (total <= pageSize) return null;

  const handleStep = (nextPage: number) => {
    const el = footerRef.current;
    if (el) {
      const scroller = findScrollContainer(el);
      if (scroller) {
        anchorRef.current = {
          scroller,
          top: el.getBoundingClientRect().top,
          expiresAt: Date.now() + 800,
        };
      }
    }
    onPageChange(nextPage);
  };

  return (
    <div
      ref={footerRef}
      className={cn(
        "flex flex-wrap items-center justify-between gap-2 border-t px-4 py-3",
        className,
      )}
    >
      <p className="text-sm text-muted-foreground">
        {tm("showingEntries", { from, to, total })}
      </p>
      <div className="flex items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={currentPage <= 1}
          onClick={() => handleStep(currentPage - 1)}
        >
          {tc("previous")}
        </Button>
        <span className="text-sm tabular-nums">
          {tc("page")} {currentPage} {tc("of")} {totalPages}
        </span>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={currentPage >= totalPages}
          onClick={() => handleStep(currentPage + 1)}
        >
          {tc("next")}
        </Button>
      </div>
    </div>
  );
}
