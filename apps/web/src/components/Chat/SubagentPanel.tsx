import React, { useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Bot,
  Search,
  Code2,
  CheckCircle2,
  AlertCircle,
  Clock,
  Wrench,
  XCircle,
  Sparkles,
  FileText,
  Terminal,
  HelpCircle,
  Users,
  ExternalLink,
} from 'lucide-react';
import type { SubagentInstanceInfo, SubagentStatus } from '@harni/types';
import { useAgentStore, useShallow } from '../../store/useAgentStore.js';
import { cleanChangedFilePath } from '../../store/utils.js';
import { useI18n } from '../../i18n/useI18n.js';
import type { TranslationKey } from '../../i18n/types.js';

const getRoleIcon = (typeName: string) => {
  switch (typeName.toLowerCase()) {
    case 'researcher':
      return <Search className="w-4 h-4 text-sky-400" />;
    case 'coder':
      return <Code2 className="w-4 h-4 text-emerald-400" />;
    case 'reviewer':
      return <CheckCircle2 className="w-4 h-4 text-amber-400" />;
    case 'architect':
      return <Sparkles className="w-4 h-4 text-purple-400" />;
    default:
      return <Bot className="w-4 h-4 text-indigo-400" />;
  }
};

const getStatusBadge = (
  status: SubagentStatus,
  t: (key: TranslationKey) => string,
) => {
  switch (status) {
    case 'pending':
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium bg-amber-500/10 text-amber-400 border border-amber-500/20">
          <Clock className="w-3 h-3" />
          {t('chat.subagents.status.pending')}
        </span>
      );
    case 'running':
      return (
        <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-xs font-medium bg-sky-500/10 text-sky-400 border border-sky-500/20 animate-pulse">
          <span className="w-1.5 h-1.5 rounded-full bg-sky-400 animate-ping" />
          {t('chat.subagents.status.running')}
        </span>
      );
    case 'waiting_for_input':
      return (
        <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-xs font-medium bg-amber-500/20 text-amber-300 border border-amber-500/30 animate-pulse">
          <HelpCircle className="w-3 h-3 text-amber-400" />
          {t('chat.subagents.status.waitingForInput')}
        </span>
      );
    case 'completed':
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
          <CheckCircle2 className="w-3 h-3" />
          {t('chat.subagents.status.completed')}
        </span>
      );
    case 'error':
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium bg-rose-500/10 text-rose-400 border border-rose-500/20">
          <AlertCircle className="w-3 h-3" />
          {t('chat.subagents.status.error')}
        </span>
      );
    case 'cancelled':
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium bg-zinc-500/10 text-zinc-400 border border-zinc-500/20">
          <XCircle className="w-3 h-3" />
          {t('chat.subagents.status.cancelled')}
        </span>
      );
    default:
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium bg-zinc-500/10 text-zinc-400 border border-zinc-500/20">
          {status}
        </span>
      );
  }
};

export const SubagentPanel: React.FC = () => {
  const { t } = useI18n();
  const {
    currentSessionId,
    subagentsMap,
    swarmBoards,
    killSubagent,
    setActiveWorkspaceView,
    sessions,
    folders,
    activeFolderId,
    workspaceInfo,
  } = useAgentStore(
    useShallow((s) => ({
      currentSessionId: s.currentSessionId,
      subagentsMap: s.subagents,
      swarmBoards: s.swarmBoards,
      killSubagent: s.killSubagent,
      setActiveWorkspaceView: s.setActiveWorkspaceView,
      sessions: s.sessions,
      folders: s.folders,
      activeFolderId: s.activeFolderId,
      workspaceInfo: s.workspaceInfo,
    })),
  );

  const currentSession = (sessions || []).find((s) => s.id === currentSessionId);
  const currentFolder = (folders || []).find(
    (f) => f.id === (currentSession?.folderId || activeFolderId),
  );
  const baseWorkspaceRoot = currentFolder?.path || workspaceInfo?.rootPath;

  const subagents: SubagentInstanceInfo[] = subagentsMap[currentSessionId] || [];
  const swarmBoard = swarmBoards?.[currentSessionId];
  const hasActiveSwarm = Boolean(
    swarmBoard &&
      (swarmBoard.title || swarmBoard.members.length > 0 || swarmBoard.messages.length > 0),
  );
  const [showSwarmSubagents, setShowSwarmSubagents] = useState(false);
  const [isPanelOpen, setIsPanelOpen] = useState(true);
  const [expandedSubagents, setExpandedSubagents] = useState<Record<string, boolean>>({});

  if (subagents.length === 0 && !hasActiveSwarm) {
    return null;
  }

  const toggleSubagent = (id: string) => {
    setExpandedSubagents((prev) => ({
      ...prev,
      [id]: !prev[id],
    }));
  };

  const activeCount = subagents.filter(
    (s) => s.status === 'running' || s.status === 'pending' || s.status === 'waiting_for_input',
  ).length;

  const swarmMemberCount = swarmBoard?.members.length ?? 0;
  const swarmRunningCount = swarmBoard
    ? swarmBoard.members.filter((m) => m.status === 'running').length
    : 0;
  const runningCount =
    swarmMemberCount > 0
      ? swarmRunningCount
      : subagents.filter((s) => s.status === 'running').length;
  const swarmMessageCount = swarmBoard?.messages.length ?? 0;
  const showDetailedPanel = (!hasActiveSwarm || showSwarmSubagents) && subagents.length > 0;

  return (
    <>
      {hasActiveSwarm && (
        <div
          data-testid="swarm-subagent-compact-bar"
          className="mx-4 my-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-indigo-500/30 bg-indigo-950/30 px-3.5 py-2 text-xs text-zinc-200 shadow-sm backdrop-blur-md"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <Users className="w-4 h-4 text-indigo-400 shrink-0" />
            <span className="font-semibold text-indigo-200 truncate">
              {swarmBoard?.title || t('chat.subagents.swarmFallbackTitle')}
            </span>
            <span className="px-2 py-0.5 rounded-full bg-zinc-800/80 text-zinc-300 font-mono text-[11px] shrink-0">
              {t('chat.subagents.swarmMembers', { count: swarmMemberCount })}
            </span>
            <span className="px-2 py-0.5 rounded-full bg-sky-500/15 text-sky-300 font-mono text-[11px] shrink-0">
              {t('chat.subagents.swarmRunning', { count: runningCount })}
            </span>
            <span className="px-2 py-0.5 rounded-full bg-zinc-800/80 text-zinc-300 font-mono text-[11px] shrink-0">
              {t('chat.subagents.swarmMessages', { count: swarmMessageCount })}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {typeof setActiveWorkspaceView === 'function' && (
              <button
                type="button"
                onClick={() => setActiveWorkspaceView('orchestrator')}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-indigo-500/40 bg-indigo-500/15 hover:bg-indigo-500/25 text-indigo-200 font-medium transition-colors cursor-pointer"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>{t('chat.subagents.openSwarmBoard')}</span>
              </button>
            )}
            {subagents.length > 0 && (
              <button
                type="button"
                onClick={() => setShowSwarmSubagents((prev) => !prev)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-zinc-700 bg-zinc-800/80 hover:bg-zinc-700/80 text-zinc-200 font-medium transition-colors cursor-pointer"
              >
                {showSwarmSubagents ? t('chat.subagents.hideDetails') : t('chat.subagents.showDetails')}
              </button>
            )}
          </div>
        </div>
      )}

      {showDetailedPanel && (
        <div className="mx-4 my-3 bg-zinc-900/80 backdrop-blur-md rounded-xl border border-zinc-800 shadow-lg overflow-hidden transition-all duration-200">
      {/* Header Bar */}
      <button
        onClick={() => setIsPanelOpen(!isPanelOpen)}
        className="w-full flex items-center justify-between px-4 py-3 bg-zinc-800/40 hover:bg-zinc-800/60 transition-colors text-left"
      >
        <div className="flex items-center gap-2.5">
          <Bot className="w-4 h-4 text-indigo-400" />
          <span className="text-sm font-semibold text-zinc-200">
            {t('chat.subagents.panelTitle')}
          </span>
          <span className="px-2 py-0.5 text-xs rounded-full bg-zinc-700/60 text-zinc-300 font-mono">
            {subagents.length}
          </span>
          {activeCount > 0 && (
            <span className="px-2 py-0.5 text-xs rounded-full bg-sky-500/20 text-sky-400 font-mono animate-pulse">
              {t('chat.subagents.activeCount', { count: activeCount })}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 text-zinc-400 text-xs">
          {isPanelOpen ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
        </div>
      </button>

      {/* Subagents List */}
      {isPanelOpen && (
        <div className="p-3 space-y-2.5 bg-zinc-950/40">
          {subagents.map((sub) => {
            const isExpanded =
              expandedSubagents[sub.id] ??
              (sub.status === 'running' || sub.status === 'waiting_for_input');
            const subWorkspaceRoot = sub.worktreePath || baseWorkspaceRoot;
            const cleanedModifiedFiles = Array.from(
              new Set(
                (sub.structuredReport?.modifiedFiles || [])
                  .map((file) => cleanChangedFilePath(file, subWorkspaceRoot))
                  .filter((file): file is string => file !== null),
              ),
            );
            const hasVisibleStructuredReport = Boolean(
              sub.structuredReport &&
                (cleanedModifiedFiles.length > 0 ||
                  sub.structuredReport.verification ||
                  (sub.structuredReport.findings && sub.structuredReport.findings.length > 0) ||
                  (sub.structuredReport.openQuestions &&
                    sub.structuredReport.openQuestions.length > 0)),
            );

            return (
              <div
                key={sub.id}
                className="bg-zinc-900/90 border border-zinc-800/80 rounded-lg p-3 transition-all hover:border-zinc-700/80 shadow-sm"
              >
                <div className="flex items-center justify-between gap-2">
                  <button
                    onClick={() => toggleSubagent(sub.id)}
                    className="flex-1 flex items-center gap-2.5 text-left overflow-hidden"
                  >
                    {isExpanded ? (
                      <ChevronDown className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                    ) : (
                      <ChevronRight className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                    )}
                    <div className="p-1 rounded bg-zinc-800/80 shrink-0">
                      {getRoleIcon(sub.typeName)}
                    </div>
                    <div className="truncate">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-medium text-zinc-200 truncate">
                          {sub.role}
                        </span>
                        <span className="text-xs px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-400 font-mono">
                          {sub.typeName}
                        </span>
                      </div>
                      {sub.status === 'running' && sub.currentToolSummary && (
                        <div className="flex items-center gap-1.5 text-[11px] text-sky-400 font-mono truncate mt-0.5">
                          <Wrench className="w-3 h-3 shrink-0 animate-spin" />
                          <span className="truncate">{sub.currentToolSummary}</span>
                        </div>
                      )}
                    </div>
                  </button>

                  <div className="flex items-center gap-2 shrink-0">
                    {getStatusBadge(sub.status, t)}
                    {(sub.status === 'running' ||
                      sub.status === 'pending' ||
                      sub.status === 'waiting_for_input') && (
                      <button
                        onClick={() => killSubagent(sub.id)}
                        className="p-1 text-zinc-400 hover:text-rose-400 hover:bg-rose-500/10 rounded transition-colors"
                        title={t('chat.subagents.killTitle')}
                      >
                        <XCircle className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>

                {/* Expanded Details */}
                {isExpanded && (
                  <div className="mt-3 pt-3 border-t border-zinc-800/60 space-y-2.5 text-xs">
                    {/* Meta info */}
                    <div className="flex flex-wrap items-center gap-3 text-zinc-400 font-mono">
                      <span className="flex items-center gap-1">
                        <Clock className="w-3 h-3 text-zinc-500" />
                        {t('chat.subagents.idLabel')} <span className="text-zinc-300">{sub.id}</span>
                      </span>
                      {sub.model && (
                        <span>
                          {t('chat.subagents.modelLabel')} <span className="text-zinc-300 font-semibold">{sub.model}</span>
                        </span>
                      )}
                      {sub.tokenUsage && sub.tokenUsage.totalTokens > 0 && (
                        <span>
                          {t('chat.subagents.tokensLabel')} <span className="text-zinc-300">{sub.tokenUsage.totalTokens.toLocaleString()}</span>
                        </span>
                      )}
                      {sub.toolCallCount !== undefined && (
                        <span className="flex items-center gap-1">
                          <Wrench className="w-3 h-3 text-zinc-500" />
                          {t('chat.subagents.toolCallsLabel')} <span className="text-zinc-300">{sub.toolCallCount}</span>
                        </span>
                      )}
                      <span>
                        {t('chat.subagents.depthLabel')} <span className="text-zinc-300">{t('chat.subagents.levelValue', { depth: sub.depth })}</span>
                      </span>
                      {sub.worktreeBranch && (
                        <span className="flex items-center gap-1 text-emerald-400">
                          {t('chat.subagents.branchLabel')} <span className="text-zinc-300 font-semibold">{sub.worktreeBranch}</span>
                        </span>
                      )}
                    </div>

                    {/* Objective / Prompt */}
                    <div>
                      <div className="text-zinc-400 font-medium mb-1">{t('chat.subagents.objectiveTitle')}</div>
                      <div className="p-2 rounded bg-zinc-950/60 border border-zinc-800 text-zinc-300 whitespace-pre-wrap line-clamp-4">
                        {sub.prompt}
                      </div>
                    </div>

                    {/* Live Stream Output */}
                    {sub.status === 'running' && (sub.streamingThinking || sub.streamingText) && (
                      <div className="space-y-2">
                        <div className="flex items-center gap-1.5 text-zinc-400 font-medium">
                          <Terminal className="w-3.5 h-3.5 text-sky-400" />
                          <span>{t('chat.subagents.liveStreamTitle')}</span>
                          <span className="w-1.5 h-1.5 rounded-full bg-sky-400 animate-pulse ml-1" />
                        </div>
                        {sub.streamingThinking && (
                          <div className="p-2 rounded bg-indigo-950/20 border border-indigo-900/30 text-indigo-300 font-mono text-[11px] max-h-32 overflow-y-auto whitespace-pre-wrap">
                            <div className="font-semibold text-indigo-400 mb-0.5">{t('chat.subagents.thinkingTitle')}</div>
                            {sub.streamingThinking}
                          </div>
                        )}
                        {sub.streamingText && (
                          <div className="p-2 rounded bg-zinc-950/80 border border-zinc-800 text-zinc-200 font-mono text-[11px] max-h-40 overflow-y-auto whitespace-pre-wrap">
                            {sub.streamingText}
                            <span className="inline-block w-1.5 h-3.5 bg-sky-400 ml-1 animate-pulse align-middle" />
                          </div>
                        )}
                      </div>
                    )}

                    {/* Structured Report Chips & Details */}
                    {hasVisibleStructuredReport && sub.structuredReport && (
                      <div className="space-y-2 p-2.5 rounded bg-zinc-950/50 border border-zinc-800">
                        {/* Modified Files Chips */}
                        {cleanedModifiedFiles.length > 0 && (
                          <div>
                            <div className="text-zinc-400 font-medium mb-1 flex items-center gap-1">
                              <FileText className="w-3.5 h-3.5 text-emerald-400" />
                              <span>{t('chat.subagents.modifiedFilesTitle', { count: cleanedModifiedFiles.length })}</span>
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                              {cleanedModifiedFiles.map((file) => (
                                <span
                                  key={file}
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] bg-emerald-500/10 text-emerald-300 border border-emerald-500/20 font-mono"
                                >
                                  <Code2 className="w-3 h-3" />
                                  {file}
                                </span>
                              ))}
                            </div>
                          </div>
                        )}

                        {/* Verification Section */}
                        {sub.structuredReport.verification && (
                          <div>
                            <div className="text-zinc-400 font-medium mb-1 flex items-center gap-1">
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                              <span>{t('chat.subagents.verificationTitle')}</span>
                            </div>
                            <div className="p-2 rounded bg-emerald-950/20 border border-emerald-800/30 text-emerald-300 font-mono text-[11px] whitespace-pre-wrap">
                              {sub.structuredReport.verification}
                            </div>
                          </div>
                        )}

                        {/* Findings */}
                        {sub.structuredReport.findings && sub.structuredReport.findings.length > 0 && (
                          <div>
                            <div className="text-zinc-400 font-medium mb-1 flex items-center gap-1">
                              <Search className="w-3.5 h-3.5 text-sky-400" />
                              <span>{t('chat.subagents.findingsTitle')}</span>
                            </div>
                            <ul className="list-disc list-inside space-y-0.5 text-zinc-300 pl-1">
                              {sub.structuredReport.findings.map((item, idx) => (
                                <li key={idx} className="leading-relaxed">
                                  {item}
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}

                        {/* Open Questions */}
                        {sub.structuredReport.openQuestions && sub.structuredReport.openQuestions.length > 0 && (
                          <div>
                            <div className="text-zinc-400 font-medium mb-1 flex items-center gap-1">
                              <HelpCircle className="w-3.5 h-3.5 text-amber-400" />
                              <span>{t('chat.subagents.openQuestionsTitle')}</span>
                            </div>
                            <ul className="list-disc list-inside space-y-0.5 text-amber-300/90 pl-1">
                              {sub.structuredReport.openQuestions.map((item, idx) => (
                                <li key={idx} className="leading-relaxed">
                                  {item}
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Result / Output */}
                    {sub.result && (
                      <div>
                        <div className="text-zinc-400 font-medium mb-1">{t('chat.subagents.reportTitle')}</div>
                        <div className="p-2.5 rounded bg-zinc-950/80 border border-emerald-950/40 text-zinc-200 whitespace-pre-wrap max-h-48 overflow-y-auto leading-relaxed font-sans">
                          {sub.result}
                        </div>
                      </div>
                    )}

                    {/* Error message if any */}
                    {sub.error && (
                      <div>
                        <div className="text-rose-400 font-medium mb-1">{t('chat.subagents.errorTitle')}</div>
                        <div className="p-2 rounded bg-rose-950/20 border border-rose-900/40 text-rose-300 whitespace-pre-wrap">
                          {sub.error}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
      )}
    </>
  );
};
