// VersionHistoryDrawer — Slide-over panel for viewing revision snapshots and rolling back.

"use client";

import { useEffect, useState } from "react";
import { History, RotateCcw, CheckCircle2, Plus, X, AlertCircle } from "lucide-react";
import { useUIStore } from "@/stores/uiStore";
import { useCanvasStore } from "@/stores/canvasStore";
import { useChatStore } from "@/stores/chatStore";
import { getApiAuthHeaders } from "@/lib/clientAuth";
import type { FlowNode, FlowEdge, ViewportState } from "@/types/canvas";
import type { ChatMessage } from "@/types/chat";

interface HistoryEntry {
  id: string;
  version: number;
  summary?: string;
  createdAt: string;
  isActive: boolean;
}

export function VersionHistoryDrawer() {
  const isOpen = useUIStore((s) => s.isHistoryOpen);
  const setHistoryOpen = useUIStore((s) => s.setHistoryOpen);

  const boardId = useCanvasStore((s) => s.boardId);
  const setGraphState = useCanvasStore((s) => s.setGraphState);
  const saveToLocalStorage = useCanvasStore((s) => s.saveToLocalStorage);
  const saveNow = useCanvasStore((s) => s.saveNow);

  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [loadedTick, setLoadedTick] = useState(-1);
  const [requestTick, setRequestTick] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [checkpointNote, setCheckpointNote] = useState("");
  const [isSavingSnapshot, setIsSavingSnapshot] = useState(false);
  const [rollingBackVersion, setRollingBackVersion] = useState<number | null>(null);

  const isManagedBoard = Boolean(boardId && boardId !== "demo");
  const isLoading = isOpen && isManagedBoard && loadedTick !== requestTick;

  useEffect(() => {
    if (!isOpen || !boardId || boardId === "demo") return;
    const currentTick = requestTick;
    let cancelled = false;

    async function fetchHistory() {
      try {
        const authHeaders = await getApiAuthHeaders();
        const res = await fetch(
          `/api/boards/${encodeURIComponent(boardId!)}/history`,
          { headers: authHeaders }
        );
        const data = await res.json();
        if (cancelled) return;
        if (res.ok && data.success) {
          setHistory(data.history || []);
          setError(null);
        } else {
          setError(data.error || "Failed to load version history");
        }
      } catch (err) {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "Network error loading history");
      } finally {
        if (!cancelled) {
          setLoadedTick(currentTick);
        }
      }
    }

    void fetchHistory();
    return () => {
      cancelled = true;
    };
  }, [isOpen, boardId, requestTick]);

  if (!isOpen) return null;

  const refreshHistory = () => {
    setError(null);
    setRequestTick((t) => t + 1);
  };

  const handleSaveSnapshot = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isManagedBoard) return;
    setIsSavingSnapshot(true);
    setError(null);
    const ok = await saveNow(checkpointNote.trim() || "Manual checkpoint");
    setIsSavingSnapshot(false);
    if (ok) {
      setCheckpointNote("");
      refreshHistory();
    } else {
      setError("Could not save checkpoint snapshot");
    }
  };

  const handleRollback = async (version: number) => {
    if (!boardId || boardId === "demo") return;
    setRollingBackVersion(version);
    setError(null);
    try {
      const authHeaders = await getApiAuthHeaders();
      const res = await fetch(`/api/boards/${encodeURIComponent(boardId)}/history`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders },
        body: JSON.stringify({ version }),
      });
      const data = await res.json();
      if (!res.ok || !data.success || !data.restoredState?.canvasData) {
        setError(data.error || `Failed to roll back to v${version}`);
        return;
      }

      const canvas = data.restoredState.canvasData as {
        nodes?: FlowNode[];
        edges?: FlowEdge[];
        viewport?: ViewportState;
      };

      setGraphState({
        boardId,
        nodes: canvas.nodes || [],
        edges: canvas.edges || [],
        viewport: canvas.viewport,
        markSaved: true,
      });

      const chatMessages = data.restoredState.chatData?.messages as ChatMessage[] | undefined;
      if (Array.isArray(chatMessages)) {
        useChatStore.getState().setMessages(chatMessages);
      }

      saveToLocalStorage(boardId);
      refreshHistory();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to restore revision");
    } finally {
      setRollingBackVersion(null);
    }
  };

  return (
    <div className="fixed inset-y-0 right-0 z-40 w-96 max-w-[90vw] flex flex-col border-l border-border bg-card/95 shadow-2xl backdrop-blur-2xl animate-in slide-in-from-right duration-200">
      {/* Header */}
      <div className="flex items-center justify-between px-5 py-4 border-b border-border bg-secondary/30">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/15 text-primary border border-primary/25">
            <History size={17} />
          </div>
          <div>
            <h3 className="text-sm font-semibold text-foreground">Version History</h3>
            <p className="text-[11px] text-muted-foreground">
              Snapshots & one-click rollback
            </p>
          </div>
        </div>
        <button
          onClick={() => setHistoryOpen(false)}
          className="rounded-lg p-1.5 text-muted-foreground hover:bg-secondary hover:text-foreground transition-colors"
        >
          <X size={16} />
        </button>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-5 space-y-4">
        {!isManagedBoard ? (
          <div className="rounded-xl border border-dashed border-border bg-secondary/20 p-5 text-center space-y-2">
            <History size={24} className="mx-auto text-muted-foreground/60" />
            <p className="text-xs font-semibold text-foreground">
              Server Revisions Unavailable Here
            </p>
            <p className="text-[11px] text-muted-foreground leading-relaxed">
              {boardId === "demo"
                ? "Sandbox mode runs purely in memory. Create a board from the Dashboard to save and restore revision history."
                : "You are editing the local scratchpad. Create a saved board from the Dashboard to track versioned snapshots and rollbacks."}
            </p>
          </div>
        ) : (
          <>
            {/* Save Manual Checkpoint */}
            <form
              onSubmit={handleSaveSnapshot}
              className="rounded-xl border border-border bg-secondary/20 p-3 space-y-2"
            >
              <label className="block text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                Create Named Checkpoint
              </label>
              <div className="flex gap-1.5">
                <input
                  type="text"
                  value={checkpointNote}
                  onChange={(e) => setCheckpointNote(e.target.value)}
                  placeholder="e.g. Before adding Kafka..."
                  className="flex-1 min-w-0 rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs text-foreground placeholder:text-muted-foreground/60 focus:border-primary focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={isSavingSnapshot}
                  className="flex items-center gap-1 rounded-lg bg-primary px-2.5 py-1.5 text-xs font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-50 shrink-0"
                >
                  <Plus size={12} />
                  <span>{isSavingSnapshot ? "Saving" : "Snapshot"}</span>
                </button>
              </div>
            </form>

            {error && (
              <div className="rounded-xl border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive flex items-start gap-2">
                <AlertCircle size={14} className="shrink-0 mt-0.5" />
                <span className="flex-1">{error}</span>
              </div>
            )}

            {/* Revisions List */}
            {isLoading ? (
              <div className="space-y-2.5">
                {[1, 2, 3].map((i) => (
                  <div
                    key={i}
                    className="h-20 rounded-xl border border-border bg-secondary/20 animate-pulse"
                  />
                ))}
              </div>
            ) : history.length === 0 ? (
              <div className="rounded-xl border border-border bg-secondary/15 p-5 text-center text-xs text-muted-foreground">
                No revisions saved for this board yet.
              </div>
            ) : (
              <div className="space-y-2.5">
                {history.map((rev) => (
                  <div
                    key={rev.id}
                    className={`rounded-xl border p-3.5 transition-all ${
                      rev.isActive
                        ? "border-emerald-500/40 bg-emerald-500/5"
                        : "border-border bg-secondary/20"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <div className="flex items-center gap-2">
                        <span className="rounded bg-card border border-border px-1.5 py-0.5 font-mono text-[10px] font-bold text-foreground">
                          v{rev.version}
                        </span>
                        {rev.isActive && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[9px] font-bold text-emerald-500 border border-emerald-500/30">
                            <CheckCircle2 size={10} />
                            ACTIVE
                          </span>
                        )}
                      </div>
                      <span className="text-[10px] text-muted-foreground">
                        {new Date(rev.createdAt).toLocaleString(undefined, {
                          month: "short",
                          day: "numeric",
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </span>
                    </div>

                    <p className="text-xs text-foreground/90 mb-2.5">
                      {rev.summary || `Revision v${rev.version}`}
                    </p>

                    {!rev.isActive && (
                      <button
                        type="button"
                        onClick={() => handleRollback(rev.version)}
                        disabled={rollingBackVersion !== null}
                        className="w-full flex items-center justify-center gap-1.5 rounded-lg border border-border bg-card py-1.5 text-xs font-medium text-foreground hover:bg-secondary hover:border-primary/40 transition-colors disabled:opacity-50"
                      >
                        <RotateCcw size={12} />
                        <span>
                          {rollingBackVersion === rev.version
                            ? "Restoring..."
                            : `Restore v${rev.version}`}
                        </span>
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
