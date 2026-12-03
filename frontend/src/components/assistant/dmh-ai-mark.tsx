"use client";

import { cn } from "@/lib/utils";

interface DmhAiMarkProps {
  readonly size?: number;
  readonly active?: boolean;
  readonly boost?: boolean;
  readonly className?: string;
}

/**
 * DigitalMyHotels AI Emblem — Navy (#0F172A) & Champagne Gold (#C89B3C)
 * architectural crest + 4-point intelligence star, matching the platform's
 * hospitality brand identity with a subtle animated gold aura when streaming.
 */
export function DmhAiMark({
  size = 34,
  active = false,
  boost = false,
  className,
}: DmhAiMarkProps) {
  return (
    <span
      style={{ width: size, height: size }}
      className={cn(
        "relative inline-flex shrink-0 items-center justify-center rounded-full select-none transition-transform duration-300",
        boost && "scale-[1.04]",
        className,
      )}
      aria-hidden
    >
      {/* Soft Champagne Gold aura ring when active/streaming */}
      <span
        className={cn(
          "pointer-events-none absolute -inset-[2px] rounded-full transition-opacity duration-500",
          boost
            ? "opacity-100 animate-spin [animation-duration:4s] bg-[conic-gradient(from_0deg,rgba(200,155,60,0.08),rgba(200,155,60,0.85),rgba(15,23,42,0.2),rgba(200,155,60,0.08))]"
            : active
              ? "opacity-75 bg-[linear-gradient(135deg,rgba(200,155,60,0.55),rgba(15,23,42,0.18))]"
              : "opacity-0",
        )}
      />

      {/* Inner Navy + Gold Crest Badge */}
      <span className="relative flex size-full items-center justify-center rounded-full bg-gradient-to-br from-[#0F172A] via-[#172542] to-[#0B1120] shadow-[inset_0_1px_1px_rgba(255,255,255,0.24),0_2px_8px_rgba(15,23,42,0.22)] ring-1 ring-[#D6AD5C]/45">
        <svg
          viewBox="0 0 24 24"
          className="size-[58%] text-[#E8C878]"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
        >
          {/* Architectural Hotel Roofline / Crown */}
          <path
            d="M4.5 18.5H19.5M6.5 18.5V10.5L12 6.5L17.5 10.5V18.5"
            stroke="currentColor"
            strokeWidth="1.65"
            strokeLinecap="round"
            strokeLinejoin="round"
            opacity="0.92"
          />
          {/* Intelligence Sparkle inside the arch */}
          <path
            d="M12 10.2L12.75 12.45L15 13.2L12.75 13.95L12 16.2L11.25 13.95L9 13.2L11.25 12.45L12 10.2Z"
            fill="#F4DC9A"
          />
        </svg>
      </span>
    </span>
  );
}
