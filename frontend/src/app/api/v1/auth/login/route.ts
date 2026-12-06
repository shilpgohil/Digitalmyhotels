/**
 * Next.js API Route: POST /api/v1/auth/login
 *
 * Proxies the login request and re-issues the refresh cookie for the
 * FRONTEND domain (vercel.app / localhost) so it's always first-party.
 * Without this, the backend sets the cookie for the Render domain which
 * browsers block as a third-party cookie when the proxy is in use.
 */

import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";

import {
  extractRefreshTokenFromResponse,
  getBackendOrigin,
  REFRESH_COOKIE_NAME,
  REFRESH_COOKIE_PATH,
  REFRESH_MAX_AGE_SEC,
} from "@/lib/auth/server-proxy";

const COOKIE_NAME = REFRESH_COOKIE_NAME;
const COOKIE_PATH = REFRESH_COOKIE_PATH;
const MAX_AGE_SEC = REFRESH_MAX_AGE_SEC;

export async function POST(req: NextRequest): Promise<NextResponse> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: { code: "bad_request", message: "Invalid JSON" } }, { status: 400 });
  }

  const proxyHeaders: Record<string, string> = {
    "Content-Type": "application/json",
  };
  const xff = req.headers.get("x-forwarded-for");
  const xri = req.headers.get("x-real-ip");
  const ua = req.headers.get("user-agent");
  if (xff) proxyHeaders["x-forwarded-for"] = xff;
  if (xri) proxyHeaders["x-real-ip"] = xri;
  if (ua) proxyHeaders["user-agent"] = ua;

  let backendRes: Response;
  try {
    backendRes = await fetch(`${getBackendOrigin()}/api/v1/auth/login`, {
      method: "POST",
      headers: proxyHeaders,
      body: JSON.stringify(body),
      cache: "no-store",
    });
  } catch {
    return NextResponse.json(
      { error: { code: "backend_unavailable", message: "Backend is starting up, please retry in a moment" } },
      { status: 503 },
    );
  }

  const rawText = await backendRes.text();
  let responseBody: unknown = {};
  if (rawText) {
    try {
      responseBody = JSON.parse(rawText) as unknown;
    } catch {
      responseBody = {
        error: {
          code: "invalid_backend_response",
          message: "Unexpected response from authentication server.",
        },
      };
    }
  }

  if (!backendRes.ok) {
    return NextResponse.json(responseBody, { status: backendRes.status });
  }

  // Extract the refresh token the backend set and re-issue it for our domain.
  const refreshToken = extractRefreshTokenFromResponse(backendRes, responseBody);

  const res = NextResponse.json(responseBody, { status: 200 });

  if (refreshToken) {
    res.cookies.set(COOKIE_NAME, refreshToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: COOKIE_PATH,
      maxAge: MAX_AGE_SEC,
    });
  }

  return res;
}
