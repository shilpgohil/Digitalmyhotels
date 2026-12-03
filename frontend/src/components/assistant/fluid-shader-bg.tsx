"use client";

import { useEffect, useRef } from "react";

interface FluidShaderBgProps {
  readonly active: boolean;
  readonly boost?: boolean;
}

/**
 * 60fps 3-lobe procedural fluid mesh shader in Pearl Glass tones:
 * Champagne Brass (214,173,92), Midnight Navy (32,62,112), Warm Pearl (248,232,200).
 * Pauses completely when drawer/sheet is closed or tab is hidden (0% idle CPU).
 */
export function FluidShaderBg({ active, boost = false }: FluidShaderBgProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const boostRef = useRef(boost);
  boostRef.current = boost;

  useEffect(() => {
    if (!active) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    let rafId = 0;
    let t = 2.0;

    const draw = () => {
      const w = (canvas.width = canvas.offsetWidth || 440);
      const h = (canvas.height = canvas.offsetHeight || 660);
      const energy = boostRef.current ? 2.8 : 1.0;

      if (!prefersReduced) t += 0.008 * energy;

      ctx.clearRect(0, 0, w, h);

      const blobs: {
        x: number;
        y: number;
        r: number;
        col: [number, number, number];
        alpha: number;
      }[] = [
        {
          x: w * (0.28 + 0.22 * Math.sin(t * 0.9)),
          y: h * (0.18 + 0.14 * Math.cos(t * 0.7)),
          r: Math.max(w, h) * 0.62,
          col: [214, 173, 92],
          alpha: 0.25,
        },
        {
          x: w * (0.76 + 0.18 * Math.cos(t * 0.8)),
          y: h * (0.58 + 0.2 * Math.sin(t * 1.1)),
          r: Math.max(w, h) * 0.68,
          col: [32, 62, 112],
          alpha: 0.14,
        },
        {
          x: w * (0.45 + 0.25 * Math.sin(t * 1.2 + 1.4)),
          y: h * (0.85 + 0.12 * Math.cos(t * 0.95)),
          r: Math.max(w, h) * 0.55,
          col: [248, 232, 200],
          alpha: 0.30,
        },
      ];

      for (const b of blobs) {
        const g = ctx.createRadialGradient(b.x, b.y, 0, b.x, b.y, b.r);
        g.addColorStop(0, `rgba(${b.col[0]}, ${b.col[1]}, ${b.col[2]}, ${b.alpha})`);
        g.addColorStop(1, `rgba(${b.col[0]}, ${b.col[1]}, ${b.col[2]}, 0)`);
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);
      }

      if (!prefersReduced && !document.hidden) {
        rafId = requestAnimationFrame(draw);
      }
    };

    draw();

    const onVisibility = () => {
      cancelAnimationFrame(rafId);
      if (!document.hidden && !prefersReduced) {
        rafId = requestAnimationFrame(draw);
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
      aria-hidden
      className="pointer-events-none absolute inset-0 h-full w-full opacity-70"
    />
  );
}
