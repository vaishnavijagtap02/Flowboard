// Main page — Assembles the Flowboard workspace.
// Toolbar (top) + ChatPanel (left, toggled) + Canvas (center) + PropertySidebar (right)
// Supports loading and persisting specific board projects via ?id=... query parameter.

"use client";

import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { ReactFlowProvider } from "@xyflow/react";
import { Toolbar } from "@/components/toolbar/Toolbar";
import { CanvasArea } from "@/components/canvas/CanvasArea";
import { PropertySidebar } from "@/components/sidebar/PropertySidebar";
import { ChatPanel } from "@/components/chat/ChatPanel";
import { ArtifactPanel } from "@/components/artifacts/ArtifactPanel";
import { ArchitectureHealthDrawer } from "@/components/inspector/ArchitectureHealthDrawer";
import { VersionHistoryDrawer } from "@/components/inspector/VersionHistoryDrawer";
import { GitHubModal } from "@/components/github/GitHubModal";
import { VisionUploadModal } from "@/components/canvas/VisionUploadModal";

function BoardWorkspace() {
  const searchParams = useSearchParams();
  const boardId = searchParams.get("id");

  return (
    <ReactFlowProvider>
      <div className="flex h-screen flex-col overflow-hidden bg-background text-foreground transition-colors">
        {/* Top toolbar */}
        <Toolbar />

        {/* Main content: Chat (left) + Canvas (center) + Sidebar (right) */}
        <div className="flex flex-1 overflow-hidden relative">
          {/* Chat panel (left, collapsible) */}
          <ChatPanel />

          {/* Canvas takes remaining space */}
          <div className="flex-1 relative overflow-hidden">
            <CanvasArea boardId={boardId} />
          </div>

          {/* Property sidebar (right) */}
          <PropertySidebar />
        </div>
      </div>

      {/* Artifact panel (modal overlay) */}
      <ArtifactPanel />

      {/* Architecture Linter & Health inspector (slide-over drawer) */}
      <ArchitectureHealthDrawer />

      {/* Version History & Rollback drawer */}
      <VersionHistoryDrawer />

      {/* GitHub Sync & Pull Request modal */}
      <GitHubModal />

      {/* Multimodal Architecture Scanner from Screenshot modal */}
      <VisionUploadModal />
    </ReactFlowProvider>
  );
}

export default function Home() {
  return (
    <Suspense fallback={null}>
      <BoardWorkspace />
    </Suspense>
  );
}
