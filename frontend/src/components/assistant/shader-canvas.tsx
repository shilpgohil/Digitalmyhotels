"use client";

import { useEffect, useRef } from "react";

/**
 * Procedural 60fps Fluid Mesh Shader (Canvas) for Pearl Glass V3 shells.
 * Automatically pauses requestAnimationFrame when `!active` or tab is hidden,
 * keeping idle dashboard CPU at 0%.
 */
export function FluidShaderBg({
  active,
  boost = false,
  className = "",
}: {
  readonly active: boolean;
  readonly boost?: boolean;
  readonly className?: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const boostRef = useRef(boost);
  boostRef.current = boost;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !active) return;

    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let rafId = 0;
    let t = Math.random() * 10;

    const drawFrame = () => {
      const w = (canvas.width = canvas.offsetWidth || 440);
      const h = (canvas.height = canvas.offsetHeight || 640);
      const speed = boostRef.current ? 2.8 : 1.0;
      t += 0.008 * speed;

      ctx.clearRect(0, 0, w, h);

      const blobs: {
        x: number;
        y: number;
        r: number;
        rgb: string;
        alpha: number;
      }[] = [
        {
          x: w * (0.28 + 0.22 * Math.sin(t * 0.9)),
          y: h * (0.18 + 0.14 * Math.cos(t * 0.7)),
          r: Math.max(w, h) * 0.62,
          rgb: "214, 173, 92", // Champagne Brass
          alpha: 0.26,
        },
        {
          x: w * (0.76 + 0.18 * Math.cos(t * 0.8)),
          y: h * (0.58 + 0.20 * Math.sin(t * 1.1)),
          r: Math.max(w, h) * 0.68,
          rgb: "28, 52, 92", // Deep Midnight Navy
          alpha: 0.14,
        },
        {
          x: w * (0.45 + 0.25 * Math.sin(t * 1.2 + 1.4)),
          y: h * (0.85 + 0.12 * Math.cos(t * 0.95)),
          r: Math.max(w, h) * 0.55,
          rgb: "245, 232, 204", // Warm Pearl
          alpha: 0.30,
        },
      ];

      for (const b of blobs) {
        const g = ctx.createRadialGradient(b.x, b.y, 0, b.x, b.y, b.r);
        g.addColorStop(0, `rgba(${b.rgb}, ${b.alpha})`);
        g.addColorStop(1, `rgba(${b.rgb}, 0)`);
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);
      }
    };

    drawFrame();
    if (prefersReduced) return;

    const loop = () => {
      if (!document.hidden) {
        drawFrame();
      }
      rafId = window.requestAnimationFrame(loop);
    };
    rafId = window.requestAnimationFrame(loop);

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [active]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden
      className={`pointer-events-none ${className}`}
    />
  );
}

/**
 * Living Procedural Silk-Marble Orb Emblem (Canvas).
 * Replaces static robot/sparkle icons with a physical brass/navy fluid orb.
 */
export function LivingShaderOrb({
  size = 32,
  active = true,
  boost = false,
  className = "",
}: {
  readonly size?: number;
  readonly active?: boolean;
  readonly boost?: boolean;
  readonly className?: string;
}) {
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
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

    let rafId = 0;
    let t = Math.random() * 6;

    const drawOrb = () => {
      const cx = size / 2;
      const cy = size / 2;
      const rad = size / 2;
      t += 0.025 * (boostRef.current ? 3.0 : 1.0);

      ctx.clearRect(0, 0, size, size);
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, rad, 0, Math.PI * 2);
      ctx.clip();

      ctx.fillStyle = "rgb(28, 52, 92)";
      ctx.fillRect(0, 0, size, size);

      const x1 = cx + Math.cos(t) * rad * 0.38;
      const y1 = cy + Math.sin(t * 1.3) * rad * 0.38;
      const g1 = ctx.createRadialGradient(x1, y1, 0, cx, cy, rad * 1.15);
      g1.addColorStop(0, "rgba(214, 173, 92, 0.96)");
      g1.addColorStop(0.55, "rgba(214, 173, 92, 0.45)");
      g1.addColorStop(1, "rgba(0, 0, 0, 0)");
      ctx.fillStyle = g1;
      ctx.fillRect(0, 0, size, size);

      const spec = ctx.createRadialGradient(
        cx - rad * 0.35,
        cy - rad * 0.35,
        0,
        cx,
        cy,
        rad * 0.9,
      );
      spec.addColorStop(0, "rgba(255, 255, 255, 0.72)");
      spec.addColorStop(0.4, "rgba(255, 255, 255, 0.10)");
      spec.addColorStop(1, "rgba(255, 255, 255, 0)");
      ctx.fillStyle = spec;
      ctx.fillRect(0, 0, size, size);

      ctx.restore();
    };

    drawOrb();
    if (!active || prefersReduced) return;

    const loop = () => {
      if (!document.hidden) {
        drawOrb();
      }
      rafId = window.requestAnimationFrame(loop);
    };
    rafId = window.requestAnimationFrame(loop);

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [active, size]);

  return (
    <canvas
      ref={canvasRef}
      width={size}
      height={size}
      aria-hidden
      className={`rounded-full block shrink-0 ${className}`}
    />
  );
}
