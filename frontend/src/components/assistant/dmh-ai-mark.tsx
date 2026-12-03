"use client";

import { ShaderOrb } from "@/components/assistant/shader-orb";
import { cn } from "@/lib/utils";

interface DmhAiMarkProps {
  readonly size?: number;
  readonly active?: boolean;
  readonly boost?: boolean;
  readonly className?: string;
}

/**
 * Living DigitalMyHotels AI Emblem — layers the 60fps revolving Champagne Gold
 * & Deep Navy silk-plasma ShaderOrb behind the DigitalMyHotels architectural
 * roofline + intelligence-star crest.
 */
export function DmhAiMark({
  size = 34,
  active = true,
  boost = false,
  className,
}: DmhAiMarkProps) {
  return (
    <span
      style={{ width: size, height: size }}
      className={cn(
        "relative inline-flex shrink-0 items-center justify-center rounded-full select-none transition-transform duration-300",
        boost && "scale-[1.06]",
        className,
      )}
      aria-hidden
    >
      {/* Revolving champagne-gold outer ring */}
      <span
        className={cn(
          "pointer-events-none absolute -inset-[2px] rounded-full animate-spin transition-opacity duration-500",
          boost
            ? "[animation-duration:2.6s] opacity-100 bg-[conic-gradient(from_0deg,rgba(232,200,120,0.15),rgba(232,200,120,0.95),rgba(23,94,119,0.5),rgba(232,200,120,0.15))]"
            : active
              ? "[animation-duration:7s] opacity-85 bg-[conic-gradient(from_0deg,rgba(214,173,92,0.12),rgba(214,173,92,0.68),rgba(15,23,42,0.28),rgba(214,173,92,0.12))]"
              : "opacity-35 bg-[linear-gradient(135deg,rgba(214,173,92,0.4),rgba(15,23,42,0.2))]",
        )}
      />

      {/* 60fps revolving silk-plasma core */}
      <ShaderOrb
        size={size}
        active={active || boost}
        boost={boost}
        className="relative z-[1] ring-1 ring-[#D6AD5C]/45"
      />

      {/* Crisp DMH Architectural Crest + Star overlay */}
      <span className="pointer-events-none absolute inset-0 z-[2] flex items-center justify-center rounded-full bg-[#0B1120]/25">
        <svg
          viewBox="0 0 24 24"
          className="size-[56%] drop-shadow-[0_1px_2px_rgba(0,0,0,0.65)]"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
        >
          <path
            d="M4.5 18.5H19.5M6.5 18.5V10.5L12 6.5L17.5 10.5V18.5"
            stroke="#FFF4D4"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M12 10.1L12.78 12.42L15.1 13.2L12.78 13.98L12 16.3L11.22 13.98L8.9 13.2L11.22 12.42L12 10.1Z"
            fill="#FFE69E"
          />
        </svg>
      </span>
    </span>
  );
}
