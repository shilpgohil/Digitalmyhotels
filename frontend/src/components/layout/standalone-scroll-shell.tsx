import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

interface StandaloneScrollShellProps {
  readonly children: ReactNode;
  readonly topRight?: ReactNode;
  readonly className?: string;
  readonly contentClassName?: string;
}

/**
 * Scroll container for standalone pages rendered outside the Partner / Super Admin
 * app shells (`html, body` lock `overflow: hidden; height: 100%` globally).
 * Uses `my-auto` inside `min-h-full` instead of `justify-center` so tall or
 * mobile-zoomed content never clips above `scrollTop = 0`.
 */
export function StandaloneScrollShell({
  children,
  topRight,
  className,
  contentClassName,
}: StandaloneScrollShellProps) {
  return (
    <div
      className={cn(
        "h-full overflow-y-auto overscroll-y-contain bg-gradient-to-br from-stone-100 via-white to-amber-50/40",
        className,
      )}
    >
      <div className="flex min-h-full flex-col px-4 py-6 sm:px-6 sm:py-8">
        {topRight ? <div className="mb-4 flex w-full justify-end">{topRight}</div> : null}
        <div className={cn("mx-auto my-auto w-full", contentClassName)}>{children}</div>
      </div>
    </div>
  );
}
