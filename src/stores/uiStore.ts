// UI Store — Manages panel visibility, selection, transient UI state, and Midnight Navy & Ice Blue theme.

import { useSyncExternalStore } from "react";
import { create } from "zustand";
import type { GeneratedArtifact } from "@/types/artifacts";

export type AppTheme = "light" | "dark";
export type BotanicalTheme = AppTheme; // Backward-compatible alias

interface UIStore {
  // ─── Theme State ────────────────────────────────────────────────────────
  theme: AppTheme;
  toggleTheme: () => void;
  setTheme: (theme: AppTheme) => void;

  // ─── Selection ──────────────────────────────────────────────────────────
  selectedNodeId: string | null;
  selectedEdgeId: string | null;

  // ─── Panel State ────────────────────────────────────────────────────────
  isChatOpen: boolean;
  isPropertySidebarOpen: boolean;
  isArtifactPanelOpen: boolean;
  isLinterOpen: boolean;
  isHistoryOpen: boolean;
  isGitHubModalOpen: boolean;
  isVisionModalOpen: boolean;
  activeArtifact: GeneratedArtifact | null;

  // ─── Actions ────────────────────────────────────────────────────────────
  selectNode: (nodeId: string | null) => void;
  selectEdge: (edgeId: string | null) => void;
  clearSelection: () => void;
  toggleChat: () => void;
  setChatOpen: (open: boolean) => void;
  togglePropertySidebar: () => void;
  toggleLinter: () => void;
  setLinterOpen: (open: boolean) => void;
  toggleHistory: () => void;
  setHistoryOpen: (open: boolean) => void;
  openGitHubModal: () => void;
  closeGitHubModal: () => void;
  openArtifactPanel: () => void;
  closeArtifactPanel: () => void;
  openVisionModal: () => void;
  closeVisionModal: () => void;
  setActiveArtifact: (artifact: GeneratedArtifact | null) => void;
}

function readDomTheme(): AppTheme {
  if (typeof document !== "undefined") {
    return document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
  }
  return "light";
}

function applyThemeToDOM(theme: AppTheme) {
  if (typeof document !== "undefined") {
    document.documentElement.setAttribute("data-theme", theme);
    if (theme === "dark") {
      document.documentElement.classList.add("dark");
    } else {
      document.documentElement.classList.remove("dark");
    }
    try {
      localStorage.setItem("flowboard:theme", theme);
    } catch {}
  }
}

export const useUIStore = create<UIStore>((set) => ({
  // ─── Initial State ──────────────────────────────────────────────────────
  theme: "light",
  selectedNodeId: null,
  selectedEdgeId: null,
  isChatOpen: false,
  isPropertySidebarOpen: true,
  isArtifactPanelOpen: false,
  isLinterOpen: false,
  isHistoryOpen: false,
  isGitHubModalOpen: false,
  isVisionModalOpen: false,
  activeArtifact: null,

  // ─── Theme Actions ──────────────────────────────────────────────────────
  toggleTheme: () => {
    const current = readDomTheme();
    const nextTheme = current === "light" ? "dark" : "light";
    applyThemeToDOM(nextTheme);
    set({ theme: nextTheme });
  },

  setTheme: (theme: AppTheme) => {
    applyThemeToDOM(theme);
    set({ theme });
  },

  // ─── Selection Actions ──────────────────────────────────────────────────
  selectNode: (nodeId) => {
    set({
      selectedNodeId: nodeId,
      selectedEdgeId: null,
      isPropertySidebarOpen: nodeId !== null,
    });
  },

  selectEdge: (edgeId) => {
    set({
      selectedNodeId: null,
      selectedEdgeId: edgeId,
      isPropertySidebarOpen: edgeId !== null,
    });
  },

  clearSelection: () => {
    set({ selectedNodeId: null, selectedEdgeId: null });
  },

  toggleChat: () => {
    set((state) => ({ isChatOpen: !state.isChatOpen }));
  },

  setChatOpen: (open) => {
    set({ isChatOpen: open });
  },

  togglePropertySidebar: () => {
    set((state) => ({
      isPropertySidebarOpen: !state.isPropertySidebarOpen,
    }));
  },

  toggleLinter: () => {
    set((state) => ({
      isLinterOpen: !state.isLinterOpen,
      isHistoryOpen: !state.isLinterOpen ? false : state.isHistoryOpen,
    }));
  },

  setLinterOpen: (open) => {
    set((state) => ({
      isLinterOpen: open,
      isHistoryOpen: open ? false : state.isHistoryOpen,
    }));
  },

  toggleHistory: () => {
    set((state) => ({
      isHistoryOpen: !state.isHistoryOpen,
      isLinterOpen: !state.isHistoryOpen ? false : state.isLinterOpen,
    }));
  },

  setHistoryOpen: (open) => {
    set((state) => ({
      isHistoryOpen: open,
      isLinterOpen: open ? false : state.isLinterOpen,
    }));
  },

  openGitHubModal: () => {
    set({ isGitHubModalOpen: true });
  },

  closeGitHubModal: () => {
    set({ isGitHubModalOpen: false });
  },

  openArtifactPanel: () => {
    set({ isArtifactPanelOpen: true });
  },

  closeArtifactPanel: () => {
    set({ isArtifactPanelOpen: false, activeArtifact: null });
  },

  openVisionModal: () => {
    set({ isVisionModalOpen: true });
  },

  closeVisionModal: () => {
    set({ isVisionModalOpen: false });
  },

  setActiveArtifact: (artifact) => {
    set({ activeArtifact: artifact });
  },
}));

function subscribeTheme(listener: () => void) {
  const unsubStore = useUIStore.subscribe(listener);
  if (typeof document === "undefined" || typeof MutationObserver === "undefined") {
    return unsubStore;
  }
  const observer = new MutationObserver(() => listener());
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"],
  });
  return () => {
    unsubStore();
    observer.disconnect();
  };
}

/**
 * Hydration-safe hook that stays synced with layout.tsx's pre-paint localStorage theme script.
 */
export function useHydratedTheme(): AppTheme {
  return useSyncExternalStore(subscribeTheme, readDomTheme, () => "light");
}
