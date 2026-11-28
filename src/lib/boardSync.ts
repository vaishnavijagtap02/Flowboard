// src/lib/boardSync.ts
// Shared client persistence helper for syncing canvas + chat state to /api/boards/save.

import { getApiAuthHeaders } from "./clientAuth";
import type { FlowNode, FlowEdge, ViewportState } from "@/types/canvas";
import type { ChatMessage } from "@/types/chat";

export interface SyncBoardParams {
  boardId: string;
  name: string;
  nodes: FlowNode[];
  edges: FlowEdge[];
  viewport: ViewportState;
  messages?: ChatMessage[];
  summary?: string;
  keepalive?: boolean;
}

export async function syncBoardToServer(
  params: SyncBoardParams
): Promise<{ success: boolean; version?: number; error?: string }> {
  try {
    const authHeaders = await getApiAuthHeaders();
    const res = await fetch("/api/boards/save", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders },
      keepalive: params.keepalive,
      body: JSON.stringify({
        boardId: params.boardId,
        name: params.name,
        canvasData: {
          nodes: params.nodes,
          edges: params.edges,
          viewport: params.viewport,
        },
        chatData: params.messages ? { messages: params.messages } : undefined,
        summary: params.summary || "Auto-saved canvas changes",
      }),
    });

    const data = await res.json().catch(() => null);
    if (res.ok && data?.success) {
      return { success: true, version: data.version };
    }
    return { success: false, error: data?.error || "Failed to save board" };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Network error saving board",
    };
  }
}
