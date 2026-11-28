// Canvas Store — Source of truth for all nodes and edges on the canvas.
// Handles CRUD operations, React Flow callbacks, and persistence.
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
import type { SemanticNode, SemanticGraph } from "@/types/semantic";
import type { AIMutationPlan, MutationResult } from "@/types/mutations";
import { processAndApplyMutations } from "@/engine/mutationEngine";
import { serializeForAI } from "@/engine/serializer";
import { saveState, loadState, clearState } from "@/lib/persistence";
import { useChatStore } from "./chatStore";
import { layoutEntireGraph } from "@/engine/layoutEngine";
import { ARCHITECTURE_TEMPLATES } from "@/lib/templates";

export type SaveStatus = "saved" | "saving" | "unsaved" | "error";

interface CanvasStore {
  // ─── State ────────────────────────────────────────────────────────────────
  boardId: string | null;
  userScope: string | null;
  boardTitle: string;
  nodes: FlowNode[];
  edges: FlowEdge[];
  viewport: ViewportState;
  saveStatus: SaveStatus;

  // ─── Context & Title ──────────────────────────────────────────────────────
  setBoardContext: (boardId: string | null, userScope?: string | null) => void;
  setSaveStatus: (status: SaveStatus) => void;
  setBoardTitle: (title: string) => void;

  // ─── Node CRUD ────────────────────────────────────────────────────────────
  addNode: (node: FlowNode) => void;
  removeNode: (nodeId: string) => void;
  updateNodeData: (nodeId: string, data: Partial<SemanticNode>) => void;

  // ─── Edge CRUD ────────────────────────────────────────────────────────────
  addEdge: (edge: FlowEdge) => void;
  removeEdge: (edgeId: string) => void;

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

  // ─── Serialization ────────────────────────────────────────────────────────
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

  setBoardContext: (boardId, userScope) =>
    set((state) => ({
      boardId,
      userScope: userScope !== undefined ? userScope : state.userScope,
    })),

  setSaveStatus: (saveStatus) => set({ saveStatus }),

  setBoardTitle: (boardTitle) => set({ boardTitle, saveStatus: "unsaved" }),

  setGraphState: (params) => {
    set((state) => ({
      boardId: params.boardId !== undefined ? params.boardId : state.boardId,
      boardTitle: params.title || state.boardTitle,
      nodes: params.nodes,
      edges: params.edges,
      viewport: params.viewport || state.viewport,
      saveStatus: params.markSaved === false ? "unsaved" : "saved",
    }));
  },

  // ─── Node CRUD ──────────────────────────────────────────────────────────────

  addNode: (node) => {
    set((state) => ({ nodes: [...state.nodes, node], saveStatus: "unsaved" }));
  },

  removeNode: (nodeId) => {
    set((state) => ({
      nodes: state.nodes.filter((n) => n.id !== nodeId),
      // Also remove all edges connected to this node
      edges: state.edges.filter(
        (e) => e.source !== nodeId && e.target !== nodeId
      ),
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
      saveStatus: "unsaved",
    }));
  },

  // ─── Edge CRUD ──────────────────────────────────────────────────────────────

  addEdge: (edge) => {
    set((state) => ({ edges: [...state.edges, edge], saveStatus: "unsaved" }));
  },

  removeEdge: (edgeId) => {
    set((state) => ({
      edges: state.edges.filter((e) => e.id !== edgeId),
      saveStatus: "unsaved",
    }));
  },

  // ─── Layout & Templates ─────────────────────────────────────────────────────

  autoLayout: (direction = "TB") => {
    const { nodes, edges } = get();
    if (nodes.length === 0) return;
    const laidOutNodes = layoutEntireGraph(nodes, edges, direction);
    set({ nodes: laidOutNodes, saveStatus: "unsaved" });
  },

  loadTemplate: (templateId: string) => {
    const template = ARCHITECTURE_TEMPLATES.find((t) => t.id === templateId);
    if (!template) return;
    set({
      boardTitle: template.name,
      nodes: template.nodes,
      edges: template.edges,
      saveStatus: "unsaved",
    });
  },

  // ─── Batch Mutations (AI) ───────────────────────────────────────────────────
  // Delegates to engine/mutationEngine.ts for validation + layout + application.

  applyMutations: (plan) => {
    const { nodes, edges } = get();
    const { nodes: newNodes, edges: newEdges, result } =
      processAndApplyMutations(plan, nodes, edges);

    set({
      nodes: newNodes,
      edges: newEdges,
      saveStatus: result.applied.length > 0 ? "unsaved" : get().saveStatus,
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
    const hasDataChange = changes.some(
      (c) =>
        c.type === "add" ||
        c.type === "remove" ||
        c.type === "replace" ||
        (c.type === "position" && c.position !== undefined)
    );
    set((state) => ({
      nodes: applyNodeChanges(changes, state.nodes),
      saveStatus: hasDataChange ? "unsaved" : state.saveStatus,
    }));
  },

  onEdgesChange: (changes) => {
    const hasDataChange = changes.some(
      (c) => c.type === "add" || c.type === "remove" || c.type === "replace"
    );
    set((state) => ({
      edges: applyEdgeChanges(changes, state.edges),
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
      set({
        boardTitle: data.boardTitle || get().boardTitle,
        nodes: data.canvas.nodes ?? [],
        edges: data.canvas.edges ?? [],
        viewport: data.canvas.viewport ?? { x: 0, y: 0, zoom: 1 },
        saveStatus: "saved",
      });
      if (data.chat?.messages && data.chat.messages.length > 0) {
        useChatStore.getState().setMessages(data.chat.messages);
      }
      return true;
    }
    return false;
  },

  clearCanvas: () => {
    const { boardId, userScope } = get();
    set({
      nodes: [],
      edges: [],
      viewport: { x: 0, y: 0, zoom: 1 },
      saveStatus: "unsaved",
    });
    useChatStore.getState().clearMessages();
    clearState(boardId, userScope);
  },
}));
