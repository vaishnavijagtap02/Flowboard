// lib/persistence.ts — Dedicated debounced persistence module.
//
// BUG-02 fix: Keys localStorage per user/workspace and boardId instead of one global key,
// and persists boardTitle alongside canvas + chat state.

import { LOCALSTORAGE_KEY, AUTO_SAVE_DEBOUNCE_MS } from "@/lib/constants";
import type { FlowNode, FlowEdge, ViewportState } from "@/types/canvas";
import type { ChatMessage } from "@/types/chat";

// ─── Persisted Data Shape ────────────────────────────────────────────────────

export interface PersistedData {
  version: 1;
  savedAt: string;
  boardId?: string | null;
  boardTitle?: string;
  canvas: {
    nodes: FlowNode[];
    edges: FlowEdge[];
    viewport: ViewportState;
  };
  chat: {
    messages: ChatMessage[];
  };
}

/**
 * Computes a storage key scoped by user/workspace and board ID.
 */
export function getScopedStorageKey(
  boardId?: string | null,
  userScope?: string | null
): string {
  const scopePart = userScope && userScope.trim() ? userScope.trim() : "default";
  const boardPart = boardId && boardId.trim() ? boardId.trim() : "scratch";
  return `${LOCALSTORAGE_KEY}:${scopePart}:${boardPart}`;
}

// ─── Save ────────────────────────────────────────────────────────────────────

/**
 * Saves the full canvas + chat state to scoped localStorage.
 */
export function saveState(
  nodes: FlowNode[],
  edges: FlowEdge[],
  viewport: ViewportState,
  messages: ChatMessage[] = [],
  boardTitle?: string,
  boardId?: string | null,
  userScope?: string | null
): void {
  try {
    const data: PersistedData = {
      version: 1,
      savedAt: new Date().toISOString(),
      boardId: boardId ?? null,
      boardTitle,
      canvas: { nodes, edges, viewport },
      chat: { messages },
    };
    localStorage.setItem(getScopedStorageKey(boardId, userScope), JSON.stringify(data));
  } catch (e) {
    console.error("Failed to save to localStorage:", e);
  }
}

// ─── Load ────────────────────────────────────────────────────────────────────

/**
 * Loads persisted state from scoped localStorage.
 * Returns the parsed data or null if nothing is found / parse fails.
 */
export function loadState(
  boardId?: string | null,
  userScope?: string | null
): PersistedData | null {
  try {
    const raw = localStorage.getItem(getScopedStorageKey(boardId, userScope));
    if (!raw) return null;

    const data = JSON.parse(raw);
    if (data?.version === 1 && data?.canvas) {
      return data as PersistedData;
    }
    return null;
  } catch (e) {
    console.error("Failed to load from localStorage:", e);
    return null;
  }
}

/**
 * Clears persisted state for the given board/user scope.
 */
export function clearState(
  boardId?: string | null,
  userScope?: string | null
): void {
  localStorage.removeItem(getScopedStorageKey(boardId, userScope));
}

// ─── Debounced Auto-Save ─────────────────────────────────────────────────────

const saveTimeouts = new Map<string, ReturnType<typeof setTimeout>>();

/**
 * Schedules a debounced save scoped per board.
 */
export function debouncedSave(
  nodes: FlowNode[],
  edges: FlowEdge[],
  viewport: ViewportState,
  messages: ChatMessage[] = [],
  boardTitle?: string,
  boardId?: string | null,
  userScope?: string | null
): void {
  const key = getScopedStorageKey(boardId, userScope);
  const existing = saveTimeouts.get(key);
  if (existing) clearTimeout(existing);
  const handle = setTimeout(() => {
    saveTimeouts.delete(key);
    saveState(nodes, edges, viewport, messages, boardTitle, boardId, userScope);
  }, AUTO_SAVE_DEBOUNCE_MS);
  saveTimeouts.set(key, handle);
}

/**
 * Cancels any pending debounced save (for a given board or all).
 */
export function cancelPendingSave(
  boardId?: string | null,
  userScope?: string | null
): void {
  if (boardId !== undefined || userScope !== undefined) {
    const key = getScopedStorageKey(boardId, userScope);
    const existing = saveTimeouts.get(key);
    if (existing) {
      clearTimeout(existing);
      saveTimeouts.delete(key);
    }
    return;
  }
  for (const handle of saveTimeouts.values()) {
    clearTimeout(handle);
  }
  saveTimeouts.clear();
}
