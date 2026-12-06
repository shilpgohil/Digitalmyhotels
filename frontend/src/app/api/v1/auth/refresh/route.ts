/**
 * Next.js API Route: POST /api/v1/auth/refresh
 *
 * Why this exists instead of relying on the Next.js rewrite proxy:
 *   The rewrite proxy does NOT reliably forward the `Cookie` request header
 *   to the origin. In testing, 17 out of 18 refresh attempts arrived at the
 *   backend with no cookie → 401. This route reads the cookie SERVER-SIDE
 *   using Next.js `cookies()` and makes a direct server-to-server fetch to
 *   the backend, completely bypassing the proxy cookie problem.
 *
 * Cookie flow:
 *   Browser → (cookie for this domain) → this route (Next.js server)
 *   → server-to-server fetch to FastAPI backend (cookie in header)
 *   → backend validates token, returns new refresh token
 *   → this route re-issues the cookie for THIS domain → browser
 */

import { type NextRequest, NextResponse } from "next/server";
import {
  REFRESH_COOKIE_NAME,
  REFRESH_COOKIE_PATH,
  REFRESH_MAX_AGE_SEC,
  extractRefreshForward,
  extractRefreshTokenFromResponse,
  getBackendOrigin,
} from "@/lib/auth/server-proxy";

export async function POST(req: NextRequest): Promise<NextResponse> {
  const forward = await extractRefreshForward(req);

  if (!forward.hasToken) {
    return NextResponse.json(
      { error: { code: "missing_refresh", message: "Missing refresh token" } },
      { status: 401 },
    );
  }

  let backendRes: Response;
  try {
    backendRes = await fetch(`${getBackendOrigin()}/api/v1/auth/refresh`, {
      method: "POST",
      headers: forward.headers,
      ...(forward.body ? { body: forward.body } : {}),
      cache: "no-store",
    });
  } catch {
    return NextResponse.json(
      { error: { code: "backend_unavailable", message: "Backend is starting up, please retry" } },
      { status: 503 },
    );
  }

  let body: unknown;
  try {
    body = await backendRes.json();
  } catch {
    return NextResponse.json(
      {
        error: {
          code: "invalid_backend_response",
          message: `Backend returned non-JSON response (${backendRes.status})`,
        },
      },
      { status: backendRes.ok ? 502 : backendRes.status },
    );
  }

  if (!backendRes.ok) {
    const errRes = NextResponse.json(body, { status: backendRes.status });
    if (backendRes.status === 401) {
      errRes.cookies.delete({ name: REFRESH_COOKIE_NAME, path: REFRESH_COOKIE_PATH });
    }
    return errRes;
  }

  const newToken = extractRefreshTokenFromResponse(backendRes, body);
  const res = NextResponse.json(body, { status: 200 });

  if (newToken) {
    // Re-issue the cookie for the FRONTEND domain so it's always first-party.
    res.cookies.set(REFRESH_COOKIE_NAME, newToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: REFRESH_COOKIE_PATH,
      maxAge: REFRESH_MAX_AGE_SEC,
    });
  }

  return res;
}
