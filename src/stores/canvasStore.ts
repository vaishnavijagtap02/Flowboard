// Canvas Store — Source of truth for all nodes and edges on the canvas.
// Handles CRUD operations, undo/redo history, React Flow callbacks, and scoped persistence.
// AI mutations are processed via the engine layer (engine/mutationEngine.ts).

import { create } from "zustand";
import {
  applyNodeChanges,
  applyEdgeChanges,
  type NodeChange,
  type EdgeChange,
  type Connection,
} from "@xyflow/react";
import { nanoid } from "nanoid";
import type { FlowNode, FlowEdge, ViewportState } from "@/types/canvas";
import type { SemanticNode, SemanticEdge, SemanticGraph } from "@/types/semantic";
import type { AIMutationPlan, MutationResult } from "@/types/mutations";
import { processAndApplyMutations } from "@/engine/mutationEngine";
import { serializeForAI } from "@/engine/serializer";
import { saveState, loadState, clearState } from "@/lib/persistence";
import { syncBoardToServer } from "@/lib/boardSync";
import { useChatStore } from "./chatStore";
import { layoutEntireGraph } from "@/engine/layoutEngine";
import { ARCHITECTURE_TEMPLATES } from "@/lib/templates";

export type SaveStatus = "saved" | "saving" | "unsaved" | "error";

interface HistorySnapshot {
  boardTitle: string;
  nodes: FlowNode[];
  edges: FlowEdge[];
}

const MAX_HISTORY_STEPS = 50;
const COALESCE_WINDOW_MS = 800;
let lastHistoryEdit = { key: "", time: 0 };

function resetCoalesce() {
  lastHistoryEdit = { key: "", time: 0 };
}

function createSnapshot(state: {
  boardTitle: string;
  nodes: FlowNode[];
  edges: FlowEdge[];
}): HistorySnapshot {
  return {
    boardTitle: state.boardTitle,
    nodes: state.nodes,
    edges: state.edges,
  };
}

function appendHistory(
  past: HistorySnapshot[],
  snapshot: HistorySnapshot,
  coalesceKey?: string
): HistorySnapshot[] {
  const now = Date.now();
  if (
    coalesceKey &&
    lastHistoryEdit.key === coalesceKey &&
    now - lastHistoryEdit.time < COALESCE_WINDOW_MS &&
    past.length > 0
  ) {
    lastHistoryEdit.time = now;
    return past;
  }

  lastHistoryEdit = coalesceKey ? { key: coalesceKey, time: now } : { key: "", time: 0 };
  const next = [...past, snapshot];
  if (next.length > MAX_HISTORY_STEPS) {
    next.splice(0, next.length - MAX_HISTORY_STEPS);
  }
  return next;
}

interface CanvasStore {
  // ─── State ────────────────────────────────────────────────────────────────
  boardId: string | null;
  userScope: string | null;
  boardTitle: string;
  nodes: FlowNode[];
  edges: FlowEdge[];
  viewport: ViewportState;
  saveStatus: SaveStatus;
  past: HistorySnapshot[];
  future: HistorySnapshot[];

  // ─── Context & Title ──────────────────────────────────────────────────────
  setBoardContext: (boardId: string | null, userScope?: string | null) => void;
  setSaveStatus: (status: SaveStatus) => void;
  setBoardTitle: (title: string) => void;

  // ─── Undo / Redo ──────────────────────────────────────────────────────────
  undo: () => void;
  redo: () => void;

  // ─── Node CRUD ────────────────────────────────────────────────────────────
  addNode: (node: FlowNode) => void;
  removeNode: (nodeId: string) => void;
  updateNodeData: (nodeId: string, data: Partial<SemanticNode>) => void;

  // ─── Edge CRUD ────────────────────────────────────────────────────────────
  addEdge: (edge: FlowEdge) => void;
  removeEdge: (edgeId: string) => void;
  updateEdgeData: (edgeId: string, data: Partial<SemanticEdge>) => void;

  // ─── Layout & Templates ───────────────────────────────────────────────────
  autoLayout: (direction?: "TB" | "LR") => void;
  loadTemplate: (templateId: string) => void;

  // ─── Batch (AI Mutations) ─────────────────────────────────────────────────
  applyMutations: (plan: AIMutationPlan) => MutationResult;

  // ─── React Flow Callbacks ─────────────────────────────────────────────────
  onNodesChange: (changes: NodeChange<FlowNode>[]) => void;
  onEdgesChange: (changes: EdgeChange<FlowEdge>[]) => void;
  onConnect: (connection: Connection) => void;
  setViewport: (viewport: ViewportState) => void;

  // ─── Serialization & Persistence ──────────────────────────────────────────
  getSemanticGraph: () => SemanticGraph;

  setGraphState: (params: {
    boardId?: string | null;
    title?: string;
    nodes: FlowNode[];
    edges: FlowEdge[];
    viewport?: ViewportState;
    markSaved?: boolean;
  }) => void;
  saveToLocalStorage: (boardIdOverride?: string | null) => void;
  loadFromLocalStorage: (boardIdOverride?: string | null) => boolean;
  saveNow: (summary?: string) => Promise<boolean>;
  clearCanvas: () => void;
}

export const useCanvasStore = create<CanvasStore>((set, get) => ({
  // ─── Initial State ──────────────────────────────────────────────────────────
  boardId: null,
  userScope: null,
  boardTitle: "Distributed System Architecture",
  nodes: [],
  edges: [],
  viewport: { x: 0, y: 0, zoom: 1 },
  saveStatus: "saved",
  past: [],
  future: [],

  setBoardContext: (boardId, userScope) =>
    set((state) => ({
      boardId,
      userScope: userScope !== undefined ? userScope : state.userScope,
    })),

  setSaveStatus: (saveStatus) => set({ saveStatus }),

  setBoardTitle: (boardTitle) =>
    set((state) => ({
      boardTitle,
      saveStatus: "unsaved",
      past: appendHistory(state.past, createSnapshot(state), "title"),
      future: [],
    })),

  setGraphState: (params) => {
    resetCoalesce();
    set((state) => ({
      boardId: params.boardId !== undefined ? params.boardId : state.boardId,
      boardTitle: params.title || state.boardTitle,
      nodes: params.nodes,
      edges: params.edges,
      viewport: params.viewport || state.viewport,
      saveStatus: params.markSaved === false ? "unsaved" : "saved",
      past: params.markSaved === false ? appendHistory(state.past, createSnapshot(state)) : [],
      future: [],
    }));
  },

  // ─── Undo / Redo ────────────────────────────────────────────────────────────

  undo: () => {
    resetCoalesce();
    set((state) => {
      if (state.past.length === 0) return state;
      const previous = state.past[state.past.length - 1];
      const nextPast = state.past.slice(0, -1);
      const nextFuture = [createSnapshot(state), ...state.future].slice(0, MAX_HISTORY_STEPS);
      return {
        boardTitle: previous.boardTitle,
        nodes: previous.nodes,
        edges: previous.edges,
        past: nextPast,
        future: nextFuture,
        saveStatus: "unsaved",
      };
    });
  },

  redo: () => {
    resetCoalesce();
    set((state) => {
      if (state.future.length === 0) return state;
      const [next, ...restFuture] = state.future;
      return {
        boardTitle: next.boardTitle,
        nodes: next.nodes,
        edges: next.edges,
        past: [...state.past, createSnapshot(state)].slice(-MAX_HISTORY_STEPS),
        future: restFuture,
        saveStatus: "unsaved",
      };
    });
  },

  // ─── Node CRUD ──────────────────────────────────────────────────────────────

  addNode: (node) => {
    set((state) => ({
      nodes: [...state.nodes, node],
      past: appendHistory(state.past, createSnapshot(state)),
      future: [],
      saveStatus: "unsaved",
    }));
  },

  removeNode: (nodeId) => {
    set((state) => ({
      nodes: state.nodes.filter((n) => n.id !== nodeId),
      edges: state.edges.filter(
        (e) => e.source !== nodeId && e.target !== nodeId
      ),
      past: appendHistory(state.past, createSnapshot(state)),
      future: [],
      saveStatus: "unsaved",
    }));
  },

  updateNodeData: (nodeId, data) => {
    set((state) => ({
      nodes: state.nodes.map((node) =>
        node.id === nodeId
          ? { ...node, data: { ...node.data, ...data } }
          : node
      ),
      past: appendHistory(state.past, createSnapshot(state), `node:${nodeId}`),
      future: [],
      saveStatus: "unsaved",
    }));
  },

  // ─── Edge CRUD ──────────────────────────────────────────────────────────────

  addEdge: (edge) => {
    set((state) => ({
      edges: [...state.edges, edge],
      past: appendHistory(state.past, createSnapshot(state)),
      future: [],
      saveStatus: "unsaved",
    }));
  },

  removeEdge: (edgeId) => {
    set((state) => ({
      edges: state.edges.filter((e) => e.id !== edgeId),
      past: appendHistory(state.past, createSnapshot(state)),
      future: [],
      saveStatus: "unsaved",
    }));
  },

  updateEdgeData: (edgeId, data) => {
    set((state) => ({
      edges: state.edges.map((edge) =>
        edge.id === edgeId
          ? ({
              ...edge,
              data: {
                relationship: edge.data?.relationship ?? "connects_to",
                ...edge.data,
                ...data,
              },
            } as FlowEdge)
          : edge
      ),
      past: appendHistory(state.past, createSnapshot(state), `edge:${edgeId}`),
      future: [],
      saveStatus: "unsaved",
    }));
  },

  // ─── Layout & Templates ─────────────────────────────────────────────────────

  autoLayout: (direction = "TB") => {
    const { nodes, edges } = get();
    if (nodes.length === 0) return;
    const laidOutNodes = layoutEntireGraph(nodes, edges, direction);
    set((state) => ({
      nodes: laidOutNodes,
      past: appendHistory(state.past, createSnapshot(state)),
      future: [],
      saveStatus: "unsaved",
    }));
  },

  loadTemplate: (templateId: string) => {
    const template = ARCHITECTURE_TEMPLATES.find((t) => t.id === templateId);
    if (!template) return;
    set((state) => ({
      boardTitle: template.name,
      nodes: template.nodes,
      edges: template.edges,
      past: appendHistory(state.past, createSnapshot(state)),
      future: [],
      saveStatus: "unsaved",
    }));
  },

  // ─── Batch Mutations (AI) ───────────────────────────────────────────────────
  // Delegates to engine/mutationEngine.ts for validation + layout + application.

  applyMutations: (plan) => {
    const state = get();
    const { nodes: newNodes, edges: newEdges, result } =
      processAndApplyMutations(plan, state.nodes, state.edges);

    set({
      nodes: newNodes,
      edges: newEdges,
      past:
        result.applied.length > 0
          ? appendHistory(state.past, createSnapshot(state))
          : state.past,
      future: result.applied.length > 0 ? [] : state.future,
      saveStatus: result.applied.length > 0 ? "unsaved" : state.saveStatus,
    });

    // Log rejected mutations for debugging
    if (result.rejected.length > 0) {
      console.warn(
        `[MutationEngine] ${result.rejected.length} mutation(s) rejected:`,
        result.rejected.map((r) => r.reason)
      );
    }

    return result;
  },

  // ─── React Flow Callbacks ───────────────────────────────────────────────────

  onNodesChange: (changes) => {
    const hasStructural = changes.some(
      (c) => c.type === "add" || c.type === "remove" || c.type === "replace"
    );
    const hasDrag = changes.some((c) => c.type === "position" && c.position !== undefined);

    set((state) => {
      let nextPast = state.past;
      let nextFuture = state.future;
      if (hasStructural) {
        nextPast = appendHistory(state.past, createSnapshot(state));
        nextFuture = [];
      } else if (hasDrag) {
        nextPast = appendHistory(state.past, createSnapshot(state), "drag");
        nextFuture = [];
      }

      return {
        nodes: applyNodeChanges(changes, state.nodes),
        past: nextPast,
        future: nextFuture,
        saveStatus: hasStructural || hasDrag ? "unsaved" : state.saveStatus,
      };
    });
  },

  onEdgesChange: (changes) => {
    const hasDataChange = changes.some(
      (c) => c.type === "add" || c.type === "remove" || c.type === "replace"
    );
    set((state) => ({
      edges: applyEdgeChanges(changes, state.edges),
      past: hasDataChange ? appendHistory(state.past, createSnapshot(state)) : state.past,
      future: hasDataChange ? [] : state.future,
      saveStatus: hasDataChange ? "unsaved" : state.saveStatus,
    }));
  },

  onConnect: (connection) => {
    const newEdge: FlowEdge = {
      id: `e-${nanoid(8)}`,
      source: connection.source,
      target: connection.target,
      type: "semantic",
      data: {
        relationship: "connects_to",
        label: "",
        protocol: "",
      },
    };
    set((state) => ({
      edges: [...state.edges, newEdge],
      past: appendHistory(state.past, createSnapshot(state)),
      future: [],
      saveStatus: "unsaved",
    }));
  },

  setViewport: (viewport) => {
    set({ viewport });
  },

  // ─── Serialization ─────────────────────────────────────────────────────────
  // Delegates to engine/serializer.ts for consistent semantic-only output.

  getSemanticGraph: (): SemanticGraph => {
    const { nodes, edges } = get();
    return serializeForAI(nodes, edges);
  },

  // ─── Persistence ────────────────────────────────────────────────────────────

  // BUG-02 fix: Persist and restore scoped by boardId + userScope, including boardTitle
  saveToLocalStorage: (boardIdOverride) => {
    const { nodes, edges, viewport, boardTitle, boardId, userScope } = get();
    const targetBoardId = boardIdOverride !== undefined ? boardIdOverride : boardId;
    const messages = useChatStore.getState().messages;
    saveState(nodes, edges, viewport, messages, boardTitle, targetBoardId, userScope);
  },

  loadFromLocalStorage: (boardIdOverride): boolean => {
    const { boardId, userScope } = get();
    const targetBoardId = boardIdOverride !== undefined ? boardIdOverride : boardId;
    const data = loadState(targetBoardId, userScope);
    if (data?.canvas) {
      resetCoalesce();
      set({
        boardTitle: data.boardTitle || get().boardTitle,
        nodes: data.canvas.nodes ?? [],
        edges: data.canvas.edges ?? [],
        viewport: data.canvas.viewport ?? { x: 0, y: 0, zoom: 1 },
        saveStatus: "saved",
        past: [],
        future: [],
      });
      if (data.chat?.messages && data.chat.messages.length > 0) {
        useChatStore.getState().setMessages(data.chat.messages);
      }
      return true;
    }
    return false;
  },

  saveNow: async (summary?: string): Promise<boolean> => {
    const { boardId, boardTitle, nodes, edges, viewport, saveToLocalStorage, setSaveStatus } =
      get();
    if (boardId === "demo") return true;

    saveToLocalStorage(boardId);
    if (!boardId) {
      setSaveStatus("saved");
      return true;
    }

    setSaveStatus("saving");
    const messages = useChatStore.getState().messages;
    const result = await syncBoardToServer({
      boardId,
      name: boardTitle,
      nodes,
      edges,
      viewport,
      messages,
      summary: summary || "Saved canvas changes",
    });

    setSaveStatus(result.success ? "saved" : "error");
    return result.success;
  },

  clearCanvas: () => {
    const state = get();
    set({
      nodes: [],
      edges: [],
      viewport: { x: 0, y: 0, zoom: 1 },
      past: appendHistory(state.past, createSnapshot(state)),
      future: [],
      saveStatus: "unsaved",
    });
    useChatStore.getState().clearMessages();
    clearState(state.boardId, state.userScope);
  },
}));
