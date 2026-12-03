"use client";

import { useEffect, useRef } from "react";

interface ShaderOrbProps {
  readonly size?: number;
  readonly active?: boolean;
  readonly boost?: boolean;
  readonly className?: string;
}

/**
 * 60fps procedural silk-plasma orb rendered on HTML5 Canvas using Pearl Glass
 * Champagne Brass (#D6AD5C) + Deep Navy (#203E70) + specular top highlight.
 * Automatically pauses requestAnimationFrame when hidden or inactive.
 */
export function ShaderOrb({
  size = 36,
  active = true,
  boost = false,
  className = "",
}: ShaderOrbProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const boostRef = useRef(boost);
  boostRef.current = boost;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    let rafId = 0;
    let t = 1.4;

    const drawFrame = () => {
      const w = canvas.width;
      const h = canvas.height;
      const cx = w / 2;
      const cy = h / 2;
      const rad = w / 2;
      const energy = boostRef.current ? 3.2 : 1.0;

      if (!prefersReduced) t += 0.024 * energy;

      ctx.clearRect(0, 0, w, h);
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, rad, 0, Math.PI * 2);
      ctx.clip();

      ctx.fillStyle = "rgb(28, 52, 92)";
      ctx.fillRect(0, 0, w, h);

      const x1 = cx + Math.cos(t) * rad * 0.38;
      const y1 = cy + Math.sin(t * 1.3) * rad * 0.38;
      const g1 = ctx.createRadialGradient(x1, y1, 0, cx, cy, rad * 1.15);
      g1.addColorStop(0, "rgba(214, 173, 92, 0.96)");
      g1.addColorStop(0.55, "rgba(214, 173, 92, 0.45)");
      g1.addColorStop(1, "rgba(0, 0, 0, 0)");
      ctx.fillStyle = g1;
      ctx.fillRect(0, 0, w, h);

      const spec = ctx.createRadialGradient(
        cx - rad * 0.35,
        cy - rad * 0.35,
        0,
        cx,
        cy,
        rad * 0.9,
      );
      spec.addColorStop(0, "rgba(255, 255, 255, 0.74)");
      spec.addColorStop(0.4, "rgba(255, 255, 255, 0.10)");
      spec.addColorStop(1, "rgba(255, 255, 255, 0)");
      ctx.fillStyle = spec;
      ctx.fillRect(0, 0, w, h);
      ctx.restore();

      if (active && !prefersReduced && !document.hidden) {
        rafId = requestAnimationFrame(drawFrame);
      }
    };

    drawFrame();

    const onVisibility = () => {
      cancelAnimationFrame(rafId);
      if (active && !document.hidden && !prefersReduced) {
        rafId = requestAnimationFrame(drawFrame);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      cancelAnimationFrame(rafId);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [active]);

  return (
    <canvas
      ref={canvasRef}
      width={size}
      height={size}
      aria-hidden
      className={`rounded-full block shrink-0 ${className}`}
      style={{ width: size, height: size }}
    />
  );
}
