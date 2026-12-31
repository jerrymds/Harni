import React, { useCallback, useEffect, useMemo, useRef, useState, memo } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  ArrowDown,
  Bot,
  Brain,
  Check,
  Clock,
  Code2,
  CornerDownLeft,
  Edit2,
  FileCode,
  FileText,
  Folder,
  GitBranch,
  GitCompare,
  GitMerge,
  HelpCircle,
  Layers,
  ListOrdered,
  Minimize2,
  Plus,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  Users,
  X,
  Zap,
} from 'lucide-react';
import type { AgentMode, ChatMessage, CheckpointInfo, FileAttachment, LLMProviderType, ModelInfo, TokenUsage, ToolCallRequest } from '@harni/types';

interface SlashPaletteItem {
  id: string;
  command: string;
  description: string;
  badge?: string;
  icon: React.ReactNode;
  onSelect: () => void;
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function isInternalWakeupMessage(msg?: ChatMessage): boolean {
  if (!msg) return false;
  return (
    Boolean(msg.id?.startsWith('msg_wakeup_')) ||
    Boolean(msg.content?.startsWith('[SYSTEM_NOTIFICATION — Reactive Wakeup]'))
  );
}
import { useAgentStore, useShallow } from '../../store/useAgentStore.js';
import { apiFetch } from '../../store/utils.js';
import { resolveModelContextWindow, formatTokenCount } from '../../utils/modelContext.js';
import {
  detectAtMention,
  filterFileMentions,
  flattenFileTree,
  removeAtMentionToken,
  type WorkspaceFileMention,
} from '../../utils/chatInputMentions.js';
import { ApprovalCard } from './ApprovalCard.js';
import { QuestionCard } from './QuestionCard.js';
import { ChatMessageItem } from './ChatMessageItem.js';
import {
  SkillDropdown,
  getAvailableSkills,
  getSkillIcon,
  getSkillPrompt,
} from './SkillDropdown.js';
import { BranchDropdown } from './BranchDropdown.js';
import { CheckpointTimelineDropdown } from './CheckpointTimelineDropdown.js';
import { SubagentPanel } from './SubagentPanel.js';
import { ThinkingAccordion } from './ThinkingAccordion.js';
import { CommandExecutionAccordion } from './CommandExecutionAccordion.js';
import { TurnAnchorRail } from './TurnAnchorRail.js';
import {
  extractTurnAnchors,
  groupMessagesIntoTurns,
  resolveActiveTurnIndex,
} from '../../utils/chatTurns.js';
import { useI18n } from '../../i18n/useI18n.js';

// --- Welcome Card Component (Memoized) ---
interface WelcomeCardProps {
  onSelectPrompt: (prompt: string) => void;
}

const WelcomeCard: React.FC<WelcomeCardProps> = memo(({ onSelectPrompt }) => {
  const { t } = useI18n();
  const starterSkills = [
    {
      title: t('chat.welcome.starterSkills.archTitle'),
      prompt: t('chat.welcome.starterSkills.archPrompt'),
    },
    {
      title: t('chat.welcome.starterSkills.testTitle'),
      prompt: t('chat.welcome.starterSkills.testPrompt'),
    },
    {
      title: t('chat.welcome.starterSkills.reviewTitle'),
      prompt: t('chat.welcome.starterSkills.reviewPrompt'),
    },
    {
      title: t('chat.welcome.starterSkills.commitTitle'),
      prompt: t('chat.welcome.starterSkills.commitPrompt'),
    },
  ];

  return (
    <div className="flex flex-col items-center justify-center py-20 text-center select-none animate-in fade-in zoom-in-95 duration-200">
      <div className="relative flex h-16 w-16 items-center justify-center rounded-3xl bg-ag-primaryLight border border-ag-border text-ag-primary mb-4 shadow-soft">
        <Zap className="h-8 w-8 fill-ag-primary text-ag-primary" />
      </div>
      <h2 className="text-xl font-bold tracking-tight text-ag-textPrimary">
        {t('chat.welcome.title')}
      </h2>
      <p className="text-sm text-ag-textSecondary mt-2 max-w-md leading-relaxed">
        {t('chat.welcome.subtitle')}
      </p>

      {/* Starter Quick Actions with Skills */}
      <div className="mt-8 grid grid-cols-2 gap-3 w-full max-w-lg text-left">
        {starterSkills.map((item, idx) => (
          <button
            key={idx}
            type="button"
            onClick={() => onSelectPrompt(item.prompt)}
            className="flex flex-col p-3 rounded-2xl border border-ag-border bg-ag-panel hover:border-ag-primary hover:bg-ag-primaryLight text-xs transition-all duration-150 cursor-pointer group shadow-soft"
          >
            <span className="font-semibold text-ag-textPrimary group-hover:text-ag-primary transition-colors">{item.title}</span>
            <span className="text-[11px] text-ag-textMuted mt-1 line-clamp-1">
              {item.prompt}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
});

WelcomeCard.displayName = 'WelcomeCard';

// --- Context Usage Badge (Memoized) ---
interface ContextUsageBadgeProps {
  tokenUsage: TokenUsage;
  messages: ChatMessage[];
  selectedProvider: LLMProviderType;
  selectedModel: string;
  availableModels: Record<string, ModelInfo[]>;
  customContextWindow?: number | null;
}

const ContextUsageBadge: React.FC<ContextUsageBadgeProps> = memo(({
  tokenUsage,
  messages,
  selectedProvider,
  selectedModel,
  availableModels,
  customContextWindow,
}) => {
  const { t } = useI18n();
  const liveModels = availableModels[selectedProvider] || [];
  const currentModelInfo = liveModels.find((m) => m.id === selectedModel);

  const maxContextWindow = useMemo(() => {
    return resolveModelContextWindow(selectedModel, selectedProvider, currentModelInfo, customContextWindow);
  }, [currentModelInfo, selectedModel, selectedProvider, customContextWindow]);

  const needsEstimate = tokenUsage.totalTokens === 0;
  const estimatedMessageTokens = useMemo(() => {
    if (!needsEstimate) return 0;
    let chars = 0;
    for (const m of messages) {
      chars += (m.content?.length || 0) + (m.thinking?.length || 0);
      if (m.toolCalls) chars += JSON.stringify(m.toolCalls).length;
      if (m.toolResult) {
        chars += typeof m.toolResult.output === 'string'
          ? m.toolResult.output.length
          : JSON.stringify(m.toolResult.output || '').length;
      }
    }
    return Math.ceil(chars / 4);
  }, [messages, needsEstimate]);

  const totalContextTokens =
    tokenUsage.totalTokens > 0 ? tokenUsage.totalTokens : estimatedMessageTokens;
  const promptTokens =
    tokenUsage.promptTokens > 0 ? tokenUsage.promptTokens : estimatedMessageTokens;
  const completionTokens = tokenUsage.completionTokens || 0;
  const usagePercent = Math.min(100, (totalContextTokens / maxContextWindow) * 100);

  return (
    <div
      className={`flex items-center space-x-1.5 px-2.5 py-0.5 rounded-lg border text-[10.5px] font-medium transition-all cursor-default select-none ${
        usagePercent > 85
          ? 'border-rose-300/80 bg-rose-50/80 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300'
          : usagePercent > 60
            ? 'border-amber-300/80 bg-amber-50/80 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300'
            : 'border-ag-border bg-ag-sidebar/60 text-ag-textSecondary hover:text-ag-textPrimary'
      }`}
      title={t('chat.composer.contextBadgeTitle', {
        total: totalContextTokens.toLocaleString(),
        prompt: promptTokens.toLocaleString(),
        completion: completionTokens.toLocaleString(),
        max: maxContextWindow.toLocaleString(),
        percent: usagePercent.toFixed(1),
      })}
    >
      <div
        className={`h-1.5 w-1.5 rounded-full ${
          usagePercent > 85
            ? 'bg-rose-500 animate-pulse'
            : usagePercent > 60
              ? 'bg-amber-500'
              : 'bg-ag-primary'
        }`}
      />
      <span>
        {t('chat.composer.contextLabel')} <span className="font-semibold text-ag-textPrimary">{formatTokenCount(totalContextTokens)}</span> / {formatTokenCount(maxContextWindow)} ({usagePercent < 1 && usagePercent > 0 ? usagePercent.toFixed(1) : Math.round(usagePercent)}%)
      </span>
    </div>
  );
});

ContextUsageBadge.displayName = 'ContextUsageBadge';

// --- Chat Header Bar (Memoized) ---
interface ChatHeaderBarProps {
  selectedProvider: LLMProviderType;
  selectedModel: string;
  selectedMode: AgentMode;
  hasMessages: boolean;
  checkpoints: CheckpointInfo[];
  isBusy?: boolean;
  isReverting?: boolean;
  onRollback: (checkpointId: string) => void;
  onOpenDiffReview: () => void;
  onClear: () => void;
}

const ChatHeaderBar: React.FC<ChatHeaderBarProps> = memo(({
  selectedProvider,
  selectedModel,
  selectedMode,
  hasMessages,
  checkpoints,
  isBusy,
  isReverting,
  onRollback,
  onOpenDiffReview,
  onClear,
}) => {
  const { t } = useI18n();
  return (
    <div className="flex h-10 items-center justify-between border-b border-ag-border px-6 bg-ag-panel/70 text-xs select-none backdrop-blur-xs">
      <div className="flex items-center space-x-2 text-ag-textSecondary">
        <Sparkles className="h-3.5 w-3.5 text-amber-500" />
        <span className="font-semibold text-ag-textPrimary">
          {selectedProvider.toUpperCase()} / {selectedModel || t('chat.header.defaultModel')}
        </span>
        <span className="text-ag-border">|</span>
        <span className="capitalize font-mono text-[11px] text-ag-primary font-medium">
          {t('chat.header.modeSuffix', { mode: selectedMode })}
        </span>
      </div>

      <div className="flex items-center space-x-2.5">
        <button
          type="button"
          onClick={onOpenDiffReview}
          data-testid="diff-review-trigger-btn"
          className="flex items-center space-x-1.5 px-2.5 py-1 rounded-lg border border-ag-border bg-ag-panel hover:border-ag-primary/50 hover:bg-ag-sidebar text-ag-textSecondary hover:text-ag-textPrimary text-[11px] font-medium transition-all cursor-pointer shadow-soft"
          title={t('chat.header.diffReviewTitle')}
        >
          <GitCompare className="h-3 w-3 text-ag-primary" />
          <span>{t('chat.header.diffReview')}</span>
        </button>

        {checkpoints.length > 0 && (
          <CheckpointTimelineDropdown
            checkpoints={checkpoints}
            isReverting={Boolean(isReverting)}
            disabled={isBusy}
            onRollback={onRollback}
          />
        )}

        {hasMessages && (
          <button
            type="button"
            onClick={onClear}
            className="text-[11px] text-ag-textMuted hover:text-rose-600 transition-colors cursor-pointer"
          >
            {t('chat.header.clear')}
          </button>
        )}
      </div>
    </div>
  );
});

ChatHeaderBar.displayName = 'ChatHeaderBar';

// --- Main ChatPanel Component ---
export const ChatPanel: React.FC = () => {
  const { t, locale } = useI18n();
  // Fine-grained Zustand selectors with useShallow
  const messages = useAgentStore((s) => s.messages);
  const activeThinking = useAgentStore((s) => s.activeThinking);
  const pendingApproval = useAgentStore((s) => s.pendingApproval);
  const pendingQuestion = useAgentStore((s) => s.pendingQuestion);
  const status = useAgentStore((s) => s.status);
  const selectedMode = useAgentStore((s) => s.selectedMode);
  const selectedProvider = useAgentStore((s) => s.selectedProvider);
  const selectedModel = useAgentStore((s) => s.selectedModel);
  const availableModels = useAgentStore((s) => s.availableModels);
  const tokenUsage = useAgentStore((s) => s.tokenUsage);
  const autoApprove = useAgentStore((s) => s.autoApprove);
  const currentSessionId = useAgentStore((s) => s.currentSessionId);
  const checkpoints = useAgentStore((s) => s.checkpoints);
  const activeWorktrees = useAgentStore((s) => s.activeWorktrees);
  const isRevertingCheckpoint = useAgentStore((s) => s.isRevertingCheckpoint);
  const worktreeIsolationEnabled = useAgentStore((s) => s.worktreeIsolationEnabled);
  const subagentsEnabled = useAgentStore((s) => s.subagentsEnabled);
  const strictOrchestration = useAgentStore((s) => Boolean(s.strictOrchestration));
  const contextWindow = useAgentStore((s) => s.contextWindow);
  const modelContextWindows = useAgentStore((s) => s.modelContextWindows);
  const skills = useAgentStore((s) => s.skills);
  const fileTree = useAgentStore((s) => s.fileTree);
  const folders = useAgentStore((s) => s.folders);
  const activeFolderId = useAgentStore((s) => s.activeFolderId);
  const workspaceInfo = useAgentStore((s) => s.workspaceInfo);
  const sessions = useAgentStore((s) => s.sessions);
  const queuedPrompts = useAgentStore((s) => s.queuedPrompts);

  const customContextWindow = (selectedModel && modelContextWindows[selectedModel]) || contextWindow;

  const {
    setAutoApprove,
    sendPrompt,
    enqueuePrompt,
    removeQueuedPrompt,
    updateQueuedPrompt,
    clearQueuedPrompts,
    cancelTask,
    approveTool,
    answerQuestion,
    clearMessages,
    compactSession,
    setMode,
    openSettingsTab,
    rollbackCheckpoint,
    mergeWorktree,
    discardWorktree,
    setWorktreeIsolationEnabled,
    setSubagentsEnabled,
    setStrictOrchestration,
    setDiffReviewOpen,
    openDiffReviewForTarget,
    setActiveWorkspaceView,
    openAutomationCreateModal,
    draftAutomationFromNL,
  } = useAgentStore(
    useShallow((s) => ({
      setAutoApprove: s.setAutoApprove,
      sendPrompt: s.sendPrompt,
      enqueuePrompt: s.enqueuePrompt,
      removeQueuedPrompt: s.removeQueuedPrompt,
      updateQueuedPrompt: s.updateQueuedPrompt,
      clearQueuedPrompts: s.clearQueuedPrompts,
      cancelTask: s.cancelTask,
      approveTool: s.approveTool,
      answerQuestion: s.answerQuestion,
      clearMessages: s.clearMessages,
      compactSession: s.compactSession,
      setMode: s.setMode,
      openSettingsTab: s.openSettingsTab,
      rollbackCheckpoint: s.rollbackCheckpoint,
      mergeWorktree: s.mergeWorktree,
      discardWorktree: s.discardWorktree,
      setWorktreeIsolationEnabled: s.setWorktreeIsolationEnabled,
      setSubagentsEnabled: s.setSubagentsEnabled,
      setStrictOrchestration: s.setStrictOrchestration,
      setDiffReviewOpen: s.setDiffReviewOpen,
      openDiffReviewForTarget: s.openDiffReviewForTarget,
      setActiveWorkspaceView: s.setActiveWorkspaceView,
      openAutomationCreateModal: s.openAutomationCreateModal,
      draftAutomationFromNL: s.draftAutomationFromNL,
    }))
  );

  const currentWorktree = activeWorktrees[currentSessionId];
  const sessionCheckpoints = checkpoints.filter((c) => c.sessionId === currentSessionId);

  const activeWorkspaceRoot = useMemo(() => {
    const currentSession = sessions.find((s) => s.id === currentSessionId);
    const targetFolderId = currentSession?.folderId || activeFolderId;
    const currentFolder = folders.find((f) => f.id === targetFolderId);
    return currentFolder?.path || workspaceInfo?.rootPath;
  }, [sessions, currentSessionId, activeFolderId, folders, workspaceInfo?.rootPath]);

  const [inputPrompt, setInputPrompt] = useState('');
  const [cursorPos, setCursorPos] = useState(0);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const [slashActiveIndex, setSlashActiveIndex] = useState(0);
  const [atDismissed, setAtDismissed] = useState(false);
  const [atActiveIndex, setAtActiveIndex] = useState(0);
  const [fetchedMentions, setFetchedMentions] = useState<WorkspaceFileMention[]>([]);
  const [referencedFiles, setReferencedFiles] = useState<string[]>([]);
  const [attachments, setAttachments] = useState<FileAttachment[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [editingQueueId, setEditingQueueId] = useState<string | null>(null);
  const [editingQueueText, setEditingQueueText] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);

  const sessionQueue = queuedPrompts?.[currentSessionId] || [];

  const isBusy =
    status === 'thinking' ||
    status === 'executing_tool' ||
    status === 'streaming' ||
    status === 'testing';

  const trimmedLeadingPrompt = inputPrompt.trimStart();
  const isSwarmPrompt = /^\/swarm(?:\s|$)/i.test(trimmedLeadingPrompt);

  const allSlashItems = useMemo<SlashPaletteItem[]>(() => {
    const builtins: SlashPaletteItem[] = [
      {
        id: 'builtin-swarm',
        command: '/swarm',
        description: t('chat.palettes.commands.swarmDesc'),
        icon: <Users className="h-3.5 w-3.5 text-indigo-500 shrink-0" />,
        onSelect: () => {
          setSlashDismissed(true);
          setInputPrompt('/swarm ');
          setCursorPos('/swarm '.length);
          textareaRef.current?.focus();
        },
      },
      {
        id: 'builtin-automation',
        command: '/automation',
        description: t('chat.palettes.commands.automationDesc'),
        icon: <Clock className="h-3.5 w-3.5 text-emerald-500 shrink-0" />,
        onSelect: () => {
          setSlashDismissed(true);
          setInputPrompt('/automation ');
          setCursorPos('/automation '.length);
          textareaRef.current?.focus();
        },
      },
      {
        id: 'builtin-compact',
        command: '/compact',
        description: t('chat.palettes.commands.compactDesc'),
        icon: <Minimize2 className="h-3.5 w-3.5 text-amber-500 shrink-0" />,
        onSelect: () => {
          compactSession();
          setInputPrompt('');
          setCursorPos(0);
          setSlashDismissed(false);
        },
      },
      {
        id: 'builtin-clear',
        command: '/clear',
        description: t('chat.palettes.commands.clearDesc'),
        icon: <Trash2 className="h-3.5 w-3.5 text-rose-500 shrink-0" />,
        onSelect: () => {
          clearMessages();
          setInputPrompt('');
          setCursorPos(0);
          setSlashDismissed(false);
        },
      },
      {
        id: 'builtin-code',
        command: '/code',
        description: t('chat.palettes.commands.codeDesc'),
        icon: <Code2 className="h-3.5 w-3.5 text-emerald-500 shrink-0" />,
        onSelect: () => {
          setMode('code');
          setInputPrompt('');
          setCursorPos(0);
          setSlashDismissed(false);
        },
      },
      {
        id: 'builtin-ask',
        command: '/ask',
        description: t('chat.palettes.commands.askDesc'),
        icon: <HelpCircle className="h-3.5 w-3.5 text-sky-500 shrink-0" />,
        onSelect: () => {
          setMode('ask');
          setInputPrompt('');
          setCursorPos(0);
          setSlashDismissed(false);
        },
      },
      {
        id: 'builtin-memory',
        command: '/memory',
        description: t('chat.palettes.commands.memoryDesc'),
        icon: <Brain className="h-3.5 w-3.5 text-purple-500 shrink-0" />,
        onSelect: () => {
          openSettingsTab('memory');
          setInputPrompt('');
          setCursorPos(0);
          setSlashDismissed(false);
        },
      },
    ];

    const seenCommands = new Set(builtins.map((b) => b.command.toLowerCase()));
    const skillItems: SlashPaletteItem[] = [];
    for (const skill of getAvailableSkills(skills, locale)) {
      const cmd = `/${skill.name}`;
      if (seenCommands.has(cmd.toLowerCase())) continue;
      seenCommands.add(cmd.toLowerCase());
      skillItems.push({
        id: `skill-${skill.name}`,
        command: cmd,
        description:
          skill.description || t('chat.palettes.commands.skillFallbackDesc', { name: skill.name }),
        badge: t('chat.palettes.skillBadge'),
        icon: <span className="text-xs shrink-0 select-none">{getSkillIcon(skill.name, skill.category)}</span>,
        onSelect: () => {
          const prompt = getSkillPrompt(skill, locale);
          setSlashDismissed(true);
          setInputPrompt(prompt);
          setCursorPos(prompt.length);
          textareaRef.current?.focus();
        },
      });
    }

    return [...builtins, ...skillItems];
  }, [skills, compactSession, clearMessages, setMode, openSettingsTab, t, locale]);

  const matchingSlashCommands = useMemo(() => {
    if (!/^\/\S*$/.test(trimmedLeadingPrompt)) return [];
    const query = trimmedLeadingPrompt.toLowerCase();
    return allSlashItems.filter((item) => item.command.toLowerCase().startsWith(query));
  }, [trimmedLeadingPrompt, allSlashItems]);
  const isSlashPaletteOpen = !isBusy && !slashDismissed && matchingSlashCommands.length > 0;

  useEffect(() => {
    setSlashActiveIndex(0);
  }, [trimmedLeadingPrompt]);

  const atMatch = useMemo(
    () => (isBusy ? null : detectAtMention(inputPrompt, cursorPos)),
    [isBusy, inputPrompt, cursorPos],
  );

  useEffect(() => {
    setAtActiveIndex(0);
  }, [atMatch?.query, atMatch?.startIndex]);

  useEffect(() => {
    if (!atMatch || atDismissed || isBusy) {
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const params = new URLSearchParams({
          query: atMatch.query,
          limit: '30',
        });
        if (activeWorkspaceRoot) {
          params.set('workspaceRoot', activeWorkspaceRoot);
        }
        const res = await apiFetch(`/api/workspace/files?${params.toString()}`, {
          signal: controller.signal,
        });
        if (!res.ok) return;
        const data = (await res.json()) as { files?: WorkspaceFileMention[] };
        if (Array.isArray(data.files) && !controller.signal.aborted) {
          setFetchedMentions(data.files);
        }
      } catch {
        // Gracefully fall back to fileTree from store
      }
    }, 120);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [atMatch, atDismissed, isBusy, activeWorkspaceRoot]);

  const flattenedTreeMentions = useMemo(() => flattenFileTree(fileTree), [fileTree]);
  const matchingAtMentions = useMemo(() => {
    if (!atMatch || atDismissed || isBusy) return [];
    return filterFileMentions(
      [...fetchedMentions, ...flattenedTreeMentions],
      atMatch.query,
      20,
    );
  }, [atMatch, atDismissed, isBusy, fetchedMentions, flattenedTreeMentions]);
  const isAtPaletteOpen = !isBusy && !atDismissed && atMatch !== null && matchingAtMentions.length > 0;

  const turns = useMemo(() => groupMessagesIntoTurns(messages, isBusy), [messages, isBusy]);
  const turnAnchors = useMemo(() => {
    let visibleNumber = 1;
    return extractTurnAnchors(turns)
      .filter((anchor) => !isInternalWakeupMessage(turns[anchor.turnIndex]?.userMessage))
      .map((anchor) => ({
        ...anchor,
        turnNumber: visibleNumber++,
      }));
  }, [turns]);

  const [activeTurnIndex, setActiveTurnIndex] = useState(0);
  const [highlightedTurnId, setHighlightedTurnId] = useState<string | null>(null);
  const [isUserAtBottom, setIsUserAtBottom] = useState(true);
  const isUserAtBottomRef = useRef(true);
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const programmaticJumpTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isProgrammaticJumpRef = useRef(false);
  const jumpRafRef = useRef<number | null>(null);
  const scrollSyncRafRef = useRef<number | null>(null);
  const turnsLengthRef = useRef(turns.length);
  turnsLengthRef.current = turns.length;

  // Virtualizer for structured dialogue turns
  const virtualizer = useVirtualizer({
    count: turns.length,
    getScrollElement: () => scrollContainerRef.current,
    estimateSize: () => 180,
    overscan: 4,
    getItemKey: (index) => turns[index]?.id || index,
  });

  const virtualItems = virtualizer.getVirtualItems();

  const clearProgrammaticJump = useCallback(() => {
    isProgrammaticJumpRef.current = false;
    if (programmaticJumpTimerRef.current !== null) {
      clearTimeout(programmaticJumpTimerRef.current);
      programmaticJumpTimerRef.current = null;
    }
  }, [locale, t]);

  // Keep activeTurnIndex clamped and synced when turns.length changes
  useEffect(() => {
    if (turns.length === 0) {
      isUserAtBottomRef.current = true;
      setIsUserAtBottom(true);
      setHighlightedTurnId(null);
      clearProgrammaticJump();
      if (highlightTimerRef.current !== null) {
        clearTimeout(highlightTimerRef.current);
        highlightTimerRef.current = null;
      }
      if (jumpRafRef.current !== null) {
        cancelAnimationFrame(jumpRafRef.current);
        jumpRafRef.current = null;
      }
      setActiveTurnIndex(0);
      return;
    }
    if (isUserAtBottomRef.current) {
      setActiveTurnIndex(turns.length - 1);
    } else {
      setActiveTurnIndex((prev) => Math.max(0, Math.min(turns.length - 1, prev)));
    }
  }, [turns.length, clearProgrammaticJump]);

  // Reset navigation, scroll state & file mentions when switching sessions
  useEffect(() => {
    setReferencedFiles([]);
    setAtDismissed(false);
    setSlashDismissed(false);
    isUserAtBottomRef.current = true;
    setIsUserAtBottom(true);
    setHighlightedTurnId(null);
    clearProgrammaticJump();
    if (highlightTimerRef.current !== null) {
      clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = null;
    }
    if (jumpRafRef.current !== null) {
      cancelAnimationFrame(jumpRafRef.current);
      jumpRafRef.current = null;
    }
    setActiveTurnIndex(Math.max(0, turnsLengthRef.current - 1));
  }, [currentSessionId, clearProgrammaticJump]);

  // Cleanup pending timers and animation frames on unmount
  useEffect(() => {
    return () => {
      if (highlightTimerRef.current !== null) {
        clearTimeout(highlightTimerRef.current);
      }
      if (programmaticJumpTimerRef.current !== null) {
        clearTimeout(programmaticJumpTimerRef.current);
      }
      if (jumpRafRef.current !== null) {
        cancelAnimationFrame(jumpRafRef.current);
      }
      if (scrollSyncRafRef.current !== null) {
        cancelAnimationFrame(scrollSyncRafRef.current);
      }
    };
  }, [locale, t]);

  const handleScroll = useCallback(() => {
    if (scrollSyncRafRef.current !== null) {
      cancelAnimationFrame(scrollSyncRafRef.current);
    }
    scrollSyncRafRef.current = requestAnimationFrame(() => {
      scrollSyncRafRef.current = null;
      const el = scrollContainerRef.current;
      if (!el) return;

      const distanceFromBottom = el.scrollHeight - (el.scrollTop + el.clientHeight);
      const atBottom = distanceFromBottom <= 80;

      if (!isProgrammaticJumpRef.current) {
        isUserAtBottomRef.current = atBottom;
        setIsUserAtBottom(atBottom);
        const nextActive = resolveActiveTurnIndex(
          virtualizer.getVirtualItems(),
          turns.length,
          el.scrollTop,
          el.clientHeight,
          el.scrollHeight,
        );
        if (nextActive >= 0) {
          setActiveTurnIndex(nextActive);
        }
      }
    });
  }, [turns.length, virtualizer]);

  const handleJumpToTurn = useCallback(
    (turnIndex: number) => {
      if (turnIndex < 0 || turnIndex >= turns.length) return;
      const targetTurn = turns[turnIndex];
      if (!targetTurn) return;

      setActiveTurnIndex(turnIndex);
      const atBottom = turnIndex === turns.length - 1;
      isUserAtBottomRef.current = atBottom;
      setIsUserAtBottom(atBottom);

      clearProgrammaticJump();
      isProgrammaticJumpRef.current = true;
      programmaticJumpTimerRef.current = setTimeout(() => {
        isProgrammaticJumpRef.current = false;
        programmaticJumpTimerRef.current = null;
      }, 500);

      if (highlightTimerRef.current !== null) {
        clearTimeout(highlightTimerRef.current);
      }
      setHighlightedTurnId(targetTurn.id);
      highlightTimerRef.current = setTimeout(() => {
        setHighlightedTurnId(null);
        highlightTimerRef.current = null;
      }, 1200);

      if (jumpRafRef.current !== null) {
        cancelAnimationFrame(jumpRafRef.current);
        jumpRafRef.current = null;
      }

      const isRendered = virtualizer.getVirtualItems().some((item) => item.index === turnIndex);
      if (isRendered) {
        virtualizer.scrollToIndex(turnIndex, { align: 'start', behavior: 'smooth' });
      } else {
        virtualizer.scrollToIndex(turnIndex, { align: 'start', behavior: 'auto' });
        jumpRafRef.current = requestAnimationFrame(() => {
          jumpRafRef.current = null;
          virtualizer.scrollToIndex(turnIndex, { align: 'start', behavior: 'auto' });
        });
      }
    },
    [turns, virtualizer, clearProgrammaticJump],
  );

  const handleScrollToBottom = useCallback(() => {
    clearProgrammaticJump();
    isUserAtBottomRef.current = true;
    setIsUserAtBottom(true);
    if (turns.length > 0) {
      setActiveTurnIndex(turns.length - 1);
    }
    const el = scrollContainerRef.current;
    if (el && typeof el.scrollTo === 'function') {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    } else {
      messagesEndRef.current?.scrollIntoView?.({ behavior: 'smooth' });
    }
  }, [clearProgrammaticJump, turns.length]);

  const lastMsgContent = messages[messages.length - 1]?.content;
  const hasThinking = Boolean(activeThinking);
  const scrollRafRef = useRef<number | null>(null);

  useEffect(() => {
    if (!isUserAtBottomRef.current) {
      return;
    }

    if (turns.length > 0) {
      setActiveTurnIndex(turns.length - 1);
    }

    if (scrollRafRef.current !== null) {
      cancelAnimationFrame(scrollRafRef.current);
    }
    scrollRafRef.current = requestAnimationFrame(() => {
      if (!isUserAtBottomRef.current) {
        scrollRafRef.current = null;
        return;
      }
      if (status === 'streaming' || status === 'thinking') {
        messagesEndRef.current?.scrollIntoView?.({ behavior: 'auto' });
      } else {
        messagesEndRef.current?.scrollIntoView?.({ behavior: 'smooth' });
      }
      scrollRafRef.current = null;
    });

    return () => {
      if (scrollRafRef.current !== null) {
        cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = null;
      }
    };
  }, [messages.length, lastMsgContent, hasThinking, pendingApproval, pendingQuestion, status, turns.length]);

  const processFiles = useCallback((files: FileList | File[]) => {
    const fileArray = Array.from(files);
    for (const file of fileArray) {
      if (file.type.startsWith('image/')) {
        const reader = new FileReader();
        reader.onload = (e) => {
          const dataUrl = e.target?.result as string;
          const newAtt: FileAttachment = {
            id: `att_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            name: file.name && file.name !== 'image.png'
              ? file.name
              : `${t('chat.composer.pastedImagePrefix')}_${new Date().toLocaleTimeString(locale === 'en' ? 'en-US' : locale, { hour12: false }).replace(/:/g, '')}.png`,
            size: file.size,
            type: file.type || 'image/png',
            dataUrl,
          };
          setAttachments((prev) => [...prev, newAtt]);
        };
        reader.readAsDataURL(file);
      } else {
        const isTextCandidate =
          file.type.startsWith('text/') ||
          /\.(txt|md|json|ts|tsx|js|jsx|css|html|yaml|yml|py|rs|go|c|cpp|h|java|sql|sh|env|log)$/i.test(file.name);

        if (isTextCandidate && file.size < 1024 * 1024 * 2) {
          const reader = new FileReader();
          reader.onload = (e) => {
            const content = e.target?.result as string;
            const newAtt: FileAttachment = {
              id: `att_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
              name: file.name,
              size: file.size,
              type: file.type || 'text/plain',
              content,
            };
            setAttachments((prev) => [...prev, newAtt]);
          };
          reader.readAsText(file);
        } else {
          const reader = new FileReader();
          reader.onload = (e) => {
            const dataUrl = e.target?.result as string;
            const newAtt: FileAttachment = {
              id: `att_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
              name: file.name,
              size: file.size,
              type: file.type || 'application/octet-stream',
              dataUrl,
            };
            setAttachments((prev) => [...prev, newAtt]);
          };
          reader.readAsDataURL(file);
        }
      }
    }
  }, [locale, t]);

  const handlePaste = useCallback((e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;

    const imageFiles: File[] = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) imageFiles.push(file);
      }
    }

    if (imageFiles.length > 0) {
      processFiles(imageFiles);
    }
  }, [processFiles]);

  const handleFileSelect = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      processFiles(e.target.files);
      e.target.value = '';
    }
  }, [processFiles]);

  const removeAttachment = useCallback((id: string) => {
    setAttachments((prev) => prev.filter((a) => a.id !== id));
  }, [locale, t]);

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  }, [locale, t]);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
  }, [locale, t]);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      processFiles(e.dataTransfer.files);
    }
  }, [processFiles]);

  const handleSelectAtMention = useCallback(
    (item: WorkspaceFileMention) => {
      if (!atMatch) return;
      const nextText = removeAtMentionToken(inputPrompt, atMatch);
      setInputPrompt(nextText);
      setCursorPos(atMatch.startIndex);
      setAtDismissed(false);
      setReferencedFiles((prev) => (prev.includes(item.path) ? prev : [...prev, item.path]));
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(atMatch.startIndex, atMatch.startIndex);
        }
      });
    },
    [atMatch, inputPrompt],
  );

  const removeReferencedFile = useCallback((filePath: string) => {
    setReferencedFiles((prev) => prev.filter((p) => p !== filePath));
  }, [locale, t]);

  const handleSubmit = useCallback((e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!inputPrompt.trim() && attachments.length === 0 && referencedFiles.length === 0) return;

    const trimmedStart = inputPrompt.trimStart();
    const automationMatch = /^\/automation(?:\s+([\s\S]*))?$/i.exec(trimmedStart);
    if (automationMatch && !isBusy) {
      const description = (automationMatch[1] ?? '').trim();
      setActiveWorkspaceView('automations');
      openAutomationCreateModal(null);
      if (description) {
        void draftAutomationFromNL(description);
      }
      setInputPrompt('');
      setCursorPos(0);
      setSlashDismissed(false);
      setAtDismissed(false);
      setAttachments([]);
      setReferencedFiles([]);
      return;
    }

    const contextFiles = referencedFiles.length > 0 ? referencedFiles : undefined;
    const isSwarm = /^\/swarm(?:\s|$)/i.test(trimmedStart);

    if (isBusy) {
      enqueuePrompt(currentSessionId, {
        prompt: inputPrompt,
        contextFiles,
        attachments: attachments.length > 0 ? attachments : undefined,
        options: isSwarm ? { subagentsEnabled: true } : undefined,
      });
      setInputPrompt('');
      setCursorPos(0);
      setSlashDismissed(false);
      setAtDismissed(false);
      setAttachments([]);
      setReferencedFiles([]);
      return;
    }

    isUserAtBottomRef.current = true;
    setIsUserAtBottom(true);
    if (isSwarm) {
      sendPrompt(inputPrompt, contextFiles, attachments, { subagentsEnabled: true });
    } else {
      sendPrompt(inputPrompt, contextFiles, attachments);
    }
    setInputPrompt('');
    setCursorPos(0);
    setSlashDismissed(false);
    setAtDismissed(false);
    setAttachments([]);
    setReferencedFiles([]);
  }, [
    inputPrompt,
    attachments,
    referencedFiles,
    isBusy,
    currentSessionId,
    enqueuePrompt,
    sendPrompt,
    setActiveWorkspaceView,
    openAutomationCreateModal,
    draftAutomationFromNL,
  ]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (isAtPaletteOpen && matchingAtMentions.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setAtActiveIndex((prev) => (prev + 1) % matchingAtMentions.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setAtActiveIndex((prev) => (prev - 1 + matchingAtMentions.length) % matchingAtMentions.length);
        return;
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
        e.preventDefault();
        const chosen = matchingAtMentions[atActiveIndex] ?? matchingAtMentions[0];
        if (chosen) {
          handleSelectAtMention(chosen);
        }
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setAtDismissed(true);
        return;
      }
    }
    if (isSlashPaletteOpen && matchingSlashCommands.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSlashActiveIndex((prev) => (prev + 1) % matchingSlashCommands.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSlashActiveIndex((prev) => (prev - 1 + matchingSlashCommands.length) % matchingSlashCommands.length);
        return;
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
        e.preventDefault();
        const chosen = matchingSlashCommands[slashActiveIndex] ?? matchingSlashCommands[0];
        chosen?.onSelect();
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setSlashDismissed(true);
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  };

  const handleSelectPrompt = useCallback((prompt: string) => {
    setInputPrompt(prompt);
    textareaRef.current?.focus();
  }, [locale, t]);

  const handleRollback = useCallback(
    (checkpointId: string) => {
      rollbackCheckpoint(currentSessionId, checkpointId);
    },
    [rollbackCheckpoint, currentSessionId],
  );

  return (
    <main className="flex h-full flex-1 flex-col bg-ag-bg relative overflow-hidden">
      {/* Top Banner / Breadcrumb */}
      <ChatHeaderBar
        selectedProvider={selectedProvider}
        selectedModel={selectedModel}
        selectedMode={selectedMode}
        hasMessages={messages.length > 0}
        checkpoints={sessionCheckpoints}
        isBusy={isBusy}
        isReverting={isRevertingCheckpoint}
        onRollback={handleRollback}
        onOpenDiffReview={() => setDiffReviewOpen(true)}
        onClear={clearMessages}
      />

      {/* Main Conversation Stream with Virtual Scrolling */}
      <div className="relative flex-1 min-h-0 flex flex-col">
        {messages.length > 0 && turnAnchors.length > 0 && (
          <TurnAnchorRail
            anchors={turnAnchors}
            activeTurnIndex={activeTurnIndex}
            onJumpToTurn={handleJumpToTurn}
          />
        )}

        <div
          ref={scrollContainerRef}
          onScroll={handleScroll}
          onWheel={clearProgrammaticJump}
          onTouchStart={clearProgrammaticJump}
          className="flex-1 overflow-y-auto px-4 py-6 custom-scrollbar"
        >
          <div className="mx-auto w-[90%]">
            {/* Welcome Card if no messages */}
            {messages.length === 0 ? (
              <WelcomeCard onSelectPrompt={handleSelectPrompt} />
            ) : (
              <>
                {/* Virtualized Turn List */}
                <div
                  style={{
                    height: `${virtualizer.getTotalSize()}px`,
                    width: '100%',
                    position: 'relative',
                  }}
                >
                  {virtualItems.map((virtualRow) => {
                    const turn = turns[virtualRow.index];
                    if (!turn) return null;
                    return (
                      <div
                        key={virtualRow.key}
                        data-index={virtualRow.index}
                        data-turn-id={turn.id}
                        data-turn-highlighted={highlightedTurnId === turn.id ? 'true' : 'false'}
                        ref={virtualizer.measureElement}
                        style={{
                          position: 'absolute',
                          top: 0,
                          left: 0,
                          width: '100%',
                          transform: `translateY(${virtualRow.start}px)`,
                        }}
                        className="pb-4"
                      >
                        <div
                          className={`space-y-2 rounded-2xl transition-shadow duration-300 ${
                            highlightedTurnId === turn.id
                              ? 'ring-2 ring-ag-primary/50 ring-offset-4 ring-offset-ag-bg'
                              : ''
                          }`}
                        >
                          {turn.userMessage && !isInternalWakeupMessage(turn.userMessage) && (
                            <ChatMessageItem msg={turn.userMessage} />
                          )}
                          {turn.intermediateCommands.length > 0 && (
                            <CommandExecutionAccordion
                              intermediateCommands={turn.intermediateCommands}
                              isFinished={turn.isFinished}
                            />
                          )}
                          {turn.finalAssistantMessage && (
                            <ChatMessageItem msg={turn.finalAssistantMessage} />
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Live Streaming Reasoning / Thinking Stream */}
                {activeThinking && isBusy && (
                  <div className="mt-2">
                    <ThinkingAccordion thinking={activeThinking} isStreaming={true} />
                  </div>
                )}

                {/* Initial Live Thinking Beacon if activeThinking text is not yet streamed */}
                {isBusy && status === 'thinking' && !activeThinking && (
                  <div className="my-2.5 flex items-center space-x-3 rounded-2xl border border-ag-primary/35 bg-ag-primaryLight p-4 shadow-soft animate-in fade-in duration-200">
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-ag-panel border border-ag-primary/25 shadow-xs">
                      <Brain className="h-4 w-4 text-ag-primary animate-pulse" />
                    </div>
                    <div className="flex flex-col space-y-0.5">
                      <div className="flex items-center space-x-2">
                        <span className="font-semibold text-ag-textPrimary text-xs tracking-wide">
                          {t('chat.thinking.streaming')}
                        </span>
                        <span className="flex h-2 w-2 relative">
                          <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-ag-primary opacity-75" />
                          <span className="relative inline-flex rounded-full h-2 w-2 bg-ag-primary" />
                        </span>
                      </div>
                      <span className="text-[11px] text-ag-textSecondary font-mono">
                        {t('chat.thinking.beaconHint')}
                      </span>
                    </div>
                  </div>
                )}

                {/* Pending Approval Card */}
                {pendingApproval && (
                  <ApprovalCard
                    key={pendingApproval.id}
                    toolCall={pendingApproval}
                    onApprove={(toolCallId, approved, feedback) =>
                      approveTool(toolCallId, approved, feedback)
                    }
                  />
                )}

                {/* Interactive Question Prompt Card */}
                {pendingQuestion && (
                  <QuestionCard
                    key={pendingQuestion.toolCallId}
                    prompt={pendingQuestion}
                    onSubmit={(toolCallId, answers, customInput) =>
                      answerQuestion(toolCallId, answers, customInput)
                    }
                  />
                )}

                {/* Hierarchical Subagent Orchestration Live View */}
                <SubagentPanel />

                <div ref={messagesEndRef} />
              </>
            )}
          </div>
        </div>

        {messages.length > 0 && !isUserAtBottom && (
          <button
            type="button"
            data-testid="scroll-to-bottom-btn"
            aria-label={t('chat.navigation.scrollToBottom')}
            onClick={handleScrollToBottom}
            className="absolute bottom-3 right-6 z-20 flex items-center space-x-1.5 rounded-full border border-ag-border bg-ag-panel/95 px-3 py-1.5 text-xs font-medium text-ag-textPrimary shadow-card backdrop-blur-md hover:border-ag-primary/50 hover:text-ag-primary transition-all cursor-pointer"
          >
            <ArrowDown className="h-3.5 w-3.5" />
            <span>{t('chat.navigation.scrollToBottom')}</span>
          </button>
        )}
      </div>

      {/* Floating Bottom Prompt Composer */}
      <div className="p-4 bg-gradient-to-t from-ag-bg via-ag-bg/95 to-transparent">
        <div className="mx-auto w-[90%]">
          {/* Worktree Isolation Live Notification Banner */}
          {currentWorktree && currentWorktree.isWorktree && (
            <div className="mb-3 flex items-center justify-between rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2 text-xs shadow-soft animate-in fade-in duration-200">
              <div className="flex items-center space-x-2.5">
                <GitBranch className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                <div className="flex flex-col">
                  <span className="font-semibold text-ag-textPrimary">
                    {t('chat.worktree.bannerTitle')}
                  </span>
                  <span className="text-[11px] text-ag-textSecondary font-mono">
                    {t('chat.worktree.bannerBranch', {
                      branch: currentWorktree.branch || 'agent-worktree',
                    })}
                  </span>
                </div>
              </div>
              <div className="flex items-center space-x-2">
                <button
                  type="button"
                  data-testid="chat-worktree-review-btn"
                  onClick={() => openDiffReviewForTarget(currentWorktree.path || null)}
                  className="flex items-center space-x-1 px-2.5 py-1 rounded-lg border border-emerald-500/40 bg-ag-panel hover:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-medium transition-all shadow-xs cursor-pointer"
                  title={t('chat.worktree.reviewTitle')}
                >
                  <ShieldCheck className="h-3 w-3" />
                  <span>{t('chat.worktree.review')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => mergeWorktree(currentSessionId)}
                  disabled={isBusy}
                  className="flex items-center space-x-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-medium transition-all shadow-xs cursor-pointer disabled:opacity-50"
                  title={t('chat.worktree.mergeTitle')}
                >
                  <GitMerge className="h-3 w-3" />
                  <span>{t('chat.worktree.merge')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => discardWorktree(currentSessionId)}
                  disabled={isBusy}
                  className="flex items-center space-x-1 px-2.5 py-1 rounded-lg border border-ag-border bg-ag-panel hover:bg-rose-500/10 hover:border-rose-400 text-ag-textSecondary hover:text-rose-600 font-medium transition-all shadow-xs cursor-pointer disabled:opacity-50"
                  title={t('chat.worktree.discardTitle')}
                >
                  <Trash2 className="h-3 w-3" />
                  <span>{t('chat.worktree.discard')}</span>
                </button>
              </div>
            </div>
          )}

          <form
            onSubmit={handleSubmit}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            className={`relative flex flex-col rounded-2xl border bg-ag-panel shadow-soft p-3 transition-all duration-150 ${
              isDragging
                ? 'border-ag-primary ring-2 ring-ag-primary/30 bg-ag-primaryLight/20'
                : 'border-ag-border focus-within:border-ag-primary focus-within:ring-2 focus-within:ring-ag-primaryLight'
            }`}
          >
            {/* @ File Mention Palette */}
            {isAtPaletteOpen && (
              <div
                role="listbox"
                aria-label={t('chat.palettes.atAria')}
                data-testid="at-mention-palette"
                className="absolute bottom-full left-0 mb-2 w-96 max-w-full rounded-2xl border border-ag-border bg-ag-panel p-1.5 shadow-card z-30 backdrop-blur-md"
              >
                <div className="flex items-center justify-between px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-ag-textMuted border-b border-ag-border/60 mb-1">
                  <span>{t('chat.palettes.atTitle')}</span>
                  <span className="font-mono text-[10px] text-ag-primary">
                    {t('chat.palettes.atCount', { count: matchingAtMentions.length })}
                  </span>
                </div>
                <div className="max-h-60 overflow-y-auto space-y-1 custom-scrollbar">
                  {matchingAtMentions.map((item, idx) => {
                    const isSelected = idx === atActiveIndex;
                    return (
                      <button
                        key={item.path}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        onClick={() => handleSelectAtMention(item)}
                        onMouseEnter={() => setAtActiveIndex(idx)}
                        className={`w-full flex items-center justify-between gap-2.5 rounded-xl px-2.5 py-1.5 text-left transition-colors cursor-pointer border ${
                          isSelected
                            ? 'bg-ag-primaryLight/70 border-ag-primary/30'
                            : 'border-transparent hover:bg-ag-primaryLight/40'
                        }`}
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          {item.type === 'directory' ? (
                            <Folder className="h-3.5 w-3.5 text-amber-500 shrink-0" />
                          ) : (
                            <FileCode className="h-3.5 w-3.5 text-ag-primary shrink-0" />
                          )}
                          <div className="min-w-0">
                            <div className="font-mono text-xs font-semibold text-ag-textPrimary truncate">
                              {item.name}
                            </div>
                            <div className="font-mono text-[10.5px] text-ag-textMuted truncate">
                              {item.path}
                            </div>
                          </div>
                        </div>
                        <span className="shrink-0 rounded-md border border-ag-border bg-ag-sidebar px-1.5 py-0.5 font-mono text-[10px] text-ag-textMuted">
                          {item.type === 'directory'
                            ? t('chat.palettes.dirBadge')
                            : t('chat.palettes.fileBadge')}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Slash Command Palette */}
            {isSlashPaletteOpen && (
              <div
                role="listbox"
                aria-label={t('chat.palettes.slashAria')}
                data-testid="slash-command-palette"
                className="absolute bottom-full left-0 mb-2 w-96 max-w-full rounded-2xl border border-ag-border bg-ag-panel p-1.5 shadow-card z-30 backdrop-blur-md"
              >
                <div className="flex items-center justify-between px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-ag-textMuted border-b border-ag-border/60 mb-1">
                  <span>{t('chat.palettes.slashTitle')}</span>
                  <span className="font-mono text-[10px] text-ag-textMuted">
                    {t('chat.palettes.slashHint')}
                  </span>
                </div>
                <div className="max-h-64 overflow-y-auto space-y-1 custom-scrollbar">
                  {matchingSlashCommands.map((cmd, idx) => {
                    const isSelected = idx === slashActiveIndex;
                    return (
                      <button
                        key={cmd.id}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        onClick={cmd.onSelect}
                        onMouseEnter={() => setSlashActiveIndex(idx)}
                        className={`w-full flex items-center justify-between gap-3 rounded-xl px-2.5 py-2 text-left transition-colors cursor-pointer border ${
                          isSelected
                            ? 'bg-ag-primaryLight/60 border-ag-primary/30'
                            : 'border-transparent hover:bg-ag-primaryLight/40'
                        }`}
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          {cmd.icon}
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="font-mono text-xs font-semibold text-ag-primary">
                                {cmd.command}
                              </span>
                              {cmd.badge && (
                                <span className="rounded-md bg-ag-primaryLight px-1.5 py-0.2 text-[9.5px] font-semibold text-ag-primary border border-ag-primary/20">
                                  {cmd.badge}
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-ag-textSecondary truncate">
                              {cmd.description}
                            </div>
                          </div>
                        </div>
                        <span className="shrink-0 rounded-md border border-ag-border bg-ag-sidebar px-1.5 py-0.5 font-mono text-[10px] text-ag-textMuted">
                          {t('chat.palettes.slashKeyHint')}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Follow-up Message Queue Panel */}
            {sessionQueue.length > 0 && (
              <div
                data-testid="followup-queue-panel"
                className="mb-2 rounded-xl border border-ag-primary/30 bg-ag-primaryLight/40 p-2 text-xs space-y-1.5"
              >
                <div className="flex items-center justify-between px-1">
                  <span className="inline-flex items-center space-x-1.5 font-semibold text-ag-primary text-[11px]">
                    <ListOrdered className="h-3.5 w-3.5" />
                    <span>{t('chat.queue.panelTitle', { count: sessionQueue.length })}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => clearQueuedPrompts(currentSessionId)}
                    className="text-[10.5px] text-ag-textMuted hover:text-rose-600 transition-colors cursor-pointer"
                  >
                    {t('chat.queue.clearAll')}
                  </button>
                </div>
                <div className="space-y-1 max-h-36 overflow-y-auto custom-scrollbar">
                  {sessionQueue.map((item, idx) => {
                    const isEditingItem = editingQueueId === item.id;
                    return (
                      <div
                        key={item.id}
                        className="flex items-center justify-between gap-2 rounded-lg border border-ag-border bg-ag-panel px-2.5 py-1.5"
                      >
                        <span className="font-mono text-[10px] text-ag-textMuted shrink-0">
                          #{idx + 1}
                        </span>
                        {isEditingItem ? (
                          <div className="flex flex-1 items-center space-x-1.5 min-w-0">
                            <input
                              type="text"
                              autoFocus
                              value={editingQueueText}
                              onChange={(e) => setEditingQueueText(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  if (editingQueueText.trim()) {
                                    updateQueuedPrompt(currentSessionId, item.id, editingQueueText.trim());
                                  }
                                  setEditingQueueId(null);
                                } else if (e.key === 'Escape') {
                                  e.preventDefault();
                                  setEditingQueueId(null);
                                }
                              }}
                              className="flex-1 rounded border border-ag-primary bg-ag-bg px-2 py-0.5 text-xs text-ag-textPrimary outline-none"
                            />
                            <button
                              type="button"
                              onClick={() => {
                                if (editingQueueText.trim()) {
                                  updateQueuedPrompt(currentSessionId, item.id, editingQueueText.trim());
                                }
                                setEditingQueueId(null);
                              }}
                              aria-label={t('chat.queue.saveAria')}
                              className="p-0.5 text-emerald-600 hover:text-emerald-500 cursor-pointer"
                            >
                              <Check className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        ) : (
                          <span className="flex-1 truncate text-ag-textPrimary" title={item.prompt}>
                            {item.prompt ||
                              t('chat.queue.attachmentsCount', {
                                count: item.attachments?.length || 0,
                              })}
                          </span>
                        )}
                        <div className="flex items-center space-x-1 shrink-0">
                          {!isEditingItem && (
                            <button
                              type="button"
                              onClick={() => {
                                setEditingQueueId(item.id);
                                setEditingQueueText(item.prompt);
                              }}
                              aria-label={t('chat.queue.editAria')}
                              title={t('chat.queue.editAria')}
                              className="p-0.5 text-ag-textMuted hover:text-ag-primary transition-colors cursor-pointer"
                            >
                              <Edit2 className="h-3 w-3" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => removeQueuedPrompt(currentSessionId, item.id)}
                            aria-label={t('chat.queue.removeAria')}
                            title={t('chat.queue.removeAria')}
                            className="p-0.5 text-ag-textMuted hover:text-rose-500 transition-colors cursor-pointer"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Referenced Context Files Chips */}
            {referencedFiles.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 pb-2 mb-1 border-b border-ag-border/50">
                {referencedFiles.map((filePath) => {
                  const fileName = filePath.split('/').pop() || filePath;
                  return (
                    <div
                      key={filePath}
                      data-testid="referenced-file-chip"
                      title={filePath}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-ag-primary/30 bg-ag-primaryLight/60 px-2 py-0.5 text-[11px] text-ag-primary font-mono max-w-[240px]"
                    >
                      <FileCode className="h-3 w-3 shrink-0" />
                      <span className="truncate font-medium" title={filePath}>
                        @{fileName}
                      </span>
                      <button
                        type="button"
                        onClick={() => removeReferencedFile(filePath)}
                        aria-label={t('chat.composer.removeReferencedFileAria', { path: filePath })}
                        title={t('chat.composer.removeReferencedFileTitle')}
                        className="rounded-full p-0.5 hover:bg-ag-primary/20 text-ag-primary/80 hover:text-ag-primary transition-colors cursor-pointer"
                      >
                        <X className="h-2.5 w-2.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Subtle Swarm Mode Indicator Badge */}
            {isSwarmPrompt && (
              <div
                data-testid="swarm-mode-badge"
                className="mb-1.5 flex items-center justify-between rounded-xl border border-indigo-500/30 bg-indigo-500/10 px-2.5 py-1 text-[11px] text-indigo-700 dark:text-indigo-300"
              >
                <span className="inline-flex items-center gap-1.5 font-medium">
                  <Users className="h-3.5 w-3.5 text-indigo-500" />
                  <span>{t('chat.composer.swarmBadgeTitle')}</span>
                </span>
                <span className="font-mono text-[10px] text-indigo-600/80 dark:text-indigo-300/80">
                  {t('chat.composer.swarmBadgeHint')}
                </span>
              </div>
            )}

            {/* Hidden file input for uploading files */}
            <input
              ref={fileInputRef}
              type="file"
              multiple
              onChange={handleFileSelect}
              className="hidden"
              data-testid="chat-file-input"
            />

            {/* Attached files and pasted images preview row */}
            {attachments.length > 0 && (
              <div className="flex items-center gap-2 pb-2.5 mb-1 overflow-x-auto custom-scrollbar border-b border-ag-border/50">
                {attachments.map((att) => (
                  <div
                    key={att.id}
                    className="relative group shrink-0 flex items-center space-x-2 rounded-xl border border-ag-border bg-ag-sidebar/70 px-2.5 py-1.5 text-xs shadow-xs hover:border-ag-primary/40 transition-all"
                  >
                    {att.type.startsWith('image/') && att.dataUrl ? (
                      <div className="relative h-10 w-10 rounded-lg overflow-hidden border border-ag-border shrink-0 bg-ag-void">
                        <img
                          src={att.dataUrl}
                          alt={att.name}
                          className="h-full w-full object-cover"
                        />
                      </div>
                    ) : (
                      <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-ag-panel border border-ag-border shrink-0 text-ag-primary">
                        <FileText className="h-4 w-4" />
                      </div>
                    )}
                    <div className="flex flex-col max-w-[140px] pr-1.5">
                      <span className="text-[11.5px] font-medium text-ag-textPrimary truncate" title={att.name}>
                        {att.name}
                      </span>
                      <span className="text-[10px] text-ag-textMuted font-mono">
                        {formatFileSize(att.size)}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => removeAttachment(att.id)}
                      className="flex h-5 w-5 items-center justify-center rounded-full bg-ag-panel hover:bg-rose-500 hover:text-white text-ag-textMuted border border-ag-border transition-all cursor-pointer shadow-2xs"
                      title={t('chat.composer.removeAttachment')}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <textarea
              ref={textareaRef}
              rows={3}
              value={inputPrompt}
              onChange={(e) => {
                setSlashDismissed(false);
                setAtDismissed(false);
                setInputPrompt(e.target.value);
                setCursorPos(e.target.selectionStart ?? e.target.value.length);
              }}
              onClick={(e) => {
                setCursorPos(e.currentTarget.selectionStart ?? e.currentTarget.value.length);
              }}
              onKeyUp={(e) => {
                setCursorPos(e.currentTarget.selectionStart ?? e.currentTarget.value.length);
              }}
              onKeyDown={handleKeyDown}
              onPaste={handlePaste}
              placeholder={
                isBusy
                  ? t('chat.composer.busyPlaceholder')
                  : t('chat.composer.idlePlaceholder')
              }
              className="w-full resize-none bg-transparent p-2 text-sm text-ag-textPrimary placeholder-slate-400 outline-none font-sans leading-relaxed"
            />

            <div className="flex items-center justify-between pt-2 border-t border-ag-border/60 gap-3">
              <div className="flex items-center flex-wrap gap-x-2.5 gap-y-1.5 text-[11px] text-ag-textMuted font-mono min-w-0">
                {/* Plus button to upload file */}
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={isBusy}
                  className="flex items-center justify-center h-6 w-6 rounded-lg border border-ag-border bg-ag-sidebar/60 text-ag-textSecondary hover:text-ag-primary hover:border-ag-primary/50 hover:bg-ag-primaryLight transition-all cursor-pointer shrink-0 shadow-xs disabled:opacity-40"
                  title={t('chat.composer.uploadFileTitle')}
                  aria-label={t('chat.composer.uploadFileAria')}
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>

                <span className="text-ag-border shrink-0">•</span>

                {/* Skill Dropdown Menu */}
                <div className="shrink-0">
                  <SkillDropdown
                    onSelectPrompt={handleSelectPrompt}
                    disabled={isBusy}
                  />
                </div>

                <span className="text-ag-border shrink-0">•</span>

                <button
                  type="button"
                  onClick={() => setAutoApprove(!autoApprove)}
                  className={`flex items-center space-x-1.5 px-2.5 py-0.5 rounded-lg border text-[10.5px] font-medium transition-all cursor-pointer shrink-0 ${
                    autoApprove
                      ? 'border-ag-primary/40 bg-ag-primaryLight text-ag-primary shadow-soft font-semibold'
                      : 'border-ag-border bg-ag-sidebar/60 text-ag-textMuted hover:text-ag-textPrimary'
                  }`}
                  title={t('chat.composer.autoApproveTitle')}
                >
                  <Zap className={`h-3 w-3 ${autoApprove ? 'text-ag-primary fill-ag-primary/25' : 'text-ag-textMuted'}`} />
                  <span>
                    {autoApprove ? t('chat.composer.autoApproveOn') : t('chat.composer.autoApproveOff')}
                  </span>
                </button>

                <span className="text-ag-border shrink-0">•</span>

                <button
                  type="button"
                  onClick={() => setWorktreeIsolationEnabled(!worktreeIsolationEnabled)}
                  className={`flex items-center space-x-1.5 px-2.5 py-0.5 rounded-lg border text-[10.5px] font-medium transition-all cursor-pointer shrink-0 ${
                    worktreeIsolationEnabled
                      ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 shadow-soft font-semibold'
                      : 'border-ag-border bg-ag-sidebar/60 text-ag-textMuted hover:text-ag-textPrimary'
                  }`}
                  title={t('chat.composer.worktreeTitle')}
                >
                  <GitBranch className={`h-3 w-3 ${worktreeIsolationEnabled ? 'text-emerald-600 dark:text-emerald-400' : 'text-ag-textMuted'}`} />
                  <span>
                    {worktreeIsolationEnabled ? t('chat.composer.worktreeOn') : t('chat.composer.worktreeOff')}
                  </span>
                </button>

                <span className="text-ag-border shrink-0">•</span>

                <button
                  type="button"
                  onClick={() => setSubagentsEnabled(!subagentsEnabled)}
                  className={`flex items-center space-x-1.5 px-2.5 py-0.5 rounded-lg border text-[10.5px] font-medium transition-all cursor-pointer shrink-0 ${
                    subagentsEnabled
                      ? 'border-purple-500/50 bg-purple-500/15 text-purple-800 dark:text-purple-300 shadow-soft font-semibold'
                      : 'border-ag-border bg-ag-sidebar/60 text-ag-textMuted hover:text-ag-textPrimary'
                  }`}
                  title={t('chat.composer.subagentsTitle')}
                >
                  <Bot className={`h-3 w-3 ${subagentsEnabled ? 'text-purple-600 dark:text-purple-400' : 'text-ag-textMuted'}`} />
                  <span>
                    {subagentsEnabled ? t('chat.composer.subagentsOn') : t('chat.composer.subagentsOff')}
                  </span>
                </button>

                {subagentsEnabled && (
                  <button
                    type="button"
                    onClick={() => setStrictOrchestration(!strictOrchestration)}
                    className={`flex items-center space-x-1.5 px-2.5 py-0.5 rounded-lg border text-[10.5px] font-medium transition-all cursor-pointer shrink-0 ${
                      strictOrchestration
                        ? 'border-amber-500/50 bg-amber-500/15 text-amber-800 dark:text-amber-300 shadow-soft font-semibold'
                        : 'border-ag-border bg-ag-sidebar/60 text-ag-textMuted hover:text-ag-textPrimary'
                    }`}
                    title={t('chat.composer.strictOrchestrationTitle')}
                  >
                    <Layers className={`h-3 w-3 ${strictOrchestration ? 'text-amber-600 dark:text-amber-400' : 'text-ag-textMuted'}`} />
                    <span>
                      {strictOrchestration
                        ? t('chat.composer.strictOrchestrationOn')
                        : t('chat.composer.strictOrchestrationOff')}
                    </span>
                  </button>
                )}

                <span className="text-ag-border shrink-0">•</span>

                {/* Context 用量 (Context Usage) */}
                <div className="shrink-0">
                  <ContextUsageBadge
                    tokenUsage={tokenUsage}
                    messages={messages}
                    selectedProvider={selectedProvider}
                    selectedModel={selectedModel}
                    availableModels={availableModels}
                    customContextWindow={customContextWindow}
                  />
                </div>
              </div>

              <div className="flex items-center space-x-2.5 shrink-0 ml-auto">
                <BranchDropdown disabled={isBusy} />

                {isBusy ? (
                  <>
                    <button
                      type="submit"
                      disabled={!inputPrompt.trim() && attachments.length === 0 && referencedFiles.length === 0}
                      className="flex items-center space-x-1.5 rounded-xl bg-ag-primary px-3 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed shadow-soft transition-all cursor-pointer"
                    >
                      <ListOrdered className="h-3.5 w-3.5" />
                      <span>{t('chat.composer.enqueueShort')}</span>
                    </button>
                    <button
                      type="button"
                      onClick={cancelTask}
                      className="flex items-center space-x-1.5 rounded-xl border border-rose-300 bg-rose-50 px-4 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100 transition-all shadow-soft cursor-pointer"
                    >
                      <Square className="h-3 w-3 fill-rose-500 text-rose-500" />
                      <span>{t('chat.composer.stop')}</span>
                    </button>
                  </>
                ) : (
                  <button
                    type="submit"
                    disabled={!inputPrompt.trim() && attachments.length === 0 && referencedFiles.length === 0}
                    className="flex items-center space-x-2 rounded-xl bg-ag-primary px-5 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed shadow-soft transition-all duration-150 active:scale-98 cursor-pointer"
                  >
                    <span>{t('chat.composer.send')}</span>
                    <CornerDownLeft className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>
          </form>
        </div>
      </div>
    </main>
  );
};
