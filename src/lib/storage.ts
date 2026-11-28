// src/lib/storage.ts
// Board persistence and versioning layer.
// Connects to Supabase when configured, with an in-memory fallback for zero-config local development.

import { getSupabaseClientForUser, isSupabaseConfigured } from "./supabase";

export interface BoardStateSnapshot {
  id: string;
  boardId: string;
  version: number;
  canvasData: unknown;
  chatData?: unknown;
  summary?: string;
  createdAt: string;
  isActive: boolean;
}

export interface BoardMetadata {
  id: string;
  userId?: string | null;
  name: string;
  description?: string;
  createdAt: string;
  updatedAt: string;
}

// In-memory fallback store when Supabase env vars are not set
const memoryBoards = new Map<string, BoardMetadata>();
const memoryStates = new Map<string, BoardStateSnapshot[]>();

function isMissingRpcError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  return (
    error.code === "PGRST202" ||
    error.code === "42883" ||
    Boolean(error.message?.includes("save_board_state_atomic"))
  );
}

/**
 * Saves a new versioned snapshot of the board atomically.
 */
export async function saveBoardState(params: {
  boardId: string;
  name?: string;
  canvasData: unknown;
  chatData?: unknown;
  summary?: string;
  userId?: string | null;
  accessToken?: string | null;
}): Promise<{
  success: boolean;
  version: number;
  snapshotId: string;
  isCloudPersisted: boolean;
  forbidden?: boolean;
  message?: string;
}> {
  const {
    boardId,
    name = "Architecture Board",
    canvasData,
    chatData,
    summary,
    userId = null,
    accessToken = null,
  } = params;

  const supabase = getSupabaseClientForUser(accessToken);
  const now = new Date().toISOString();

  if (supabase) {
    if (!userId) {
      return {
        success: false,
        version: 0,
        snapshotId: "",
        isCloudPersisted: false,
        forbidden: true,
        message: "Authenticated user ID is required for cloud persistence.",
      };
    }

    try {
      // BUG-27 fix: Prefer atomic PostgreSQL transaction RPC when deployed
      const { data: rpcData, error: rpcError } = await supabase.rpc("save_board_state_atomic", {
        p_board_id: boardId,
        p_user_id: userId,
        p_name: name,
        p_canvas_data: canvasData,
        p_chat_data: chatData ?? null,
        p_summary: summary ?? null,
      });

      if (!rpcError && rpcData) {
        const row = Array.isArray(rpcData) ? rpcData[0] : rpcData;
        if (row) {
          return {
            success: true,
            version: Number(row.version),
            snapshotId: String(row.snapshot_id),
            isCloudPersisted: true,
          };
        }
      }

      if (rpcError && rpcError.code === "42501") {
        return {
          success: false,
          version: 0,
          snapshotId: "",
          isCloudPersisted: false,
          forbidden: true,
          message: "You do not have permission to modify this board.",
        };
      }

      if (rpcError && !isMissingRpcError(rpcError)) {
        throw rpcError;
      }

      // Fallback when RPC is not yet installed in Supabase: check every supabase-js error explicitly
      const { data: existingBoard, error: boardLookupErr } = await supabase
        .from("boards")
        .select("id, user_id")
        .eq("id", boardId)
        .maybeSingle();
      if (boardLookupErr) throw boardLookupErr;

      if (existingBoard) {
        if (existingBoard.user_id && existingBoard.user_id !== userId) {
          return {
            success: false,
            version: 0,
            snapshotId: "",
            isCloudPersisted: false,
            forbidden: true,
            message: "You do not have permission to modify this board.",
          };
        }
        const { error: updateBoardErr } = await supabase
          .from("boards")
          .update({ name, user_id: userId, updated_at: now })
          .eq("id", boardId);
        if (updateBoardErr) throw updateBoardErr;
      } else {
        const { error: insertBoardErr } = await supabase.from("boards").insert({
          id: boardId,
          user_id: userId,
          name,
          updated_at: now,
        });
        if (insertBoardErr) throw insertBoardErr;
      }

      // Retry version allocation on unique (board_id, version) conflicts
      for (let attempt = 0; attempt < 3; attempt++) {
        const { data: latestState, error: latestErr } = await supabase
          .from("board_states")
          .select("version")
          .eq("board_id", boardId)
          .order("version", { ascending: false })
          .limit(1)
          .maybeSingle();
        if (latestErr) throw latestErr;

        const nextVersion = (latestState?.version || 0) + 1;
        const snapshotId = crypto.randomUUID();

        // Insert inactive first so current active row stays valid if insert conflicts
        const { error: insertError } = await supabase.from("board_states").insert({
          id: snapshotId,
          board_id: boardId,
          version: nextVersion,
          canvas_data: canvasData,
          chat_data: chatData ?? null,
          summary: summary || `Saved revision v${nextVersion}`,
          is_active: false,
          created_at: now,
        });

        if (insertError) {
          if (insertError.code === "23505" && attempt < 2) continue;
          throw insertError;
        }

        const { error: deactivateErr } = await supabase
          .from("board_states")
          .update({ is_active: false })
          .eq("board_id", boardId)
          .eq("is_active", true);
        if (deactivateErr) throw deactivateErr;

        const { error: activateErr } = await supabase
          .from("board_states")
          .update({ is_active: true })
          .eq("id", snapshotId);
        if (activateErr) throw activateErr;

        return {
          success: true,
          version: nextVersion,
          snapshotId,
          isCloudPersisted: true,
        };
      }

      throw new Error("Concurrent write conflict saving board revision");
    } catch (err) {
      console.error("Supabase save failed:", err);
      return {
        success: false,
        version: 0,
        snapshotId: "",
        isCloudPersisted: false,
        message: err instanceof Error ? err.message : "Failed to save board to Supabase",
      };
    }
  }

  // Fallback: In-memory store (zero-config mode only)
  const existingBoard = memoryBoards.get(boardId);
  if (existingBoard) {
    if (existingBoard.userId && existingBoard.userId !== userId) {
      return {
        success: false,
        version: 0,
        snapshotId: "",
        isCloudPersisted: false,
        forbidden: true,
        message: "You do not have permission to modify this board.",
      };
    }
    existingBoard.name = name;
    existingBoard.updatedAt = now;
  } else {
    memoryBoards.set(boardId, {
      id: boardId,
      userId,
      name,
      createdAt: now,
      updatedAt: now,
    });
  }

  const existingStates = memoryStates.get(boardId) || [];
  const nextVersion = existingStates.length > 0 ? existingStates[existingStates.length - 1].version + 1 : 1;

  for (const s of existingStates) {
    s.isActive = false;
  }

  const snapshotId = crypto.randomUUID();
  const newSnapshot: BoardStateSnapshot = {
    id: snapshotId,
    boardId,
    version: nextVersion,
    canvasData,
    chatData,
    summary: summary || `Saved revision v${nextVersion}`,
    createdAt: now,
    isActive: true,
  };

  existingStates.push(newSnapshot);

  // Bound memory snapshots to prevent memory bloat in long sessions (keep latest 50)
  const MAX_SNAPSHOTS_PER_BOARD = 50;
  if (existingStates.length > MAX_SNAPSHOTS_PER_BOARD) {
    existingStates.splice(0, existingStates.length - MAX_SNAPSHOTS_PER_BOARD);
  }

  memoryStates.set(boardId, existingStates);

  return {
    success: true,
    version: nextVersion,
    snapshotId,
    isCloudPersisted: false,
    message:
      "Persisted to development store. Add NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY to save directly to Supabase cloud.",
  };
}

/**
 * Loads the active board state, verifying ownership.
 */
export async function getActiveBoardState(
  boardId: string,
  userId?: string | null,
  accessToken?: string | null
): Promise<{
  board: BoardMetadata | null;
  state: BoardStateSnapshot | null;
  isCloudPersisted: boolean;
  forbidden?: boolean;
}> {
  const supabase = getSupabaseClientForUser(accessToken);

  if (supabase) {
    try {
      const { data: board, error: boardErr } = await supabase
        .from("boards")
        .select("*")
        .eq("id", boardId)
        .maybeSingle();
      if (boardErr) throw boardErr;

      if (!board) {
        return { board: null, state: null, isCloudPersisted: true };
      }

      if (board.user_id !== userId) {
        return { board: null, state: null, isCloudPersisted: true, forbidden: true };
      }

      const { data: state, error: stateErr } = await supabase
        .from("board_states")
        .select("*")
        .eq("board_id", boardId)
        .eq("is_active", true)
        .order("version", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (stateErr) throw stateErr;

      return {
        board: {
          id: board.id,
          userId: board.user_id,
          name: board.name,
          description: board.description,
          createdAt: board.created_at,
          updatedAt: board.updated_at,
        },
        state: state
          ? {
              id: state.id,
              boardId: state.board_id,
              version: state.version,
              canvasData: state.canvas_data,
              chatData: state.chat_data,
              summary: state.summary,
              createdAt: state.created_at,
              isActive: state.is_active,
            }
          : null,
        isCloudPersisted: true,
      };
    } catch (err) {
      console.error("Supabase getActiveBoardState failed:", err);
      throw err;
    }
  }

  // Memory fallback
  const board = memoryBoards.get(boardId) || null;
  if (!board) {
    return { board: null, state: null, isCloudPersisted: false };
  }
  if (board.userId && board.userId !== userId) {
    return { board: null, state: null, isCloudPersisted: false, forbidden: true };
  }

  const states = memoryStates.get(boardId) || [];
  const state = states.find((s) => s.isActive) || states[states.length - 1] || null;

  return {
    board,
    state,
    isCloudPersisted: false,
  };
}

/**
 * Retrieves the version history of a board after verifying ownership.
 */
export async function getBoardHistory(
  boardId: string,
  userId?: string | null,
  accessToken?: string | null
): Promise<{
  history: Array<{
    id: string;
    version: number;
    summary?: string;
    createdAt: string;
    isActive: boolean;
  }>;
  forbidden?: boolean;
}> {
  const supabase = getSupabaseClientForUser(accessToken);

  if (supabase) {
    const { data: board, error: boardErr } = await supabase
      .from("boards")
      .select("id, user_id")
      .eq("id", boardId)
      .maybeSingle();
    if (boardErr) throw boardErr;
    if (!board) return { history: [] };
    if (board.user_id !== userId) return { history: [], forbidden: true };

    const { data, error: histErr } = await supabase
      .from("board_states")
      .select("id, version, summary, created_at, is_active")
      .eq("board_id", boardId)
      .order("version", { ascending: false });
    if (histErr) throw histErr;

    return {
      history: (data || []).map((d) => ({
        id: d.id,
        version: d.version,
        summary: d.summary,
        createdAt: d.created_at,
        isActive: d.is_active,
      })),
    };
  }

  const board = memoryBoards.get(boardId);
  if (board?.userId && board.userId !== userId) {
    return { history: [], forbidden: true };
  }

  const states = memoryStates.get(boardId) || [];
  return {
    history: [...states].reverse().map((s) => ({
      id: s.id,
      version: s.version,
      summary: s.summary,
      createdAt: s.createdAt,
      isActive: s.isActive,
    })),
  };
}

/**
 * Rolls back a board to a specific version number after verifying ownership.
 */
export async function rollbackBoardVersion(
  boardId: string,
  targetVersion: number,
  userId?: string | null,
  accessToken?: string | null
): Promise<{ success: boolean; state: BoardStateSnapshot | null; forbidden?: boolean }> {
  const supabase = getSupabaseClientForUser(accessToken);

  if (supabase) {
    const { data: board, error: boardErr } = await supabase
      .from("boards")
      .select("id, user_id")
      .eq("id", boardId)
      .maybeSingle();
    if (boardErr) throw boardErr;
    if (!board) return { success: false, state: null };
    if (board.user_id !== userId) return { success: false, state: null, forbidden: true };

    const { data: targetState, error: targetErr } = await supabase
      .from("board_states")
      .select("*")
      .eq("board_id", boardId)
      .eq("version", targetVersion)
      .maybeSingle();
    if (targetErr) throw targetErr;

    if (!targetState) {
      return { success: false, state: null };
    }

    const { error: deactErr } = await supabase
      .from("board_states")
      .update({ is_active: false })
      .eq("board_id", boardId)
      .eq("is_active", true);
    if (deactErr) throw deactErr;

    const { error: actErr } = await supabase
      .from("board_states")
      .update({ is_active: true })
      .eq("id", targetState.id);
    if (actErr) throw actErr;

    return {
      success: true,
      state: {
        id: targetState.id,
        boardId: targetState.board_id,
        version: targetState.version,
        canvasData: targetState.canvas_data,
        chatData: targetState.chat_data,
        summary: targetState.summary,
        createdAt: targetState.created_at,
        isActive: true,
      },
    };
  }

  // Memory fallback
  const board = memoryBoards.get(boardId);
  if (board?.userId && board.userId !== userId) {
    return { success: false, state: null, forbidden: true };
  }

  const states = memoryStates.get(boardId) || [];
  const target = states.find((s) => s.version === targetVersion);
  if (!target) return { success: false, state: null };

  for (const s of states) {
    s.isActive = s.version === targetVersion;
  }

  return { success: true, state: target };
}

/**
 * Lists boards scoped strictly to the authenticated userId.
 */
export async function listBoards(
  userId: string | null,
  accessToken?: string | null
): Promise<{
  boards: Array<BoardMetadata & { nodeCount?: number; edgeCount?: number }>;
  isCloudPersisted: boolean;
}> {
  if (!userId) {
    return { boards: [], isCloudPersisted: isSupabaseConfigured() };
  }

  const supabase = getSupabaseClientForUser(accessToken);

  if (supabase) {
    const { data: boards, error } = await supabase
      .from("boards")
      .select("id, user_id, name, description, created_at, updated_at")
      .eq("user_id", userId)
      .order("updated_at", { ascending: false });

    if (error) throw error;

    return {
      boards: (boards || []).map((b) => ({
        id: b.id,
        userId: b.user_id,
        name: b.name,
        description: b.description,
        createdAt: b.created_at,
        updatedAt: b.updated_at,
      })),
      isCloudPersisted: true,
    };
  }

  // Memory fallback — ONLY return boards owned by this exact userId
  const boardsList = Array.from(memoryBoards.values())
    .filter((b) => b.userId === userId)
    .map((b) => {
      const states = memoryStates.get(b.id) || [];
      const active = states.find((s) => s.isActive) || states[states.length - 1];
      let nodeCount = 0;
      let edgeCount = 0;
      if (active && active.canvasData && typeof active.canvasData === "object") {
        const data = active.canvasData as Record<string, unknown>;
        nodeCount = Array.isArray(data.nodes) ? data.nodes.length : 0;
        edgeCount = Array.isArray(data.edges) ? data.edges.length : 0;
      }

      return {
        ...b,
        nodeCount,
        edgeCount,
      };
    });

  boardsList.sort(
    (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
  );

  return {
    boards: boardsList,
    isCloudPersisted: false,
  };
}

/**
 * Deletes a board by ID after verifying ownership.
 */
export async function deleteBoard(
  boardId: string,
  userId?: string | null,
  accessToken?: string | null
): Promise<{ success: boolean; forbidden?: boolean }> {
  const supabase = getSupabaseClientForUser(accessToken);

  if (supabase) {
    const { data: existing, error: fetchErr } = await supabase
      .from("boards")
      .select("id, user_id")
      .eq("id", boardId)
      .maybeSingle();
    if (fetchErr) throw fetchErr;
    if (!existing) return { success: false };
    if (existing.user_id !== userId) return { success: false, forbidden: true };

    const { error: statesErr } = await supabase.from("board_states").delete().eq("board_id", boardId);
    if (statesErr) throw statesErr;

    const { error: delErr } = await supabase.from("boards").delete().eq("id", boardId).eq("user_id", userId);
    if (delErr) throw delErr;

    return { success: true };
  }

  const existing = memoryBoards.get(boardId);
  if (!existing) {
    return { success: false };
  }
  if (existing.userId && existing.userId !== userId) {
    return { success: false, forbidden: true };
  }

  memoryBoards.delete(boardId);
  memoryStates.delete(boardId);
  return { success: true };
}

/**
 * Returns in-memory storage metrics and capacity diagnostics.
 */
export function getStorageMetrics(): {
  inMemoryBoardsCount: number;
  inMemorySnapshotsCount: number;
  isCloudPersisted: boolean;
} {
  let totalSnapshots = 0;
  for (const states of memoryStates.values()) {
    totalSnapshots += states.length;
  }
  return {
    inMemoryBoardsCount: memoryBoards.size,
    inMemorySnapshotsCount: totalSnapshots,
    isCloudPersisted: isSupabaseConfigured(),
  };
}
