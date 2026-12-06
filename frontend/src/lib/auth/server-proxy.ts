import { cookies } from "next/headers";
import type { NextRequest } from "next/server";

export const REFRESH_COOKIE_NAME = "dmh_refresh";
export const REFRESH_COOKIE_PATH = "/api/v1/auth";
export const REFRESH_MAX_AGE_SEC = 365 * 24 * 3600; // aligns with backend REFRESH_TOKEN_EXPIRE_DAYS=365

export function getBackendOrigin(): string {
  return (process.env.API_PROXY_TARGET ?? "http://127.0.0.1:8001").replace(/\/$/, "");
}

export interface ForwardedRefreshPayload {
  hasToken: boolean;
  headers: Record<string, string>;
  body?: string;
}

/**
 * Collects refresh credentials from all 3 channels supported by the backend:
 * 1. HttpOnly `dmh_refresh` cookie
 * 2. `X-Refresh-Token` request header
 * 3. JSON body `{ refresh_token }`
 */
export async function extractRefreshForward(req: NextRequest): Promise<ForwardedRefreshPayload> {
  const jar = await cookies();
  const rawCookie = jar.get(REFRESH_COOKIE_NAME)?.value;
  const headerToken = req.headers.get("x-refresh-token")?.trim();

  let bodyToken: string | undefined;
  let bodyPayload: string | undefined;
  try {
    const rawBody = await req.text();
    if (rawBody.trim()) {
      const parsed: unknown = JSON.parse(rawBody);
      if (
        parsed &&
        typeof parsed === "object" &&
        "refresh_token" in parsed &&
        typeof (parsed as { refresh_token: unknown }).refresh_token === "string"
      ) {
        const trimmed = (parsed as { refresh_token: string }).refresh_token.trim();
        if (trimmed) {
          bodyToken = trimmed;
          bodyPayload = JSON.stringify({ refresh_token: trimmed });
        }
      }
    }
  } catch {
    // Empty or non-JSON request body — cookie or header may still carry the token.
  }

  const headers: Record<string, string> = {};
  if (rawCookie) headers.Cookie = `${REFRESH_COOKIE_NAME}=${rawCookie}`;
  if (headerToken) headers["X-Refresh-Token"] = headerToken;
  if (bodyPayload) headers["Content-Type"] = "application/json";

  return {
    hasToken: Boolean(rawCookie || headerToken || bodyToken),
    headers,
    ...(bodyPayload ? { body: bodyPayload } : {}),
  };
}

export function extractRefreshTokenFromResponse(
  backendRes: Response,
  responseBody: unknown,
): string | undefined {
  const setCookieHeader = backendRes.headers.get("set-cookie") ?? "";
  const tokenMatch = setCookieHeader.match(new RegExp(`${REFRESH_COOKIE_NAME}=([^;]+)`));
  if (tokenMatch?.[1]) return tokenMatch[1];

  if (
    responseBody &&
    typeof responseBody === "object" &&
    "refresh_token" in responseBody &&
    typeof (responseBody as { refresh_token: unknown }).refresh_token === "string"
  ) {
    const trimmed = (responseBody as { refresh_token: string }).refresh_token.trim();
    if (trimmed) return trimmed;
  }
  return undefined;
}
