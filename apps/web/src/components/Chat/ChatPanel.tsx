import React, { useCallback, useEffect, useMemo, useRef, useState, memo } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  ArrowDown,
  Bot,
  Brain,
  CornerDownLeft,
  FileText,
  GitBranch,
  GitMerge,
  Layers,
  Plus,
  RotateCcw,
  Sparkles,
  Square,
  Trash2,
  Users,
  X,
  Zap,
} from 'lucide-react';
import type { AgentMode, ChatMessage, FileAttachment, LLMProviderType, ModelInfo, TokenUsage, ToolCallRequest } from '@harni/types';

const SLASH_COMMANDS = [
  {
    command: '/swarm',
    description: '啟動多代理人 Swarm 協作團隊',
    insertText: '/swarm ',
  },
] as const;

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
import { resolveModelContextWindow, formatTokenCount } from '../../utils/modelContext.js';
import { ApprovalCard } from './ApprovalCard.js';
import { QuestionCard } from './QuestionCard.js';
import { ChatMessageItem } from './ChatMessageItem.js';
import { SkillDropdown } from './SkillDropdown.js';
import { BranchDropdown } from './BranchDropdown.js';
import { SubagentPanel } from './SubagentPanel.js';
import { ThinkingAccordion } from './ThinkingAccordion.js';
import { CommandExecutionAccordion } from './CommandExecutionAccordion.js';
import { TurnAnchorRail } from './TurnAnchorRail.js';
import {
  extractTurnAnchors,
  groupMessagesIntoTurns,
  resolveActiveTurnIndex,
} from '../../utils/chatTurns.js';

// --- Welcome Card Component (Memoized) ---
interface WelcomeCardProps {
  onSelectPrompt: (prompt: string) => void;
}

const WelcomeCard: React.FC<WelcomeCardProps> = memo(({ onSelectPrompt }) => {
  const starterSkills = [
    { title: '🏗️ 專案架構審查 (Skill)', prompt: '請使用 architecture_audit 技能幫我分析專案結構、模組相依與資料流程說明' },
    { title: '🧪 執行測試套件 (Skill)', prompt: '請使用 run_test_suite 技能執行專案測試，並回報詳細結果' },
    { title: '🛡️ 全面代碼審查 (Skill)', prompt: '請使用 code_review 技能審查現有代碼的安全性、型別與最佳實踐' },
    { title: '📦 Git 智慧提交 (Skill)', prompt: '請使用 git_smart_commit 技能檢查當前 Git 異動並生成標準 Commit Message，不要執行測試' },
  ];

  return (
    <div className="flex flex-col items-center justify-center py-20 text-center select-none animate-in fade-in zoom-in-95 duration-200">
      <div className="relative flex h-16 w-16 items-center justify-center rounded-3xl bg-ag-primaryLight border border-ag-border text-ag-primary mb-4 shadow-soft">
        <Zap className="h-8 w-8 fill-ag-primary text-ag-primary" />
      </div>
      <h2 className="text-xl font-bold tracking-tight text-ag-textPrimary">
        Coding Agent Workspace
      </h2>
      <p className="text-sm text-ag-textSecondary mt-2 max-w-md leading-relaxed">
        全自主 Coding Agent。支援多輪代碼生成、檔案讀寫修改、CLI 終端執行與架構推理，為您提供護眼舒適的開發體驗。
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
  const liveModels = availableModels[selectedProvider] || [];
  const currentModelInfo = liveModels.find((m) => m.id === selectedModel);

  const maxContextWindow = useMemo(() => {
    return resolveModelContextWindow(selectedModel, selectedProvider, currentModelInfo, customContextWindow);
  }, [currentModelInfo, selectedModel, selectedProvider, customContextWindow]);

  const estimatedMessageTokens = useMemo(() => {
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
  }, [messages]);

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
      title={`Context 用量詳細資訊:\n• 當前 Context: ${totalContextTokens.toLocaleString()} tokens\n• 輸入 (Prompt): ${promptTokens.toLocaleString()} tokens\n• 輸出 (Completion): ${completionTokens.toLocaleString()} tokens\n• 模型上限 (Max Window): ${maxContextWindow.toLocaleString()} tokens\n• 使用率: ${usagePercent.toFixed(1)}%`}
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
        Context: <span className="font-semibold text-ag-textPrimary">{formatTokenCount(totalContextTokens)}</span> / {formatTokenCount(maxContextWindow)} ({usagePercent < 1 && usagePercent > 0 ? usagePercent.toFixed(1) : Math.round(usagePercent)}%)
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
  hasCheckpoint?: boolean;
  checkpointId?: string;
  isReverting?: boolean;
  onRollback?: () => void;
  onClear: () => void;
}

const ChatHeaderBar: React.FC<ChatHeaderBarProps> = memo(({
  selectedProvider,
  selectedModel,
  selectedMode,
  hasMessages,
  hasCheckpoint,
  checkpointId,
  isReverting,
  onRollback,
  onClear,
}) => {
  return (
    <div className="flex h-10 items-center justify-between border-b border-ag-border px-6 bg-ag-panel/70 text-xs select-none backdrop-blur-xs">
      <div className="flex items-center space-x-2 text-ag-textSecondary">
        <Sparkles className="h-3.5 w-3.5 text-amber-500" />
        <span className="font-semibold text-ag-textPrimary">
          {selectedProvider.toUpperCase()} / {selectedModel || 'Default Model'}
        </span>
        <span className="text-ag-border">|</span>
        <span className="capitalize font-mono text-[11px] text-ag-primary font-medium">
          {selectedMode} Mode
        </span>
      </div>

      <div className="flex items-center space-x-2.5">
        {hasCheckpoint && onRollback && (
          <button
            type="button"
            onClick={onRollback}
            disabled={isReverting}
            className="flex items-center space-x-1.5 px-2.5 py-1 rounded-lg border border-amber-300/80 bg-amber-500/10 hover:bg-amber-500/20 text-amber-800 dark:text-amber-300 text-[11px] font-medium transition-all cursor-pointer shadow-soft disabled:opacity-50"
            title={`一鍵還原工作區檔案至執行本次任務前狀態 (${checkpointId || ''})`}
          >
            <RotateCcw className={`h-3 w-3 ${isReverting ? 'animate-spin' : ''}`} />
            <span>{isReverting ? '還原中...' : '還原到本次任務前 (Rollback)'}</span>
          </button>
        )}

        {hasMessages && (
          <button
            type="button"
            onClick={onClear}
            className="text-[11px] text-ag-textMuted hover:text-rose-600 transition-colors cursor-pointer"
          >
            清空訊息 (Clear)
          </button>
        )}
      </div>
    </div>
  );
});

ChatHeaderBar.displayName = 'ChatHeaderBar';

// --- Main ChatPanel Component ---
export const ChatPanel: React.FC = () => {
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

  const customContextWindow = (selectedModel && modelContextWindows[selectedModel]) || contextWindow;

  const {
    setAutoApprove,
    sendPrompt,
    cancelTask,
    approveTool,
    answerQuestion,
    clearMessages,
    rollbackCheckpoint,
    mergeWorktree,
    discardWorktree,
    setWorktreeIsolationEnabled,
    setSubagentsEnabled,
    setStrictOrchestration,
  } = useAgentStore(
    useShallow((s) => ({
      setAutoApprove: s.setAutoApprove,
      sendPrompt: s.sendPrompt,
      cancelTask: s.cancelTask,
      approveTool: s.approveTool,
      answerQuestion: s.answerQuestion,
      clearMessages: s.clearMessages,
      rollbackCheckpoint: s.rollbackCheckpoint,
      mergeWorktree: s.mergeWorktree,
      discardWorktree: s.discardWorktree,
      setWorktreeIsolationEnabled: s.setWorktreeIsolationEnabled,
      setSubagentsEnabled: s.setSubagentsEnabled,
      setStrictOrchestration: s.setStrictOrchestration,
    }))
  );

  const currentWorktree = activeWorktrees[currentSessionId];
  const sessionCheckpoints = checkpoints.filter((c) => c.sessionId === currentSessionId);
  const latestCheckpoint = sessionCheckpoints[0];

  const [inputPrompt, setInputPrompt] = useState('');
  const [slashDismissed, setSlashDismissed] = useState(false);
  const [attachments, setAttachments] = useState<FileAttachment[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);

  const isBusy =
    status === 'thinking' ||
    status === 'executing_tool' ||
    status === 'streaming' ||
    status === 'testing';

  const trimmedLeadingPrompt = inputPrompt.trimStart();
  const isSwarmPrompt = /^\/swarm(?:\s|$)/i.test(trimmedLeadingPrompt);
  const matchingSlashCommands = useMemo(() => {
    if (!/^\/\S*$/.test(trimmedLeadingPrompt)) return [];
    const query = trimmedLeadingPrompt.toLowerCase();
    return SLASH_COMMANDS.filter((item) => item.command.startsWith(query));
  }, [trimmedLeadingPrompt]);
  const isSlashPaletteOpen = !isBusy && !slashDismissed && matchingSlashCommands.length > 0;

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
  }, []);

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

  // Reset navigation & scroll state when switching sessions
  useEffect(() => {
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
  }, []);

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
  }, [messages.length, lastMsgContent, hasThinking, pendingApproval, status, turns.length]);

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
              : `貼上圖片_${new Date().toLocaleTimeString('zh-TW', { hour12: false }).replace(/:/g, '')}.png`,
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
  }, []);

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
  }, []);

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
  }, []);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      processFiles(e.dataTransfer.files);
    }
  }, [processFiles]);

  const handleSelectSlashCommand = useCallback((insertText: string) => {
    setSlashDismissed(true);
    setInputPrompt(insertText);
    textareaRef.current?.focus();
  }, []);

  const handleSubmit = useCallback((e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if ((!inputPrompt.trim() && attachments.length === 0) || isBusy) return;

    isUserAtBottomRef.current = true;
    setIsUserAtBottom(true);
    const isSwarm = /^\/swarm(?:\s|$)/i.test(inputPrompt.trimStart());
    if (isSwarm) {
      sendPrompt(inputPrompt, undefined, attachments, { subagentsEnabled: true });
    } else {
      sendPrompt(inputPrompt, undefined, attachments);
    }
    setInputPrompt('');
    setSlashDismissed(false);
    setAttachments([]);
  }, [inputPrompt, attachments, isBusy, sendPrompt]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (isSlashPaletteOpen && matchingSlashCommands.length > 0) {
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
        e.preventDefault();
        handleSelectSlashCommand(matchingSlashCommands[0].insertText);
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
  }, []);

  return (
    <main className="flex h-full flex-1 flex-col bg-ag-bg relative overflow-hidden">
      {/* Top Banner / Breadcrumb */}
      <ChatHeaderBar
        selectedProvider={selectedProvider}
        selectedModel={selectedModel}
        selectedMode={selectedMode}
        hasMessages={messages.length > 0}
        hasCheckpoint={!!latestCheckpoint && !isBusy}
        checkpointId={latestCheckpoint?.id}
        isReverting={isRevertingCheckpoint}
        onRollback={() => rollbackCheckpoint(currentSessionId, latestCheckpoint?.id)}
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
                          AI 思考與推理中 (Reasoning)...
                        </span>
                        <span className="flex h-2 w-2 relative">
                          <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-ag-primary opacity-75" />
                          <span className="relative inline-flex rounded-full h-2 w-2 bg-ag-primary" />
                        </span>
                      </div>
                      <span className="text-[11px] text-ag-textSecondary font-mono">
                        Agent 正在分析上下文與構思方案...
                      </span>
                    </div>
                  </div>
                )}

                {/* Pending Approval Card */}
                {pendingApproval && (
                  <ApprovalCard
                    toolCall={pendingApproval}
                    onApprove={(toolCallId, approved, feedback) =>
                      approveTool(toolCallId, approved, feedback)
                    }
                  />
                )}

                {/* Interactive Question Prompt Card */}
                {pendingQuestion && (
                  <QuestionCard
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
            aria-label="回到底部"
            onClick={handleScrollToBottom}
            className="absolute bottom-3 right-6 z-20 flex items-center space-x-1.5 rounded-full border border-ag-border bg-ag-panel/95 px-3 py-1.5 text-xs font-medium text-ag-textPrimary shadow-card backdrop-blur-md hover:border-ag-primary/50 hover:text-ag-primary transition-all cursor-pointer"
          >
            <ArrowDown className="h-3.5 w-3.5" />
            <span>回到底部</span>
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
                    Worktree 隔離環境中作業
                  </span>
                  <span className="text-[11px] text-ag-textSecondary font-mono">
                    分支: {currentWorktree.branch || 'agent-worktree'} (不影響主工作區)
                  </span>
                </div>
              </div>
              <div className="flex items-center space-x-2">
                <button
                  type="button"
                  onClick={() => mergeWorktree(currentSessionId)}
                  disabled={isBusy}
                  className="flex items-center space-x-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-medium transition-all shadow-xs cursor-pointer disabled:opacity-50"
                  title="將 Worktree 中的變更合併回主工作目錄"
                >
                  <GitMerge className="h-3 w-3" />
                  <span>合併 (Merge)</span>
                </button>
                <button
                  type="button"
                  onClick={() => discardWorktree(currentSessionId)}
                  disabled={isBusy}
                  className="flex items-center space-x-1 px-2.5 py-1 rounded-lg border border-ag-border bg-ag-panel hover:bg-rose-500/10 hover:border-rose-400 text-ag-textSecondary hover:text-rose-600 font-medium transition-all shadow-xs cursor-pointer disabled:opacity-50"
                  title="放棄 Worktree 分支並移除，不影響主目錄"
                >
                  <Trash2 className="h-3 w-3" />
                  <span>放棄 (Discard)</span>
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
            {/* Slash Command Palette */}
            {isSlashPaletteOpen && (
              <div
                role="listbox"
                aria-label="Slash 指令選單"
                data-testid="slash-command-palette"
                className="absolute bottom-full left-0 mb-2 w-80 max-w-full rounded-2xl border border-ag-border bg-ag-panel p-1.5 shadow-card z-30 backdrop-blur-md"
              >
                <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-ag-textMuted border-b border-ag-border/60 mb-1">
                  Slash 指令
                </div>
                {matchingSlashCommands.map((cmd) => (
                  <button
                    key={cmd.command}
                    type="button"
                    role="option"
                    aria-selected="true"
                    onClick={() => handleSelectSlashCommand(cmd.insertText)}
                    className="w-full flex items-center justify-between gap-3 rounded-xl px-2.5 py-2 text-left hover:bg-ag-primaryLight/70 bg-ag-primaryLight/40 border border-ag-primary/25 transition-colors cursor-pointer"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <Users className="h-3.5 w-3.5 text-indigo-500 shrink-0" />
                      <div className="min-w-0">
                        <div className="font-mono text-xs font-semibold text-ag-primary">
                          {cmd.command}
                        </div>
                        <div className="text-[11px] text-ag-textSecondary truncate">
                          {cmd.description}
                        </div>
                      </div>
                    </div>
                    <span className="shrink-0 rounded-md border border-ag-border bg-ag-sidebar px-1.5 py-0.5 font-mono text-[10px] text-ag-textMuted">
                      Tab / Enter
                    </span>
                  </button>
                ))}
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
                  <span>Swarm 多代理人協作模式</span>
                </span>
                <span className="font-mono text-[10px] text-indigo-600/80 dark:text-indigo-300/80">
                  自動啟用 Subagents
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
                      title="移除附件"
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
                setInputPrompt(e.target.value);
              }}
              onKeyDown={handleKeyDown}
              onPaste={handlePaste}
              placeholder={
                isBusy
                  ? 'Agent 正在推理或執行工具中...'
                  : '輸入指令、代碼重構要求或問題 (可貼上剪貼簿圖片，Enter 發送，Shift+Enter 換行)...'
              }
              disabled={isBusy}
              className="w-full resize-none bg-transparent p-2 text-sm text-ag-textPrimary placeholder-slate-400 outline-none disabled:opacity-40 font-sans leading-relaxed"
            />

            <div className="flex items-center justify-between pt-2 border-t border-ag-border/60 gap-3">
              <div className="flex items-center flex-wrap gap-x-2.5 gap-y-1.5 text-[11px] text-ag-textMuted font-mono min-w-0">
                {/* Plus button to upload file */}
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={isBusy}
                  className="flex items-center justify-center h-6 w-6 rounded-lg border border-ag-border bg-ag-sidebar/60 text-ag-textSecondary hover:text-ag-primary hover:border-ag-primary/50 hover:bg-ag-primaryLight transition-all cursor-pointer shrink-0 shadow-xs disabled:opacity-40"
                  title="上傳檔案或圖片 (可選多檔案，支援圖片與代碼文檔)"
                  aria-label="上傳檔案"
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
                  title="切換是否自動審批所有操作 (包含終端指令)"
                >
                  <Zap className={`h-3 w-3 ${autoApprove ? 'text-ag-primary fill-ag-primary/25' : 'text-ag-textMuted'}`} />
                  <span>{autoApprove ? '⚡ 全自動審批 (All Approve)' : '手動審批 (Ask on Action)'}</span>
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
                  title="切換是否在獨立的 Git Worktree 隔離目錄中作業，完成後再合併回主工作目錄"
                >
                  <GitBranch className={`h-3 w-3 ${worktreeIsolationEnabled ? 'text-emerald-600 dark:text-emerald-400' : 'text-ag-textMuted'}`} />
                  <span>{worktreeIsolationEnabled ? '🌿 Worktree 隔離' : '主目錄直作'}</span>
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
                  title="切換是否啟用多子代理人 (Subagents) 並行調度與任務拆解"
                >
                  <Bot className={`h-3 w-3 ${subagentsEnabled ? 'text-purple-600 dark:text-purple-400' : 'text-ag-textMuted'}`} />
                  <span>{subagentsEnabled ? '🤖 Subagents 開啟' : '單一 Agent'}</span>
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
                    title="強制調度模式：開啟後主代理人只負責規劃協調，所有讀寫與執行指令強制派發給 Researcher / Coder / Reviewer"
                  >
                    <Layers className={`h-3 w-3 ${strictOrchestration ? 'text-amber-600 dark:text-amber-400' : 'text-ag-textMuted'}`} />
                    <span>{strictOrchestration ? '🎯 強制調度' : '彈性調度'}</span>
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
                  <button
                    type="button"
                    onClick={cancelTask}
                    className="flex items-center space-x-1.5 rounded-xl border border-rose-300 bg-rose-50 px-4 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100 transition-all shadow-soft cursor-pointer"
                  >
                    <Square className="h-3 w-3 fill-rose-500 text-rose-500" />
                    <span>停止</span>
                  </button>
                ) : (
                  <button
                    type="submit"
                    disabled={!inputPrompt.trim() && attachments.length === 0}
                    className="flex items-center space-x-2 rounded-xl bg-ag-primary px-5 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed shadow-soft transition-all duration-150 active:scale-98 cursor-pointer"
                  >
                    <span>發送</span>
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
