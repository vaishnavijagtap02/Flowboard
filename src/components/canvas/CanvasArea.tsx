// CanvasArea — Main React Flow canvas wrapper.
// Handles drag-to-add, node/edge events, viewport tracking, keyboard shortcuts (Undo/Redo/Save/Chat/Add),
// scoped localStorage + server autosave, and empty state blueprint prompt.

"use client";

import { useCallback, useRef, useEffect } from "react";
import {
  ReactFlow,
  MiniMap,
  Controls,
  Background,
  BackgroundVariant,
  type ReactFlowInstance,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { nanoid } from "nanoid";
import { Sparkles } from "lucide-react";

import { nodeTypes } from "@/components/canvas/nodes";
import { edgeTypes } from "@/components/edges/SemanticEdge";
import { FloatingNodePalette } from "@/components/canvas/FloatingNodePalette";
import { useCanvasStore } from "@/stores/canvasStore";
import { useUIStore, useHydratedTheme } from "@/stores/uiStore";
import { useChatStore } from "@/stores/chatStore";
import { useAuth } from "@/context/AuthContext";
import { getApiAuthHeaders, getLocalWorkspaceId } from "@/lib/clientAuth";
import { syncBoardToServer } from "@/lib/boardSync";
import type { FlowNode, FlowEdge, ViewportState } from "@/types/canvas";
import type { NodeType } from "@/types/semantic";
import { NODE_TYPE_CONFIG, AUTO_SAVE_DEBOUNCE_MS } from "@/lib/constants";
import { ARCHITECTURE_TEMPLATES } from "@/lib/templates";

function computeCanvasFingerprint(
  boardTitle: string,
  nodes: FlowNode[],
  edges: FlowEdge[]
): string {
  return JSON.stringify({
    boardTitle,
    nodes: nodes.map((n) => ({
      id: n.id,
      type: n.type,
      position: n.position,
      data: n.data,
    })),
    edges: edges.map((e) => ({
      id: e.id,
      source: e.source,
      target: e.target,
      data: e.data,
    })),
  });
}

export function CanvasArea({
  boardId = null,
  isDemo = false,
}: {
  boardId?: string | null;
  isDemo?: boolean;
}) {
  const reactFlowWrapper = useRef<HTMLDivElement>(null);
  const reactFlowInstance = useRef<ReactFlowInstance<FlowNode, FlowEdge> | null>(null);
  const hydratedScopeRef = useRef<string | null>(null);
  const lastSavedFingerprintRef = useRef<string | null>(null);

  const { user, loading: authLoading } = useAuth();

  // Canvas store
  const boardTitle = useCanvasStore((s) => s.boardTitle);
  const nodes = useCanvasStore((s) => s.nodes);
  const edges = useCanvasStore((s) => s.edges);
  const viewport = useCanvasStore((s) => s.viewport);
  const onNodesChange = useCanvasStore((s) => s.onNodesChange);
  const onEdgesChange = useCanvasStore((s) => s.onEdgesChange);
  const onConnect = useCanvasStore((s) => s.onConnect);
  const addNode = useCanvasStore((s) => s.addNode);
  const setViewport = useCanvasStore((s) => s.setViewport);
  const loadTemplate = useCanvasStore((s) => s.loadTemplate);
  const setBoardContext = useCanvasStore((s) => s.setBoardContext);
  const setGraphState = useCanvasStore((s) => s.setGraphState);
  const setSaveStatus = useCanvasStore((s) => s.setSaveStatus);
  const saveToLocalStorage = useCanvasStore((s) => s.saveToLocalStorage);
  const loadFromLocalStorage = useCanvasStore((s) => s.loadFromLocalStorage);
  const undo = useCanvasStore((s) => s.undo);
  const redo = useCanvasStore((s) => s.redo);
  const saveNow = useCanvasStore((s) => s.saveNow);

  // UI store
  const selectNode = useUIStore((s) => s.selectNode);
  const selectEdge = useUIStore((s) => s.selectEdge);
  const clearSelection = useUIStore((s) => s.clearSelection);
  const toggleChat = useUIStore((s) => s.toggleChat);
  const setChatOpen = useUIStore((s) => s.setChatOpen);
  const sendMessage = useChatStore((s) => s.sendMessage);

  const scopeKey = isDemo ? "demo" : boardId || "scratch";
  const userScope = user?.id || getLocalWorkspaceId();

  // BUG-24 & BUG-02 fix: Coordinated single-shot initialization per boardId / demo mode.
  useEffect(() => {
    if (!isDemo && authLoading) return;

    let cancelled = false;
    hydratedScopeRef.current = null;

    async function initializeWorkspace() {
      if (isDemo) {
        setBoardContext("demo", "demo");
        useChatStore.getState().clearMessages();
        loadTemplate("ecommerce");
        setSaveStatus("saved");
        const state = useCanvasStore.getState();
        lastSavedFingerprintRef.current = computeCanvasFingerprint(
          state.boardTitle,
          state.nodes,
          state.edges
        );
        hydratedScopeRef.current = "demo";
        return;
      }

      setBoardContext(boardId, userScope);

      if (boardId) {
        try {
          const authHeaders = await getApiAuthHeaders();
          const res = await fetch(`/api/boards/${encodeURIComponent(boardId)}`, {
            headers: authHeaders,
          });
          if (cancelled) return;

          if (res.ok) {
            const data = await res.json();
            if (cancelled) return;
            if (data.success && data.state?.canvasData) {
              const canvas = data.state.canvasData as {
                nodes?: FlowNode[];
                edges?: FlowEdge[];
                viewport?: ViewportState;
              };
              const nextTitle = data.board?.name || "Architecture Board";
              const nextNodes = canvas.nodes || [];
              const nextEdges = canvas.edges || [];
              setGraphState({
                boardId,
                title: nextTitle,
                nodes: nextNodes,
                edges: nextEdges,
                viewport: canvas.viewport,
                markSaved: true,
              });

              const chatMessages = data.state.chatData?.messages;
              if (Array.isArray(chatMessages)) {
                useChatStore.getState().setMessages(chatMessages);
              } else {
                useChatStore.getState().clearMessages();
              }

              saveToLocalStorage(boardId);
              lastSavedFingerprintRef.current = computeCanvasFingerprint(
                nextTitle,
                nextNodes,
                nextEdges
              );
              hydratedScopeRef.current = boardId;
              return;
            }
          }
        } catch (err) {
          console.error("Failed to load board by ID:", err);
        }

        if (cancelled) return;
        useChatStore.getState().clearMessages();
        const loadedDraft = loadFromLocalStorage(boardId);
        if (!loadedDraft) {
          setGraphState({
            boardId,
            nodes: [],
            edges: [],
            markSaved: true,
          });
        }
        const state = useCanvasStore.getState();
        lastSavedFingerprintRef.current = computeCanvasFingerprint(
          state.boardTitle,
          state.nodes,
          state.edges
        );
        hydratedScopeRef.current = boardId;
        return;
      }

      // Scratchpad (/board with no ?id=): load scratch localStorage once, else starter template
      const loaded = loadFromLocalStorage(null);
      if (!loaded) {
        useChatStore.getState().clearMessages();
        loadTemplate("ecommerce");
        setSaveStatus("saved");
      }
      const state = useCanvasStore.getState();
      lastSavedFingerprintRef.current = computeCanvasFingerprint(
        state.boardTitle,
        state.nodes,
        state.edges
      );
      hydratedScopeRef.current = "scratch";
    }

    void initializeWorkspace();
    return () => {
      cancelled = true;
    };
  }, [
    boardId,
    isDemo,
    userScope,
    authLoading,
    setBoardContext,
    setGraphState,
    setSaveStatus,
    loadTemplate,
    loadFromLocalStorage,
    saveToLocalStorage,
  ]);

  // BUG-25 & BUG-02 fix: Debounced autosave to BOTH scoped localStorage and POST /api/boards/save
  useEffect(() => {
    if (isDemo) return;
    if (hydratedScopeRef.current !== scopeKey) return;

    const fingerprint = computeCanvasFingerprint(boardTitle, nodes, edges);
    if (fingerprint === lastSavedFingerprintRef.current) {
      return;
    }

    setSaveStatus("unsaved");
    let cancelled = false;

    const timeout = setTimeout(async () => {
      saveToLocalStorage(boardId);

      if (!boardId) {
        if (!cancelled) {
          lastSavedFingerprintRef.current = fingerprint;
          setSaveStatus("saved");
        }
        return;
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
        summary: "Auto-saved canvas changes",
      });
      if (cancelled) return;
      if (result.success) {
        lastSavedFingerprintRef.current = fingerprint;
        setSaveStatus("saved");
      } else {
        setSaveStatus("error");
      }
    }, AUTO_SAVE_DEBOUNCE_MS);

    return () => {
      cancelled = true;
      clearTimeout(timeout);
    };
  }, [
    boardId,
    isDemo,
    scopeKey,
    boardTitle,
    nodes,
    edges,
    viewport,
    saveToLocalStorage,
    setSaveStatus,
  ]);

  // Flush pending local & keepalive server save when hiding/closing tab
  useEffect(() => {
    if (isDemo) return;
    const handlePageHide = () => {
      const state = useCanvasStore.getState();
      if (state.saveStatus === "unsaved") {
        state.saveToLocalStorage(state.boardId);
        if (state.boardId && state.boardId !== "demo") {
          void syncBoardToServer({
            boardId: state.boardId,
            name: state.boardTitle,
            nodes: state.nodes,
            edges: state.edges,
            viewport: state.viewport,
            messages: useChatStore.getState().messages,
            summary: "Auto-saved before tab close",
            keepalive: true,
          });
        }
      }
    };
    window.addEventListener("pagehide", handlePageHide);
    return () => window.removeEventListener("pagehide", handlePageHide);
  }, [isDemo]);

  // Global Keyboard Shortcuts (AI Chat, Undo, Redo, Save, Quick Node Add)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      const isEditingText =
        target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.isContentEditable;

      // Cmd/Ctrl+J: Toggle AI Chat
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "j") {
        e.preventDefault();
        toggleChat();
        return;
      }

      // Cmd/Ctrl+S: Save immediately
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (!isDemo) {
          void saveNow("Manual save (shortcut)");
        }
        return;
      }

      if (isEditingText) return;

      // Cmd/Ctrl+Z & Cmd/Ctrl+Shift+Z / Cmd/Ctrl+Y: Undo / Redo
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) {
          redo();
        } else {
          undo();
        }
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "y") {
        e.preventDefault();
        redo();
        return;
      }

      // Quick single-key node spawning
      const keyMap: Record<string, NodeType> = {
        s: "service",
        d: "database",
        a: "api",
        q: "queue",
        c: "cache",
        g: "gateway",
        w: "client",
      };

      const matchedType = keyMap[e.key.toLowerCase()];
      if (matchedType && reactFlowInstance.current && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const config = NODE_TYPE_CONFIG[matchedType];
        const centerX = window.innerWidth / 2;
        const centerY = window.innerHeight / 2;
        const position = reactFlowInstance.current.screenToFlowPosition({
          x: centerX + (Math.random() * 80 - 40),
          y: centerY + (Math.random() * 80 - 40),
        });

        const id = `${matchedType}-${nanoid(6)}`;
        const newNode: FlowNode = {
          id,
          type: matchedType,
          position,
          data: {
            id,
            type: matchedType,
            name: `New ${config.label}`,
            technology: config.defaultTech[0] || "",
            description: config.description,
            responsibilities: [],
          },
        };

        addNode(newNode);
        selectNode(id);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isDemo, toggleChat, saveNow, undo, redo, addNode, selectNode]);

  // Handle drag-over for toolbar drops
  const onDragOver = useCallback((event: React.DragEvent) => {
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
  }, []);

  // Handle drop from toolbar — creates a new node
  const onDrop = useCallback(
    (event: React.DragEvent) => {
      event.preventDefault();

      const nodeType = event.dataTransfer.getData(
        "application/flowboard-node-type"
      ) as NodeType;

      if (!nodeType || !reactFlowInstance.current) return;

      const config = NODE_TYPE_CONFIG[nodeType] || NODE_TYPE_CONFIG.service;

      const position = reactFlowInstance.current.screenToFlowPosition({
        x: event.clientX,
        y: event.clientY,
      });

      const id = `${nodeType}-${nanoid(6)}`;

      const newNode: FlowNode = {
        id,
        type: nodeType,
        position,
        data: {
          id,
          type: nodeType,
          name: `New ${config.label}`,
          technology: config.defaultTech[0] || "",
          description: config.description,
          responsibilities: [],
        },
      };

      addNode(newNode);
      selectNode(id);
    },
    [addNode, selectNode]
  );

  const onInit = useCallback((instance: ReactFlowInstance<FlowNode, FlowEdge>) => {
    reactFlowInstance.current = instance;
  }, []);

  const onNodeClick = useCallback(
    (_: React.MouseEvent, node: FlowNode) => {
      selectNode(node.id);
    },
    [selectNode]
  );

  const onEdgeClick = useCallback(
    (_: React.MouseEvent, edge: { id: string }) => {
      selectEdge(edge.id);
    },
    [selectEdge]
  );

  const onPaneClick = useCallback(() => {
    clearSelection();
  }, [clearSelection]);

  const onMoveEnd = useCallback(
    (_: unknown, viewport: { x: number; y: number; zoom: number }) => {
      setViewport(viewport);
    },
    [setViewport]
  );

  const theme = useHydratedTheme();

  return (
    <div ref={reactFlowWrapper} className="relative h-full w-full bg-background overflow-hidden transition-colors duration-200">
      <ReactFlow
        nodes={nodes}
        edges={edges}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={onConnect}
        onInit={onInit}
        onDrop={onDrop}
        onDragOver={onDragOver}
        onNodeClick={onNodeClick}
        onEdgeClick={onEdgeClick}
        onPaneClick={onPaneClick}
        onMoveEnd={onMoveEnd}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        defaultEdgeOptions={{
          type: "semantic",
          animated: false,
        }}
        fitView
        snapToGrid
        snapGrid={[20, 20]}
        connectionLineStyle={{ stroke: "#0284C7", strokeWidth: 2 }}
        deleteKeyCode={["Backspace", "Delete"]}
        className="bg-background"
      >
        <Background
          variant={BackgroundVariant.Dots}
          gap={24}
          size={1.2}
          color={
            theme === "dark"
              ? "rgba(143, 166, 191, 0.16)"
              : "rgba(15, 29, 51, 0.12)"
          }
        />

        <Controls
          position="bottom-left"
          className="!m-4 !border-border !bg-card !text-foreground"
        />

        <MiniMap
          position="bottom-right"
          className="!m-4 !border-border !bg-card"
          nodeStrokeWidth={3}
          pannable
          zoomable
        />
      </ReactFlow>

      {/* Floating Node Palette Dock */}
      <FloatingNodePalette />

      {/* Empty State Banner (Shown when 0 nodes) */}
      {nodes.length === 0 && (
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none z-10 px-4">
          <div className="pointer-events-auto max-w-xl w-full rounded-2xl border border-border bg-card/95 backdrop-blur-xl p-6 text-center shadow-2xl">
            <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-xl bg-primary/10 text-primary border border-primary/20">
              <Sparkles size={20} />
            </div>
            <h2 className="text-base font-bold text-foreground mb-1">
              Start Designing Your System
            </h2>
            <p className="text-xs text-muted-foreground mb-5 leading-relaxed max-w-md mx-auto">
              Select an architectural blueprint to explore, drag components from the bottom palette, or prompt Flowboard AI to generate a custom topology.
            </p>

            <div className="mb-4 text-left">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground/80 mb-2 px-1">
                Architectural Blueprints:
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                {ARCHITECTURE_TEMPLATES.map((tmpl) => (
                  <button
                    key={tmpl.id}
                    onClick={() => loadTemplate(tmpl.id)}
                    className="flex flex-col text-left rounded-xl border border-border/80 bg-secondary/30 hover:bg-secondary/70 hover:border-primary/50 p-3 transition-all group"
                  >
                    <div className="flex items-center justify-between mb-1.5">
                      <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-primary/10 text-primary border border-primary/20">
                        {tmpl.badge}
                      </span>
                      <span className="text-[10px] text-muted-foreground">
                        {tmpl.nodeCount} nodes
                      </span>
                    </div>
                    <span className="text-xs font-semibold text-foreground group-hover:text-primary transition-colors line-clamp-1">
                      {tmpl.name}
                    </span>
                    <p className="text-[10px] text-muted-foreground line-clamp-2 mt-1 leading-snug">
                      {tmpl.description}
                    </p>
                  </button>
                ))}
              </div>
            </div>

            <div className="pt-2 border-t border-border/60">
              <button
                onClick={() => {
                  setChatOpen(true);
                  sendMessage("Design a resilient cloud architecture with API Gateway, microservices, database, cache, and message queue.");
                }}
                className="w-full flex items-center justify-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-xs font-semibold text-primary-foreground hover:opacity-95 transition-all shadow-md hover:shadow-primary/20"
              >
                <Sparkles size={14} />
                Prompt AI to Design Custom System
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
