"use client";

import { cn } from "@/lib/utils";

/**
 * DmhEmblemLoader — compact circular DigitalMyHotels brand mark with dual
 * spinning gold arcs (--gold-500). Shared by RouteLoader and PullToRefresh
 * so navigation and pull-to-refresh share one cohesive tiny indicator.
 */
export function DmhEmblemLoader({
  size = 44,
  iconSize,
  spinning = true,
  progress = 1,
  ready = true,
  className,
}: Readonly<{
  size?: number;
  iconSize?: number;
  spinning?: boolean;
  /** 0..1 pull progress when idle/dragging before release. */
  progress?: number;
  ready?: boolean;
  className?: string;
}>) {
  const effectiveIcon = iconSize ?? Math.round(size * 0.56);
  const arcThickness = size >= 64 ? 4 : 3;
  const innerInset = size >= 64 ? 8 : 5;
  const clamped = Math.max(0, Math.min(1, progress));
  const staticRotation = Math.round(clamped * 270);

  return (
    <div
      className={cn("relative flex items-center justify-center rounded-full bg-white", className)}
      style={{
        width: size,
        height: size,
        boxShadow: ready
          ? "0 6px 20px rgba(8,16,32,0.16), 0 0 0 3px rgba(192,154,46,0.16)"
          : "0 4px 14px rgba(8,16,32,0.12), 0 0 0 2px rgba(192,154,46,0.08)",
      }}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/dmh-icon.png"
        alt=""
        width={effectiveIcon}
        height={effectiveIcon}
        className="relative z-[1] select-none object-contain"
        draggable={false}
      />

      {/* Primary outer gold arc */}
      <div
        className="absolute inset-0 rounded-full"
        style={{
          border: `${arcThickness}px solid transparent`,
          borderTopColor: "var(--gold-500)",
          borderRightColor: ready || spinning ? "var(--gold-500)" : "transparent",
          animation: spinning ? "spin 0.75s linear infinite" : undefined,
          transform: spinning ? undefined : `rotate(${staticRotation}deg)`,
          opacity: spinning ? 1 : Math.max(0.35, clamped),
        }}
      />

      {/* Secondary inner counter-rotating arc */}
      {spinning && (
        <div
          className="absolute rounded-full"
          style={{
            inset: innerInset,
            border: "2px solid transparent",
            borderBottomColor: "color-mix(in srgb, var(--gold-500) 35%, transparent)",
            borderLeftColor: "color-mix(in srgb, var(--gold-500) 35%, transparent)",
            animation: "spin-reverse 1.4s linear infinite",
          }}
        />
      )}
    </div>
  );
}
