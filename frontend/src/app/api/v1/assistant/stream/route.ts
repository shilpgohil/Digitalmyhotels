/**
 * Next.js App Router SSE Streaming Proxy: POST /api/v1/assistant/stream
 *
 * Next.js rewrites() can buffer or stall text/event-stream chunks in dev and
 * production. Streaming directly via a Node runtime Route Handler flushes
 * every SSE event (`meta`, `trace`, `card`, `delta`, `suggestions`, `done`)
 * to the browser in real time without buffering.
 */

import type { NextRequest } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BACKEND = (process.env.API_PROXY_TARGET ?? "http://127.0.0.1:8001").replace(/\/$/, "");

export async function POST(req: NextRequest): Promise<Response> {
  const authHeader = req.headers.get("authorization") ?? "";
  const hotelHeader = req.headers.get("x-hotel-id") ?? "";
  const bodyText = await req.text();

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "text/event-stream",
  };
  if (authHeader) headers.Authorization = authHeader;
  if (hotelHeader) headers["X-Hotel-Id"] = hotelHeader;

  let backendRes: Response;
  try {
    backendRes = await fetch(`${BACKEND}/api/v1/assistant/stream`, {
      method: "POST",
      headers,
      body: bodyText,
      cache: "no-store",
      signal: req.signal,
    });
  } catch {
    return new Response(
      JSON.stringify({
        error: {
          code: "backend_unavailable",
          message: "Backend is starting up, please retry in a moment.",
        },
      }),
      {
        status: 503,
        headers: { "Content-Type": "application/json" },
      },
    );
  }

  if (!backendRes.ok || !backendRes.body) {
    const errText = await backendRes.text();
    return new Response(errText || JSON.stringify({ error: { code: "stream_failed", message: "Stream failed" } }), {
      status: backendRes.status,
      headers: {
        "Content-Type": backendRes.headers.get("content-type") ?? "application/json",
      },
    });
  }

  return new Response(backendRes.body, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
