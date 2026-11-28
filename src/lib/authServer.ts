// src/lib/authServer.ts
// Server-side request authentication and workspace scoping helper.
// Verifies Supabase JWTs when Supabase is configured; in zero-config mode,
// isolates boards by caller workspace header/cookie without leaking to unauthenticated list calls.

import { isSupabaseConfigured, getSupabaseClient } from "./supabase";

export interface RequestAuthContext {
  isSupabaseMode: boolean;
  userId: string | null;
  accessToken: string | null;
  authenticated: boolean;
}

const WORKSPACE_ID_REGEX = /^[a-zA-Z0-9_-]{4,128}$/;

function extractBearerToken(req?: Request): string | null {
  if (!req) return null;
  const authHeader = req.headers.get("authorization");
  if (!authHeader) return null;
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() || null;
}

function extractCookieValue(req: Request | undefined, name: string): string | null {
  if (!req) return null;
  const cookieHeader = req.headers.get("cookie");
  if (!cookieHeader) return null;
  const parts = cookieHeader.split(";");
  for (const part of parts) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return null;
}

/**
 * Resolves the verified identity for an incoming API Request.
 * Never trusts client-supplied user IDs when Supabase Auth is active; verifies JWT via Supabase.
 */
export async function resolveRequestAuth(req?: Request): Promise<RequestAuthContext> {
  const configured = isSupabaseConfigured();

  if (configured) {
    const token = extractBearerToken(req) || extractCookieValue(req, "sb-access-token");
    if (!token) {
      return {
        isSupabaseMode: true,
        userId: null,
        accessToken: null,
        authenticated: false,
      };
    }

    const supabase = getSupabaseClient();
    if (!supabase) {
      return {
        isSupabaseMode: true,
        userId: null,
        accessToken: null,
        authenticated: false,
      };
    }

    try {
      const { data, error } = await supabase.auth.getUser(token);
      if (error || !data?.user) {
        return {
          isSupabaseMode: true,
          userId: null,
          accessToken: null,
          authenticated: false,
        };
      }
      return {
        isSupabaseMode: true,
        userId: data.user.id,
        accessToken: token,
        authenticated: true,
      };
    } catch {
      return {
        isSupabaseMode: true,
        userId: null,
        accessToken: null,
        authenticated: false,
      };
    }
  }

  // Zero-config mode (no Supabase): check explicit workspace / dev bearer token
  const rawWorkspace =
    req?.headers.get("x-flowboard-workspace")?.trim() ||
    extractCookieValue(req, "flowboard_workspace") ||
    extractBearerToken(req);

  if (rawWorkspace && WORKSPACE_ID_REGEX.test(rawWorkspace)) {
    return {
      isSupabaseMode: false,
      userId: `ws:${rawWorkspace}`,
      accessToken: null,
      authenticated: true,
    };
  }

  return {
    isSupabaseMode: false,
    userId: null,
    accessToken: null,
    authenticated: false,
  };
}
