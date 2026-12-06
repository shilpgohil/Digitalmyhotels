/**
 * Next.js API Route: POST /api/v1/auth/logout
 *
 * Reads the cookie server-side, revokes the token on the backend, then
 * clears the cookie on the frontend domain — same pattern as the refresh
 * route to avoid proxy cookie-forwarding issues.
 */

import { type NextRequest, NextResponse } from "next/server";
import {
  REFRESH_COOKIE_NAME,
  REFRESH_COOKIE_PATH,
  extractRefreshForward,
  getBackendOrigin,
} from "@/lib/auth/server-proxy";

export async function POST(req: NextRequest): Promise<NextResponse> {
  const forward = await extractRefreshForward(req);

  if (forward.hasToken) {
    try {
      // Best-effort revocation — don't fail logout if backend is down.
      await fetch(`${getBackendOrigin()}/api/v1/auth/logout`, {
        method: "POST",
        headers: forward.headers,
        ...(forward.body ? { body: forward.body } : {}),
        cache: "no-store",
      });
    } catch {
      // Swallow — cookie is cleared client-side regardless.
    }
  }

  const res = NextResponse.json({ message: "Logged out" }, { status: 200 });
  res.cookies.delete({ name: REFRESH_COOKIE_NAME, path: REFRESH_COOKIE_PATH });
  return res;
}
