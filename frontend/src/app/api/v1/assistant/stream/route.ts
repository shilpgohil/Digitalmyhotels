/**
 * Next.js App Router SSE Streaming Proxy: POST /api/v1/assistant/stream
 *
 * Next.js rewrites() can buffer or stall text/event-stream chunks in dev and
 * production. Streaming directly via a Node runtime Route Handler flushes
 * every SSE event (`meta`, `trace`, `card`, `delta`, `suggestions`, `done`)
 * to the browser in real time without buffering.
 */

import type { NextRequest } from "next/server";

import { getBackendOrigin } from "@/lib/auth/server-proxy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: NextRequest): Promise<Response> {
  const authHeader = req.headers.get("authorization") ?? "";
  const hotelHeader = req.headers.get("x-hotel-id") ?? "";
  const bodyText = await req.text();

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "text/event-stream",
  };
  const xff = req.headers.get("x-forwarded-for");
  const xri = req.headers.get("x-real-ip");
  const ua = req.headers.get("user-agent");
  if (authHeader) headers.Authorization = authHeader;
  if (hotelHeader) headers["X-Hotel-Id"] = hotelHeader;
  if (xff) headers["x-forwarded-for"] = xff;
  if (xri) headers["x-real-ip"] = xri;
  if (ua) headers["user-agent"] = ua;

  let backendRes: Response;
  try {
    backendRes = await fetch(`${getBackendOrigin()}/api/v1/assistant/stream`, {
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

  // Pipe upstream SSE chunks cleanly; if upstream resets mid-stream, emit an
  // SSE error event instead of abruptly aborting the HTTP/2 stream (which
  // surfaces as a raw "TypeError: Load failed" in iOS Safari).
  const upstreamReader = backendRes.body.getReader();
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await upstreamReader.read();
        if (done) {
          controller.close();
          return;
        }
        if (value) {
          controller.enqueue(value);
        }
      } catch {
        try {
          const payload = JSON.stringify({
            code: "stream_interrupted",
            message: "Connection was interrupted while streaming. Please try again.",
          });
          controller.enqueue(encoder.encode(`event: error\ndata: ${payload}\n\n`));
        } catch {
          /* ignore */
        }
        try {
          controller.close();
        } catch {
          /* ignore */
        }
      }
    },
    cancel() {
      void upstreamReader.cancel();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
