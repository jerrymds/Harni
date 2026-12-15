import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  FileCode,
  FolderGit2,
  GitBranch,
  GitCompare,
  GitMerge,
  GitPullRequest,
  Loader2,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type {
  CreatePullRequestResult,
  FileDiff,
  GitChangedFileItem,
  GitChangedFileStatus,
  GitFileRevertResult,
  GitWorkingTreeChangesResponse,
  VerificationReport,
  VerificationStageName,
  VerificationStageStatus,
  WorktreeMergeResult,
  WorktreeTargetInfo,
} from '@harni/types';
import { useI18n } from '../../i18n/useI18n.js';
import type { TranslationKey } from '../../i18n/types.js';
import { useAgentStore, useShallow } from '../../store/useAgentStore.js';
import { apiFetch } from '../../store/utils.js';

const VERIFICATION_STAGE_ORDER: readonly VerificationStageName[] = [
  'typecheck',
  'lint',
  'build',
  'test',
] as const;

const VERIFICATION_STAGE_BADGE_CLASS: Record<VerificationStageStatus, string> = {
  passed:
    'border-emerald-400/50 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  failed:
    'border-rose-400/50 bg-rose-500/15 text-rose-700 dark:text-rose-300',
  skipped:
    'border-ag-border bg-ag-panel text-ag-textMuted',
};

const VERIFICATION_STAGE_DOT_CLASS: Record<VerificationStageStatus, string> = {
  passed: 'bg-emerald-500',
  failed: 'bg-rose-500',
  skipped: 'bg-ag-textMuted/50',
};

function formatDurationMs(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

const STATUS_BADGE_MAP: Record<
  GitChangedFileStatus,
  { label: string; badgeClass: string; titleKey: TranslationKey }
> = {
  modified: {
    label: 'M',
    badgeClass: 'border-amber-400/50 bg-amber-500/15 text-amber-700 dark:text-amber-300',
    titleKey: 'editor.diff.statusLabels.modified',
  },
  added: {
    label: 'A',
    badgeClass: 'border-emerald-400/50 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
    titleKey: 'editor.diff.statusLabels.added',
  },
  deleted: {
    label: 'D',
    badgeClass: 'border-rose-400/50 bg-rose-500/15 text-rose-700 dark:text-rose-300',
    titleKey: 'editor.diff.statusLabels.deleted',
  },
  renamed: {
    label: 'R',
    badgeClass: 'border-sky-400/50 bg-sky-500/15 text-sky-700 dark:text-sky-300',
    titleKey: 'editor.diff.statusLabels.renamed',
  },
  untracked: {
    label: '?',
    badgeClass: 'border-purple-400/50 bg-purple-500/15 text-purple-700 dark:text-purple-300',
    titleKey: 'editor.diff.statusLabels.untracked',
  },
};

function normalizeTargetPath(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/+$/, '');
}

function findMatchingWorktree(
  list: WorktreeTargetInfo[],
  targetPath: string | null,
): WorktreeTargetInfo | undefined {
  if (!targetPath) return undefined;
  const normalizedTarget = normalizeTargetPath(targetPath);
  return (
    list.find((wt) => normalizeTargetPath(wt.worktreePath) === normalizedTarget) ??
    list.find(
      (wt) => normalizeTargetPath(wt.worktreePath).toLowerCase() === normalizedTarget.toLowerCase(),
    )
  );
}

export const DiffReviewPanel: React.FC = () => {
  const { t } = useI18n();
  const {
    isDiffReviewOpen,
    setDiffReviewOpen,
    diffReviewTargetPath,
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
      diffReviewTargetPath: s.diffReviewTargetPath,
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

  const [worktrees, setWorktrees] = useState<WorktreeTargetInfo[]>([]);
  const [selectedTargetId, setSelectedTargetId] = useState<string>('main');
  const [changes, setChanges] = useState<GitWorkingTreeChangesResponse | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [confirmingPath, setConfirmingPath] = useState<string | null>(null);
  const [revertingPath, setRevertingPath] = useState<string | null>(null);
  const [openingPath, setOpeningPath] = useState<string | null>(null);
  const [verificationReport, setVerificationReport] = useState<VerificationReport | null>(null);
  const [isVerifying, setIsVerifying] = useState(false);
  const [verificationError, setVerificationError] = useState<string | null>(null);
  const [expandedErrorStage, setExpandedErrorStage] = useState<VerificationStageName | null>(null);

  const [isMerging, setIsMerging] = useState(false);
  const [isForceMerging, setIsForceMerging] = useState(false);
  const [blockedForceMerge, setBlockedForceMerge] = useState(false);
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  const [isDiscarding, setIsDiscarding] = useState(false);
  const [isCreatingPr, setIsCreatingPr] = useState(false);
  const [prTitleInput, setPrTitleInput] = useState('');
  const [prResult, setPrResult] = useState<CreatePullRequestResult | null>(null);
  const [deliveryError, setDeliveryError] = useState<string | null>(null);
  const [deliverySuccessMsg, setDeliverySuccessMsg] = useState<string | null>(null);

  const changesSeqRef = useRef(0);
  const verifySeqRef = useRef(0);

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

  const selectedWorktree = useMemo(
    () => worktrees.find((wt) => wt.id === selectedTargetId) ?? null,
    [worktrees, selectedTargetId],
  );

  const effectiveWorkspaceRoot = selectedWorktree?.worktreePath || workspaceRoot;

  const fetchWorktrees = useCallback(async (): Promise<WorktreeTargetInfo[]> => {
    try {
      const res = await apiFetch('/api/worktrees');
      if (!res.ok) {
        setWorktrees([]);
        return [];
      }
      const data = (await res.json().catch(() => ({}))) as {
        worktrees?: WorktreeTargetInfo[];
      };
      const list = Array.isArray(data.worktrees) ? data.worktrees : [];
      setWorktrees(list);
      return list;
    } catch {
      setWorktrees([]);
      return [];
    }
  }, []);

  const fetchChanges = useCallback(async () => {
    const seq = ++changesSeqRef.current;
    setIsLoading(true);
    setErrorMsg(null);
    try {
      const params = new URLSearchParams();
      if (effectiveWorkspaceRoot) {
        params.set('workspaceRoot', effectiveWorkspaceRoot);
      }
      const query = params.toString();
      const res = await apiFetch(`/api/git/changes${query ? `?${query}` : ''}`);
      if (seq !== changesSeqRef.current) return;
      if (!res.ok) {
        const errBody = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errBody.error || t('editor.diff.fetchChangesErrorStatus', { status: res.status }));
      }
      const data = (await res.json()) as GitWorkingTreeChangesResponse;
      if (seq !== changesSeqRef.current) return;
      setChanges(data);
    } catch (err: unknown) {
      if (seq !== changesSeqRef.current) return;
      setErrorMsg(err instanceof Error ? err.message : t('editor.diff.fetchChangesError'));
    } finally {
      if (seq === changesSeqRef.current) {
        setIsLoading(false);
      }
    }
  }, [effectiveWorkspaceRoot, t]);

  const fetchLatestVerification = useCallback(async () => {
    const seq = ++verifySeqRef.current;
    try {
      const params = new URLSearchParams();
      if (effectiveWorkspaceRoot) {
        params.set('workspaceRoot', effectiveWorkspaceRoot);
      }
      const query = params.toString();
      const res = await apiFetch(`/api/verification/latest${query ? `?${query}` : ''}`);
      if (seq !== verifySeqRef.current || !res.ok) return;
      const data = (await res.json().catch(() => ({}))) as {
        report?: VerificationReport | null;
      };
      if (seq !== verifySeqRef.current) return;
      if (data && 'report' in data) {
        setVerificationReport(data.report ?? null);
      }
    } catch {
      // Silent fallback when latest verification report is unavailable
    }
  }, [effectiveWorkspaceRoot]);

  const handleRunVerification = useCallback(async () => {
    if (isVerifying) return;
    setIsVerifying(true);
    setVerificationError(null);
    try {
      const res = await apiFetch('/api/verification/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(effectiveWorkspaceRoot ? { workspaceRoot: effectiveWorkspaceRoot } : {}),
          failFast: false,
        }),
      });
      if (!res.ok) {
        const errBody = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errBody.error || t('editor.diff.verification.runError'));
      }
      const report = (await res.json()) as VerificationReport;
      setVerificationReport(report);
      const firstFailed = report.stages.find((s) => s.status === 'failed');
      setExpandedErrorStage(firstFailed ? firstFailed.stage : null);
      if (report.passed) {
        setBlockedForceMerge(false);
      }
    } catch (err: unknown) {
      setVerificationError(
        err instanceof Error ? err.message : t('editor.diff.verification.runError'),
      );
    } finally {
      setIsVerifying(false);
    }
  }, [isVerifying, effectiveWorkspaceRoot, t]);

  useEffect(() => {
    if (!isDiffReviewOpen) return;
    let cancelled = false;
    setSelectedTargetId('main');
    setDeliverySuccessMsg(null);
    setPrTitleInput('');
    void fetchWorktrees().then((list) => {
      if (cancelled) return;
      const matched = findMatchingWorktree(list, diffReviewTargetPath);
      if (matched) {
        setSelectedTargetId(matched.id);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [isDiffReviewOpen, diffReviewTargetPath, fetchWorktrees]);

  useEffect(() => {
    if (isDiffReviewOpen) {
      setConfirmingPath(null);
      setVerificationReport(null);
      setVerificationError(null);
      setExpandedErrorStage(null);
      setBlockedForceMerge(false);
      setConfirmingDiscard(false);
      setPrResult(null);
      setDeliveryError(null);
      void fetchChanges();
      void fetchLatestVerification();
    }
  }, [isDiffReviewOpen, selectedTargetId, fetchChanges, fetchLatestVerification]);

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
      if (effectiveWorkspaceRoot) {
        params.set('workspaceRoot', effectiveWorkspaceRoot);
      }
      const res = await apiFetch(`/api/git/file-diff?${params.toString()}`);
      if (!res.ok) {
        const errBody = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errBody.error || t('editor.diff.fetchFileDiffErrorStatus', { status: res.status }));
      }
      const diff = (await res.json()) as FileDiff;
      setActiveDiff(diff);
      setDocumentViewerOpen(true);
      setDiffReviewOpen(false);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : t('editor.diff.fetchFileDiffError'));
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
          ...(effectiveWorkspaceRoot ? { workspaceRoot: effectiveWorkspaceRoot } : {}),
        }),
      });
      const result = (await res.json().catch(() => ({}))) as Partial<GitFileRevertResult>;
      if (!res.ok || !result.success) {
        throw new Error(result.message || t('editor.diff.revertFileErrorPath', { path: filePath }));
      }
      setConfirmingPath(null);
      loadDirectory('');
      await fetchChanges();
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : t('editor.diff.revertFileError'));
    } finally {
      setRevertingPath(null);
    }
  };

  const handleAcceptMerge = async (force: boolean) => {
    if (!selectedWorktree || isMerging || isForceMerging) return;
    if (force) {
      setIsForceMerging(true);
    } else {
      setIsMerging(true);
    }
    setDeliveryError(null);
    setDeliverySuccessMsg(null);

    try {
      const endpoint =
        selectedWorktree.kind === 'swarm'
          ? `/api/swarm/${encodeURIComponent(selectedWorktree.sessionId)}/worktree`
          : '/api/worktrees/merge';
      const payload =
        selectedWorktree.kind === 'swarm'
          ? {
              subagentId: selectedWorktree.subagentId,
              action: 'merge',
              ...(prTitleInput.trim() ? { commitMessage: prTitleInput.trim() } : {}),
              ...(force ? { force: true } : {}),
            }
          : {
              sessionId: selectedWorktree.sessionId,
              ...(prTitleInput.trim() ? { commitMessage: prTitleInput.trim() } : {}),
              ...(force ? { force: true } : {}),
            };

      const res = await apiFetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = (await res.json().catch(() => ({}))) as Partial<WorktreeMergeResult>;

      if (res.status === 422 && data.blockedByVerification) {
        if (data.verificationReport) {
          setVerificationReport(data.verificationReport);
          const firstFailed = data.verificationReport.stages.find((s) => s.status === 'failed');
          setExpandedErrorStage(firstFailed ? firstFailed.stage : null);
        }
        setBlockedForceMerge(true);
        setDeliveryError(data.message || t('editor.diff.delivery.mergeBlocked'));
        return;
      }

      if (!res.ok || !data.success) {
        setDeliveryError(data.message || t('editor.diff.delivery.mergeFailed'));
        return;
      }

      setBlockedForceMerge(false);
      setDeliverySuccessMsg(data.message || t('editor.diff.delivery.mergeSuccess'));
      loadDirectory('');
      await fetchWorktrees();
      setSelectedTargetId('main');
    } catch (err: unknown) {
      setDeliveryError(err instanceof Error ? err.message : t('editor.diff.delivery.mergeFailed'));
    } finally {
      setIsMerging(false);
      setIsForceMerging(false);
    }
  };

  const handleDiscardWorktree = async () => {
    if (!selectedWorktree || isDiscarding) return;
    setIsDiscarding(true);
    setDeliveryError(null);
    setDeliverySuccessMsg(null);
    try {
      const endpoint =
        selectedWorktree.kind === 'swarm'
          ? `/api/swarm/${encodeURIComponent(selectedWorktree.sessionId)}/worktree`
          : '/api/worktrees/discard';
      const payload =
        selectedWorktree.kind === 'swarm'
          ? { subagentId: selectedWorktree.subagentId, action: 'discard' }
          : { sessionId: selectedWorktree.sessionId };

      const res = await apiFetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = (await res.json().catch(() => ({}))) as { success?: boolean; message?: string };
      if (!res.ok || !data.success) {
        setDeliveryError(data.message || t('editor.diff.delivery.discardFailed'));
        return;
      }

      setConfirmingDiscard(false);
      setDeliverySuccessMsg(data.message || t('editor.diff.delivery.discardSuccess'));
      loadDirectory('');
      await fetchWorktrees();
      setSelectedTargetId('main');
    } catch (err: unknown) {
      setDeliveryError(err instanceof Error ? err.message : t('editor.diff.delivery.discardFailed'));
    } finally {
      setIsDiscarding(false);
    }
  };

  const handleCreatePr = async () => {
    if (!selectedWorktree || isCreatingPr) return;
    setIsCreatingPr(true);
    setDeliveryError(null);
    setPrResult(null);
    try {
      const res = await apiFetch('/api/worktrees/create-pr', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspaceRoot: selectedWorktree.worktreePath,
          branch: selectedWorktree.branch,
          ...(prTitleInput.trim() ? { title: prTitleInput.trim() } : {}),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as Partial<CreatePullRequestResult>;
      const result: CreatePullRequestResult = {
        success: Boolean(res.ok && data.success),
        url: data.url,
        branch: data.branch || selectedWorktree.branch,
        message: data.message || t('editor.diff.delivery.createPrFailed'),
        missingGhCli: data.missingGhCli,
      };
      setPrResult(result);
    } catch (err: unknown) {
      setPrResult({
        success: false,
        branch: selectedWorktree.branch,
        message: err instanceof Error ? err.message : t('editor.diff.delivery.createPrFailed'),
      });
    } finally {
      setIsCreatingPr(false);
    }
  };

  const handleAiGenerateCommit = () => {
    if (isBusy) return;
    setDiffReviewOpen(false);
    sendPrompt(t('editor.diff.aiCommitPrompt'));
  };

  if (!isDiffReviewOpen) {
    return null;
  }

  const files = changes?.files ?? [];
  const totalAdditions = changes?.totalAdditions ?? 0;
  const totalDeletions = changes?.totalDeletions ?? 0;
  const isDeliveryBusy = isMerging || isForceMerging || isDiscarding || isCreatingPr;

  return (
    <div
      data-testid="diff-review-panel"
      role="dialog"
      aria-modal="true"
      aria-label={t('editor.diff.title')}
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
                {t('editor.diff.title')}
              </h2>
              {changes?.isGitRepo && (
                <div className="flex items-center space-x-1.5 font-mono text-[11px]">
                  <span className="rounded-md border border-ag-border bg-ag-panel px-2 py-0.5 text-ag-textSecondary">
                    {t('editor.diff.fileCount', { count: files.length })}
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
              onClick={() => {
                void fetchChanges();
                void fetchWorktrees();
              }}
              disabled={isLoading}
              aria-label={t('editor.diff.refresh')}
              title={t('editor.diff.refresh')}
              className="rounded-lg border border-ag-border bg-ag-panel p-1.5 text-ag-textSecondary hover:bg-ag-sidebar hover:text-ag-textPrimary transition-colors cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={() => setDiffReviewOpen(false)}
              aria-label={t('editor.diff.close')}
              title={t('editor.diff.close')}
              className="rounded-lg border border-ag-border bg-ag-panel p-1.5 text-ag-textSecondary hover:bg-ag-sidebar hover:text-ag-textPrimary transition-colors cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Target Switcher (shown when active worktrees exist) */}
        {worktrees.length > 0 && (
          <div
            data-testid="worktree-target-switcher"
            className="flex flex-wrap items-center gap-1.5 border-b border-ag-border bg-ag-sidebar/50 px-5 py-2"
          >
            <span className="text-[11px] font-semibold text-ag-textMuted mr-1">
              {t('editor.diff.targets.label')}:
            </span>
            <button
              type="button"
              data-testid="target-switch-main"
              onClick={() => {
                setDeliverySuccessMsg(null);
                setSelectedTargetId('main');
              }}
              className={`inline-flex items-center space-x-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                selectedTargetId === 'main'
                  ? 'border-ag-primary bg-ag-primaryLight text-ag-primary'
                  : 'border-ag-border bg-ag-panel text-ag-textSecondary hover:text-ag-textPrimary'
              }`}
            >
              <FolderGit2 className="h-3.5 w-3.5" />
              <span>{t('editor.diff.targets.mainWorkspace')}</span>
            </button>

            {worktrees.map((wt) => {
              const isSelected = selectedTargetId === wt.id;
              return (
                <button
                  key={wt.id}
                  type="button"
                  data-testid={`target-switch-${wt.id}`}
                  onClick={() => {
                    setDeliverySuccessMsg(null);
                    setSelectedTargetId(wt.id);
                  }}
                  title={`${wt.label} (${wt.branch})`}
                  className={`inline-flex items-center space-x-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                    isSelected
                      ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                      : 'border-ag-border bg-ag-panel text-ag-textSecondary hover:text-ag-textPrimary'
                  }`}
                >
                  <GitBranch className="h-3 w-3 shrink-0" />
                  <span className="truncate max-w-[140px]">{wt.label}</span>
                  <span className="rounded bg-ag-sidebar/80 px-1 py-0.2 font-mono text-[10px] text-ag-textMuted">
                    {wt.branch}
                  </span>
                  <span className="rounded border border-emerald-400/40 bg-emerald-500/10 px-1 py-0.2 text-[9px] font-semibold text-emerald-700 dark:text-emerald-300">
                    {wt.kind === 'swarm'
                      ? t('editor.diff.targets.swarmBadge')
                      : t('editor.diff.targets.sessionBadge')}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {/* Verification Gate Bar */}
        <div
          data-testid="verification-gate-bar"
          className="border-b border-ag-border bg-ag-sidebar/35 px-5 py-2.5 space-y-2"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center space-x-2 min-w-0">
              <ShieldCheck
                className={`h-4 w-4 shrink-0 ${
                  verificationReport
                    ? verificationReport.passed
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-rose-600 dark:text-rose-400'
                    : 'text-ag-textMuted'
                }`}
              />
              <span className="text-xs font-semibold text-ag-textPrimary">
                {t('editor.diff.verification.title')}
              </span>
              {verificationReport ? (
                <span
                  className={`rounded-md border px-1.5 py-0.5 text-[10px] font-semibold ${
                    verificationReport.passed
                      ? 'border-emerald-400/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                      : 'border-rose-400/40 bg-rose-500/10 text-rose-700 dark:text-rose-300'
                  }`}
                >
                  {verificationReport.passed
                    ? t('editor.diff.verification.passed')
                    : t('editor.diff.verification.failed', {
                        stage: verificationReport.failedStage || 'test',
                      })}
                </span>
              ) : (
                <span className="text-[11px] text-ag-textMuted">
                  {t('editor.diff.verification.notRun')}
                </span>
              )}
              {verificationReport && (
                <span className="font-mono text-[10px] text-ag-textMuted">
                  {formatDurationMs(verificationReport.totalDurationMs)}
                </span>
              )}
            </div>

            <button
              type="button"
              data-testid="run-verification-btn"
              onClick={() => void handleRunVerification()}
              disabled={isVerifying}
              className="flex items-center space-x-1.5 rounded-lg border border-ag-border bg-ag-panel px-2.5 py-1 text-[11px] font-medium text-ag-textPrimary hover:border-ag-primary/50 hover:bg-ag-primaryLight/40 transition-colors cursor-pointer disabled:opacity-50"
            >
              {isVerifying ? (
                <Loader2 className="h-3 w-3 animate-spin text-ag-primary" />
              ) : (
                <Play className="h-3 w-3 text-ag-primary" />
              )}
              <span>
                {isVerifying
                  ? t('editor.diff.verification.running')
                  : verificationReport
                    ? t('editor.diff.verification.rerun')
                    : t('editor.diff.verification.run')}
              </span>
            </button>
          </div>

          {verificationError && (
            <div className="flex items-center space-x-1.5 text-[11px] text-rose-600 dark:text-rose-400">
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              <span>{verificationError}</span>
            </div>
          )}

          {verificationReport && (
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-1.5">
                {VERIFICATION_STAGE_ORDER.map((stageName) => {
                  const stageRes = verificationReport.stages.find(
                    (s) => s.stage === stageName,
                  );
                  const stageStatus: VerificationStageStatus =
                    stageRes?.status ?? 'skipped';
                  const isFailed = stageStatus === 'failed';
                  const isExpanded = expandedErrorStage === stageName;

                  return (
                    <button
                      key={stageName}
                      type="button"
                      data-testid={`verification-stage-${stageName}`}
                      disabled={!isFailed}
                      onClick={() => {
                        if (isFailed) {
                          setExpandedErrorStage(isExpanded ? null : stageName);
                        }
                      }}
                      title={
                        isFailed
                          ? isExpanded
                            ? t('editor.diff.verification.hideDetails')
                            : t('editor.diff.verification.showDetails')
                          : stageRes?.command || t(`editor.diff.verification.status.${stageStatus}`)
                      }
                      className={`inline-flex items-center space-x-1.5 rounded-md border px-2 py-0.5 text-[11px] font-mono transition-colors ${
                        VERIFICATION_STAGE_BADGE_CLASS[stageStatus]
                      } ${isFailed ? 'cursor-pointer hover:opacity-85' : 'cursor-default'}`}
                    >
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${VERIFICATION_STAGE_DOT_CLASS[stageStatus]}`}
                      />
                      <span className="font-sans font-medium">
                        {t(`editor.diff.verification.stages.${stageName}`)}
                      </span>
                      {stageStatus !== 'skipped' && stageRes && (
                        <span className="text-[10px] opacity-80">
                          {formatDurationMs(stageRes.durationMs)}
                        </span>
                      )}
                      {isFailed &&
                        (isExpanded ? (
                          <ChevronUp className="h-3 w-3" />
                        ) : (
                          <ChevronDown className="h-3 w-3" />
                        ))}
                    </button>
                  );
                })}
              </div>

              {expandedErrorStage && (() => {
                const failedStage = verificationReport.stages.find(
                  (s) => s.stage === expandedErrorStage && s.status === 'failed',
                );
                if (!failedStage) return null;
                return (
                  <pre
                    data-testid="verification-error-summary"
                    className="max-h-36 overflow-auto rounded-lg border border-rose-400/30 bg-rose-950/20 p-2.5 font-mono text-[11px] leading-relaxed text-rose-700 dark:text-rose-200 whitespace-pre-wrap break-words custom-scrollbar"
                  >
                    {failedStage.errorSummary || failedStage.output || ''}
                  </pre>
                );
              })()}
            </div>
          )}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-2 custom-scrollbar">
          {deliverySuccessMsg && (
            <div
              data-testid="worktree-delivery-success"
              className="flex items-center justify-between gap-2 rounded-xl border border-emerald-400/50 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300"
            >
              <div className="flex items-center space-x-2 min-w-0">
                <Check className="h-4 w-4 shrink-0" />
                <span className="truncate">{deliverySuccessMsg}</span>
              </div>
              <button
                type="button"
                onClick={() => setDeliverySuccessMsg(null)}
                className="text-emerald-700/70 hover:text-emerald-700 dark:text-emerald-300/70 cursor-pointer"
                aria-label={t('editor.diff.close')}
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {errorMsg && (
            <div className="flex items-center space-x-2 rounded-xl border border-rose-300 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {isLoading && !changes ? (
            <div className="py-12 text-center text-xs text-ag-textMuted">
              {t('editor.diff.scanning')}
            </div>
          ) : changes && !changes.isGitRepo ? (
            <div className="py-12 text-center text-xs text-ag-textMuted">
              {t('editor.diff.notGitRepo')}
            </div>
          ) : files.length === 0 ? (
            <div className="py-12 text-center text-xs text-ag-textMuted">
              {t('editor.diff.cleanWorkspace')}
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
                      title={t(badge.titleKey)}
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
                        {t('editor.diff.opening')}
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
                          <span>{isReverting ? t('editor.diff.reverting') : t('editor.diff.confirmRevert')}</span>
                        </button>
                        <button
                          type="button"
                          disabled={isReverting}
                          onClick={() => setConfirmingPath(null)}
                          className="rounded-lg border border-ag-border bg-ag-panel px-2 py-1 text-[11px] text-ag-textSecondary hover:text-ag-textPrimary transition-colors cursor-pointer"
                        >
                          {t('editor.diff.cancel')}
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmingPath(file.path)}
                        className="flex items-center space-x-1 rounded-lg border border-ag-border bg-ag-panel px-2 py-1 text-[11px] font-medium text-ag-textSecondary hover:border-rose-400 hover:bg-rose-500/10 hover:text-rose-600 transition-colors cursor-pointer"
                        title={t('editor.diff.revertTitle', { path: file.path })}
                      >
                        <RotateCcw className="h-3 w-3" />
                        <span>{t('editor.diff.revert')}</span>
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Footer */}
        {selectedWorktree ? (
          <div
            data-testid="worktree-delivery-bar"
            className="border-t border-ag-border bg-ag-sidebar/55 px-5 py-3 space-y-2.5"
          >
            {deliveryError && (
              <div
                data-testid="worktree-delivery-error"
                className="flex items-start space-x-2 rounded-xl border border-rose-400/50 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300"
              >
                <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                <span className="whitespace-pre-wrap break-words">{deliveryError}</span>
              </div>
            )}

            {prResult && (
              <div
                data-testid="worktree-pr-result"
                className={`rounded-xl border px-3 py-2 text-xs space-y-1 ${
                  prResult.success
                    ? 'border-emerald-400/50 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                    : 'border-amber-400/50 bg-amber-500/10 text-amber-800 dark:text-amber-300'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span>{prResult.message}</span>
                  {prResult.url && (
                    <a
                      data-testid="pr-result-link"
                      href={prResult.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center space-x-1 font-semibold underline shrink-0"
                    >
                      <span>{t('editor.diff.delivery.openPrLink')}</span>
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                </div>
                {prResult.missingGhCli && (
                  <p className="text-[11px] opacity-85">
                    {t('editor.diff.delivery.missingGhCliHint')}
                  </p>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex-1 min-w-[180px]">
                <input
                  type="text"
                  data-testid="worktree-pr-title-input"
                  value={prTitleInput}
                  onChange={(e) => setPrTitleInput(e.target.value)}
                  disabled={isDeliveryBusy}
                  placeholder={t('editor.diff.delivery.prTitlePlaceholder')}
                  className="w-full rounded-lg border border-ag-border bg-ag-panel px-2.5 py-1.5 text-xs text-ag-textPrimary placeholder:text-ag-textMuted focus:border-ag-primary focus:outline-none disabled:opacity-50"
                />
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {confirmingDiscard ? (
                  <div className="flex items-center space-x-1.5">
                    <button
                      type="button"
                      data-testid="worktree-confirm-discard-btn"
                      disabled={isDeliveryBusy}
                      onClick={() => void handleDiscardWorktree()}
                      className="flex items-center space-x-1 rounded-xl bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700 transition-colors cursor-pointer disabled:opacity-50"
                    >
                      {isDiscarding ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Check className="h-3.5 w-3.5" />
                      )}
                      <span>
                        {isDiscarding
                          ? t('editor.diff.delivery.discarding')
                          : t('editor.diff.delivery.confirmDiscard')}
                      </span>
                    </button>
                    <button
                      type="button"
                      data-testid="worktree-cancel-discard-btn"
                      disabled={isDeliveryBusy}
                      onClick={() => setConfirmingDiscard(false)}
                      className="rounded-xl border border-ag-border bg-ag-panel px-2.5 py-1.5 text-xs text-ag-textSecondary hover:text-ag-textPrimary transition-colors cursor-pointer"
                    >
                      {t('editor.diff.cancel')}
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    data-testid="worktree-discard-btn"
                    disabled={isDeliveryBusy}
                    onClick={() => setConfirmingDiscard(true)}
                    className="flex items-center space-x-1 rounded-xl border border-ag-border bg-ag-panel px-3 py-1.5 text-xs font-medium text-ag-textSecondary hover:border-rose-400 hover:bg-rose-500/10 hover:text-rose-600 transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>{t('editor.diff.delivery.discard')}</span>
                  </button>
                )}

                <button
                  type="button"
                  data-testid="worktree-create-pr-btn"
                  disabled={isDeliveryBusy}
                  onClick={() => void handleCreatePr()}
                  className="flex items-center space-x-1.5 rounded-xl border border-ag-border bg-ag-panel px-3 py-1.5 text-xs font-semibold text-ag-textPrimary hover:border-ag-primary/50 hover:bg-ag-primaryLight/30 transition-colors cursor-pointer disabled:opacity-50"
                >
                  {isCreatingPr ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-ag-primary" />
                  ) : (
                    <GitPullRequest className="h-3.5 w-3.5 text-ag-primary" />
                  )}
                  <span>
                    {isCreatingPr
                      ? t('editor.diff.delivery.creatingPr')
                      : t('editor.diff.delivery.createPr')}
                  </span>
                </button>

                {blockedForceMerge && (
                  <button
                    type="button"
                    data-testid="worktree-force-merge-btn"
                    disabled={isDeliveryBusy}
                    onClick={() => void handleAcceptMerge(true)}
                    className="flex items-center space-x-1.5 rounded-xl bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white shadow-soft hover:bg-amber-700 transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {isForceMerging ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <AlertTriangle className="h-3.5 w-3.5" />
                    )}
                    <span>
                      {isForceMerging
                        ? t('editor.diff.delivery.forceMerging')
                        : t('editor.diff.delivery.forceMerge')}
                    </span>
                  </button>
                )}

                <button
                  type="button"
                  data-testid="worktree-accept-merge-btn"
                  disabled={isDeliveryBusy}
                  onClick={() => void handleAcceptMerge(false)}
                  className="flex items-center space-x-1.5 rounded-xl bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-soft hover:bg-emerald-700 transition-colors cursor-pointer disabled:opacity-50"
                >
                  {isMerging ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <GitMerge className="h-3.5 w-3.5" />
                  )}
                  <span>
                    {isMerging
                      ? t('editor.diff.delivery.merging')
                      : t('editor.diff.delivery.acceptMerge')}
                  </span>
                </button>
              </div>
            </div>

            <div className="text-[11px] text-ag-textMuted">
              {t('editor.diff.delivery.hint')}
            </div>
          </div>
        ) : (
          <div className="flex items-center justify-between border-t border-ag-border bg-ag-sidebar/50 px-5 py-3">
            <span className="text-[11px] text-ag-textMuted">
              {t('editor.diff.footerHint')}
            </span>
            <button
              type="button"
              disabled={isBusy}
              onClick={handleAiGenerateCommit}
              className="flex items-center space-x-1.5 rounded-xl bg-ag-primary px-3.5 py-1.5 text-xs font-semibold text-white shadow-soft hover:opacity-90 transition-all cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>{t('editor.diff.aiGenerateCommit')}</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

export default DiffReviewPanel;
