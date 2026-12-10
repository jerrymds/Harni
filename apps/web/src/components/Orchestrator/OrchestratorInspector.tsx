import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  Bell,
  Clock,
  FileCode,
  GitBranch,
  GitCompare,
  GitMerge,
  Hash,
  Image as ImageIcon,
  Layers,
  MessageSquare,
  Repeat,
  Send,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import type {
  ChatSession,
  ModelInfo,
  ScheduleInfo,
  SessionChangedFile,
  SwarmBoardState,
  SwarmMessageKind,
  WakeupEventInfo,
} from '@harni/types';
import { cleanChangedFilePath } from '../../store/utils.js';
import { useAgentStore, useShallow } from '../../store/useAgentStore.js';
import type { SwarmAlertItem } from '../../store/types.js';
import { useI18n } from '../../i18n/useI18n.js';

type InspectorTab = 'files' | 'swarm' | 'schedules';

interface OrchestratorInspectorProps {
  sessions: ChatSession[];
  selectedSessionId: string | null;
  onClearFilter: () => void;
  sessionChangedFiles: Record<string, SessionChangedFile[]>;
  swarmBoards: Record<string, SwarmBoardState>;
  sessionSchedules: Record<string, ScheduleInfo[]>;
  wakeupLogs: Record<string, WakeupEventInfo[]>;
  onOpenChangedFile: (sessionId: string, filePath: string) => void;
}

const SWARM_KIND_BADGE_CLASSES: Record<Exclude<SwarmMessageKind, 'message'>, string> = {
  done: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
  stall: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30',
  quota: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30',
  brief: 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/30',
  user: 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30',
};

interface SwarmAlertsBannerProps {
  alerts: SwarmAlertItem[];
  onDismiss: (sessionId: string, alertId: string) => void;
}

const SwarmAlertsBanner: React.FC<SwarmAlertsBannerProps> = ({ alerts, onDismiss }) => {
  const { t, locale } = useI18n();
  if (alerts.length === 0) return null;

  return (
    <div className="space-y-1.5" data-testid="swarm-alerts-list">
      {alerts.map((alert) => {
        const isQuota = alert.type === 'quota';
        return (
          <div
            key={alert.id}
            className={`flex items-start justify-between gap-2 rounded-lg border px-2.5 py-2 text-[11px] ${
              isQuota
                ? 'border-rose-500/35 bg-rose-500/10 text-rose-800 dark:text-rose-200'
                : 'border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-200'
            }`}
          >
            <div className="min-w-0 space-y-0.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="inline-flex items-center gap-1 font-semibold uppercase text-[10px]">
                  <AlertTriangle className="h-3 w-3 shrink-0" />
                  {isQuota ? t('orchestrator.swarm.alertsQuota') : t('orchestrator.swarm.alertsStall')}
                </span>
                {alert.memberName && (
                  <span className="font-mono text-[10px] font-semibold">@{alert.memberName}</span>
                )}
                {alert.model && (
                  <span className="font-mono text-[10px] opacity-80">{alert.model}</span>
                )}
                {typeof alert.headSeq === 'number' && (
                  <span className="font-mono text-[10px] opacity-80">#{alert.headSeq}</span>
                )}
                {typeof alert.idleMs === 'number' && (
                  <span className="font-mono text-[10px] opacity-80">
                    {t('orchestrator.swarm.idleSeconds', { seconds: Math.round(alert.idleMs / 1000) })}
                  </span>
                )}
                <span className="text-[10px] opacity-70">
                  {new Date(alert.timestamp).toLocaleTimeString(locale === 'en' ? 'en-US' : locale)}
                </span>
              </div>
              <p className="break-words">{alert.message}</p>
            </div>
            <button
              type="button"
              onClick={() => onDismiss(alert.sessionId, alert.id)}
              className="shrink-0 rounded p-0.5 opacity-70 hover:opacity-100 cursor-pointer"
              aria-label={t('orchestrator.swarm.dismissAlertAria')}
              title={t('orchestrator.swarm.dismissAlertTitle')}
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        );
      })}
    </div>
  );
};

interface SwarmBoardCardProps {
  board: SwarmBoardState;
  sessionTitle: string;
  alerts: SwarmAlertItem[];
  availableModelIds: string[];
  onDismissAlert: (sessionId: string, alertId: string) => void;
  onPostMessage: (sessionId: string, content: string, channel?: string) => void;
  onSwitchMemberModel: (sessionId: string, name: string, model: string) => void;
  onManageWorktree: (
    sessionId: string,
    subagentId: string,
    action: 'merge' | 'discard',
    commitMessage?: string,
  ) => void;
}

const SwarmBoardCard: React.FC<SwarmBoardCardProps> = ({
  board,
  sessionTitle,
  alerts,
  availableModelIds,
  onDismissAlert,
  onPostMessage,
  onSwitchMemberModel,
  onManageWorktree,
}) => {
  const { t, locale } = useI18n();
  const [selectedChannel, setSelectedChannel] = useState<string>('all');
  const [composerChannelOverride, setComposerChannelOverride] = useState<string | null>(null);
  const [draftMessage, setDraftMessage] = useState('');
  const [customModelMember, setCustomModelMember] = useState<string | null>(null);
  const [customModelValue, setCustomModelValue] = useState('');

  const channels = board.channels || [];
  const channelNames = useMemo(() => {
    const names = new Set<string>(['main']);
    for (const ch of channels) {
      if (ch.name) names.add(ch.name);
    }
    for (const m of board.messages) {
      if (m.channel) names.add(m.channel);
    }
    return Array.from(names);
  }, [channels, board.messages]);

  const effectiveComposerChannel =
    composerChannelOverride || (selectedChannel !== 'all' ? selectedChannel : 'main');

  const visibleMessages = useMemo(() => {
    if (selectedChannel === 'all') return board.messages;
    return board.messages.filter((m) => (m.channel || 'main') === selectedChannel);
  }, [board.messages, selectedChannel]);

  const handleSelectChannelFilter = (channel: string) => {
    setSelectedChannel(channel);
    setComposerChannelOverride(null);
  };

  const handlePostSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = draftMessage.trim();
    if (!trimmed) return;
    onPostMessage(board.sessionId, trimmed, effectiveComposerChannel);
    setDraftMessage('');
  };

  const handleApplyCustomModel = (memberName: string) => {
    const trimmed = customModelValue.trim();
    if (!trimmed) return;
    onSwitchMemberModel(board.sessionId, memberName, trimmed);
    setCustomModelMember(null);
    setCustomModelValue('');
  };

  return (
    <div
      data-testid={`swarm-board-${board.sessionId}`}
      className="rounded-xl border border-ag-border bg-ag-void/40 p-3 space-y-2.5"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="text-xs font-bold text-ag-textPrimary truncate">
            {board.title || t('orchestrator.swarm.fallbackTitle', { title: sessionTitle })}
          </div>
          <div className="text-[11px] text-ag-textMuted truncate">{sessionTitle}</div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {typeof board.headSeq === 'number' && board.headSeq > 0 && (
            <span className="rounded-full bg-ag-sidebar border border-ag-border px-2 py-0.5 text-[10px] font-mono text-ag-textMuted">
              #{board.headSeq}
            </span>
          )}
          <span className="rounded-full bg-indigo-500/15 px-2 py-0.5 text-[10px] font-mono text-indigo-500 dark:text-indigo-300">
            {t('orchestrator.swarm.membersCount', { count: board.members.length })}
          </span>
        </div>
      </div>

      {/* Stall / Quota Alerts */}
      <SwarmAlertsBanner alerts={alerts} onDismiss={onDismissAlert} />

      {/* Plan Overview */}
      {board.plan && (
        <div
          data-testid={`swarm-plan-${board.sessionId}`}
          className="rounded-lg border border-indigo-500/25 bg-indigo-500/5 p-2.5 space-y-2"
        >
          <div className="flex items-start gap-2">
            <Layers className="h-3.5 w-3.5 text-indigo-500 shrink-0 mt-0.5" />
            <div className="min-w-0">
              <div className="text-[11px] font-bold text-ag-textPrimary">
                {board.plan.goal.title}
              </div>
              <div className="text-[11px] text-ag-textSecondary">{board.plan.goal.line}</div>
            </div>
          </div>

          {board.plan.threads.length > 0 && (
            <div className="space-y-1.5 pt-1 border-t border-indigo-500/15">
              {board.plan.threads.map((thread) => (
                <div
                  key={thread.id}
                  className="rounded-md border border-ag-border/70 bg-ag-panel/70 px-2 py-1.5 space-y-1"
                >
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="font-semibold text-ag-textPrimary">{thread.title}</span>
                    <span className="font-mono text-[10px] text-ag-textMuted">{thread.id}</span>
                  </div>
                  {thread.goal && (
                    <div className="text-[10.5px] text-ag-textMuted">{thread.goal}</div>
                  )}
                  {thread.tasks.length > 0 && (
                    <ul className="space-y-0.5 pl-1">
                      {thread.tasks.map((taskId) => {
                        const taskLabel = board.plan?.tasks?.[taskId];
                        return (
                          <li
                            key={taskId}
                            className="flex items-start gap-1.5 text-[10.5px] text-ag-textSecondary"
                          >
                            <span className="font-mono text-[10px] text-indigo-500 shrink-0">
                              {taskId}
                            </span>
                            {taskLabel && <span>{taskLabel}</span>}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Channel Filter Bar */}
      {channels.length > 0 && (
        <div
          role="tablist"
          aria-label={t('orchestrator.swarm.channelFilterAria', { sessionId: board.sessionId })}
          className="flex items-center gap-1 flex-wrap pt-0.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={selectedChannel === 'all'}
            onClick={() => handleSelectChannelFilter('all')}
            className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10.5px] font-medium transition-colors cursor-pointer ${
              selectedChannel === 'all'
                ? 'bg-ag-primary text-white'
                : 'border border-ag-border bg-ag-panel text-ag-textSecondary hover:text-ag-textPrimary'
            }`}
          >
            <span>{t('orchestrator.swarm.allChannels')}</span>
            <span className="font-mono text-[9.5px] opacity-80">({board.messages.length})</span>
          </button>

          {channels.map((ch) => {
            const isSelected = selectedChannel === ch.name;
            return (
              <button
                key={ch.name}
                type="button"
                role="tab"
                aria-selected={isSelected}
                data-archived={ch.archived ? 'true' : 'false'}
                title={ch.topic || `#${ch.name}`}
                onClick={() => handleSelectChannelFilter(ch.name)}
                className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10.5px] font-mono transition-colors cursor-pointer ${
                  isSelected
                    ? 'bg-ag-primary text-white'
                    : 'border border-ag-border bg-ag-panel text-ag-textSecondary hover:text-ag-textPrimary'
                } ${ch.archived ? 'opacity-60 line-through' : ''}`}
              >
                <Hash className="h-2.5 w-2.5" />
                <span>{ch.name}</span>
                {ch.archived && (
                  <span className="inline-flex items-center gap-0.5 text-[9px] no-underline">
                    <Archive className="h-2.5 w-2.5" />
                    {t('orchestrator.swarm.archivedBadge')}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}

      {/* Interactive Member Roster */}
      {board.members.length > 0 && (
        <div className="space-y-1.5">
          {board.members.map((m) => {
            const memberModelOptions = Array.from(
              new Set([
                ...(m.model ? [m.model] : []),
                ...availableModelIds,
              ]),
            );
            const hasIsolatedWorkspace =
              Boolean(m.worktreeBranch) ||
              (Boolean(m.workspaceIsolation) && m.workspaceIsolation !== 'inherit');
            const isEditingCustomModel = customModelMember === m.name;

            return (
              <div
                key={m.subagentId}
                data-testid={`swarm-member-${m.name}`}
                className="rounded-lg border border-ag-border bg-ag-panel px-2.5 py-1.5 text-[11px] space-y-1"
                title={`${m.role}${m.model ? ` · ${t('orchestrator.swarm.modelPrefix')}: ${m.model}` : ''}${m.forkedFrom ? ` (${t('orchestrator.swarm.forkedFrom', { source: m.forkedFrom })})` : ''}`}
              >
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                    <span className="font-mono font-semibold text-ag-primary">@{m.name}</span>
                    <span className="text-ag-textMuted">({m.status})</span>
                    {m.workspaceIsolation && (
                      <span className="rounded bg-ag-sidebar border border-ag-border px-1.5 py-0.5 font-mono text-[10px] text-ag-textSecondary">
                        {m.workspaceIsolation}
                      </span>
                    )}
                    {typeof m.waitingSinceSeq === 'number' && (
                      <span className="rounded bg-amber-500/15 border border-amber-500/30 px-1.5 py-0.5 font-mono text-[10px] text-amber-700 dark:text-amber-300">
                        {t('orchestrator.swarm.waitSeq', { seq: m.waitingSinceSeq })}
                      </span>
                    )}
                  </div>

                  {/* Inline Model Switcher & Worktree Actions */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    <select
                      aria-label={t('orchestrator.swarm.switchMemberModelAria', { name: m.name })}
                      data-testid={`swarm-member-model-select-${m.name}`}
                      value={m.model || ''}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val === '__custom__') {
                          setCustomModelMember(m.name);
                          setCustomModelValue(m.model || '');
                        } else if (val) {
                          onSwitchMemberModel(board.sessionId, m.name, val);
                        }
                      }}
                      className="rounded-md border border-ag-border bg-ag-sidebar px-1.5 py-0.5 font-mono text-[10px] text-indigo-600 dark:text-indigo-300 outline-none focus:border-ag-primary cursor-pointer"
                    >
                      {!m.model && <option value="">{t('orchestrator.swarm.selectModelOption')}</option>}
                      {memberModelOptions.map((modelId) => (
                        <option key={modelId} value={modelId}>
                          {modelId}
                        </option>
                      ))}
                      <option value="__custom__">{t('orchestrator.swarm.customModelOption')}</option>
                    </select>

                    {hasIsolatedWorkspace && (
                      <>
                        <button
                          type="button"
                          onClick={() => onManageWorktree(board.sessionId, m.subagentId, 'merge')}
                          aria-label={t('orchestrator.swarm.mergeWorktreeAria', { name: m.name })}
                          className="inline-flex items-center gap-1 rounded-md bg-emerald-600 hover:bg-emerald-700 px-1.5 py-0.5 text-[10px] font-medium text-white cursor-pointer"
                          title={t('orchestrator.swarm.mergeWorktreeTitle', { name: m.name })}
                        >
                          <GitMerge className="h-2.5 w-2.5" />
                          <span>{t('orchestrator.swarm.mergeShort')}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onManageWorktree(board.sessionId, m.subagentId, 'discard')}
                          aria-label={t('orchestrator.swarm.discardWorktreeAria', { name: m.name })}
                          className="inline-flex items-center gap-1 rounded-md border border-ag-border bg-ag-sidebar hover:bg-rose-500/15 hover:border-rose-400 px-1.5 py-0.5 text-[10px] font-medium text-ag-textSecondary hover:text-rose-600 cursor-pointer"
                          title={t('orchestrator.swarm.discardWorktreeTitle', { name: m.name })}
                        >
                          <Trash2 className="h-2.5 w-2.5" />
                          <span>{t('orchestrator.swarm.discardShort')}</span>
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {m.worktreeBranch && (
                  <div className="flex items-center gap-1 text-[10px] font-mono text-emerald-600 dark:text-emerald-400">
                    <GitBranch className="h-2.5 w-2.5 shrink-0" />
                    <span className="truncate">{m.worktreeBranch}</span>
                  </div>
                )}

                {isEditingCustomModel && (
                  <div className="flex items-center gap-1.5 pt-1">
                    <input
                      type="text"
                      value={customModelValue}
                      onChange={(e) => setCustomModelValue(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleApplyCustomModel(m.name);
                        }
                      }}
                      placeholder={t('orchestrator.swarm.customModelPlaceholder')}
                      aria-label={t('orchestrator.swarm.customModelAria', { name: m.name })}
                      className="flex-1 min-w-0 rounded-md border border-ag-border bg-ag-void px-2 py-0.5 font-mono text-[10.5px] text-ag-textPrimary outline-none focus:border-ag-primary"
                    />
                    <button
                      type="button"
                      onClick={() => handleApplyCustomModel(m.name)}
                      className="rounded-md bg-ag-primary px-2 py-0.5 text-[10px] font-medium text-white cursor-pointer"
                    >
                      {t('orchestrator.swarm.apply')}
                    </button>
                    <button
                      type="button"
                      onClick={() => setCustomModelMember(null)}
                      className="rounded-md border border-ag-border px-1.5 py-0.5 text-[10px] text-ag-textMuted cursor-pointer"
                    >
                      {t('orchestrator.swarm.cancel')}
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Full Message History + Screenshots */}
      {visibleMessages.length > 0 && (
        <div
          data-testid={`swarm-messages-${board.sessionId}`}
          className="space-y-1.5 max-h-80 overflow-y-auto pt-1 border-t border-ag-border/60"
        >
          {visibleMessages.map((m) => {
            const kind = m.kind;
            const kindClass =
              kind && kind !== 'message' ? SWARM_KIND_BADGE_CLASSES[kind] : undefined;

            return (
              <div
                key={m.id}
                data-testid={`swarm-message-${m.id}`}
                className="rounded-lg bg-ag-panel/80 px-2.5 py-1.5 text-[11px] border border-ag-border/60 space-y-1"
              >
                <div className="flex flex-wrap items-center justify-between gap-1 text-ag-textMuted">
                  <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                    {typeof m.seq === 'number' && (
                      <span className="rounded bg-ag-sidebar border border-ag-border px-1.5 py-0.2 font-mono text-[10px] text-ag-textSecondary">
                        #{m.seq}
                      </span>
                    )}
                    <span className="font-mono font-semibold text-ag-textPrimary flex items-center gap-1">
                      <MessageSquare className="h-3 w-3 text-ag-primary" />
                      {m.sender}
                    </span>
                    {kind && kind !== 'message' && (
                      <span
                        className={`rounded border px-1.5 py-0.2 font-mono text-[9.5px] font-semibold uppercase ${kindClass}`}
                      >
                        {kind}
                      </span>
                    )}
                    <span className="font-mono text-[10px] text-indigo-500 dark:text-indigo-300">
                      #{m.channel || 'main'}
                    </span>
                  </div>
                  <span className="text-[10px] shrink-0">
                    {new Date(m.timestamp).toLocaleTimeString(locale === 'en' ? 'en-US' : locale)}
                  </span>
                </div>

                <p className="text-ag-textSecondary whitespace-pre-wrap break-words">
                  {m.content}
                </p>

                {Array.isArray(m.screenshots) && m.screenshots.length > 0 && (
                  <div
                    data-testid={`swarm-screenshots-${m.id}`}
                    className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 pt-1"
                  >
                    {m.screenshots.map((shot, idx) => (
                      <div
                        key={`${shot.path}-${idx}`}
                        className="rounded-lg border border-ag-border bg-ag-void/60 p-1.5 space-y-1"
                      >
                        <div className="overflow-hidden rounded border border-ag-border/60 bg-ag-sidebar">
                          <img
                            src={shot.path}
                            alt={
                              shot.caption ||
                              t('orchestrator.swarm.screenshotFallbackAlt', { index: idx + 1 })
                            }
                            className="w-full max-h-32 object-cover"
                          />
                        </div>
                        <div className="flex items-start gap-1 text-[10px] text-ag-textSecondary">
                          <ImageIcon className="h-3 w-3 text-ag-primary shrink-0 mt-0.5" />
                          <span className="break-words">{shot.caption || shot.path}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* User Feedback / Post Composer */}
      <form
        onSubmit={handlePostSubmit}
        data-testid={`swarm-composer-${board.sessionId}`}
        className="flex items-center gap-1.5 pt-2 border-t border-ag-border/60"
      >
        <select
          aria-label={t('orchestrator.swarm.targetChannelAria', { sessionId: board.sessionId })}
          value={effectiveComposerChannel}
          onChange={(e) => setComposerChannelOverride(e.target.value)}
          className="rounded-lg border border-ag-border bg-ag-panel px-2 py-1 font-mono text-[10.5px] text-ag-textSecondary outline-none focus:border-ag-primary"
        >
          {channelNames.map((chName) => (
            <option key={chName} value={chName}>
              #{chName}
            </option>
          ))}
        </select>
        <input
          type="text"
          value={draftMessage}
          onChange={(e) => setDraftMessage(e.target.value)}
          placeholder={t('orchestrator.swarm.messagePlaceholder')}
          aria-label={t('orchestrator.swarm.messageInputAria', { sessionId: board.sessionId })}
          className="flex-1 min-w-0 rounded-lg border border-ag-border bg-ag-panel px-2.5 py-1 text-[11px] text-ag-textPrimary placeholder-ag-textMuted outline-none focus:border-ag-primary"
        />
        <button
          type="submit"
          disabled={!draftMessage.trim()}
          aria-label={t('orchestrator.swarm.sendMessageAria', { sessionId: board.sessionId })}
          className="inline-flex items-center gap-1 rounded-lg bg-ag-primary px-2.5 py-1 text-[11px] font-medium text-white hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
        >
          <Send className="h-3 w-3" />
          <span>{t('orchestrator.swarm.send')}</span>
        </button>
      </form>
    </div>
  );
};

export const OrchestratorInspector: React.FC<OrchestratorInspectorProps> = ({
  sessions,
  selectedSessionId,
  onClearFilter,
  sessionChangedFiles,
  swarmBoards,
  sessionSchedules,
  wakeupLogs,
  onOpenChangedFile,
}) => {
  const { t, locale } = useI18n();
  const [activeTab, setActiveTab] = useState<InspectorTab>('files');
  const {
    folders,
    activeFolderId,
    workspaceInfo,
    subagents,
    swarmAlerts,
    availableModels,
    selectedProvider,
    postSwarmMessage,
    switchSwarmMemberModel,
    manageSwarmWorktree,
    dismissSwarmAlert,
  } = useAgentStore(
    useShallow((s) => ({
      folders: s.folders,
      activeFolderId: s.activeFolderId,
      workspaceInfo: s.workspaceInfo,
      subagents: s.subagents,
      swarmAlerts: s.swarmAlerts,
      availableModels: s.availableModels,
      selectedProvider: s.selectedProvider,
      postSwarmMessage: s.postSwarmMessage,
      switchSwarmMemberModel: s.switchSwarmMemberModel,
      manageSwarmWorktree: s.manageSwarmWorktree,
      dismissSwarmAlert: s.dismissSwarmAlert,
    })),
  );

  const availableModelIds = useMemo(() => {
    const modelsMap = availableModels || {};
    const ordered: ModelInfo[] = [
      ...(modelsMap[selectedProvider] || []),
      ...Object.entries(modelsMap)
        .filter(([prov]) => prov !== selectedProvider)
        .flatMap(([, list]) => list || []),
    ];
    return Array.from(new Set(ordered.map((m) => m.id).filter(Boolean)));
  }, [availableModels, selectedProvider]);

  const targetSessionIds = selectedSessionId
    ? [selectedSessionId]
    : Array.from(
        new Set([
          ...sessions.map((s) => s.id),
          ...Object.keys(sessionChangedFiles),
          ...Object.keys(subagents || {}),
          ...Object.keys(swarmBoards),
          ...Object.keys(swarmAlerts || {}),
          ...Object.keys(sessionSchedules),
          ...Object.keys(wakeupLogs),
        ]),
      );

  const getSessionTitle = (sid: string) =>
    sessions.find((s) => s.id === sid)?.title || sid;

  const aggregatedFiles = targetSessionIds.flatMap((sid) => {
    const targetSession = sessions.find((s) => s.id === sid);
    const targetFolder = (folders || []).find(
      (f) => f.id === (targetSession?.folderId || activeFolderId),
    );
    const baseWorkspaceRoot = targetFolder?.path || workspaceInfo?.rootPath;
    const sessionSubs = (subagents || {})[sid] || [];
    const byPath = new Map<string, SessionChangedFile>();

    const normalizeEntry = (entry: SessionChangedFile): SessionChangedFile | null => {
      const matchedSub = entry.subagentId
        ? sessionSubs.find((sub) => sub.id === entry.subagentId)
        : undefined;
      const workspaceRoot = matchedSub?.worktreePath || baseWorkspaceRoot;
      const cleanedPath = cleanChangedFilePath(entry.path, workspaceRoot);
      if (!cleanedPath) return null;
      return {
        ...entry,
        path: cleanedPath,
      };
    };

    for (const rawFile of sessionChangedFiles[sid] || []) {
      const normalized = normalizeEntry(rawFile);
      if (!normalized) continue;
      const existing = byPath.get(normalized.path);
      if (!existing) {
        byPath.set(normalized.path, normalized);
      } else if (normalized.diff && !existing.diff) {
        byPath.set(normalized.path, {
          ...existing,
          ...normalized,
          updatedAt: Math.max(existing.updatedAt, normalized.updatedAt),
        });
      } else if (
        Boolean(normalized.diff) === Boolean(existing.diff) &&
        normalized.updatedAt > existing.updatedAt
      ) {
        byPath.set(normalized.path, {
          ...existing,
          ...normalized,
        });
      }
    }

    for (const sub of sessionSubs) {
      const reportedFiles = sub.structuredReport?.modifiedFiles;
      if (!Array.isArray(reportedFiles)) continue;
      const fallbackUpdatedAt = sub.completedAt || sub.updatedAt || sub.createdAt;
      for (const rawPath of reportedFiles) {
        const normalized = normalizeEntry({
          path: rawPath,
          updatedAt: fallbackUpdatedAt,
          source: 'subagent',
          subagentId: sub.id,
          subagentRole: sub.role,
        });
        if (!normalized) continue;
        if (!byPath.has(normalized.path)) {
          byPath.set(normalized.path, normalized);
        }
      }
    }

    return Array.from(byPath.values()).map((file) => ({
      sessionId: sid,
      sessionTitle: getSessionTitle(sid),
      file,
    }));
  });
  aggregatedFiles.sort((a, b) => b.file.updatedAt - a.file.updatedAt);

  const activeBoards = targetSessionIds
    .map((sid) => swarmBoards[sid])
    .filter((b): b is SwarmBoardState => Boolean(b));

  const boardSessionIdSet = new Set(activeBoards.map((b) => b.sessionId));
  const orphanSwarmAlerts = targetSessionIds
    .filter((sid) => !boardSessionIdSet.has(sid))
    .flatMap((sid) => (swarmAlerts || {})[sid] || []);
  const totalSwarmAlertsCount = targetSessionIds.reduce(
    (sum, sid) => sum + ((swarmAlerts || {})[sid]?.length || 0),
    0,
  );

  const aggregatedSchedules = targetSessionIds.flatMap((sid) =>
    (sessionSchedules[sid] || []).map((schedule) => ({
      sessionId: sid,
      sessionTitle: getSessionTitle(sid),
      schedule,
    })),
  );

  const aggregatedWakeups = targetSessionIds
    .flatMap((sid) =>
      (wakeupLogs[sid] || []).map((log) => ({
        sessionId: sid,
        sessionTitle: getSessionTitle(sid),
        log,
      })),
    )
    .sort((a, b) => b.log.timestamp - a.log.timestamp);

  return (
    <aside
      aria-label={t('orchestrator.inspector.asideAria')}
      className="rounded-2xl border border-ag-border bg-ag-panel p-4 shadow-soft flex flex-col min-h-[420px]"
    >
      {/* Inspector Header & Filter Indicator */}
      <div className="flex items-center justify-between gap-2 pb-3 border-b border-ag-border">
        <div className="flex items-center gap-1 rounded-xl border border-ag-border bg-ag-sidebar p-1">
          <button
            type="button"
            onClick={() => setActiveTab('files')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
              activeTab === 'files'
                ? 'bg-ag-primary text-white shadow-soft'
                : 'text-ag-textMuted hover:text-ag-textPrimary'
            }`}
          >
            <FileCode className="h-3.5 w-3.5" />
            <span>{t('orchestrator.inspector.filesTab', { count: aggregatedFiles.length })}</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('swarm')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
              activeTab === 'swarm'
                ? 'bg-ag-primary text-white shadow-soft'
                : 'text-ag-textMuted hover:text-ag-textPrimary'
            }`}
          >
            <Users className="h-3.5 w-3.5" />
            <span>{t('orchestrator.inspector.swarmTab', { count: activeBoards.length })}</span>
            {totalSwarmAlertsCount > 0 && (
              <span
                className="h-2 w-2 rounded-full bg-amber-400"
                title={t('orchestrator.inspector.swarmAlertsTitle', { count: totalSwarmAlertsCount })}
              />
            )}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('schedules')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
              activeTab === 'schedules'
                ? 'bg-ag-primary text-white shadow-soft'
                : 'text-ag-textMuted hover:text-ag-textPrimary'
            }`}
          >
            <Clock className="h-3.5 w-3.5" />
            <span>
              {t('orchestrator.inspector.schedulesTab', {
                count: aggregatedSchedules.length + aggregatedWakeups.length,
              })}
            </span>
          </button>
        </div>

        {selectedSessionId && (
          <button
            type="button"
            onClick={onClearFilter}
            className="inline-flex items-center gap-1 rounded-lg border border-ag-border bg-ag-sidebar px-2 py-1 text-[11px] text-ag-textSecondary hover:text-ag-textPrimary cursor-pointer"
            title={t('orchestrator.inspector.clearFilterTitle')}
          >
            <span className="max-w-[110px] truncate">{getSessionTitle(selectedSessionId)}</span>
            <X className="h-3 w-3" />
          </button>
        )}
      </div>

      {/* Tab Body */}
      <div className="mt-3 flex-1 overflow-y-auto space-y-2.5">
        {activeTab === 'files' && (
          <>
            {aggregatedFiles.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-12 text-center text-xs text-ag-textMuted">
                <FileCode className="h-8 w-8 mb-2 opacity-40" />
                <p>{t('orchestrator.inspector.filesEmptyTitle')}</p>
                <p className="text-[11px] mt-1">
                  {t('orchestrator.inspector.filesEmptyHint')}
                </p>
              </div>
            ) : (
              aggregatedFiles.map(({ sessionId, sessionTitle, file }) => (
                <button
                  key={`${sessionId}:${file.path}`}
                  type="button"
                  onClick={() => onOpenChangedFile(sessionId, file.path)}
                  className="w-full text-left rounded-xl border border-ag-border bg-ag-void/40 hover:border-ag-primary/50 hover:bg-ag-primaryLight/30 p-3 transition-all cursor-pointer group"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      {file.diff ? (
                        <GitCompare className="h-3.5 w-3.5 text-ag-primary shrink-0" />
                      ) : (
                        <FileCode className="h-3.5 w-3.5 text-ag-textSecondary shrink-0" />
                      )}
                      <span className="font-mono text-xs font-medium text-ag-textPrimary group-hover:text-ag-primary truncate">
                        {file.path}
                      </span>
                    </div>
                    <span
                      className={`shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${
                        file.diff
                          ? 'bg-ag-primaryLight text-ag-primary'
                          : 'bg-ag-sidebar text-ag-textMuted border border-ag-border'
                      }`}
                    >
                      {file.diff
                        ? t('orchestrator.inspector.diffBadge')
                        : t('orchestrator.inspector.fileBadge')}
                    </span>
                  </div>
                  <div className="mt-1.5 flex items-center justify-between text-[11px] text-ag-textMuted">
                    <span className="truncate">{sessionTitle}</span>
                    <span className="shrink-0">
                      {file.source === 'subagent'
                        ? `${t('orchestrator.inspector.subagentSource')}${file.subagentRole ? `: ${file.subagentRole}` : ''}`
                        : t('orchestrator.inspector.mainAgentSource')}
                    </span>
                  </div>
                </button>
              ))
            )}
          </>
        )}

        {activeTab === 'swarm' && (
          <>
            {orphanSwarmAlerts.length > 0 && (
              <SwarmAlertsBanner alerts={orphanSwarmAlerts} onDismiss={dismissSwarmAlert} />
            )}
            {activeBoards.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-12 text-center text-xs text-ag-textMuted">
                <Users className="h-8 w-8 mb-2 opacity-40" />
                <p>{t('orchestrator.inspector.swarmEmptyTitle')}</p>
                <p className="text-[11px] mt-1">
                  {t('orchestrator.inspector.swarmEmptyHint')}
                </p>
              </div>
            ) : (
              activeBoards.map((board) => (
                <SwarmBoardCard
                  key={board.sessionId}
                  board={board}
                  sessionTitle={getSessionTitle(board.sessionId)}
                  alerts={(swarmAlerts || {})[board.sessionId] || []}
                  availableModelIds={availableModelIds}
                  onDismissAlert={dismissSwarmAlert}
                  onPostMessage={postSwarmMessage}
                  onSwitchMemberModel={switchSwarmMemberModel}
                  onManageWorktree={manageSwarmWorktree}
                />
              ))
            )}
          </>
        )}

        {activeTab === 'schedules' && (
          <div className="space-y-3">
            {aggregatedSchedules.length === 0 && aggregatedWakeups.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-12 text-center text-xs text-ag-textMuted">
                <Clock className="h-8 w-8 mb-2 opacity-40" />
                <p>{t('orchestrator.inspector.schedulesEmptyTitle')}</p>
                <p className="text-[11px] mt-1">
                  {t('orchestrator.inspector.schedulesEmptyHint')}
                </p>
              </div>
            ) : (
              <>
                {aggregatedSchedules.length > 0 && (
                  <div className="space-y-2">
                    <div className="text-[11px] font-semibold text-ag-textSecondary">
                      {t('orchestrator.inspector.activeSchedulesTitle', {
                        count: aggregatedSchedules.length,
                      })}
                    </div>
                    {aggregatedSchedules.map(({ sessionId, sessionTitle, schedule }) => (
                      <div
                        key={schedule.id}
                        className="rounded-xl border border-ag-border bg-ag-void/40 p-2.5 text-xs space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1 font-mono text-[11px] font-semibold text-sky-600 dark:text-sky-400">
                            {schedule.kind === 'cron' ? (
                              <Repeat className="h-3 w-3" />
                            ) : (
                              <Clock className="h-3 w-3" />
                            )}
                            {schedule.kind === 'cron'
                              ? schedule.cronExpression
                              : t('orchestrator.inspector.timerLabel', {
                                  seconds: schedule.durationSeconds ?? 0,
                                })}
                          </span>
                          <span className="text-[10px] text-ag-textMuted">
                            {t('orchestrator.inspector.triggeredCount', {
                              count: schedule.iterations,
                            })}
                            {schedule.isDaemon ? t('orchestrator.inspector.daemonSuffix') : ''}
                          </span>
                        </div>
                        <p className="text-[11px] text-ag-textPrimary line-clamp-2">
                          {schedule.prompt}
                        </p>
                        <div className="text-[10px] text-ag-textMuted truncate">
                          {t('orchestrator.inspector.sessionInfo', {
                            title: sessionTitle,
                            id: sessionId,
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {aggregatedWakeups.length > 0 && (
                  <div className="space-y-2">
                    <div className="text-[11px] font-semibold text-ag-textSecondary">
                      {t('orchestrator.inspector.recentWakeupsTitle', {
                        count: aggregatedWakeups.length,
                      })}
                    </div>
                    {aggregatedWakeups.slice(0, 15).map(({ sessionTitle, log }, idx) => (
                      <div
                        key={log.id || `${log.sessionId}-${log.timestamp}-${idx}`}
                        className="rounded-xl border border-ag-border bg-ag-void/40 p-2.5 text-xs space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-600 dark:text-emerald-300">
                            <Bell className="h-3 w-3" />
                            {log.source}
                          </span>
                          <span className="text-[10px] text-ag-textMuted">
                            {new Date(log.timestamp).toLocaleTimeString(
                              locale === 'en' ? 'en-US' : locale,
                            )}
                          </span>
                        </div>
                        <p className="text-[11px] text-ag-textPrimary">{log.summary}</p>
                        <div className="text-[10px] text-ag-textMuted truncate">
                          {sessionTitle}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </aside>
  );
};
