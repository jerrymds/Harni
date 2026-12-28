import React, { useMemo, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  ArrowUpRight,
  Bot,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Cpu,
  FileCode,
  Flame,
  FolderGit2,
  LayoutDashboard,
  Plus,
  ShieldAlert,
  Square,
  XCircle,
} from 'lucide-react';
import {
  formatCostUsd,
  type AgentStatus,
  type ChatSession,
  type SubagentStatus,
} from '@harni/types';
import { useAgentStore, useShallow } from '../../store/useAgentStore.js';
import { ActionQueueSection } from './ActionQueueSection.js';
import { OrchestratorInspector } from './OrchestratorInspector.js';
import { useI18n } from '../../i18n/useI18n.js';
import type { TranslationKey } from '../../i18n/types.js';

type SessionFilter = 'all' | 'running' | 'pending' | 'completed';

const ACTIVE_SESSION_STATUSES = new Set<AgentStatus>([
  'planning',
  'thinking',
  'streaming',
  'tool_request',
  'waiting_approval',
  'waiting_user_input',
  'executing_tool',
  'testing',
]);

const PENDING_SESSION_STATUSES = new Set<AgentStatus>([
  'waiting_approval',
  'waiting_user_input',
]);

const RUNNING_SUBAGENT_STATUSES = new Set<SubagentStatus>([
  'pending',
  'running',
  'waiting_for_input',
]);

const SESSION_STATUS_META: Record<AgentStatus, { labelKey: TranslationKey; badgeClass: string }> = {
  idle: {
    labelKey: 'orchestrator.sessionStatus.idle',
    badgeClass: 'bg-ag-sidebar text-ag-textMuted border-ag-border',
  },
  planning: {
    labelKey: 'orchestrator.sessionStatus.planning',
    badgeClass: 'bg-sky-500/15 text-sky-600 dark:text-sky-300 border-sky-500/30',
  },
  thinking: {
    labelKey: 'orchestrator.sessionStatus.thinking',
    badgeClass: 'bg-ag-primaryLight text-ag-primary border-ag-primary/30',
  },
  streaming: {
    labelKey: 'orchestrator.sessionStatus.streaming',
    badgeClass: 'bg-ag-primaryLight text-ag-primary border-ag-primary/30',
  },
  tool_request: {
    labelKey: 'orchestrator.sessionStatus.tool_request',
    badgeClass: 'bg-indigo-500/15 text-indigo-600 dark:text-indigo-300 border-indigo-500/30',
  },
  waiting_approval: {
    labelKey: 'orchestrator.sessionStatus.waiting_approval',
    badgeClass: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/40',
  },
  waiting_user_input: {
    labelKey: 'orchestrator.sessionStatus.waiting_user_input',
    badgeClass: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/40',
  },
  executing_tool: {
    labelKey: 'orchestrator.sessionStatus.executing_tool',
    badgeClass: 'bg-sky-500/15 text-sky-600 dark:text-sky-300 border-sky-500/30',
  },
  testing: {
    labelKey: 'orchestrator.sessionStatus.testing',
    badgeClass: 'bg-indigo-500/15 text-indigo-600 dark:text-indigo-300 border-indigo-500/30',
  },
  completed: {
    labelKey: 'orchestrator.sessionStatus.completed',
    badgeClass: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
  },
  error: {
    labelKey: 'orchestrator.sessionStatus.error',
    badgeClass: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30',
  },
  cancelled: {
    labelKey: 'orchestrator.sessionStatus.cancelled',
    badgeClass: 'bg-zinc-500/15 text-zinc-500 dark:text-zinc-400 border-zinc-500/30',
  },
};

const SUBAGENT_STATUS_META: Record<SubagentStatus, { labelKey: TranslationKey; badgeClass: string }> = {
  pending: {
    labelKey: 'orchestrator.subagentStatus.pending',
    badgeClass: 'bg-amber-500/10 text-amber-500 border-amber-500/20',
  },
  running: {
    labelKey: 'orchestrator.subagentStatus.running',
    badgeClass: 'bg-sky-500/15 text-sky-500 border-sky-500/30',
  },
  idle: {
    labelKey: 'orchestrator.subagentStatus.idle',
    badgeClass: 'bg-zinc-500/10 text-zinc-400 border-zinc-500/20',
  },
  waiting_for_input: {
    labelKey: 'orchestrator.subagentStatus.waiting_for_input',
    badgeClass: 'bg-amber-500/15 text-amber-500 border-amber-500/30',
  },
  completed: {
    labelKey: 'orchestrator.subagentStatus.completed',
    badgeClass: 'bg-emerald-500/15 text-emerald-500 border-emerald-500/20',
  },
  error: {
    labelKey: 'orchestrator.subagentStatus.error',
    badgeClass: 'bg-rose-500/15 text-rose-500 border-rose-500/20',
  },
  cancelled: {
    labelKey: 'orchestrator.subagentStatus.cancelled',
    badgeClass: 'bg-zinc-500/10 text-zinc-400 border-zinc-500/20',
  },
};

export const OrchestratorPanel: React.FC = () => {
  const { t } = useI18n();
  const {
    sessions,
    currentSessionId,
    folders,
    subagents,
    sessionChangedFiles,
    swarmBoards,
    sessionSchedules,
    wakeupLogs,
    setActiveWorkspaceView,
    newSession,
    switchSession,
    approveToolForSession,
    answerQuestionForSession,
    cancelTaskForSession,
    killSubagentForSession,
    openChangedFile,
  } = useAgentStore(
    useShallow((s) => ({
      sessions: s.sessions,
      currentSessionId: s.currentSessionId,
      folders: s.folders,
      subagents: s.subagents,
      sessionChangedFiles: s.sessionChangedFiles,
      swarmBoards: s.swarmBoards,
      sessionSchedules: s.sessionSchedules,
      wakeupLogs: s.wakeupLogs,
      setActiveWorkspaceView: s.setActiveWorkspaceView,
      newSession: s.newSession,
      switchSession: s.switchSession,
      approveToolForSession: s.approveToolForSession,
      answerQuestionForSession: s.answerQuestionForSession,
      cancelTaskForSession: s.cancelTaskForSession,
      killSubagentForSession: s.killSubagentForSession,
      openChangedFile: s.openChangedFile,
    })),
  );

  const [filter, setFilter] = useState<SessionFilter>('all');
  const [inspectedSessionId, setInspectedSessionId] = useState<string | null>(null);
  const [collapsedSessions, setCollapsedSessions] = useState<Record<string, boolean>>({});

  const safeSessions = sessions || [];
  const safeSubagents = subagents || {};
  const safeChangedFiles = sessionChangedFiles || {};

  const toggleSessionCollapse = (sessionId: string) => {
    setCollapsedSessions((prev) => ({
      ...prev,
      [sessionId]: !prev[sessionId],
    }));
  };

  const isSessionActive = (session: ChatSession): boolean => {
    const status = session.status || 'idle';
    if (ACTIVE_SESSION_STATUSES.has(status)) return true;
    return (safeSubagents[session.id] || []).some((sub) =>
      RUNNING_SUBAGENT_STATUSES.has(sub.status),
    );
  };

  const isSessionPending = (session: ChatSession): boolean =>
    Boolean(
      session.pendingApproval ||
        session.pendingQuestion ||
        PENDING_SESSION_STATUSES.has(session.status || 'idle'),
    );

  const isSessionCompleted = (session: ChatSession): boolean =>
    session.status === 'completed' ||
    session.status === 'error' ||
    session.status === 'cancelled';

  const metrics = useMemo(() => {
    let activeSessionCount = 0;
    let activeSubagentCount = 0;
    let pendingActionCount = 0;
    let totalTokens = 0;
    let productionTokens = 0;
    let decisionTokens = 0;
    let decisionCalls = 0;
    let totalEstimatedCostUsd = 0;
    let decisionEstimatedCostUsd = 0;

    for (const s of safeSessions) {
      if (isSessionActive(s)) activeSessionCount += 1;
      if (s.pendingApproval || s.pendingQuestion) pendingActionCount += 1;
      if (s.usageBreakdown) {
        totalTokens += s.usageBreakdown.combinedTokens || 0;
        productionTokens += s.usageBreakdown.production.totalTokens || 0;
        decisionTokens += s.usageBreakdown.decision.totalTokens || 0;
        decisionCalls += s.usageBreakdown.decision.totalCalls || 0;
        totalEstimatedCostUsd += s.usageBreakdown.combinedEstimatedCostUsd || 0;
        decisionEstimatedCostUsd += s.usageBreakdown.decision.estimatedCostUsd || 0;
      } else {
        const legacyTokens = s.tokenUsage?.totalTokens || 0;
        totalTokens += legacyTokens;
        productionTokens += legacyTokens;
      }
    }

    for (const list of Object.values(safeSubagents)) {
      for (const sub of list) {
        if (RUNNING_SUBAGENT_STATUSES.has(sub.status)) {
          activeSubagentCount += 1;
        }
      }
    }

    let changedFileCount = 0;
    for (const files of Object.values(safeChangedFiles)) {
      changedFileCount += files.length;
    }

    return {
      activeSessionCount,
      activeSubagentCount,
      pendingActionCount,
      changedFileCount,
      totalTokens,
      productionTokens,
      decisionTokens,
      decisionCalls,
      totalEstimatedCostUsd,
      decisionEstimatedCostUsd,
    };
  }, [safeSessions, safeSubagents, safeChangedFiles]);

  const filteredSessions = useMemo(() => {
    const sorted = [...safeSessions].sort(
      (a, b) => (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt),
    );
    switch (filter) {
      case 'running':
        return sorted.filter(isSessionActive);
      case 'pending':
        return sorted.filter(isSessionPending);
      case 'completed':
        return sorted.filter(isSessionCompleted);
      default:
        return sorted;
    }
  }, [safeSessions, safeSubagents, filter]);

  const allFilteredCollapsed =
    filteredSessions.length > 0 &&
    filteredSessions.every((s) => Boolean(collapsedSessions[s.id]));

  const toggleCollapseAll = () => {
    setCollapsedSessions((prev) => {
      const next = { ...prev };
      const targetState = !allFilteredCollapsed;
      for (const s of filteredSessions) {
        next[s.id] = targetState;
      }
      return next;
    });
  };

  const getFolderName = (folderId?: string) =>
    (folders || []).find((f) => f.id === folderId)?.name || t('orchestrator.defaultWorkspace');

  const filterTabs: Array<{ id: SessionFilter; label: string; count: number }> = [
    { id: 'all', label: t('orchestrator.filters.all'), count: safeSessions.length },
    {
      id: 'running',
      label: t('orchestrator.filters.running'),
      count: safeSessions.filter(isSessionActive).length,
    },
    {
      id: 'pending',
      label: t('orchestrator.filters.pending'),
      count: safeSessions.filter(isSessionPending).length,
    },
    {
      id: 'completed',
      label: t('orchestrator.filters.completed'),
      count: safeSessions.filter(isSessionCompleted).length,
    },
  ];

  return (
    <main
      data-testid="orchestrator-panel"
      className="flex-1 overflow-y-auto bg-ag-void p-5 space-y-5"
    >
      {/* Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-ag-primaryLight border border-ag-primary/30 text-ag-primary shadow-soft">
            <LayoutDashboard className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-lg font-bold tracking-tight text-ag-textPrimary">
              {t('orchestrator.panelTitle')}
            </h1>
            <p className="text-xs text-ag-textMuted">
              {t('orchestrator.panelSubtitle')}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => newSession()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-ag-primary px-3.5 py-2 text-xs font-semibold text-white hover:opacity-90 shadow-soft cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{t('orchestrator.newParallelTask')}</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveWorkspaceView('chat')}
            className="inline-flex items-center gap-1.5 rounded-xl border border-ag-border bg-ag-panel px-3.5 py-2 text-xs font-medium text-ag-textSecondary hover:text-ag-textPrimary hover:bg-ag-sidebar shadow-soft cursor-pointer"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>{t('orchestrator.backToChat')}</span>
          </button>
        </div>
      </div>

      {/* KPI Summary Cards */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        <div className="rounded-2xl border border-ag-border bg-ag-panel p-3.5 shadow-soft">
          <div className="flex items-center justify-between text-xs text-ag-textMuted">
            <span>{t('orchestrator.kpi.activeSessions')}</span>
            <Activity className="h-4 w-4 text-sky-500" />
          </div>
          <div className="mt-1.5 text-2xl font-bold font-mono text-ag-textPrimary">
            {metrics.activeSessionCount}
          </div>
        </div>

        <div className="rounded-2xl border border-ag-border bg-ag-panel p-3.5 shadow-soft">
          <div className="flex items-center justify-between text-xs text-ag-textMuted">
            <span>{t('orchestrator.kpi.activeSubagents')}</span>
            <Bot className="h-4 w-4 text-indigo-500" />
          </div>
          <div className="mt-1.5 text-2xl font-bold font-mono text-ag-textPrimary">
            {metrics.activeSubagentCount}
          </div>
        </div>

        <div className="rounded-2xl border border-ag-border bg-ag-panel p-3.5 shadow-soft">
          <div className="flex items-center justify-between text-xs text-ag-textMuted">
            <span>{t('orchestrator.kpi.pendingActions')}</span>
            <ShieldAlert className="h-4 w-4 text-amber-500" />
          </div>
          <div className="mt-1.5 text-2xl font-bold font-mono text-ag-textPrimary">
            {metrics.pendingActionCount}
          </div>
        </div>

        <div className="rounded-2xl border border-ag-border bg-ag-panel p-3.5 shadow-soft">
          <div className="flex items-center justify-between text-xs text-ag-textMuted">
            <span>{t('orchestrator.kpi.changedFiles')}</span>
            <FileCode className="h-4 w-4 text-emerald-500" />
          </div>
          <div className="mt-1.5 text-2xl font-bold font-mono text-ag-textPrimary">
            {metrics.changedFileCount}
          </div>
        </div>

        <div className="rounded-2xl border border-ag-border bg-ag-panel p-3.5 shadow-soft col-span-2 md:col-span-1">
          <div className="flex items-center justify-between text-xs text-ag-textMuted">
            <span>{t('orchestrator.kpi.totalTokens')}</span>
            <Flame className="h-4 w-4 text-amber-500" />
          </div>
          <div className="mt-1.5 text-2xl font-bold font-mono text-ag-textPrimary">
            {metrics.totalTokens.toLocaleString()}
          </div>
          {(metrics.totalEstimatedCostUsd > 0 ||
            metrics.decisionCalls > 0 ||
            metrics.decisionTokens > 0) && (
            <div className="mt-1 font-mono text-[10px] text-ag-textMuted">
              {t('orchestrator.kpiTotalTokensSubline', {
                cost: formatCostUsd(metrics.totalEstimatedCostUsd),
                tokens: metrics.decisionTokens.toLocaleString(),
                percent:
                  metrics.totalTokens > 0
                    ? Math.round((metrics.decisionTokens / metrics.totalTokens) * 100)
                    : 0,
              })}
            </div>
          )}
        </div>
      </div>

      {/* Cross-Session Action Queue */}
      <ActionQueueSection
        sessions={safeSessions}
        folders={folders || []}
        onApprove={approveToolForSession}
        onAnswer={answerQuestionForSession}
        onSwitchSession={switchSession}
      />

      {/* Main Grid: Sessions & Subagents Matrix + Inspector */}
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
        {/* Left: Multi-Session & Subagent Execution Matrix */}
        <section
          aria-label={t('orchestrator.matrixAria')}
          className="xl:col-span-7 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-bold text-ag-textPrimary">
              {t('orchestrator.matrixTitle')}
            </h2>
            <div className="flex flex-wrap items-center gap-2">
              {filteredSessions.length > 0 && (
                <button
                  type="button"
                  data-testid="toggle-collapse-all-sessions"
                  onClick={toggleCollapseAll}
                  className="inline-flex items-center gap-1 rounded-xl border border-ag-border bg-ag-panel px-2.5 py-1.5 text-xs font-medium text-ag-textSecondary hover:text-ag-textPrimary hover:bg-ag-sidebar shadow-soft cursor-pointer"
                >
                  {allFilteredCollapsed ? (
                    <>
                      <ChevronsUpDown className="h-3.5 w-3.5" />
                      <span>{t('orchestrator.expandAll')}</span>
                    </>
                  ) : (
                    <>
                      <ChevronsDownUp className="h-3.5 w-3.5" />
                      <span>{t('orchestrator.collapseAll')}</span>
                    </>
                  )}
                </button>
              )}
              <div className="flex items-center gap-1 rounded-xl border border-ag-border bg-ag-panel p-1 shadow-soft">
                {filterTabs.map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setFilter(tab.id)}
                    className={`rounded-lg px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                      filter === tab.id
                        ? 'bg-ag-primary text-white font-semibold'
                        : 'text-ag-textMuted hover:text-ag-textPrimary'
                    }`}
                  >
                    {tab.label} ({tab.count})
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="space-y-3">
            {filteredSessions.length === 0 ? (
              <div className="rounded-2xl border border-ag-border bg-ag-panel p-8 text-center text-xs text-ag-textMuted">
                {t('orchestrator.emptyFilteredSessions')}
              </div>
            ) : (
              filteredSessions.map((session) => {
                const status = session.status || 'idle';
                const statusMeta = SESSION_STATUS_META[status] || SESSION_STATUS_META.idle;
                const sessionSubs = safeSubagents[session.id] || [];
                const sessionFiles = safeChangedFiles[session.id] || [];
                const isSelected = inspectedSessionId === session.id;
                const isCurrent = currentSessionId === session.id;
                const busy = isSessionActive(session);
                const isCollapsed = Boolean(collapsedSessions[session.id]);

                return (
                  <div
                    key={session.id}
                    data-testid={`orchestrator-session-${session.id}`}
                    onClick={() =>
                      setInspectedSessionId((prev) =>
                        prev === session.id ? null : session.id,
                      )
                    }
                    className={`rounded-2xl border shadow-soft transition-all cursor-pointer ${
                      isCollapsed ? 'p-3.5' : 'p-4'
                    } ${
                      isSelected
                        ? 'border-ag-primary bg-ag-primaryLight/20'
                        : 'border-ag-border bg-ag-panel hover:border-ag-primary/40'
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="flex items-start gap-2 min-w-0 flex-1">
                        <button
                          type="button"
                          data-testid={`toggle-session-collapse-${session.id}`}
                          aria-expanded={!isCollapsed}
                          aria-label={
                            isCollapsed
                              ? t('orchestrator.expandSessionAria', { title: session.title })
                              : t('orchestrator.collapseSessionAria', { title: session.title })
                          }
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleSessionCollapse(session.id);
                          }}
                          className="mt-0.5 rounded-lg p-1 text-ag-textMuted hover:bg-ag-sidebar hover:text-ag-textPrimary transition-colors cursor-pointer shrink-0"
                          title={
                            isCollapsed
                              ? t('orchestrator.expandSessionTitle')
                              : t('orchestrator.collapseSessionTitle')
                          }
                        >
                          {isCollapsed ? (
                            <ChevronRight className="h-4 w-4" />
                          ) : (
                            <ChevronDown className="h-4 w-4" />
                          )}
                        </button>

                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-bold text-ag-textPrimary truncate">
                              {session.title}
                            </span>
                            <span
                              className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${statusMeta.badgeClass}`}
                            >
                              {t(statusMeta.labelKey)}
                            </span>
                            {isCurrent && (
                              <span className="rounded-full bg-ag-primary/15 px-2 py-0.5 text-[10px] font-semibold text-ag-primary">
                                {t('orchestrator.focusedBadge')}
                              </span>
                            )}
                            {isCollapsed && sessionSubs.length > 0 && (
                              <span className="inline-flex items-center gap-1 rounded-full border border-indigo-500/25 bg-indigo-500/10 px-2 py-0.5 text-[10px] font-medium text-indigo-600 dark:text-indigo-300">
                                <Bot className="h-3 w-3" />
                                <span>{t('orchestrator.subagentsCountBadge', { count: sessionSubs.length })}</span>
                              </span>
                            )}
                          </div>

                          {!isCollapsed && (
                            <div className="mt-1.5 flex flex-wrap items-center gap-2.5 text-[11px] text-ag-textMuted">
                              <span className="inline-flex items-center gap-1">
                                <FolderGit2 className="h-3 w-3 text-ag-primary" />
                                {getFolderName(session.folderId)}
                              </span>
                              <span className="font-mono">
                                {session.provider || 'default'} / {session.model || 'auto'}
                              </span>
                              <span className="uppercase font-mono">{session.mode}</span>
                              <span>{t('orchestrator.messagesCount', { count: session.messageCount })}</span>
                              {sessionFiles.length > 0 && (
                                <span className="text-emerald-600 dark:text-emerald-400 font-medium">
                                  {t('orchestrator.changedFilesCount', { count: sessionFiles.length })}
                                </span>
                              )}
                              {((session.usageBreakdown?.combinedTokens ?? session.tokenUsage?.totalTokens) || 0) > 0 && (
                                <span className="font-mono">
                                  {t('orchestrator.tokensCount', {
                                    count: (
                                      session.usageBreakdown?.combinedTokens ??
                                      session.tokenUsage?.totalTokens ??
                                      0
                                    ).toLocaleString(),
                                  })}
                                </span>
                              )}
                              {session.usageBreakdown &&
                                session.usageBreakdown.decision.totalCalls > 0 && (
                                  <span className="inline-flex items-center rounded border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 font-mono text-[10px] font-medium text-indigo-700">
                                    {t('orchestrator.decisionTokensChip', {
                                      calls: session.usageBreakdown.decision.totalCalls,
                                      tokens: session.usageBreakdown.decision.totalTokens.toLocaleString(),
                                    })}
                                  </span>
                                )}
                              {session.usageBreakdown &&
                                session.usageBreakdown.combinedEstimatedCostUsd > 0 && (
                                  <span className="inline-flex items-center rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 font-mono text-[10px] font-medium text-amber-800">
                                    {t('orchestrator.costChip', {
                                      cost: formatCostUsd(
                                        session.usageBreakdown.combinedEstimatedCostUsd,
                                      ),
                                    })}
                                  </span>
                                )}
                            </div>
                          )}
                        </div>
                      </div>

                      <div
                        className="flex items-center gap-1.5 shrink-0"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {busy && (
                          <button
                            type="button"
                            onClick={() => cancelTaskForSession(session.id)}
                            className="inline-flex items-center gap-1 rounded-lg border border-rose-300/60 bg-rose-500/10 px-2.5 py-1 text-[11px] font-semibold text-rose-600 dark:text-rose-300 hover:bg-rose-500/20 cursor-pointer"
                            title={t('orchestrator.stopSessionTitle')}
                          >
                            <Square className="h-3 w-3" />
                            <span>{t('orchestrator.stopSession')}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => switchSession(session.id)}
                          className="inline-flex items-center gap-1 rounded-lg border border-ag-border bg-ag-sidebar px-2.5 py-1 text-[11px] font-medium text-ag-textPrimary hover:border-ag-primary hover:text-ag-primary cursor-pointer"
                        >
                          <span>{t('orchestrator.enterChat')}</span>
                          <ArrowUpRight className="h-3 w-3" />
                        </button>
                      </div>
                    </div>

                    {/* Nested Subagents */}
                    {!isCollapsed && sessionSubs.length > 0 && (
                      <div
                        className="mt-3 pt-3 border-t border-ag-border/70 space-y-1.5"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="text-[11px] font-semibold text-ag-textSecondary flex items-center gap-1.5">
                          <Bot className="h-3.5 w-3.5 text-indigo-400" />
                          <span>{t('orchestrator.subagentsCountBadge', { count: sessionSubs.length })}</span>
                        </div>
                        {sessionSubs.map((sub) => {
                          const subMeta =
                            SUBAGENT_STATUS_META[sub.status] || SUBAGENT_STATUS_META.idle;
                          const canKill = RUNNING_SUBAGENT_STATUSES.has(sub.status);
                          return (
                            <div
                              key={sub.id}
                              className="flex items-center justify-between gap-2 rounded-xl border border-ag-border/80 bg-ag-void/40 px-2.5 py-1.5 text-xs"
                            >
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-2">
                                  <span className="font-medium text-ag-textPrimary truncate">
                                    {sub.alias ? `@${sub.alias} · ${sub.role}` : sub.role}
                                  </span>
                                  <span className="rounded bg-ag-sidebar px-1.5 py-0.5 font-mono text-[10px] text-ag-textMuted border border-ag-border">
                                    {sub.typeName}
                                  </span>
                                  {sub.model && (
                                    <span
                                      data-testid={`subagent-model-${sub.id}`}
                                      className="inline-flex items-center gap-1 rounded bg-indigo-500/10 px-1.5 py-0.5 font-mono text-[10px] text-indigo-600 dark:text-indigo-300 border border-indigo-500/25 max-w-[200px]"
                                      title={t('orchestrator.subagentModelTitle', { model: sub.model })}
                                    >
                                      <Cpu className="h-2.5 w-2.5 shrink-0" />
                                      <span className="truncate">{sub.model}</span>
                                    </span>
                                  )}
                                  {sub.worktreeBranch && (
                                    <span className="text-[10px] font-mono text-emerald-500 truncate">
                                      {sub.worktreeBranch}
                                    </span>
                                  )}
                                </div>
                                {sub.currentToolSummary && (
                                  <div className="text-[10px] font-mono text-sky-500 truncate mt-0.5">
                                    {sub.currentToolSummary}
                                  </div>
                                )}
                              </div>

                              <div className="flex items-center gap-1.5 shrink-0">
                                <span
                                  className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${subMeta.badgeClass}`}
                                >
                                  {t(subMeta.labelKey)}
                                </span>
                                {canKill && (
                                  <button
                                    type="button"
                                    onClick={() => killSubagentForSession(session.id, sub.id)}
                                    className="p-1 text-ag-textMuted hover:text-rose-500 rounded cursor-pointer"
                                    title={t('orchestrator.killSubagentTitle', { role: sub.role })}
                                    aria-label={t('orchestrator.killSubagentAria', { role: sub.role })}
                                  >
                                    <XCircle className="h-3.5 w-3.5" />
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </section>

        {/* Right: Inspector (Changed Files, Swarm Board, Schedules & Wakeups) */}
        <div className="xl:col-span-5">
          <OrchestratorInspector
            sessions={safeSessions}
            selectedSessionId={inspectedSessionId}
            onClearFilter={() => setInspectedSessionId(null)}
            sessionChangedFiles={safeChangedFiles}
            swarmBoards={swarmBoards || {}}
            sessionSchedules={sessionSchedules || {}}
            wakeupLogs={wakeupLogs || {}}
            onOpenChangedFile={openChangedFile}
          />
        </div>
      </div>
    </main>
  );
};

export default OrchestratorPanel;
