import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  FileCode,
  GitCompare,
  RefreshCw,
  RotateCcw,
  Sparkles,
  X,
} from 'lucide-react';
import type {
  FileDiff,
  GitChangedFileItem,
  GitChangedFileStatus,
  GitFileRevertResult,
  GitWorkingTreeChangesResponse,
} from '@harni/types';
import { useAgentStore, useShallow } from '../../store/useAgentStore.js';
import { apiFetch } from '../../store/utils.js';

const STATUS_BADGE_MAP: Record<
  GitChangedFileStatus,
  { label: string; badgeClass: string; title: string }
> = {
  modified: {
    label: 'M',
    badgeClass: 'border-amber-400/50 bg-amber-500/15 text-amber-700 dark:text-amber-300',
    title: 'Modified',
  },
  added: {
    label: 'A',
    badgeClass: 'border-emerald-400/50 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
    title: 'Added',
  },
  deleted: {
    label: 'D',
    badgeClass: 'border-rose-400/50 bg-rose-500/15 text-rose-700 dark:text-rose-300',
    title: 'Deleted',
  },
  renamed: {
    label: 'R',
    badgeClass: 'border-sky-400/50 bg-sky-500/15 text-sky-700 dark:text-sky-300',
    title: 'Renamed',
  },
  untracked: {
    label: '?',
    badgeClass: 'border-purple-400/50 bg-purple-500/15 text-purple-700 dark:text-purple-300',
    title: 'Untracked',
  },
};

export const DiffReviewPanel: React.FC = () => {
  const {
    isDiffReviewOpen,
    setDiffReviewOpen,
    setActiveDiff,
    setDocumentViewerOpen,
    sendPrompt,
    status,
    folders,
    activeFolderId,
    workspaceInfo,
    sessions,
    currentSessionId,
    loadDirectory,
  } = useAgentStore(
    useShallow((s) => ({
      isDiffReviewOpen: s.isDiffReviewOpen,
      setDiffReviewOpen: s.setDiffReviewOpen,
      setActiveDiff: s.setActiveDiff,
      setDocumentViewerOpen: s.setDocumentViewerOpen,
      sendPrompt: s.sendPrompt,
      status: s.status,
      folders: s.folders,
      activeFolderId: s.activeFolderId,
      workspaceInfo: s.workspaceInfo,
      sessions: s.sessions,
      currentSessionId: s.currentSessionId,
      loadDirectory: s.loadDirectory,
    })),
  );

  const [changes, setChanges] = useState<GitWorkingTreeChangesResponse | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [confirmingPath, setConfirmingPath] = useState<string | null>(null);
  const [revertingPath, setRevertingPath] = useState<string | null>(null);
  const [openingPath, setOpeningPath] = useState<string | null>(null);

  const isBusy =
    status === 'thinking' ||
    status === 'executing_tool' ||
    status === 'streaming' ||
    status === 'testing';

  const workspaceRoot = useMemo(() => {
    const currentSession = sessions.find((s) => s.id === currentSessionId);
    const targetFolderId = currentSession?.folderId || activeFolderId;
    const currentFolder = folders.find((f) => f.id === targetFolderId);
    return currentFolder?.path || workspaceInfo?.rootPath;
  }, [sessions, currentSessionId, activeFolderId, folders, workspaceInfo?.rootPath]);

  const fetchChanges = useCallback(async () => {
    setIsLoading(true);
    setErrorMsg(null);
    try {
      const params = new URLSearchParams();
      if (workspaceRoot) {
        params.set('workspaceRoot', workspaceRoot);
      }
      const query = params.toString();
      const res = await apiFetch(`/api/git/changes${query ? `?${query}` : ''}`);
      if (!res.ok) {
        const errBody = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errBody.error || `讀取 Git 變更失敗 (${res.status})`);
      }
      const data = (await res.json()) as GitWorkingTreeChangesResponse;
      setChanges(data);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : '讀取 Git 變更失敗');
    } finally {
      setIsLoading(false);
    }
  }, [workspaceRoot]);

  useEffect(() => {
    if (isDiffReviewOpen) {
      setConfirmingPath(null);
      void fetchChanges();
    }
  }, [isDiffReviewOpen, fetchChanges]);

  useEffect(() => {
    if (!isDiffReviewOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setDiffReviewOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isDiffReviewOpen, setDiffReviewOpen]);

  const handleOpenFileDiff = async (file: GitChangedFileItem) => {
    setOpeningPath(file.path);
    setErrorMsg(null);
    try {
      const params = new URLSearchParams({ path: file.path });
      if (workspaceRoot) {
        params.set('workspaceRoot', workspaceRoot);
      }
      const res = await apiFetch(`/api/git/file-diff?${params.toString()}`);
      if (!res.ok) {
        const errBody = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errBody.error || `讀取檔案差異失敗 (${res.status})`);
      }
      const diff = (await res.json()) as FileDiff;
      setActiveDiff(diff);
      setDocumentViewerOpen(true);
      setDiffReviewOpen(false);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : '讀取檔案差異失敗');
    } finally {
      setOpeningPath(null);
    }
  };

  const handleRevertFile = async (filePath: string) => {
    setRevertingPath(filePath);
    setErrorMsg(null);
    try {
      const res = await apiFetch('/api/git/revert-file', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          path: filePath,
          ...(workspaceRoot ? { workspaceRoot } : {}),
        }),
      });
      const result = (await res.json().catch(() => ({}))) as Partial<GitFileRevertResult>;
      if (!res.ok || !result.success) {
        throw new Error(result.message || `還原檔案 ${filePath} 失敗`);
      }
      setConfirmingPath(null);
      loadDirectory('');
      await fetchChanges();
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : '還原檔案失敗');
    } finally {
      setRevertingPath(null);
    }
  };

  const handleAiGenerateCommit = () => {
    if (isBusy) return;
    setDiffReviewOpen(false);
    sendPrompt(
      '請使用 git_smart_commit 技能檢查當前 Git 異動並生成標準 Commit Message，不要執行測試',
    );
  };

  if (!isDiffReviewOpen) {
    return null;
  }

  const files = changes?.files ?? [];
  const totalAdditions = changes?.totalAdditions ?? 0;
  const totalDeletions = changes?.totalDeletions ?? 0;

  return (
    <div
      data-testid="diff-review-panel"
      role="dialog"
      aria-modal="true"
      aria-label="Git 變更總覽"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 backdrop-blur-xs p-4"
      onClick={() => setDiffReviewOpen(false)}
    >
      <div
        className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-ag-border bg-ag-panel shadow-2xl animate-in fade-in zoom-in-95 duration-150"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-ag-border bg-ag-sidebar/70 px-5 py-3.5">
          <div className="flex items-center space-x-2.5 min-w-0">
            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-ag-primaryLight text-ag-primary border border-ag-primary/20 shrink-0">
              <GitCompare className="h-4 w-4" />
            </div>
            <div className="flex items-center space-x-2 min-w-0">
              <h2 className="text-sm font-bold text-ag-textPrimary truncate">
                Git 變更總覽
              </h2>
              {changes?.isGitRepo && (
                <div className="flex items-center space-x-1.5 font-mono text-[11px]">
                  <span className="rounded-md border border-ag-border bg-ag-panel px-2 py-0.5 text-ag-textSecondary">
                    {files.length} 個檔案
                  </span>
                  <span className="rounded-md border border-emerald-400/40 bg-emerald-500/10 px-1.5 py-0.5 text-emerald-700 dark:text-emerald-300 font-semibold">
                    +{totalAdditions}
                  </span>
                  <span className="rounded-md border border-rose-400/40 bg-rose-500/10 px-1.5 py-0.5 text-rose-700 dark:text-rose-300 font-semibold">
                    -{totalDeletions}
                  </span>
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center space-x-1.5 shrink-0">
            <button
              type="button"
              onClick={() => void fetchChanges()}
              disabled={isLoading}
              aria-label="重新整理"
              title="重新整理"
              className="rounded-lg border border-ag-border bg-ag-panel p-1.5 text-ag-textSecondary hover:bg-ag-sidebar hover:text-ag-textPrimary transition-colors cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={() => setDiffReviewOpen(false)}
              aria-label="關閉"
              title="關閉"
              className="rounded-lg border border-ag-border bg-ag-panel p-1.5 text-ag-textSecondary hover:bg-ag-sidebar hover:text-ag-textPrimary transition-colors cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-2 custom-scrollbar">
          {errorMsg && (
            <div className="flex items-center space-x-2 rounded-xl border border-rose-300 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {isLoading && !changes ? (
            <div className="py-12 text-center text-xs text-ag-textMuted">
              正在掃描 Git 工作區變更...
            </div>
          ) : changes && !changes.isGitRepo ? (
            <div className="py-12 text-center text-xs text-ag-textMuted">
              目前工作目錄不是 Git 儲存庫。
            </div>
          ) : files.length === 0 ? (
            <div className="py-12 text-center text-xs text-ag-textMuted">
              目前工作區乾淨無任何未提交變更。
            </div>
          ) : (
            files.map((file) => {
              const badge = STATUS_BADGE_MAP[file.status];
              const isConfirming = confirmingPath === file.path;
              const isReverting = revertingPath === file.path;
              const isOpening = openingPath === file.path;

              return (
                <div
                  key={file.path}
                  data-testid={`diff-review-file-${file.path}`}
                  onClick={() => {
                    if (!isConfirming && !isReverting) {
                      void handleOpenFileDiff(file);
                    }
                  }}
                  className="group flex items-center justify-between gap-3 rounded-xl border border-ag-border bg-ag-sidebar/40 px-3.5 py-2.5 text-xs hover:border-ag-primary/50 hover:bg-ag-primaryLight/30 transition-all cursor-pointer"
                >
                  <div className="flex items-center space-x-2.5 min-w-0 flex-1">
                    <span
                      title={badge.title}
                      className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md border font-mono text-[10px] font-bold ${badge.badgeClass}`}
                    >
                      {badge.label}
                    </span>
                    <FileCode className="h-3.5 w-3.5 text-ag-textMuted shrink-0" />
                    <span className="font-mono text-ag-textPrimary truncate" title={file.path}>
                      {file.path}
                    </span>
                    {isOpening && (
                      <span className="text-[10px] text-ag-primary font-mono shrink-0">
                        開啟中...
                      </span>
                    )}
                  </div>

                  <div
                    className="flex items-center space-x-2.5 shrink-0"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className="flex items-center space-x-1.5 font-mono text-[11px]">
                      <span className="text-emerald-600 dark:text-emerald-400">
                        +{file.additions}
                      </span>
                      <span className="text-rose-600 dark:text-rose-400">
                        -{file.deletions}
                      </span>
                    </div>

                    {isConfirming ? (
                      <div className="flex items-center space-x-1">
                        <button
                          type="button"
                          disabled={isReverting}
                          onClick={() => void handleRevertFile(file.path)}
                          className="flex items-center space-x-1 rounded-lg bg-rose-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-rose-700 transition-colors cursor-pointer disabled:opacity-50"
                        >
                          <Check className="h-3 w-3" />
                          <span>{isReverting ? '還原中...' : '確認還原'}</span>
                        </button>
                        <button
                          type="button"
                          disabled={isReverting}
                          onClick={() => setConfirmingPath(null)}
                          className="rounded-lg border border-ag-border bg-ag-panel px-2 py-1 text-[11px] text-ag-textSecondary hover:text-ag-textPrimary transition-colors cursor-pointer"
                        >
                          取消
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmingPath(file.path)}
                        className="flex items-center space-x-1 rounded-lg border border-ag-border bg-ag-panel px-2 py-1 text-[11px] font-medium text-ag-textSecondary hover:border-rose-400 hover:bg-rose-500/10 hover:text-rose-600 transition-colors cursor-pointer"
                        title={`還原 ${file.path}`}
                      >
                        <RotateCcw className="h-3 w-3" />
                        <span>還原</span>
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-ag-border bg-ag-sidebar/50 px-5 py-3">
          <span className="text-[11px] text-ag-textMuted">
            點擊檔案可開啟 Monaco Diff 檢視器對比變更
          </span>
          <button
            type="button"
            disabled={isBusy}
            onClick={handleAiGenerateCommit}
            className="flex items-center space-x-1.5 rounded-xl bg-ag-primary px-3.5 py-1.5 text-xs font-semibold text-white shadow-soft hover:opacity-90 transition-all cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>🤖 AI 生成 Commit</span>
          </button>
        </div>
      </div>
    </div>
  );
};

export default DiffReviewPanel;
