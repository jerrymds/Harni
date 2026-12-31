import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  Clock,
  Coins,
  Download,
  GitBranch,
  Kanban,
  Layers,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  XCircle,
  Zap,
} from 'lucide-react';
import type {
  ApproveAutomationGrantInput,
  AutomationPermissionSuggestion,
  AutomationRunFilterStatus,
  AutomationRunRecord,
  AutomationRunStatus,
  AutomationTemplateRecommendedGrant,
} from '@harni/types';
import { useI18n } from '../../i18n/useI18n.js';
import { useAgentStore, useShallow, type AutomationSubTab } from '../../store/useAgentStore.js';
import { AutomationCostView } from './AutomationCostView.js';
import { AutomationCreateModal } from './AutomationCreateModal.js';
import { AutomationEventsView } from './AutomationEventsView.js';
import { AutomationNotificationsView } from './AutomationNotificationsView.js';
import { AutomationTemplatesView } from './AutomationTemplatesView.js';

function formatTimestamp(ms?: number): string {
  if (!ms) return '—';
  return new Date(ms).toLocaleString();
}

function formatDuration(ms?: number): string {
  if (ms === undefined) return '—';
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

function statusBadgeClass(status: AutomationRunStatus): string {
  switch (status) {
    case 'succeeded':
      return 'border-emerald-500/30 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300';
    case 'failed':
    case 'timeout':
    case 'budget_exceeded':
      return 'border-rose-500/30 bg-rose-500/15 text-rose-700 dark:text-rose-300';
    case 'blocked':
      return 'border-amber-500/40 bg-amber-500/15 text-amber-800 dark:text-amber-300';
    case 'running':
      return 'border-sky-500/40 bg-sky-500/15 text-sky-700 dark:text-sky-300';
    case 'skipped':
      return 'border-indigo-500/30 bg-indigo-500/15 text-indigo-700 dark:text-indigo-300';
    default:
      return 'border-ag-border bg-ag-sidebar text-ag-textMuted';
  }
}

function grantSignature(
  kind: string,
  toolName: string,
  commandPattern?: string,
  pathPattern?: string,
): string {
  return `${kind}|${toolName}|${commandPattern ?? ''}|${pathPattern ?? ''}`;
}

type TimeRangeFilter = 'all' | '24h' | '7d' | '30d';

export const AutomationsPanel: React.FC = () => {
  const { t } = useI18n();
  const {
    automations,
    selectedAutomationId,
    activeSubTab,
    isLoadingAutomations,
    isRunningAutomationId,
    automationError,
    runsFiltered,
    fetchAutomations,
    fetchFilteredAutomationRuns,
    setSelectedAutomationId,
    setAutomationActiveSubTab,
    openAutomationCreateModal,
    openAutomationEditModal,
    deleteAutomation,
    toggleAutomationEnabled,
    runAutomationNow,
    approveAutomationGrants,
    revokeAutomationGrant,
    acceptAutomationRunDiff,
    discardAutomationRunDiff,
    exportAutomationsJson,
  } = useAgentStore(
    useShallow((s) => ({
      automations: s.automations,
      selectedAutomationId: s.selectedAutomationId,
      activeSubTab: s.automationActiveSubTab,
      isLoadingAutomations: s.isLoadingAutomations,
      isRunningAutomationId: s.isRunningAutomationId,
      automationError: s.automationError,
      runsFiltered: s.automationRunsFiltered,
      fetchAutomations: s.fetchAutomations,
      fetchFilteredAutomationRuns: s.fetchFilteredAutomationRuns,
      setSelectedAutomationId: s.setSelectedAutomationId,
      setAutomationActiveSubTab: s.setAutomationActiveSubTab,
      openAutomationCreateModal: s.openAutomationCreateModal,
      openAutomationEditModal: s.openAutomationEditModal,
      deleteAutomation: s.deleteAutomation,
      toggleAutomationEnabled: s.toggleAutomationEnabled,
      runAutomationNow: s.runAutomationNow,
      approveAutomationGrants: s.approveAutomationGrants,
      revokeAutomationGrant: s.revokeAutomationGrant,
      acceptAutomationRunDiff: s.acceptAutomationRunDiff,
      discardAutomationRunDiff: s.discardAutomationRunDiff,
      exportAutomationsJson: s.exportAutomationsJson,
    })),
  );

  const [selectedSuggestionIds, setSelectedSuggestionIds] = useState<string[]>([]);
  const [selectedRecommendedKeys, setSelectedRecommendedKeys] = useState<string[]>([]);
  const [historyScope, setHistoryScope] = useState<'current' | 'all'>('current');
  const [historyStatus, setHistoryStatus] = useState<'all' | AutomationRunFilterStatus>('all');
  const [historyTimeRange, setHistoryTimeRange] = useState<TimeRangeFilter>('all');
  const [historySearch, setHistorySearch] = useState('');

  useEffect(() => {
    void fetchAutomations();
  }, [fetchAutomations]);

  const selected = useMemo(
    () => automations.find((a) => a.id === selectedAutomationId) ?? automations[0] ?? null,
    [automations, selectedAutomationId],
  );

  const hasActiveServerFilter =
    historyScope === 'all' ||
    historyStatus !== 'all' ||
    historyTimeRange !== 'all' ||
    historySearch.trim().length > 0;

  useEffect(() => {
    if (activeSubTab !== 'overview' || !hasActiveServerFilter) return;
    const now = Date.now();
    const from =
      historyTimeRange === '24h'
        ? now - 24 * 60 * 60 * 1000
        : historyTimeRange === '7d'
          ? now - 7 * 24 * 60 * 60 * 1000
          : historyTimeRange === '30d'
            ? now - 30 * 24 * 60 * 60 * 1000
            : undefined;
    void fetchFilteredAutomationRuns({
      ...(historyScope === 'current' && selected ? { automationId: selected.id } : {}),
      ...(historyStatus !== 'all' ? { status: historyStatus } : {}),
      ...(from !== undefined ? { from } : {}),
      ...(historySearch.trim() ? { search: historySearch.trim() } : {}),
      limit: 60,
    });
  }, [
    activeSubTab,
    hasActiveServerFilter,
    historyScope,
    historyStatus,
    historyTimeRange,
    historySearch,
    selected?.id,
    fetchFilteredAutomationRuns,
  ]);

  const displayedRuns = useMemo(() => {
    if (hasActiveServerFilter) {
      return runsFiltered;
    }
    return selected
      ? selected.runHistory.map((r) => ({ ...r, automationName: selected.name }))
      : [];
  }, [hasActiveServerFilter, runsFiltered, selected]);

  const latestSuggestions: AutomationPermissionSuggestion[] = useMemo(() => {
    if (!selected) return [];
    const runWithSuggestions = selected.runHistory.find(
      (r) => r.observedPermissions && r.observedPermissions.length > 0,
    );
    return runWithSuggestions?.observedPermissions ?? [];
  }, [selected]);

  const unapprovedRecommendedGrants: Array<AutomationTemplateRecommendedGrant & { key: string }> =
    useMemo(() => {
      if (!selected?.recommendedGrants?.length) return [];
      const approved = new Set(
        selected.permissionGrants.map((g) =>
          grantSignature(g.kind, g.toolName, g.commandPattern, g.pathPattern),
        ),
      );
      return selected.recommendedGrants
        .map((rg) => ({
          ...rg,
          key: grantSignature(rg.kind, rg.toolName, rg.commandPattern, rg.pathPattern),
        }))
        .filter((rg) => !approved.has(rg.key));
    }, [selected]);

  useEffect(() => {
    setSelectedSuggestionIds(
      latestSuggestions
        .filter((s) => !s.alreadyGranted && !s.nonGrantable)
        .map((s) => s.id),
    );
  }, [selected?.id, latestSuggestions]);

  useEffect(() => {
    setSelectedRecommendedKeys(unapprovedRecommendedGrants.map((g) => g.key));
  }, [selected?.id, unapprovedRecommendedGrants.length]);

  const stats = useMemo(() => {
    let enabled = 0;
    let paused = 0;
    let pendingDiffs = 0;
    for (const auto of automations) {
      if (auto.enabled) enabled += 1;
      else paused += 1;
      for (const run of auto.runHistory) {
        if (run.diffSummary?.acceptStatus === 'pending') {
          pendingDiffs += 1;
        }
      }
    }
    return { total: automations.length, enabled, paused, pendingDiffs };
  }, [automations]);

  const handleExport = async () => {
    const payload = await exportAutomationsJson(
      selected?.scope ?? 'workspace',
      selected?.workspaceRoot,
    );
    if (!payload) return;
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `automations-${payload.scope}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  const handleToggleSuggestion = (id: string) => {
    setSelectedSuggestionIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const handleApproveSelected = async () => {
    if (!selected) return;
    const chosen: ApproveAutomationGrantInput[] = latestSuggestions
      .filter((s) => selectedSuggestionIds.includes(s.id) && !s.nonGrantable && !s.alreadyGranted)
      .map((s) => ({
        kind: s.kind,
        toolName: s.toolName,
        ...(s.commandPattern ? { commandPattern: s.commandPattern } : {}),
        ...(s.pathPattern ? { pathPattern: s.pathPattern } : {}),
        reason: s.reason,
        source: 'dry_run_approved',
      }));
    if (chosen.length === 0) return;
    await approveAutomationGrants(selected.id, chosen);
  };

  const handleApproveRecommended = async () => {
    if (!selected) return;
    const chosen: ApproveAutomationGrantInput[] = unapprovedRecommendedGrants
      .filter((g) => selectedRecommendedKeys.includes(g.key))
      .map((g) => ({
        kind: g.kind,
        toolName: g.toolName,
        ...(g.commandPattern ? { commandPattern: g.commandPattern } : {}),
        ...(g.pathPattern ? { pathPattern: g.pathPattern } : {}),
        reason: g.reason,
        source: 'manual',
      }));
    if (chosen.length === 0) return;
    await approveAutomationGrants(selected.id, chosen);
  };

  const renderRunCard = (run: AutomationRunRecord & { automationName?: string }) => {
    const statusLabel = t(`automations.status.${run.status}` as 'automations.status.succeeded');
    const triggerLabel =
      run.trigger === 'dry_run'
        ? t('automations.badges.dryRun')
        : run.trigger === 'catch_up'
          ? t('automations.badges.catchUpTrigger')
          : run.trigger === 'schedule'
            ? t('automations.badges.scheduleTrigger')
            : run.trigger === 'git_push'
              ? t('automations.badges.git_push')
              : run.trigger === 'file_change'
                ? t('automations.badges.file_change')
                : run.trigger === 'webhook'
                  ? t('automations.badges.webhook')
                  : run.trigger === 'ci_failure'
                    ? t('automations.badges.ci_failure')
                    : t('automations.badges.runNowTrigger');

    const prod = run.layerUsage?.production;
    const dec = run.layerUsage?.decision;
    const prodDisplay = !prod
      ? run.tokenUsage
        ? `${run.tokenUsage.totalTokens.toLocaleString()} tok`
        : t('automations.badges.unmeasured')
      : prod.status === 'measured'
        ? `${(prod.totalTokens ?? 0).toLocaleString()} tok · ${prod.costStatus === 'measured' ? `$${(prod.costUsd ?? 0).toFixed(4)}` : t('automations.badges.unmeasured')}`
        : prod.status === 'not_invoked'
          ? t('automations.badges.notInvoked')
          : t('automations.badges.unmeasured');

    const decDisplay = !dec || dec.status === 'not_invoked'
      ? t('automations.badges.notInvoked')
      : dec.status === 'measured'
        ? `${(dec.totalTokens ?? 0).toLocaleString()} tok · ${dec.costStatus === 'measured' ? `$${(dec.costUsd ?? 0).toFixed(4)}` : t('automations.badges.unmeasured')}`
        : `${t('automations.badges.unmeasured')} (${dec.calls ?? 0})`;

    return (
      <div
        key={run.id}
        data-testid={`automation-run-card-${run.id}`}
        className="rounded-xl border border-ag-border bg-ag-bg p-3.5 space-y-2.5 min-w-0"
      >
        {/* Top Row */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
            <span
              className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${statusBadgeClass(run.status)}`}
            >
              {statusLabel}
            </span>
            {run.needsHuman && (
              <span className="rounded-full border border-rose-500/40 bg-rose-500/15 px-2 py-0.5 text-[10px] font-semibold text-rose-700 dark:text-rose-300">
                {t('automations.status.needs_human')}
              </span>
            )}
            <span className="rounded-full border border-ag-border bg-ag-sidebar px-2 py-0.5 text-[10px] font-medium text-ag-textSecondary">
              {triggerLabel}
            </span>
            {historyScope === 'all' && run.automationName && (
              <span className="rounded border border-ag-border bg-ag-panel px-1.5 py-0.5 text-[10px] font-medium text-ag-textPrimary">
                {run.automationName}
              </span>
            )}
            <span className="font-mono text-[10px] text-ag-textMuted truncate">{run.id}</span>
          </div>
          <span className="text-[11px] text-ag-textMuted shrink-0">
            {formatTimestamp(run.startedAt)}
          </span>
        </div>

        {/* Metrics Row (Dual-layer Truthful Telemetry) */}
        <div className="grid grid-cols-2 gap-2 text-[11px] lg:grid-cols-4">
          <div className="rounded-lg border border-ag-border bg-ag-panel px-2.5 py-1.5 min-w-0">
            <div className="text-[10px] text-ag-textMuted">{t('automations.details.durationLabel')}</div>
            <div className="font-mono font-medium text-ag-textPrimary truncate">
              {formatDuration(run.durationMs)}
            </div>
          </div>
          <div className="rounded-lg border border-ag-border bg-ag-panel px-2.5 py-1.5 min-w-0">
            <div className="text-[10px] text-ag-textMuted">
              {t('automations.details.productionLayerLabel')}
            </div>
            <div className="font-mono font-medium text-ag-textPrimary truncate">{prodDisplay}</div>
          </div>
          <div className="rounded-lg border border-ag-border bg-ag-panel px-2.5 py-1.5 min-w-0">
            <div className="text-[10px] text-ag-textMuted">
              {t('automations.details.decisionLayerLabel')}
            </div>
            <div className="font-mono font-medium text-ag-textPrimary truncate">{decDisplay}</div>
          </div>
          <div className="rounded-lg border border-ag-border bg-ag-panel px-2.5 py-1.5 min-w-0">
            <div className="text-[10px] text-ag-textMuted">
              {t('automations.details.checkpointLabel')}
            </div>
            <div className="truncate font-mono text-[10px] font-medium text-ag-textPrimary">
              {run.checkpointId || '—'}
            </div>
          </div>
        </div>

        {/* Needs Human Notice */}
        {run.needsHuman && run.needsHumanReason && (
          <div className="flex items-start gap-2 rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-2 text-xs text-rose-700 dark:text-rose-300">
            <Bell className="h-3.5 w-3.5 shrink-0 mt-0.5" />
            <div className="min-w-0">
              <div className="font-semibold">{t('automations.details.needsHumanLabel')}</div>
              <div className="text-[11px] break-words">{run.needsHumanReason}</div>
            </div>
          </div>
        )}

        {/* Trigger Event Summary */}
        {run.triggerEvent && (
          <div
            data-testid={`run-trigger-event-${run.id}`}
            className="flex items-start gap-2 rounded-lg border border-ag-border bg-ag-panel px-2.5 py-2 text-xs text-ag-textSecondary"
          >
            <Zap className="h-3.5 w-3.5 shrink-0 mt-0.5 text-ag-primary" />
            <div className="min-w-0 space-y-0.5">
              <div className="flex flex-wrap items-center gap-1.5 font-medium text-ag-textPrimary">
                <span>{t('automations.details.triggerEventLabel')}</span>
                <span className="rounded bg-ag-sidebar px-1.5 py-0.5 font-mono text-[10px]">
                  {run.triggerEvent.kind}
                </span>
                <span className="font-mono text-[10px] text-ag-textMuted">
                  {run.triggerEvent.source}
                </span>
                {run.triggerEvent.branch && (
                  <span className="rounded bg-ag-sidebar px-1.5 py-0.5 font-mono text-[10px]">
                    {run.triggerEvent.branch}
                  </span>
                )}
                {run.triggerEvent.ciWorkflow && (
                  <span className="rounded bg-ag-sidebar px-1.5 py-0.5 font-mono text-[10px]">
                    {run.triggerEvent.ciWorkflow}
                    {run.triggerEvent.ciStatus ? ` (${run.triggerEvent.ciStatus})` : ''}
                  </span>
                )}
              </div>
              {run.triggerEvent.changedFiles && run.triggerEvent.changedFiles.length > 0 && (
                <div className="font-mono text-[10px] text-ag-textMuted break-all">
                  {run.triggerEvent.changedFiles.slice(0, 5).join(', ')}
                  {run.triggerEvent.changedFiles.length > 5
                    ? ` (+${run.triggerEvent.changedFiles.length - 5})`
                    : ''}
                </div>
              )}
              {(run.triggerEvent.ciErrorSummary || run.triggerEvent.payloadSummary) && (
                <div className="text-[11px] break-words">
                  {run.triggerEvent.ciErrorSummary || run.triggerEvent.payloadSummary}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Conditional Gate Evaluation Card */}
        {run.conditionEvaluation?.evaluated && (
          <div
            data-testid={`run-condition-card-${run.id}`}
            className={`flex items-start gap-2 rounded-lg border px-2.5 py-2 text-xs ${
              run.conditionEvaluation.decision === 'skip'
                ? 'border-indigo-500/30 bg-indigo-500/10 text-indigo-800 dark:text-indigo-200'
                : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200'
            }`}
          >
            <Sparkles className="h-3.5 w-3.5 shrink-0 mt-0.5" />
            <div className="min-w-0 space-y-1 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span
                  className={`rounded-full border px-1.5 py-0.5 text-[10px] font-semibold ${
                    run.conditionEvaluation.decision === 'skip'
                      ? 'border-indigo-500/40 bg-indigo-500/20'
                      : 'border-emerald-500/40 bg-emerald-500/20'
                  }`}
                >
                  {run.conditionEvaluation.decision === 'skip'
                    ? t('automations.condition.skipBadge')
                    : t('automations.condition.runBadge')}
                </span>
                <span className="rounded bg-ag-panel px-1.5 py-0.5 font-mono text-[10px] text-ag-textSecondary">
                  {t(
                    `automations.condition.sources.${run.conditionEvaluation.decisionSource}` as 'automations.condition.sources.heuristic',
                  )}
                </span>
                {run.conditionEvaluation.confidence !== undefined && (
                  <span className="font-mono text-[10px]">
                    {t('automations.condition.confidenceLabel')}:{' '}
                    {Math.round(run.conditionEvaluation.confidence * 100)}%
                  </span>
                )}
              </div>
              <div className="text-[11px] break-words">{run.conditionEvaluation.reason}</div>
              <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] opacity-90">
                {run.conditionEvaluation.decision === 'skip' &&
                  run.conditionEvaluation.estimatedSavedCostUsd !== undefined && (
                    <span>
                      {t('automations.condition.savedLabel')}: $
                      {run.conditionEvaluation.estimatedSavedCostUsd.toFixed(4)}
                      {run.conditionEvaluation.savingsMethod
                        ? ` (${t(
                            `automations.condition.savingsMethods.${run.conditionEvaluation.savingsMethod}` as 'automations.condition.savingsMethods.budget_cap',
                          )})`
                        : ''}
                    </span>
                  )}
                {run.conditionEvaluation.decisionMeasured && (
                  <span>
                    {t('automations.condition.decisionTokensLabel')}:{' '}
                    {(run.conditionEvaluation.decisionTokens ?? 0).toLocaleString()} tok
                  </span>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Agent Board Result / Local Fallback */}
        {run.agentBoardResult && run.agentBoardResult.attempted && (
          <div
            className={`flex items-start gap-2 rounded-lg border px-2.5 py-2 text-xs ${
              run.agentBoardResult.status === 'created'
                ? 'border-indigo-400/30 bg-indigo-500/10 text-indigo-800 dark:text-indigo-200'
                : 'border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-200'
            }`}
          >
            <Kanban className="h-3.5 w-3.5 shrink-0 mt-0.5" />
            <div className="min-w-0 space-y-0.5">
              <div className="flex flex-wrap items-center gap-1.5 font-semibold">
                <span>{t('automations.details.agentBoardLabel')}</span>
                <span className="font-mono text-[11px]">
                  {run.agentBoardResult.taskKey || run.agentBoardResult.status}
                </span>
                {run.agentBoardResult.fallbackToLocalRun && (
                  <span className="rounded-full border border-amber-500/40 px-1.5 py-0.5 text-[10px]">
                    {t('automations.badges.fallbackLocal')}
                  </span>
                )}
              </div>
              {run.agentBoardResult.errorReason && (
                <div className="font-mono text-[10px] break-words">
                  {run.agentBoardResult.errorReason}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Auto-pause Notice */}
        {run.autoPausedAutomation && run.autoPauseReason && (
          <div className="flex items-start space-x-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-2 text-xs text-amber-800 dark:text-amber-300">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
            <span className="break-words">
              {t('automations.details.autoPausedNotice', { reason: run.autoPauseReason })}
            </span>
          </div>
        )}

        {/* Failure Reason */}
        {run.failureReason && (
          <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-2 text-xs text-rose-700 dark:text-rose-300">
            <div className="font-semibold mb-0.5">{t('automations.details.failureLabel')}</div>
            <div className="font-mono text-[11px] whitespace-pre-wrap break-words">
              {run.failureReason}
            </div>
          </div>
        )}

        {/* Diff Summary */}
        {run.diffSummary && (run.diffSummary.files.length > 0 || run.diffSummary.isWorktree) && (
          <div className="rounded-lg border border-ag-border bg-ag-panel p-2.5 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5 text-xs font-medium text-ag-textPrimary">
                <GitBranch className="h-3.5 w-3.5 text-ag-primary" />
                <span>{t('automations.details.diffLabel')}</span>
                <span className="font-mono text-[11px] text-emerald-600 dark:text-emerald-400">
                  +{run.diffSummary.totalAdditions}
                </span>
                <span className="font-mono text-[11px] text-rose-600 dark:text-rose-400">
                  -{run.diffSummary.totalDeletions}
                </span>
                {run.diffSummary.isWorktree && (
                  <span className="rounded-full border border-indigo-400/30 bg-indigo-500/10 px-2 py-0.5 text-[10px] text-indigo-600 dark:text-indigo-300">
                    {t('automations.badges.worktree')}
                  </span>
                )}
              </div>
              {run.diffSummary.acceptStatus === 'pending' && (
                <div className="flex items-center space-x-1.5">
                  <button
                    type="button"
                    data-testid={`accept-diff-${run.id}`}
                    onClick={() => void acceptAutomationRunDiff(run.automationId, run.id)}
                    className="rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-emerald-500 cursor-pointer"
                  >
                    {t('automations.actions.acceptDiff')}
                  </button>
                  <button
                    type="button"
                    data-testid={`discard-diff-${run.id}`}
                    onClick={() => void discardAutomationRunDiff(run.automationId, run.id)}
                    className="rounded-md border border-ag-border bg-ag-sidebar px-2.5 py-1 text-[11px] font-medium text-ag-textSecondary hover:text-rose-600 cursor-pointer"
                  >
                    {t('automations.actions.discardDiff')}
                  </button>
                </div>
              )}
              {run.diffSummary.acceptStatus === 'accepted' && (
                <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
                  {t('automations.badges.accepted')}
                </span>
              )}
              {run.diffSummary.acceptStatus === 'discarded' && (
                <span className="rounded-full border border-zinc-400/30 bg-zinc-500/10 px-2 py-0.5 text-[10px] font-medium text-ag-textMuted">
                  {t('automations.badges.discarded')}
                </span>
              )}
            </div>

            {run.diffSummary.files.length > 0 && (
              <div className="space-y-1 text-[11px] font-mono">
                {run.diffSummary.files.map((f) => (
                  <div key={f.path} className="flex items-center justify-between text-ag-textSecondary">
                    <span className="truncate">{f.path}</span>
                    <span className="shrink-0 ml-2">
                      [{f.status}] +{f.additions}/-{f.deletions}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {run.diffSummary.patchPreview && (
              <pre className="max-h-40 overflow-auto rounded-md border border-ag-border bg-ag-sidebar p-2 font-mono text-[10px] text-ag-textSecondary whitespace-pre-wrap break-words">
                {run.diffSummary.patchPreview}
              </pre>
            )}
          </div>
        )}

        {/* VerificationRunner Stages */}
        {run.verificationReport && (
          <div className="rounded-lg border border-ag-border bg-ag-panel p-2.5 space-y-1.5">
            <div className="flex items-center justify-between text-xs font-medium text-ag-textPrimary">
              <div className="flex items-center space-x-1.5">
                {run.verificationReport.passed ? (
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
                ) : (
                  <XCircle className="h-3.5 w-3.5 text-rose-500" />
                )}
                <span>{t('automations.details.verificationLabel')}</span>
              </div>
              <span className="font-mono text-[10px] text-ag-textMuted">
                {formatDuration(run.verificationReport.totalDurationMs)}
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {run.verificationReport.stages.map((stage) => (
                <span
                  key={stage.stage}
                  className={`rounded-full border px-2 py-0.5 font-mono text-[10px] font-medium ${
                    stage.status === 'passed'
                      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                      : stage.status === 'failed'
                        ? 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300'
                        : 'border-ag-border bg-ag-sidebar text-ag-textMuted'
                  }`}
                >
                  {stage.stage}: {stage.status}
                </span>
              ))}
            </div>
          </div>
        )}

        {/* Permission Violations */}
        {run.permissionViolations.length > 0 && (
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 space-y-1">
            <div className="flex items-center space-x-1.5 text-xs font-semibold text-amber-800 dark:text-amber-300">
              <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
              <span>
                {t('automations.details.violationsLabel')} ({run.permissionViolations.length})
              </span>
            </div>
            <ul className="space-y-1 text-[11px] font-mono text-amber-900 dark:text-amber-200 break-words">
              {run.permissionViolations.map((v, idx) => (
                <li key={`${v.timestamp}-${idx}`}>
                  [{v.reason}] {v.toolName}
                  {v.command ? ` (${v.command})` : v.target ? ` (${v.target})` : ''}: {v.message}
                </li>
              ))}
            </ul>
          </div>
        )}

        {/* Output Summary */}
        {run.outputSummary && (
          <div className="rounded-lg border border-ag-border bg-ag-panel p-2.5">
            <div className="mb-1 text-[11px] font-medium text-ag-textSecondary">
              {t('automations.details.outputLabel')}
            </div>
            <div className="text-xs text-ag-textPrimary whitespace-pre-wrap break-words">
              {run.outputSummary}
            </div>
          </div>
        )}
      </div>
    );
  };

  const subTabs: Array<{ id: AutomationSubTab; label: string; icon: React.ReactNode }> = [
    { id: 'overview', label: t('automations.tabs.overview'), icon: <Clock className="h-3.5 w-3.5" /> },
    { id: 'events', label: t('automations.tabs.events'), icon: <Zap className="h-3.5 w-3.5" /> },
    { id: 'templates', label: t('automations.tabs.templates'), icon: <Layers className="h-3.5 w-3.5" /> },
    { id: 'cost', label: t('automations.tabs.cost'), icon: <Coins className="h-3.5 w-3.5" /> },
    {
      id: 'notifications',
      label: t('automations.tabs.notifications'),
      icon: <Bell className="h-3.5 w-3.5" />,
    },
  ];

  return (
    <section
      data-testid="automations-panel"
      className="flex flex-1 min-w-0 flex-col bg-ag-bg overflow-hidden"
    >
      <AutomationCreateModal />

      {/* Top Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-ag-border bg-ag-panel/90 px-4 sm:px-5 py-3">
        <div className="flex items-center space-x-2.5 min-w-0">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-ag-primary/30 bg-ag-primaryLight text-ag-primary">
            <Clock className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <h1 className="truncate text-sm font-bold text-ag-textPrimary">
              {t('automations.title')}
            </h1>
            <p className="hidden sm:block truncate text-[11px] text-ag-textMuted">
              {t('automations.subtitle')}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <div className="hidden items-center gap-1.5 xl:flex text-[11px]">
            <span className="rounded-full border border-ag-border bg-ag-sidebar px-2.5 py-0.5 text-ag-textSecondary">
              {t('automations.stats.total')}: <strong className="font-mono">{stats.total}</strong>
            </span>
            <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-emerald-700 dark:text-emerald-300">
              {t('automations.stats.enabled')}: <strong className="font-mono">{stats.enabled}</strong>
            </span>
            <span className="rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-0.5 text-amber-700 dark:text-amber-300">
              {t('automations.stats.paused')}: <strong className="font-mono">{stats.paused}</strong>
            </span>
            {stats.pendingDiffs > 0 && (
              <span className="rounded-full border border-indigo-500/30 bg-indigo-500/10 px-2.5 py-0.5 text-indigo-700 dark:text-indigo-300">
                {t('automations.stats.pendingDiffs')}:{' '}
                <strong className="font-mono">{stats.pendingDiffs}</strong>
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={() => void fetchAutomations()}
            className="flex items-center space-x-1 rounded-lg border border-ag-border bg-ag-panel px-2 py-1.5 text-xs text-ag-textSecondary hover:bg-ag-sidebar cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isLoadingAutomations ? 'animate-spin' : ''}`} />
            <span className="hidden sm:inline">{t('automations.actions.refresh')}</span>
          </button>
          <button
            type="button"
            onClick={() => void handleExport()}
            className="flex items-center space-x-1 rounded-lg border border-ag-border bg-ag-panel px-2 py-1.5 text-xs text-ag-textSecondary hover:bg-ag-sidebar cursor-pointer"
          >
            <Download className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">{t('automations.actions.exportJson')}</span>
          </button>
          <button
            type="button"
            data-testid="automation-new-btn"
            onClick={() => openAutomationCreateModal(null)}
            className="flex items-center space-x-1 rounded-lg bg-ag-primary px-2.5 py-1.5 text-xs font-semibold text-white hover:opacity-90 cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{t('automations.actions.new')}</span>
          </button>
        </div>
      </div>

      {/* Sub-Tab Bar (scrollable on mobile) */}
      <nav
        aria-label="Automation views"
        className="flex items-center gap-1 overflow-x-auto border-b border-ag-border bg-ag-panel/60 px-4 sm:px-5 py-1.5 shrink-0"
      >
        {subTabs.map((tab) => {
          const isActive = activeSubTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              data-testid={`automation-tab-${tab.id}`}
              onClick={() => setAutomationActiveSubTab(tab.id)}
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                isActive
                  ? 'bg-ag-primaryLight text-ag-primary border border-ag-primary/30'
                  : 'text-ag-textSecondary hover:bg-ag-sidebar border border-transparent'
              }`}
            >
              {tab.icon}
              <span>{tab.label}</span>
            </button>
          );
        })}
      </nav>

      {automationError && (
        <div className="mx-4 sm:mx-5 mt-3 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300 break-words">
          {automationError}
        </div>
      )}

      {/* Sub-Tab Content */}
      {activeSubTab === 'events' ? (
        <AutomationEventsView />
      ) : activeSubTab === 'templates' ? (
        <AutomationTemplatesView />
      ) : activeSubTab === 'cost' ? (
        <AutomationCostView />
      ) : activeSubTab === 'notifications' ? (
        <AutomationNotificationsView />
      ) : (
        <div className="flex flex-1 min-h-0 flex-col md:flex-row overflow-y-auto md:overflow-hidden">
          {/* Left List */}
          <aside className="w-full md:w-80 lg:w-96 shrink-0 border-b md:border-b-0 md:border-r border-ag-border bg-ag-sidebar/40 md:overflow-y-auto p-3 pr-7 md:pr-3 space-y-2.5">
            {automations.length === 0 ? (
              <div className="rounded-xl border border-dashed border-ag-border bg-ag-panel/60 p-6 text-center space-y-1.5">
                <Clock className="mx-auto h-6 w-6 text-ag-textMuted" />
                <div className="text-xs font-semibold text-ag-textPrimary">
                  {t('automations.empty.listTitle')}
                </div>
                <p className="text-[11px] text-ag-textMuted">{t('automations.empty.listDesc')}</p>
              </div>
            ) : (
              automations.map((auto) => {
                const isSelected = selected?.id === auto.id;
                const isRunning = isRunningAutomationId === auto.id;
                const latestRun = auto.runHistory[0];
                const monthlyCost = auto.monthlyCostUsd ?? 0;
                const monthlyPct = Math.min(
                  100,
                  auto.budget.monthlyMaxCostUsd > 0
                    ? (monthlyCost / auto.budget.monthlyMaxCostUsd) * 100
                    : 0,
                );
                return (
                  <div
                    key={auto.id}
                    data-testid={`automation-list-item-${auto.id}`}
                    onClick={() => setSelectedAutomationId(auto.id)}
                    className={`rounded-xl border p-3 transition-all cursor-pointer space-y-2 min-w-0 ${
                      isSelected
                        ? 'border-ag-primary bg-ag-panel shadow-soft'
                        : 'border-ag-border bg-ag-panel/70 hover:border-ag-borderHover'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="truncate text-xs font-semibold text-ag-textPrimary">
                          {auto.name}
                        </div>
                        <div className="mt-0.5 font-mono text-[10px] text-ag-textMuted truncate">
                          {auto.cronExpression} · {auto.timezone}
                        </div>
                      </div>
                      <span
                        className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                          auto.enabled
                            ? 'border-emerald-500/30 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                            : 'border-amber-500/30 bg-amber-500/15 text-amber-700 dark:text-amber-300'
                        }`}
                      >
                        {auto.enabled
                          ? t('automations.status.enabled')
                          : t('automations.status.paused')}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-1 text-[10px] text-ag-textMuted">
                      <span className="rounded bg-ag-sidebar px-1.5 py-0.5">
                        {auto.executionKind === 'write'
                          ? t('automations.badges.write')
                          : t('automations.badges.readonly')}
                      </span>
                      {latestRun && (
                        <span
                          className={`rounded-full border px-1.5 py-0.5 font-medium ${statusBadgeClass(latestRun.status)}`}
                        >
                          {t(`automations.status.${latestRun.status}` as 'automations.status.succeeded')}
                        </span>
                      )}
                      {auto.agentBoard && auto.agentBoard.mode !== 'disabled' && (
                        <span className="rounded border border-indigo-400/30 bg-indigo-500/10 px-1.5 py-0.5 text-indigo-700 dark:text-indigo-300">
                          {t('automations.badges.boardLinked')}
                        </span>
                      )}
                      <span className="rounded bg-ag-sidebar px-1.5 py-0.5 font-mono">
                        ${monthlyCost.toFixed(2)}/${auto.budget.monthlyMaxCostUsd.toFixed(2)}
                      </span>
                    </div>

                    {/* Inline failure reason visible at a glance */}
                    {latestRun?.failureReason && (
                      <div
                        data-testid={`list-failure-reason-${auto.id}`}
                        className="truncate rounded-md border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-[10px] font-mono text-rose-700 dark:text-rose-300"
                        title={latestRun.failureReason}
                      >
                        {latestRun.failureReason}
                      </div>
                    )}

                    {/* Mini monthly budget bar */}
                    <div className="h-1 w-full overflow-hidden rounded-full bg-ag-sidebar">
                      <div
                        className={`h-full ${monthlyPct >= 100 ? 'bg-rose-500' : monthlyPct >= 80 ? 'bg-amber-500' : 'bg-emerald-500'}`}
                        style={{ width: `${monthlyPct}%` }}
                      />
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-1 border-t border-ag-border/60">
                      <span className="truncate text-[10px] text-ag-textMuted">
                        {t('automations.details.nextRunLabel')}:{' '}
                        {auto.nextRunAt
                          ? formatTimestamp(auto.nextRunAt)
                          : t('automations.details.never')}
                      </span>
                      <div
                        className="flex items-center space-x-1 shrink-0"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          data-testid={`automation-toggle-${auto.id}`}
                          onClick={() => void toggleAutomationEnabled(auto.id, !auto.enabled)}
                          className="rounded-md border border-ag-border bg-ag-sidebar px-2 py-0.5 text-[10px] font-medium text-ag-textSecondary hover:text-ag-primary cursor-pointer flex items-center space-x-1"
                        >
                          {auto.enabled ? (
                            <>
                              <Pause className="h-3 w-3" />
                              <span>{t('automations.actions.pause')}</span>
                            </>
                          ) : (
                            <>
                              <Play className="h-3 w-3" />
                              <span>{t('automations.actions.enable')}</span>
                            </>
                          )}
                        </button>
                        <button
                          type="button"
                          data-testid={`automation-run-now-${auto.id}`}
                          disabled={isRunning}
                          onClick={() => void runAutomationNow(auto.id)}
                          className="rounded-md bg-ag-primary px-2 py-0.5 text-[10px] font-medium text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
                        >
                          {isRunning
                            ? t('automations.actions.running')
                            : t('automations.actions.runNow')}
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </aside>

          {/* Right Detail View */}
          <main className="flex-1 min-w-0 md:overflow-y-auto p-4 pr-7 sm:p-5 sm:pr-9 space-y-4">
            {!selected ? (
              <div className="flex h-full items-center justify-center text-xs text-ag-textMuted p-6 text-center">
                {t('automations.empty.selectPrompt')}
              </div>
            ) : (
              <>
                {/* Title & Actions */}
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-base font-bold text-ag-textPrimary break-words">
                        {selected.name}
                      </h2>
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                          selected.enabled
                            ? 'border-emerald-500/30 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                            : 'border-amber-500/30 bg-amber-500/15 text-amber-700 dark:text-amber-300'
                        }`}
                      >
                        {selected.enabled
                          ? t('automations.status.enabled')
                          : t('automations.status.paused')}
                      </span>
                      <span className="rounded-full border border-ag-border bg-ag-panel px-2 py-0.5 text-[10px] text-ag-textSecondary">
                        {selected.scope === 'global'
                          ? t('automations.badges.globalScope')
                          : t('automations.badges.workspaceScope')}
                      </span>
                      {selected.worktreeIsolation && (
                        <span className="rounded-full border border-indigo-400/30 bg-indigo-500/10 px-2 py-0.5 text-[10px] text-indigo-600 dark:text-indigo-300">
                          {t('automations.badges.worktree')}
                        </span>
                      )}
                    </div>
                    {selected.pausedReason && !selected.enabled && (
                      <p className="mt-1 text-[11px] text-amber-700 dark:text-amber-300 break-words">
                        {t('automations.details.pausedReasonLabel')}: {selected.pausedReason}
                      </p>
                    )}
                  </div>

                  <div className="flex items-center space-x-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => openAutomationEditModal(selected.id)}
                      className="flex items-center space-x-1 rounded-lg border border-ag-border bg-ag-panel px-2.5 py-1 text-xs text-ag-textSecondary hover:bg-ag-sidebar cursor-pointer"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                      <span>{t('automations.actions.edit')}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void deleteAutomation(selected.id)}
                      className="flex items-center space-x-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1 text-xs text-rose-700 dark:text-rose-300 hover:bg-rose-500/20 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>{t('automations.actions.delete')}</span>
                    </button>
                  </div>
                </div>

                {/* Verbatim Self-Contained Prompt */}
                <div className="rounded-xl border border-ag-border bg-ag-panel p-4 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold text-ag-textPrimary">
                      {t('automations.details.promptHeading')}
                    </h3>
                    <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
                      {t('automations.badges.verbatim')}
                    </span>
                  </div>
                  <pre
                    data-testid="automation-detail-prompt"
                    className="rounded-lg border border-ag-border bg-ag-sidebar p-3 font-mono text-xs text-ag-textPrimary whitespace-pre-wrap break-words"
                  >
                    {selected.prompt}
                  </pre>
                </div>

                {/* Schedule & Safety Metadata */}
                <div className="rounded-xl border border-ag-border bg-ag-panel p-4 space-y-2.5">
                  <h3 className="text-xs font-semibold text-ag-textPrimary">
                    {t('automations.details.configHeading')}
                  </h3>
                  <div className="grid grid-cols-2 gap-2.5 text-[11px] lg:grid-cols-4">
                    <div className="min-w-0">
                      <div className="text-[10px] text-ag-textMuted">
                        {t('automations.details.cronLabel')}
                      </div>
                      <div className="font-mono text-ag-textPrimary break-words">
                        {selected.cronExpression} ({selected.timezone})
                      </div>
                    </div>
                    <div className="min-w-0">
                      <div className="text-[10px] text-ag-textMuted">
                        {t('automations.details.modelLabel')}
                      </div>
                      <div className="font-mono text-ag-textPrimary truncate">{selected.model}</div>
                    </div>
                    <div className="min-w-0">
                      <div className="text-[10px] text-ag-textMuted">
                        {t('automations.details.monthlyBudgetLabel')}
                      </div>
                      <div className="font-mono text-ag-textPrimary">
                        {(selected.monthlyTokensUsed ?? 0).toLocaleString()} /{' '}
                        {selected.budget.monthlyMaxTokens.toLocaleString()} tok · $
                        {(selected.monthlyCostUsd ?? 0).toFixed(4)} / $
                        {selected.budget.monthlyMaxCostUsd.toFixed(2)}
                      </div>
                    </div>
                    <div className="min-w-0">
                      <div className="text-[10px] text-ag-textMuted">
                        {t('automations.details.iterationsLabel')}
                      </div>
                      <div className="font-mono text-ag-textPrimary">
                        {selected.iterationsCompleted} / {selected.maxIterations}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Permission Grants, Template Recommendations & Trial Suggestions */}
                <div className="rounded-xl border border-ag-border bg-ag-panel p-4 space-y-3">
                  <div className="flex items-center space-x-2">
                    <ShieldCheck className="h-4 w-4 text-ag-primary shrink-0" />
                    <h3 className="text-xs font-semibold text-ag-textPrimary">
                      {t('automations.details.grantsHeading')}
                    </h3>
                  </div>

                  {/* Approved Grants */}
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-medium text-ag-textSecondary">
                      {t('automations.details.approvedGrantsLabel')} (
                      {selected.permissionGrants.length})
                    </div>
                    {selected.permissionGrants.length === 0 ? (
                      <p className="text-[11px] text-ag-textMuted">
                        {t('automations.empty.noGrants')}
                      </p>
                    ) : (
                      <div className="flex flex-wrap gap-1.5">
                        {selected.permissionGrants.map((g) => (
                          <span
                            key={g.id}
                            className="inline-flex items-center space-x-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 font-mono text-[11px] text-emerald-800 dark:text-emerald-300"
                          >
                            <span>
                              {g.kind === 'command'
                                ? `cmd: ${g.commandPattern}`
                                : g.pathPattern
                                  ? `${g.toolName}(${g.pathPattern})`
                                  : g.toolName}
                            </span>
                            <button
                              type="button"
                              onClick={() => void revokeAutomationGrant(selected.id, g.id)}
                              title={t('automations.actions.revokeGrant')}
                              className="text-emerald-700 hover:text-rose-600 cursor-pointer"
                            >
                              ×
                            </button>
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Template Recommended Grants awaiting explicit approval */}
                  {unapprovedRecommendedGrants.length > 0 && (
                    <div
                      data-testid="template-recommended-grants-box"
                      className="space-y-2 border-t border-ag-border pt-2.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[11px] font-medium text-amber-800 dark:text-amber-300">
                          {t('automations.details.recommendedGrantsLabel')}
                        </span>
                        <button
                          type="button"
                          data-testid="approve-recommended-grants-btn"
                          disabled={selectedRecommendedKeys.length === 0}
                          onClick={() => void handleApproveRecommended()}
                          className="rounded-md bg-amber-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-amber-500 disabled:opacity-40 cursor-pointer"
                        >
                          {t('automations.actions.approveRecommendedGrants')} (
                          {selectedRecommendedKeys.length})
                        </button>
                      </div>
                      <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                        {unapprovedRecommendedGrants.map((rg) => (
                          <label
                            key={rg.key}
                            className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-2 text-[11px] text-ag-textPrimary cursor-pointer"
                          >
                            <input
                              type="checkbox"
                              checked={selectedRecommendedKeys.includes(rg.key)}
                              onChange={() =>
                                setSelectedRecommendedKeys((prev) =>
                                  prev.includes(rg.key)
                                    ? prev.filter((k) => k !== rg.key)
                                    : [...prev, rg.key],
                                )
                              }
                              className="mt-0.5 rounded border-ag-border"
                            />
                            <div className="min-w-0">
                              <div className="font-mono font-semibold break-words">
                                {rg.kind === 'command'
                                  ? `cmd: ${rg.commandPattern}`
                                  : rg.pathPattern
                                    ? `${rg.toolName}(${rg.pathPattern})`
                                    : rg.toolName}
                              </div>
                              <div className="text-[10px] text-ag-textSecondary">{rg.reason}</div>
                            </div>
                          </label>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Trial Suggestions */}
                  {latestSuggestions.length > 0 && (
                    <div className="space-y-2 border-t border-ag-border pt-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[11px] font-medium text-ag-textSecondary">
                          {t('automations.details.suggestedGrantsLabel')}
                        </span>
                        <button
                          type="button"
                          data-testid="automation-approve-grants-btn"
                          disabled={selectedSuggestionIds.length === 0}
                          onClick={() => void handleApproveSelected()}
                          className="rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-emerald-500 disabled:opacity-40 cursor-pointer"
                        >
                          {t('automations.actions.approveGrants')} ({selectedSuggestionIds.length})
                        </button>
                      </div>
                      <div className="space-y-1.5">
                        {latestSuggestions.map((s) => (
                          <label
                            key={s.id}
                            className={`flex items-start justify-between gap-2 rounded-lg border px-2.5 py-2 text-[11px] ${
                              s.nonGrantable
                                ? 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300'
                                : 'border-ag-border bg-ag-sidebar/60 text-ag-textPrimary'
                            }`}
                          >
                            <div className="flex items-start space-x-2 min-w-0">
                              <input
                                type="checkbox"
                                disabled={s.nonGrantable || s.alreadyGranted}
                                checked={s.alreadyGranted || selectedSuggestionIds.includes(s.id)}
                                onChange={() => handleToggleSuggestion(s.id)}
                                className="mt-0.5 rounded border-ag-border"
                              />
                              <div className="min-w-0">
                                <div className="font-mono font-semibold break-words">
                                  {s.kind === 'command' ? `cmd: ${s.commandPattern}` : s.toolName}
                                </div>
                                <div className="text-[10px] opacity-80 break-words">
                                  {s.nonGrantable ? s.nonGrantableReason || s.reason : s.reason}
                                </div>
                              </div>
                            </div>
                            {s.nonGrantable ? (
                              <span className="shrink-0 rounded-full border border-rose-500/40 px-2 py-0.5 text-[10px] font-semibold">
                                {t('automations.badges.nonGrantable')}
                              </span>
                            ) : s.alreadyGranted ? (
                              <span className="shrink-0 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-700 dark:text-emerald-300">
                                {t('automations.badges.alreadyGranted')}
                              </span>
                            ) : null}
                          </label>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                {/* Filterable Run History */}
                <div className="rounded-xl border border-ag-border bg-ag-panel p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold text-ag-textPrimary">
                      {t('automations.details.historyHeading')} ({displayedRuns.length})
                    </h3>
                    {hasActiveServerFilter && (
                      <button
                        type="button"
                        onClick={() => {
                          setHistoryScope('current');
                          setHistoryStatus('all');
                          setHistoryTimeRange('all');
                          setHistorySearch('');
                        }}
                        className="text-[11px] font-medium text-ag-primary hover:underline cursor-pointer"
                      >
                        {t('automations.actions.clearFilters')}
                      </button>
                    )}
                  </div>

                  {/* Filter Bar */}
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                    <select
                      data-testid="history-filter-scope"
                      value={historyScope}
                      onChange={(e) => setHistoryScope(e.target.value as 'current' | 'all')}
                      className="rounded-lg border border-ag-border bg-ag-bg px-2.5 py-1.5 text-[11px] text-ag-textPrimary"
                    >
                      <option value="current">{t('automations.filters.currentOnly')}</option>
                      <option value="all">{t('automations.filters.allAutomations')}</option>
                    </select>
                    <select
                      data-testid="history-filter-status"
                      value={historyStatus}
                      onChange={(e) =>
                        setHistoryStatus(e.target.value as 'all' | AutomationRunFilterStatus)
                      }
                      className="rounded-lg border border-ag-border bg-ag-bg px-2.5 py-1.5 text-[11px] text-ag-textPrimary"
                    >
                      <option value="all">{t('automations.filters.allStatuses')}</option>
                      <option value="succeeded">{t('automations.status.succeeded')}</option>
                      <option value="skipped">{t('automations.status.skipped')}</option>
                      <option value="failed">{t('automations.status.failed')}</option>
                      <option value="needs_human">{t('automations.status.needs_human')}</option>
                      <option value="budget_exceeded">
                        {t('automations.status.budget_exceeded')}
                      </option>
                      <option value="blocked">{t('automations.status.blocked')}</option>
                      <option value="timeout">{t('automations.status.timeout')}</option>
                    </select>
                    <select
                      data-testid="history-filter-time"
                      value={historyTimeRange}
                      onChange={(e) => setHistoryTimeRange(e.target.value as TimeRangeFilter)}
                      className="rounded-lg border border-ag-border bg-ag-bg px-2.5 py-1.5 text-[11px] text-ag-textPrimary"
                    >
                      <option value="all">{t('automations.filters.allTime')}</option>
                      <option value="24h">{t('automations.filters.last24h')}</option>
                      <option value="7d">{t('automations.filters.last7d')}</option>
                      <option value="30d">{t('automations.filters.last30d')}</option>
                    </select>
                    <div className="relative">
                      <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-ag-textMuted" />
                      <input
                        data-testid="history-filter-search"
                        type="text"
                        value={historySearch}
                        onChange={(e) => setHistorySearch(e.target.value)}
                        placeholder={t('automations.filters.searchPlaceholder')}
                        className="w-full rounded-lg border border-ag-border bg-ag-bg pl-8 pr-2.5 py-1.5 text-[11px] text-ag-textPrimary"
                      />
                    </div>
                  </div>

                  {displayedRuns.length === 0 ? (
                    <p className="text-xs text-ag-textMuted">
                      {hasActiveServerFilter
                        ? t('automations.empty.noFilteredHistory')
                        : t('automations.empty.noHistory')}
                    </p>
                  ) : (
                    <div className="space-y-3">
                      {displayedRuns.map((run) => renderRunCard(run))}
                    </div>
                  )}
                </div>
              </>
            )}
          </main>
        </div>
      )}
    </section>
  );
};
