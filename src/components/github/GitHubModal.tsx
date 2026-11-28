// GitHubModal — Connect PAT, import .flowboard/architecture.json, or open an Architecture PR.

"use client";

import { useState } from "react";
import {
  GitBranch,
  GitPullRequest,
  Download,
  X,
  KeyRound,
  CheckCircle2,
  AlertCircle,
  ExternalLink,
  RefreshCw,
} from "lucide-react";
import { useUIStore } from "@/stores/uiStore";
import { useCanvasStore } from "@/stores/canvasStore";
import { layoutEntireGraph } from "@/engine/layoutEngine";
import type { FlowNode, FlowEdge } from "@/types/canvas";
import type { SemanticGraph } from "@/types/semantic";

interface RepoOption {
  id: number;
  name: string;
  fullName: string;
  private: boolean;
  defaultBranch: string;
  description: string | null;
}

const SESSION_GH_TOKEN_KEY = "flowboard_gh_token";

export function GitHubModal() {
  const isOpen = useUIStore((s) => s.isGitHubModalOpen);
  const closeModal = useUIStore((s) => s.closeGitHubModal);

  const boardTitle = useCanvasStore((s) => s.boardTitle);
  const getSemanticGraph = useCanvasStore((s) => s.getSemanticGraph);
  const setGraphState = useCanvasStore((s) => s.setGraphState);
  const nodes = useCanvasStore((s) => s.nodes);

  const [token, setToken] = useState<string>(() => {
    if (typeof window !== "undefined") {
      return sessionStorage.getItem(SESSION_GH_TOKEN_KEY) || "";
    }
    return "";
  });
  const [rememberToken, setRememberToken] = useState(true);
  const [activeTab, setActiveTab] = useState<"import" | "pr">("pr");

  // Verified GitHub user state
  const [isVerifying, setIsVerifying] = useState(false);
  const [ghUser, setGhUser] = useState<{ username: string; rateLimitRemaining?: number } | null>(null);
  const [repos, setRepos] = useState<RepoOption[]>([]);

  // Target repository inputs
  const [owner, setOwner] = useState("");
  const [repo, setRepo] = useState("");
  const [importPath, setImportPath] = useState(".flowboard/architecture.json");
  const [gitRef, setGitRef] = useState("");

  // PR inputs
  const [baseBranch, setBaseBranch] = useState("");
  const [branchName, setBranchName] = useState("");
  const [prTitle, setPrTitle] = useState("");
  const [includeCompose, setIncludeCompose] = useState(true);
  const [includeReadme, setIncludeReadme] = useState(true);

  // Action results
  const [error, setError] = useState<string | null>(null);
  const [isImporting, setIsImporting] = useState(false);
  const [importedGraph, setImportedGraph] = useState<SemanticGraph | null>(null);
  const [isCreatingPr, setIsCreatingPr] = useState(false);
  const [createdPr, setCreatedPr] = useState<{
    prNumber: number;
    prUrl: string;
    branch: string;
  } | null>(null);

  if (!isOpen) return null;

  const persistTokenIfEnabled = (val: string) => {
    if (typeof window === "undefined") return;
    if (rememberToken && val.trim()) {
      sessionStorage.setItem(SESSION_GH_TOKEN_KEY, val.trim());
    } else {
      sessionStorage.removeItem(SESSION_GH_TOKEN_KEY);
    }
  };

  const handleVerify = async () => {
    const clean = token.trim();
    if (!clean) {
      setError("Enter a GitHub Personal Access Token (PAT) first.");
      return;
    }

    setIsVerifying(true);
    setError(null);
    persistTokenIfEnabled(clean);

    try {
      const res = await fetch("/api/github/verify", {
        headers: { "x-github-token": clean },
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setGhUser(null);
        setRepos([]);
        setError(data.error || "GitHub token verification failed");
        return;
      }

      setGhUser({
        username: data.user.username,
        rateLimitRemaining: data.user.rateLimitRemaining,
      });
      const repoList: RepoOption[] = data.repositories || [];
      setRepos(repoList);

      if (repoList.length > 0 && !owner && !repo) {
        const [firstOwner, firstRepo] = repoList[0].fullName.split("/");
        setOwner(firstOwner || "");
        setRepo(firstRepo || "");
        setBaseBranch(repoList[0].defaultBranch || "");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to verify GitHub token");
    } finally {
      setIsVerifying(false);
    }
  };

  const handleSelectRepo = (fullName: string) => {
    const selected = repos.find((r) => r.fullName === fullName);
    if (!selected) return;
    const [o, r] = selected.fullName.split("/");
    setOwner(o || "");
    setRepo(r || "");
    setBaseBranch(selected.defaultBranch || "");
  };

  const handleImportPreview = async () => {
    if (!token.trim() || !owner.trim() || !repo.trim()) {
      setError("GitHub token, repository owner, and repository name are required.");
      return;
    }

    setIsImporting(true);
    setError(null);
    setImportedGraph(null);
    persistTokenIfEnabled(token);

    try {
      const res = await fetch("/api/github/import", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-github-token": token.trim(),
        },
        body: JSON.stringify({
          owner: owner.trim(),
          repo: repo.trim(),
          path: importPath.trim() || ".flowboard/architecture.json",
          ref: gitRef.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success || !data.graph) {
        setError(data.error || "Failed to import architecture spec from GitHub");
        return;
      }
      setImportedGraph(data.graph);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to import from GitHub");
    } finally {
      setIsImporting(false);
    }
  };

  const handleApplyImported = () => {
    if (!importedGraph) return;

    const rawNodes: FlowNode[] = importedGraph.nodes.map((n, idx) => ({
      id: n.id,
      type: n.type,
      position: { x: (idx % 4) * 320, y: Math.floor(idx / 4) * 200 },
      data: n,
    }));
    const flowEdges: FlowEdge[] = importedGraph.edges.map((e) => ({
      id: e.id,
      source: e.source,
      target: e.target,
      type: "semantic",
      data: {
        relationship: e.relationship,
        label: e.label,
        protocol: e.protocol,
      },
    }));

    const laidOutNodes = layoutEntireGraph(rawNodes, flowEdges, "TB");
    setGraphState({
      title: `${owner}/${repo}`,
      nodes: laidOutNodes,
      edges: flowEdges,
      markSaved: false,
    });
    closeModal();
  };

  const compileArtifactText = async (
    graph: SemanticGraph,
    artifactType: "docker-compose" | "architecture-readme"
  ): Promise<string | null> => {
    const res = await fetch("/api/ai/artifacts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ graph, artifactType }),
    });
    if (!res.ok) return null;
    return res.text();
  };

  const handleCreatePR = async () => {
    if (!token.trim() || !owner.trim() || !repo.trim()) {
      setError("GitHub token, repository owner, and repository name are required.");
      return;
    }
    if (nodes.length === 0) {
      setError("Add at least one component to the canvas before opening a PR.");
      return;
    }

    setIsCreatingPr(true);
    setError(null);
    setCreatedPr(null);
    persistTokenIfEnabled(token);

    try {
      const graph = getSemanticGraph();
      const artifacts: Array<{ path: string; content: string }> = [];

      if (includeCompose) {
        const compose = await compileArtifactText(graph, "docker-compose");
        if (compose) artifacts.push({ path: "docker-compose.yml", content: compose });
      }
      if (includeReadme) {
        const readme = await compileArtifactText(graph, "architecture-readme");
        if (readme) artifacts.push({ path: "ARCHITECTURE.md", content: readme });
      }

      const res = await fetch("/api/github/pr", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-github-token": token.trim(),
        },
        body: JSON.stringify({
          owner: owner.trim(),
          repo: repo.trim(),
          baseBranch: baseBranch.trim() || undefined,
          branchName: branchName.trim() || undefined,
          prTitle: prTitle.trim() || `feat(architecture): update ${boardTitle}`,
          boardName: boardTitle,
          graph,
          artifacts,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setError(data.error || "Failed to create GitHub Pull Request");
        return;
      }

      setCreatedPr({
        prNumber: data.prNumber,
        prUrl: data.prUrl,
        branch: data.branch,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to open Pull Request");
    } finally {
      setIsCreatingPr(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-md animate-in fade-in duration-150 p-4">
      <div className="relative flex w-full max-w-xl flex-col rounded-2xl border border-border bg-card shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-border bg-secondary/30">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary/15 text-primary border border-primary/30">
              <GitBranch size={18} />
            </div>
            <div>
              <h2 className="text-sm font-bold text-foreground tracking-tight">
                GitHub Architecture Sync
              </h2>
              <p className="text-[11px] text-muted-foreground">
                Import specs from a repo or open a PR with semantic architecture diffs
              </p>
            </div>
          </div>
          <button
            onClick={closeModal}
            className="rounded-lg p-1.5 text-muted-foreground hover:bg-secondary hover:text-foreground transition-colors"
          >
            <X size={16} />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 space-y-4 max-h-[75vh] overflow-y-auto text-xs">
          {/* Token Bar */}
          <div className="rounded-xl border border-border bg-secondary/20 p-3.5 space-y-2.5">
            <div className="flex items-center justify-between">
              <label className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                <KeyRound size={12} />
                <span>GitHub Personal Access Token (PAT)</span>
              </label>
              {ghUser && (
                <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-500">
                  <CheckCircle2 size={11} />@{ghUser.username}
                </span>
              )}
            </div>

            <div className="flex gap-2">
              <input
                type="password"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder="ghp_xxxxxxxxxxxxxxxxxxxx"
                className="flex-1 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-mono text-foreground placeholder:text-muted-foreground/60 focus:border-primary focus:outline-none"
              />
              <button
                type="button"
                onClick={handleVerify}
                disabled={isVerifying || !token.trim()}
                className="rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-50"
              >
                {isVerifying ? "Checking..." : ghUser ? "Refresh" : "Verify"}
              </button>
            </div>

            <label className="flex items-center gap-2 text-[11px] text-muted-foreground cursor-pointer">
              <input
                type="checkbox"
                checked={rememberToken}
                onChange={(e) => {
                  setRememberToken(e.target.checked);
                  if (!e.target.checked && typeof window !== "undefined") {
                    sessionStorage.removeItem(SESSION_GH_TOKEN_KEY);
                  }
                }}
                className="rounded border-border"
              />
              <span>Remember in this tab session (never sent to third parties)</span>
            </label>
          </div>

          {error && (
            <div className="rounded-xl border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive flex items-start gap-2">
              <AlertCircle size={15} className="shrink-0 mt-0.5" />
              <p className="leading-relaxed">{error}</p>
            </div>
          )}

          {/* Repository Selector */}
          <div className="space-y-2.5">
            {repos.length > 0 && (
              <div>
                <label className="block text-[10px] font-semibold uppercase tracking-wider text-muted-foreground mb-1">
                  Quick Select Repository
                </label>
                <select
                  value={`${owner}/${repo}`}
                  onChange={(e) => handleSelectRepo(e.target.value)}
                  className="w-full rounded-lg border border-border bg-secondary/20 px-3 py-2 text-xs text-foreground focus:border-primary focus:outline-none"
                >
                  {repos.map((r) => (
                    <option key={r.id} value={r.fullName}>
                      {r.fullName} {r.private ? "(private)" : ""}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="block text-[10px] font-semibold uppercase tracking-wider text-muted-foreground mb-1">
                  Owner
                </label>
                <input
                  type="text"
                  value={owner}
                  onChange={(e) => setOwner(e.target.value)}
                  placeholder="octocat"
                  className="w-full rounded-lg border border-border bg-secondary/20 px-3 py-1.5 text-xs text-foreground focus:border-primary focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-[10px] font-semibold uppercase tracking-wider text-muted-foreground mb-1">
                  Repository
                </label>
                <input
                  type="text"
                  value={repo}
                  onChange={(e) => setRepo(e.target.value)}
                  placeholder="my-system"
                  className="w-full rounded-lg border border-border bg-secondary/20 px-3 py-1.5 text-xs text-foreground focus:border-primary focus:outline-none"
                />
              </div>
            </div>
          </div>

          {/* Mode Tabs */}
          <div className="flex gap-1 rounded-xl border border-border bg-secondary/30 p-1">
            <button
              type="button"
              onClick={() => {
                setActiveTab("pr");
                setError(null);
              }}
              className={`flex-1 flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-semibold transition-colors ${
                activeTab === "pr"
                  ? "bg-card text-foreground shadow-sm border border-border"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <GitPullRequest size={13} />
              <span>Open Pull Request</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveTab("import");
                setError(null);
              }}
              className={`flex-1 flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-semibold transition-colors ${
                activeTab === "import"
                  ? "bg-card text-foreground shadow-sm border border-border"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <Download size={13} />
              <span>Import Spec</span>
            </button>
          </div>

          {activeTab === "pr" ? (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[10px] font-semibold uppercase tracking-wider text-muted-foreground mb-1">
                    Base Branch (optional)
                  </label>
                  <input
                    type="text"
                    value={baseBranch}
                    onChange={(e) => setBaseBranch(e.target.value)}
                    placeholder="main (default)"
                    className="w-full rounded-lg border border-border bg-secondary/20 px-3 py-1.5 text-xs text-foreground focus:border-primary focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-semibold uppercase tracking-wider text-muted-foreground mb-1">
                    PR Branch (optional)
                  </label>
                  <input
                    type="text"
                    value={branchName}
                    onChange={(e) => setBranchName(e.target.value)}
                    placeholder="flowboard/arch-update"
                    className="w-full rounded-lg border border-border bg-secondary/20 px-3 py-1.5 text-xs text-foreground focus:border-primary focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[10px] font-semibold uppercase tracking-wider text-muted-foreground mb-1">
                  Pull Request Title
                </label>
                <input
                  type="text"
                  value={prTitle}
                  onChange={(e) => setPrTitle(e.target.value)}
                  placeholder={`feat(architecture): update ${boardTitle}`}
                  className="w-full rounded-lg border border-border bg-secondary/20 px-3 py-1.5 text-xs text-foreground focus:border-primary focus:outline-none"
                />
              </div>

              <div className="rounded-xl border border-border bg-secondary/15 p-3 space-y-1.5">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Files Committed (.flowboard/architecture.json always included)
                </p>
                <label className="flex items-center gap-2 text-[11px] text-foreground cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeCompose}
                    onChange={(e) => setIncludeCompose(e.target.checked)}
                  />
                  <span>Bundle compiled docker-compose.yml</span>
                </label>
                <label className="flex items-center gap-2 text-[11px] text-foreground cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeReadme}
                    onChange={(e) => setIncludeReadme(e.target.checked)}
                  />
                  <span>Bundle compiled ARCHITECTURE.md</span>
                </label>
              </div>

              {createdPr && (
                <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-3.5 space-y-1.5">
                  <p className="font-semibold text-emerald-500 flex items-center gap-1.5">
                    <CheckCircle2 size={14} />
                    Pull Request #{createdPr.prNumber} Created
                  </p>
                  <p className="text-[11px] text-muted-foreground font-mono">
                    Branch: {createdPr.branch}
                  </p>
                  <a
                    href={createdPr.prUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-xs font-semibold text-ai hover:underline"
                  >
                    <span>Open PR on GitHub</span>
                    <ExternalLink size={12} />
                  </a>
                </div>
              )}

              <button
                type="button"
                onClick={handleCreatePR}
                disabled={isCreatingPr}
                className="w-full flex items-center justify-center gap-2 rounded-xl bg-primary py-2.5 text-xs font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-50"
              >
                {isCreatingPr ? (
                  <>
                    <RefreshCw size={14} className="animate-spin" />
                    <span>Creating Branch & Pull Request...</span>
                  </>
                ) : (
                  <>
                    <GitPullRequest size={14} />
                    <span>Commit Architecture Spec & Open PR</span>
                  </>
                )}
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[10px] font-semibold uppercase tracking-wider text-muted-foreground mb-1">
                    Spec File Path
                  </label>
                  <input
                    type="text"
                    value={importPath}
                    onChange={(e) => setImportPath(e.target.value)}
                    placeholder=".flowboard/architecture.json"
                    className="w-full rounded-lg border border-border bg-secondary/20 px-3 py-1.5 text-xs font-mono text-foreground focus:border-primary focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-semibold uppercase tracking-wider text-muted-foreground mb-1">
                    Branch / Ref (optional)
                  </label>
                  <input
                    type="text"
                    value={gitRef}
                    onChange={(e) => setGitRef(e.target.value)}
                    placeholder="main"
                    className="w-full rounded-lg border border-border bg-secondary/20 px-3 py-1.5 text-xs text-foreground focus:border-primary focus:outline-none"
                  />
                </div>
              </div>

              <button
                type="button"
                onClick={handleImportPreview}
                disabled={isImporting}
                className="w-full flex items-center justify-center gap-2 rounded-xl border border-border bg-secondary/40 py-2 text-xs font-semibold text-foreground hover:bg-secondary disabled:opacity-50"
              >
                {isImporting ? (
                  <>
                    <RefreshCw size={13} className="animate-spin" />
                    <span>Fetching Spec...</span>
                  </>
                ) : (
                  <>
                    <Download size={13} />
                    <span>Fetch & Preview Spec</span>
                  </>
                )}
              </button>

              {importedGraph && (
                <div className="rounded-xl border border-ai/40 bg-ai/10 p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-ai">Spec Ready to Load</span>
                    <span className="font-mono text-[10px] text-foreground">
                      {importedGraph.nodes.length} nodes · {importedGraph.edges.length} edges
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={handleApplyImported}
                    className="w-full rounded-lg bg-ai py-2 text-xs font-bold text-white hover:opacity-90"
                  >
                    Import to Canvas & Auto-Layout
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
