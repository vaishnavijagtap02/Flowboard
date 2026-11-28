// src/lib/clientAuth.ts
// Client-side helper to attach verified Supabase JWT or per-browser workspace ID to API requests.

import { getBrowserSupabaseClient, isSupabaseConfigured } from "./supabase";

const WORKSPACE_STORAGE_KEY = "flowboard_workspace_id";

/**
 * Returns or creates a random per-browser workspace identifier for zero-config local storage scoping.
 */
export function getLocalWorkspaceId(): string {
  if (typeof window === "undefined") return "server";
  try {
    let existing = localStorage.getItem(WORKSPACE_STORAGE_KEY);
    if (!existing) {
      existing =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `ws-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
      localStorage.setItem(WORKSPACE_STORAGE_KEY, existing);
    }
    return existing;
  } catch {
    return "local-fallback";
  }
}

/**
 * Builds authentication headers for board API calls.
 */
export async function getApiAuthHeaders(): Promise<Record<string, string>> {
  if (isSupabaseConfigured()) {
    const supabase = getBrowserSupabaseClient();
    if (supabase) {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (session?.access_token) {
        return {
          Authorization: `Bearer ${session.access_token}`,
        };
      }
    }
    return {};
  }

  return {
    "x-flowboard-workspace": getLocalWorkspaceId(),
  };
}
