import type { StateCreator } from 'zustand';
import {
  normalizeAgentMode,
  type AgentStatus,
  type ChatMessage,
  type ScheduleInfo,
  type ServerMessage,
  type SessionChangedFile,
  type SwarmBoardState,
  type WorkspaceFolder,
} from '@harni/types';
import type { AgentStoreState, WorkspaceSlice } from '../types.js';
import {
  apiFetch,
  cleanChangedFilePath,
  deleteFolderFromDB,
  generateClientId,
  getInitialSavedProviderAndModel,
  getServerAuthToken,
  loadSavedFolders,
  loadSavedSessions,
  persistGoogleAuthMetadata,
  saveFoldersToStorage,
  saveSessionsToStorage,
  saveSubagentsToStorage,
  syncFoldersToDB,
  syncSessionToDB,
} from '../utils.js';
import { redactUrlToken } from '../../utils/url.js';
import { isRateLimitError, parseClientRateLimit } from '../../utils/rateLimit.js';
import { sendDesktopNotification } from '../../utils/notifications.js';
import { t } from '../../i18n/index.js';

const { savedProvider, savedModel } = getInitialSavedProviderAndModel();
const savedMode = normalizeAgentMode(localStorage.getItem('harni_web_mode'));
const initialFolders = loadSavedFolders();
const defaultFolderId = initialFolders[0]?.id || 'folder_default';
const initialSessionsData = loadSavedSessions(savedMode, defaultFolderId, savedProvider, savedModel);

// --- Stream Buffering Helpers to eliminate V8 GC churn & Chrome high-frequency DOM/state thrashing ---
let thinkingBuffer = new Map<string, string>();
let thinkingFlushTimer: ReturnType<typeof setTimeout> | null = null;

let tokenBuffer = new Map<string, string>();
let tokenFlushTimer: ReturnType<typeof setTimeout> | null = null;

interface SubagentTokenDelta {
  text: string;
  thinking: string;
}

let subagentTokenBuffer = new Map<string, Map<string, SubagentTokenDelta>>();
let subagentTokenFlushTimer: ReturnType<typeof setTimeout> | null = null;

export function flushThinkingBuffer(
  get: () => AgentStoreState,
  set: (partial: Partial<AgentStoreState> | ((state: AgentStoreState) => Partial<AgentStoreState>)) => void,
): void {
  if (thinkingFlushTimer) {
    clearTimeout(thinkingFlushTimer);
    thinkingFlushTimer = null;
  }
  if (thinkingBuffer.size === 0) return;

  const currentBuffer = thinkingBuffer;
  thinkingBuffer = new Map<string, string>();

  const { sessions, currentSessionId } = get();
  let updatedCurrentThinking: string | null = null;

  const updatedSessions = sessions.map((s) => {
    const chunk = currentBuffer.get(s.id);
    if (chunk) {
      const newThinking = (s.activeThinking || '') + chunk;
      if (s.id === currentSessionId) {
        updatedCurrentThinking = newThinking;
      }
      return {
        ...s,
        activeThinking: newThinking,
        status: 'thinking' as AgentStatus,
        updatedAt: Date.now(),
      };
    }
    return s;
  });

  if (updatedCurrentThinking !== null) {
    set({
      activeThinking: updatedCurrentThinking,
      status: 'thinking',
      sessions: updatedSessions,
    });
  } else {
    set({ sessions: updatedSessions });
  }
}

export function flushTokenBuffer(
  get: () => AgentStoreState,
  set: (partial: Partial<AgentStoreState> | ((state: AgentStoreState) => Partial<AgentStoreState>)) => void,
): void {
  if (tokenFlushTimer) {
    clearTimeout(tokenFlushTimer);
    tokenFlushTimer = null;
  }
  if (tokenBuffer.size === 0) return;

  const currentTokens = tokenBuffer;
  tokenBuffer = new Map<string, string>();
  const sessionIds = Array.from(currentTokens.keys());

  const { sessions, currentSessionId } = get();
  let updatedMessages: ChatMessage[] | null = null;

  const updatedSessions = sessions.map((s) => {
    const appendedText = currentTokens.get(s.id);
    if (appendedText) {
      const sMessages = [...(s.messages || [])];
      const last = sMessages[sMessages.length - 1];
      if (last && last.role === 'assistant') {
        sMessages[sMessages.length - 1] = {
          ...last,
          content: (last.content || '') + appendedText,
        };
      } else {
        sMessages.push({
          id: `asst_${Date.now()}`,
          role: 'assistant',
          content: appendedText,
          timestamp: Date.now(),
        });
      }
      if (s.id === currentSessionId) {
        updatedMessages = sMessages;
      }
      return {
        ...s,
        messages: sMessages,
        messageCount: sMessages.length,
        status: 'streaming' as AgentStatus,
        updatedAt: Date.now(),
      };
    }
    return s;
  });

  if (updatedMessages) {
    set({
      messages: updatedMessages,
      sessions: updatedSessions,
      status: 'streaming',
    });
  } else {
    set({ sessions: updatedSessions });
  }

  saveSessionsToStorage(updatedSessions);
  for (const sId of sessionIds) {
    const targetSession = updatedSessions.find((s) => s.id === sId);
    if (targetSession) syncSessionToDB(targetSession);
  }
}

export function flushSubagentTokenBuffer(
  get: () => AgentStoreState,
  set: (partial: Partial<AgentStoreState> | ((state: AgentStoreState) => Partial<AgentStoreState>)) => void,
): void {
  if (subagentTokenFlushTimer) {
    clearTimeout(subagentTokenFlushTimer);
    subagentTokenFlushTimer = null;
  }
  if (subagentTokenBuffer.size === 0) return;

  const pendingBySession = subagentTokenBuffer;
  subagentTokenBuffer = new Map<string, Map<string, SubagentTokenDelta>>();

  const { subagents } = get();
  let changed = false;
  const nextSubagents = { ...subagents };
  const now = Date.now();

  for (const [sid, deltas] of pendingBySession.entries()) {
    const existing = nextSubagents[sid];
    if (!existing || existing.length === 0) continue;

    let sessionChanged = false;
    const updatedList = existing.map((s) => {
      const delta = deltas.get(s.id);
      if (!delta || (!delta.text && !delta.thinking)) return s;
      sessionChanged = true;
      return {
        ...s,
        ...(delta.thinking ? { streamingThinking: (s.streamingThinking || '') + delta.thinking } : {}),
        ...(delta.text ? { streamingText: (s.streamingText || '') + delta.text } : {}),
        updatedAt: now,
      };
    });

    if (sessionChanged) {
      nextSubagents[sid] = updatedList;
      changed = true;
    }
  }

  if (changed) {
    set({ subagents: nextSubagents });
  }
}

export function flushAllStreamBuffers(
  get: () => AgentStoreState,
  set: (partial: Partial<AgentStoreState> | ((state: AgentStoreState) => Partial<AgentStoreState>)) => void,
): void {
  flushThinkingBuffer(get, set);
  flushTokenBuffer(get, set);
  flushSubagentTokenBuffer(get, set);
}

export const MAX_SESSION_CHANGED_FILES = 100;
export const MAX_CACHED_DIFF_ENTRIES_PER_SESSION = 20;
export const MAX_CACHED_DIFF_TOTAL_CHARS = 400_000;

export function upsertChangedFiles(
  existing: SessionChangedFile[],
  incoming: SessionChangedFile[],
): SessionChangedFile[] {
  const byPath = new Map<string, SessionChangedFile>();
  for (const item of existing) {
    byPath.set(item.path, item);
  }
  for (const item of incoming) {
    const prev = byPath.get(item.path);
    byPath.set(item.path, {
      ...prev,
      ...item,
      diff: item.diff ?? prev?.diff,
      subagentId: item.subagentId ?? prev?.subagentId,
      subagentRole: item.subagentRole ?? prev?.subagentRole,
    });
  }
  const sorted = Array.from(byPath.values())
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_SESSION_CHANGED_FILES);

  let diffCount = 0;
  let totalDiffChars = 0;
  return sorted.map((item) => {
    if (!item.diff) {
      return item;
    }
    const entryChars =
      (item.diff.originalContent?.length ?? 0) + (item.diff.newContent?.length ?? 0);
    if (
      diffCount >= MAX_CACHED_DIFF_ENTRIES_PER_SESSION ||
      totalDiffChars + entryChars > MAX_CACHED_DIFF_TOTAL_CHARS
    ) {
      const { diff: _diff, ...meta } = item;
      return meta;
    }
    diffCount += 1;
    totalDiffChars += entryChars;
    return item;
  });
}

export function resolveTargetWorkspaceRoot(
  get: () => AgentStoreState,
  explicitRoot?: string,
): string | undefined {
  const { folders, activeFolderId, workspaceInfo, sessions, currentSessionId } = get();
  const currentSession = sessions.find((s) => s.id === currentSessionId);
  const targetFolderId = currentSession?.folderId || activeFolderId;
  const currentFolder = folders.find((f) => f.id === targetFolderId);
  return explicitRoot || currentFolder?.path || workspaceInfo?.rootPath;
}

let wsReconnectTimer: ReturnType<typeof setTimeout> | null = null;
let wsReconnectAttempt = 0;
let fetchCheckpointsSeq = 0;
let fetchBranchesSeq = 0;

function clearWsReconnectTimer(): void {
  if (wsReconnectTimer !== null) {
    clearTimeout(wsReconnectTimer);
    wsReconnectTimer = null;
  }
}

export const createWorkspaceSlice: StateCreator<AgentStoreState, [], [], WorkspaceSlice> = (set, get) => ({
  connected: false,
  folders: initialFolders,
  activeFolderId: initialSessionsData.activeFolderId,
  fileTree: [],
  workspaceInfo: null,
  activeFile: null,
  activeDiff: null,
  isDocumentViewerOpen: false,
  documentViewerWidth: 50,
  drawerActiveTab: 'editor',
  mcpApps: [],
  isLoadingMcpApps: false,
  activeGlobalMcpAppId: null,
  activeAuxMcpApp: null,
  isDiffReviewOpen: false,
  diffReviewTargetPath: null,
  isCommandPaletteOpen: false,
  skills: [],
  isLoadingSkills: false,
  fileDiagnostics: {},
  checkpoints: [],
  branches: [],
  currentBranch: '',
  isLoadingBranches: false,
  isSwitchingBranch: false,
  activeWorktrees: {},
  isRevertingCheckpoint: false,
  ws: null,
  onTerminalDataCallback: null,

  connect: (url, options) => {
    if (!options?.isReconnect) {
      get().initFromDB();
      get().fetchGoogleAuthStatus();
      get().fetchCredentials();
      get().fetchModels();
      get().fetchSkills();
      get().fetchMcpApps();
      get().fetchCheckpoints();
      get().fetchBranches();
    }

    clearWsReconnectTimer();
    const existingWs = get().ws;
    if (
      existingWs &&
      (existingWs.readyState === WebSocket.OPEN || existingWs.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }

    const token = get().serverAuthToken || getServerAuthToken();
    const tokenQuery = token ? `?token=${encodeURIComponent(token)}` : '';
    const wsUrl =
      url ||
      (window.location.protocol === 'https:'
        ? `wss://${window.location.host}/ws${tokenQuery}`
        : `ws://${window.location.hostname}:3001/ws${tokenQuery}`);

    const ws = new WebSocket(wsUrl);

    ws.onopen = () => {
      wsReconnectAttempt = 0;
      clearWsReconnectTimer();
      set({ connected: true, ws });
      console.log('[WS Client] Connected to server at', redactUrlToken(wsUrl));
      const { currentSessionId, sessions } = get();
      const idsToSubscribe = new Set<string>();
      if (currentSessionId) idsToSubscribe.add(currentSessionId);
      for (const s of sessions) {
        if (s?.id) idsToSubscribe.add(s.id);
      }
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(
          JSON.stringify({
            type: 'locale:set',
            payload: { locale: get().locale },
          }),
        );
        for (const sid of idsToSubscribe) {
          ws.send(
            JSON.stringify({
              type: 'session:subscribe',
              payload: { sessionId: sid },
            }),
          );
        }
      }
    };

    ws.onclose = () => {
      flushAllStreamBuffers(get, set);
      set({ connected: false, ws: null });
      clearWsReconnectTimer();
      const delayMs = Math.min(30_000, 3000 * Math.pow(2, wsReconnectAttempt));
      wsReconnectAttempt = Math.min(wsReconnectAttempt + 1, 4);
      console.log(`[WS Client] Disconnected from server. Reconnecting in ${delayMs}ms...`);
      wsReconnectTimer = setTimeout(() => {
        wsReconnectTimer = null;
        get().connect(url, { isReconnect: true });
      }, delayMs);
    };

    ws.onerror = (err) => {
      console.error('[WS Client] WebSocket Error:', err);
    };

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data) as ServerMessage;
        // If a non-streaming message arrives, flush any pending stream buffers immediately
        if (
          msg.type !== 'chat:thinking' &&
          msg.type !== 'chat:token' &&
          msg.type !== 'subagent:token'
        ) {
          flushAllStreamBuffers(get, set);
        }
        switch (msg.type) {
          case 'task:status': {
            const { sessions, currentSessionId } = get();
            const targetSessionId = msg.payload.sessionId || currentSessionId;
            const newStatus = msg.payload.status;
            const prevSession = sessions.find((s) => s.id === targetSessionId);
            const prevStatus =
              prevSession?.status ?? (targetSessionId === currentSessionId ? get().status : undefined);
            const wasBusy =
              prevStatus === 'thinking' ||
              prevStatus === 'streaming' ||
              prevStatus === 'executing_tool' ||
              prevStatus === 'testing';

            const isDone =
              newStatus === 'completed' ||
              newStatus === 'error' ||
              newStatus === 'cancelled';

            const updatedSessions = sessions.map((s) =>
              s.id === targetSessionId
                ? {
                    ...s,
                    status: newStatus,
                    activeThinking: isDone ? '' : s.activeThinking,
                    pendingApproval: isDone ? null : s.pendingApproval,
                    pendingQuestion: isDone ? null : s.pendingQuestion,
                    updatedAt: Date.now(),
                  }
                : s,
            );

            if (targetSessionId === currentSessionId) {
              set({
                status: newStatus,
                activeThinking: isDone ? '' : get().activeThinking,
                pendingApproval: isDone ? null : get().pendingApproval,
                pendingQuestion: isDone ? null : get().pendingQuestion,
                sessions: updatedSessions,
              });
            } else {
              set({ sessions: updatedSessions });
            }
            saveSessionsToStorage(updatedSessions);
            const targetSession = updatedSessions.find((s) => s.id === targetSessionId);
            if (targetSession) syncSessionToDB(targetSession);

            if (wasBusy && (newStatus === 'completed' || newStatus === 'error')) {
              const sessionTitle =
                targetSession?.title ||
                prevSession?.title ||
                t('notifications.desktop.currentSessionFallback');
              sendDesktopNotification({
                title:
                  newStatus === 'completed'
                    ? t('notifications.desktop.taskCompletedTitle')
                    : t('notifications.desktop.taskErrorTitle'),
                body: sessionTitle,
                tag: `task-${targetSessionId}`,
                kind: newStatus === 'completed' ? 'completed' : 'error',
                enabled: get().notificationsEnabled,
                soundEnabled: get().notificationSoundEnabled,
                onlyWhenHidden: get().notifyOnlyWhenHidden,
                onClick: () => {
                  get().switchSession(targetSessionId);
                  get().setActiveWorkspaceView('chat');
                },
              });
            }

            if (newStatus === 'completed') {
              const queued = get().queuedPrompts[targetSessionId];
              if (queued && queued.length > 0) {
                get().flushNextQueuedPrompt(targetSessionId);
              }
            }
            break;
          }

          case 'task:state': {
            const { sessions, currentSessionId } = get();
            const targetSessionId = msg.payload.sessionId || currentSessionId;
            const updatedMessages = msg.payload.messages || [];
            const targetSessionPrev = sessions.find((s) => s.id === targetSessionId);
            const resolvedStatus = msg.payload.status ?? targetSessionPrev?.status ?? 'idle';
            const clearApproval = resolvedStatus !== 'waiting_approval';
            const clearQuestion = resolvedStatus !== 'waiting_user_input';
            const clearThinking =
              resolvedStatus === 'idle' ||
              resolvedStatus === 'completed' ||
              resolvedStatus === 'error' ||
              resolvedStatus === 'cancelled';

            const updatedSessions = sessions.map((s) =>
              s.id === targetSessionId
                ? {
                    ...s,
                    messages: updatedMessages.length > 0 ? updatedMessages : s.messages,
                    messageCount: updatedMessages.length > 0 ? updatedMessages.length : s.messageCount,
                    tokenUsage: msg.payload.tokenUsage || s.tokenUsage,
                    usageBreakdown: msg.payload.usageBreakdown || s.usageBreakdown,
                    status: msg.payload.status || s.status,
                    pendingApproval: clearApproval ? null : s.pendingApproval,
                    pendingQuestion: clearQuestion ? null : s.pendingQuestion,
                    activeThinking: clearThinking ? '' : s.activeThinking,
                    updatedAt: Date.now(),
                  }
                : s,
            );

            if (targetSessionId === currentSessionId) {
              set({
                ...(updatedMessages.length > 0 ? { messages: updatedMessages } : {}),
                sessions: updatedSessions,
                tokenUsage: msg.payload.tokenUsage,
                usageBreakdown: msg.payload.usageBreakdown ?? get().usageBreakdown,
                status: msg.payload.status,
                pendingApproval: clearApproval ? null : get().pendingApproval,
                pendingQuestion: clearQuestion ? null : get().pendingQuestion,
                activeThinking: clearThinking ? '' : get().activeThinking,
              });
            } else {
              set({ sessions: updatedSessions });
            }

            saveSessionsToStorage(updatedSessions);
            const targetSession = updatedSessions.find((s) => s.id === targetSessionId);
            if (targetSession) syncSessionToDB(targetSession);

            if (Array.isArray(msg.payload.subagents) && msg.payload.subagents.length > 0) {
              const updatedSubagents = {
                ...get().subagents,
                [targetSessionId]: msg.payload.subagents,
              };
              set({ subagents: updatedSubagents });
              saveSubagentsToStorage(updatedSubagents);
            }
            break;
          }

          case 'chat:token': {
            const targetSessionId = msg.payload.sessionId || get().currentSessionId;
            // If there is pending thinking text for this session, flush it first to preserve ordering
            if (thinkingBuffer.has(targetSessionId)) {
              flushThinkingBuffer(get, set);
            }
            tokenBuffer.set(
              targetSessionId,
              (tokenBuffer.get(targetSessionId) || '') + msg.payload.text,
            );

            // Batch stream token updates to ~50ms window to eliminate V8 GC churn and continuous React/DOM reflows
            if (!tokenFlushTimer) {
              tokenFlushTimer = setTimeout(() => {
                flushTokenBuffer(get, set);
              }, 50);
            }
            break;
          }

          case 'chat:thinking': {
            const targetSessionId = msg.payload.sessionId || get().currentSessionId;
            thinkingBuffer.set(
              targetSessionId,
              (thinkingBuffer.get(targetSessionId) || '') + msg.payload.thought,
            );

            // Batch stream thinking updates to ~50ms window (~20fps instead of 80fps+)
            if (!thinkingFlushTimer) {
              thinkingFlushTimer = setTimeout(() => {
                flushThinkingBuffer(get, set);
              }, 50);
            }
            break;
          }

          case 'question:ask': {
            const { sessions, currentSessionId } = get();
            const targetSessionId = msg.payload.sessionId || currentSessionId;
            const targetSession = sessions.find((s) => s.id === targetSessionId);
            const sessionTitle =
              targetSession?.title || t('notifications.desktop.currentSessionFallback');

            const updatedSessions = sessions.map((s) =>
              s.id === targetSessionId
                ? { ...s, pendingQuestion: msg.payload, status: 'waiting_user_input' as AgentStatus }
                : s,
            );
            if (targetSessionId === currentSessionId) {
              set({
                pendingQuestion: msg.payload,
                status: 'waiting_user_input',
                sessions: updatedSessions,
              });
            } else {
              set({ sessions: updatedSessions });
            }

            sendDesktopNotification({
              title: t('notifications.desktop.questionTitle'),
              body: t('notifications.desktop.questionBody', {
                question: msg.payload.question,
                sessionTitle,
              }),
              tag: `question-${msg.payload.toolCallId || targetSessionId}`,
              kind: 'attention',
              enabled: get().notificationsEnabled,
              soundEnabled: get().notificationSoundEnabled,
              onlyWhenHidden: get().notifyOnlyWhenHidden,
              onClick: () => {
                get().switchSession(targetSessionId);
                get().setActiveWorkspaceView('chat');
              },
            });
            break;
          }

          case 'tool:request': {
            const { sessions, currentSessionId } = get();
            const targetSessionId = msg.payload.sessionId || currentSessionId;

            if (msg.payload.requiresApproval) {
              const targetSession = sessions.find((s) => s.id === targetSessionId);
              const sessionTitle =
                targetSession?.title || t('notifications.desktop.currentSessionFallback');
              const updatedSessions = sessions.map((s) =>
                s.id === targetSessionId
                  ? { ...s, pendingApproval: msg.payload, status: 'waiting_approval' as AgentStatus }
                  : s,
              );
              if (targetSessionId === currentSessionId) {
                set({
                  pendingApproval: msg.payload,
                  status: 'waiting_approval',
                  sessions: updatedSessions,
                });
              } else {
                set({ sessions: updatedSessions });
              }

              sendDesktopNotification({
                title: t('notifications.desktop.toolApprovalTitle'),
                body: t('notifications.desktop.toolApprovalBody', {
                  toolName: msg.payload.name,
                  sessionTitle,
                }),
                tag: `approval-${msg.payload.id || targetSessionId}`,
                kind: 'attention',
                enabled: get().notificationsEnabled,
                soundEnabled: get().notificationSoundEnabled,
                onlyWhenHidden: get().notifyOnlyWhenHidden,
                onClick: () => {
                  get().switchSession(targetSessionId);
                  get().setActiveWorkspaceView('chat');
                },
              });
            }
            break;
          }

          case 'tool:result': {
            const { sessions, currentSessionId } = get();
            const targetSessionId = msg.payload.sessionId || currentSessionId;

            const updatedSessions = sessions.map((s) =>
              s.id === targetSessionId
                ? { ...s, pendingApproval: null, pendingQuestion: null }
                : s,
            );
            if (targetSessionId === currentSessionId) {
              set({ pendingApproval: null, pendingQuestion: null, sessions: updatedSessions });
              const mcpUi = msg.payload.mcpUi;
              if (mcpUi && mcpUi.entrypoints?.some((ep) => ep.type === 'aux_pane')) {
                const auxEp = mcpUi.entrypoints.find((ep) => ep.type === 'aux_pane');
                get().openAuxMcpApp({
                  appId: `${mcpUi.serverName}:${mcpUi.toolName}`,
                  serverName: mcpUi.serverName,
                  toolName: mcpUi.toolName,
                  resourceUri: mcpUi.resourceUri,
                  title: auxEp?.title || mcpUi.title || mcpUi.toolName,
                  toolInput: mcpUi.toolInput,
                  initialToolResult: mcpUi.toolResult,
                  autoInvokeEntrypoint: mcpUi.resultTruncated === true,
                });
              }
            } else {
              set({ sessions: updatedSessions });
            }
            break;
          }

          case 'subagent:spawned': {
            const { subagents, currentSessionId } = get();
            const sid = msg.payload.sessionId || currentSessionId;
            const existing = subagents[sid] || [];
            const sub = msg.payload.subagent;
            const updated = existing.some((s) => s.id === sub.id)
              ? existing.map((s) => (s.id === sub.id ? sub : s))
              : [...existing, sub];
            const updatedSubagents = {
              ...subagents,
              [sid]: updated,
            };
            set({
              subagents: updatedSubagents,
            });
            saveSubagentsToStorage(updatedSubagents);
            break;
          }

          case 'subagent:status': {
            const { subagents, currentSessionId } = get();
            const sid = msg.payload.sessionId || currentSessionId;
            const existing = subagents[sid] || [];
            const updated = existing.map((s) =>
              s.id === msg.payload.subagentId
                ? {
                    ...s,
                    status: msg.payload.status,
                    error: msg.payload.error,
                    currentToolSummary: msg.payload.status === 'running' ? s.currentToolSummary : undefined,
                    updatedAt: Date.now(),
                  }
                : s,
            );
            const updatedSubagents = {
              ...subagents,
              [sid]: updated,
            };
            set({
              subagents: updatedSubagents,
            });
            saveSubagentsToStorage(updatedSubagents);
            break;
          }

          case 'subagent:tool': {
            const { subagents, currentSessionId } = get();
            const sid = msg.payload.sessionId || currentSessionId;
            const existing = subagents[sid] || [];
            const updated = existing.map((s) =>
              s.id === msg.payload.subagentId
                ? {
                    ...s,
                    toolCallCount: (s.toolCallCount || 0) + (msg.payload.status === 'start' ? 1 : 0),
                    currentToolSummary: msg.payload.status === 'start' ? msg.payload.summary : undefined,
                    updatedAt: Date.now(),
                  }
                : s,
            );
            set({
              subagents: {
                ...subagents,
                [sid]: updated,
              },
            });
            break;
          }

          case 'subagent:token': {
            const sid = msg.payload.sessionId || get().currentSessionId;
            const { subagentId, text, isThinking } = msg.payload;
            let sessionMap = subagentTokenBuffer.get(sid);
            if (!sessionMap) {
              sessionMap = new Map<string, SubagentTokenDelta>();
              subagentTokenBuffer.set(sid, sessionMap);
            }
            let entry = sessionMap.get(subagentId);
            if (!entry) {
              entry = { text: '', thinking: '' };
              sessionMap.set(subagentId, entry);
            }
            if (isThinking) {
              entry.thinking += text;
            } else {
              entry.text += text;
            }
            if (!subagentTokenFlushTimer) {
              subagentTokenFlushTimer = setTimeout(() => {
                flushSubagentTokenBuffer(get, set);
              }, 50);
            }
            break;
          }

          case 'subagent:completed': {
            const {
              subagents,
              currentSessionId,
              sessionChangedFiles,
              sessions,
              folders,
              activeFolderId,
              workspaceInfo,
            } = get();
            const sid = msg.payload.sessionId || currentSessionId;
            const existing = subagents[sid] || [];
            const updated = existing.map((s) =>
              s.id === msg.payload.subagentId
                ? {
                    ...s,
                    status: (msg.payload.status ?? 'completed') as import('@harni/types').SubagentStatus,
                    result: msg.payload.result,
                    error: msg.payload.error ?? s.error,
                    currentToolSummary: undefined,
                    completedAt: Date.now(),
                    updatedAt: Date.now(),
                    tokenUsage: msg.payload.tokenUsage || s.tokenUsage,
                    structuredReport: msg.payload.structuredReport || s.structuredReport,
                    worktreePath: msg.payload.worktreePath ?? s.worktreePath,
                    worktreeBranch: msg.payload.worktreeBranch ?? s.worktreeBranch,
                    streamingText: undefined,
                    streamingThinking: undefined,
                  }
                : s,
            );
            const updatedSubagents = {
              ...subagents,
              [sid]: updated,
            };

            const reportedFiles = msg.payload.structuredReport?.modifiedFiles;
            if (Array.isArray(reportedFiles) && reportedFiles.length > 0) {
              const matchedSubagent = updated.find((s) => s.id === msg.payload.subagentId);
              const targetSession = sessions.find((s) => s.id === sid);
              const targetFolder = folders.find(
                (f) => f.id === (targetSession?.folderId || activeFolderId),
              );
              const workspaceRoot =
                msg.payload.worktreePath ||
                matchedSubagent?.worktreePath ||
                targetFolder?.path ||
                workspaceInfo?.rootPath;

              const cleanedPaths = Array.from(
                new Set(
                  reportedFiles
                    .filter((p): p is string => typeof p === 'string')
                    .map((p) => cleanChangedFilePath(p, workspaceRoot))
                    .filter((p): p is string => p !== null),
                ),
              );

              if (cleanedPaths.length > 0) {
                const now = Date.now();
                const incomingFiles: SessionChangedFile[] = cleanedPaths.map((filePath) => ({
                  path: filePath,
                  updatedAt: now,
                  source: 'subagent' as const,
                  subagentId: msg.payload.subagentId,
                  subagentRole: msg.payload.role,
                }));
                set({
                  subagents: updatedSubagents,
                  sessionChangedFiles: {
                    ...sessionChangedFiles,
                    [sid]: upsertChangedFiles(sessionChangedFiles[sid] || [], incomingFiles),
                  },
                });
              } else {
                set({ subagents: updatedSubagents });
              }
            } else {
              set({ subagents: updatedSubagents });
            }
            saveSubagentsToStorage(updatedSubagents);
            break;
          }

          case 'file:diff': {
            const { currentSessionId, sessionChangedFiles } = get();
            const sid = msg.payload.sessionId || currentSessionId;
            const changedEntry: SessionChangedFile = {
              path: msg.payload.path,
              diff: msg.payload,
              updatedAt: Date.now(),
              source: msg.payload.subagentId ? 'subagent' : 'main',
              subagentId: msg.payload.subagentId,
              subagentRole: msg.payload.subagentRole,
            };
            const nextChangedFiles = {
              ...sessionChangedFiles,
              [sid]: upsertChangedFiles(sessionChangedFiles[sid] || [], [changedEntry]),
            };
            if (sid === currentSessionId) {
              set({
                sessionChangedFiles: nextChangedFiles,
                activeDiff: msg.payload,
                drawerActiveTab: 'editor',
                isDocumentViewerOpen: true,
              });
            } else {
              set({ sessionChangedFiles: nextChangedFiles });
            }
            break;
          }

          case 'wakeup:queued': {
            const { wakeupLogs } = get();
            const sid = msg.payload.sessionId;
            const prevLogs = wakeupLogs[sid] || [];
            const nextEntry = {
              id: generateClientId('wakeup'),
              sessionId: sid,
              source: msg.payload.source,
              sourceId: msg.payload.sourceId,
              summary: msg.payload.summary,
              timestamp: msg.timestamp || Date.now(),
            };
            set({
              wakeupLogs: {
                ...wakeupLogs,
                [sid]: [nextEntry, ...prevLogs].slice(0, 50),
              },
            });
            break;
          }

          case 'schedule:created': {
            const { sessionSchedules } = get();
            const sid = msg.payload.sessionId;
            const prev = sessionSchedules[sid] || [];
            const nextItem: ScheduleInfo = {
              id: msg.payload.scheduleId,
              sessionId: sid,
              kind: msg.payload.kind,
              prompt: msg.payload.prompt,
              createdAt: msg.timestamp || Date.now(),
              nextRunAt: msg.payload.nextRunAt,
              durationSeconds: msg.payload.durationSeconds,
              cronExpression: msg.payload.cronExpression,
              iterations: msg.payload.iterations ?? 0,
              isDaemon: Boolean(msg.payload.isDaemon),
            };
            const exists = prev.some((item) => item.id === nextItem.id);
            const updated = exists
              ? prev.map((item) => (item.id === nextItem.id ? { ...item, ...nextItem } : item))
              : [nextItem, ...prev];
            set({
              sessionSchedules: {
                ...sessionSchedules,
                [sid]: updated,
              },
            });
            break;
          }

          case 'schedule:triggered': {
            const { sessionSchedules } = get();
            const sid = msg.payload.sessionId;
            const prev = sessionSchedules[sid] || [];
            const updated = prev.flatMap((item) => {
              if (item.id !== msg.payload.scheduleId) {
                return [item];
              }
              if (item.kind === 'timer') {
                return [];
              }
              return [{ ...item, iterations: msg.payload.iteration }];
            });
            set({
              sessionSchedules: {
                ...sessionSchedules,
                [sid]: updated,
              },
            });
            break;
          }

          case 'schedule:cancelled': {
            const { sessionSchedules } = get();
            const sid = msg.payload.sessionId;
            const prev = sessionSchedules[sid] || [];
            set({
              sessionSchedules: {
                ...sessionSchedules,
                [sid]: prev.filter((item) => item.id !== msg.payload.scheduleId),
              },
            });
            break;
          }

          case 'oauth:updated': {
            const payload = msg.payload;
            if (payload.provider === 'google' && payload.success) {
              const newAuthInfo = {
                authenticated: true,
                email: payload.email,
                name: payload.name,
                picture: payload.picture,
                authenticatedAt: payload.authenticatedAt ?? Date.now(),
              };
              set({ googleAuthInfo: newAuthInfo });
              persistGoogleAuthMetadata(newAuthInfo);
              void get().fetchCredentials();
              void get().fetchModels('antigravity');
            } else if (payload.provider === 'openai' && payload.success) {
              set({
                openaiAuthInfo: {
                  authenticated: true,
                  email: payload.email,
                  plan: payload.plan,
                  authenticatedAt: payload.authenticatedAt ?? Date.now(),
                },
              });
              void get().fetchCredentials();
              void get().fetchModels('openai');
            } else if (payload.provider === 'mcp') {
              void get().fetchMcpApps();
            }
            if (typeof window !== 'undefined') {
              window.dispatchEvent(
                new CustomEvent('harni:oauth-updated', { detail: payload }),
              );
            }
            break;
          }

          case 'swarm:updated': {
            const board = msg.payload;
            const { swarmBoards } = get();
            set({
              swarmBoards: {
                ...swarmBoards,
                [board.sessionId]: board,
              },
            });
            break;
          }

          case 'swarm:message': {
            const swarmMsg = msg.payload;
            const { swarmBoards } = get();
            const existingBoard: SwarmBoardState = swarmBoards[swarmMsg.sessionId] || {
              sessionId: swarmMsg.sessionId,
              title: '',
              headSeq: swarmMsg.seq || 0,
              channels: [],
              members: [],
              messages: [],
              updatedAt: swarmMsg.timestamp,
            };
            const alreadyHas = existingBoard.messages.some((m) => m.id === swarmMsg.id);
            const nextMessages = alreadyHas
              ? existingBoard.messages
              : [...existingBoard.messages, swarmMsg];
            set({
              swarmBoards: {
                ...swarmBoards,
                [swarmMsg.sessionId]: {
                  ...existingBoard,
                  headSeq: Math.max(existingBoard.headSeq || 0, swarmMsg.seq || 0),
                  messages: nextMessages,
                  updatedAt: swarmMsg.timestamp,
                },
              },
            });
            break;
          }

          case 'swarm:quota': {
            const { swarmAlerts } = get();
            const sid = msg.payload.sessionId;
            const prev = swarmAlerts[sid] || [];
            const nextAlert: import('../types.js').SwarmAlertItem = {
              id: generateClientId('quota'),
              type: 'quota',
              sessionId: sid,
              memberName: msg.payload.memberName,
              subagentId: msg.payload.subagentId,
              model: msg.payload.model,
              message: msg.payload.message,
              timestamp: msg.payload.timestamp,
            };
            set({
              swarmAlerts: {
                ...swarmAlerts,
                [sid]: [nextAlert, ...prev].slice(0, 20),
              },
            });
            break;
          }

          case 'swarm:stall': {
            const { swarmAlerts } = get();
            const sid = msg.payload.sessionId;
            const prev = swarmAlerts[sid] || [];
            const nextAlert: import('../types.js').SwarmAlertItem = {
              id: generateClientId('stall'),
              type: 'stall',
              sessionId: sid,
              idleMs: msg.payload.idleMs,
              headSeq: msg.payload.headSeq,
              message: msg.payload.message,
              timestamp: msg.payload.timestamp,
            };
            set({
              swarmAlerts: {
                ...swarmAlerts,
                [sid]: [nextAlert, ...prev].slice(0, 20),
              },
            });

            sendDesktopNotification({
              title: t('notifications.desktop.swarmStallTitle'),
              body: msg.payload.message,
              tag: `swarm-stall-${sid}`,
              kind: 'attention',
              enabled: get().notificationsEnabled,
              soundEnabled: get().notificationSoundEnabled,
              onlyWhenHidden: get().notifyOnlyWhenHidden,
              onClick: () => {
                get().switchSession(sid);
                get().setActiveWorkspaceView('orchestrator');
              },
            });
            break;
          }

          case 'file:diagnostics': {
            const { fileDiagnostics } = get();
            set({
              fileDiagnostics: {
                ...fileDiagnostics,
                [msg.payload.path]: msg.payload.diagnostics,
              },
            });
            break;
          }

          case 'checkpoint:created': {
            const { checkpoints } = get();
            const newCkpt = msg.payload.checkpoint;
            const updated = [newCkpt, ...checkpoints.filter((c) => c.id !== newCkpt.id)];
            set({ checkpoints: updated });
            break;
          }

          case 'checkpoint:pruned': {
            const { folders, activeFolderId, workspaceInfo } = get();
            const currentFolder = folders.find((f) => f.id === activeFolderId);
            const root = currentFolder?.path || workspaceInfo?.rootPath;
            get().fetchCheckpoints(root);
            break;
          }

          case 'checkpoint:restored': {
            set({ isRevertingCheckpoint: false });
            get().loadDirectory('');
            break;
          }

          case 'worktree:status': {
            const { activeWorktrees } = get();
            const sid = msg.payload.sessionId;
            if (sid) {
              set({
                activeWorktrees: {
                  ...activeWorktrees,
                  [sid]: {
                    isWorktree: msg.payload.isWorktree,
                    branch: msg.payload.branch,
                    path: msg.payload.worktreePath,
                  },
                },
              });
            }
            break;
          }

          case 'mcp:apps:updated': {
            const nextApps = Array.isArray(msg.payload?.apps) ? msg.payload.apps : [];
            const { activeWorkspaceView, activeGlobalMcpAppId } = get();
            const stillHasGlobal =
              activeGlobalMcpAppId !== null &&
              nextApps.some((a) => a.hasGlobalEntrypoint && a.id === activeGlobalMcpAppId);
            if (activeWorkspaceView === 'mcp-app' && !stillHasGlobal) {
              set({
                mcpApps: nextApps,
                activeGlobalMcpAppId: null,
                activeWorkspaceView: 'chat',
              });
            } else {
              set({ mcpApps: nextApps });
            }
            break;
          }

          case 'file:content':
            set({
              activeFile: msg.payload,
              activeDiff: null,
              drawerActiveTab: 'editor',
              isDocumentViewerOpen: true,
            });
            break;

          case 'memory:learned': {
            if (msg.payload && Array.isArray(msg.payload.memories)) {
              get().handleMemoryLearned({
                memories: msg.payload.memories,
                sessionId: msg.payload.sessionId,
              });
            }
            break;
          }

          case 'automation:updated': {
            if (msg.payload?.automation) {
              get().handleAutomationUpdated(msg.payload.automation);
            }
            break;
          }

          case 'automation:deleted': {
            if (msg.payload?.automationId) {
              get().handleAutomationDeleted(msg.payload.automationId);
            }
            break;
          }

          case 'automation:run:started': {
            if (msg.payload?.automationId && msg.payload?.run) {
              get().handleAutomationRunStarted(msg.payload.automationId, msg.payload.run);
            }
            break;
          }

          case 'automation:run:completed': {
            if (msg.payload?.automationId && msg.payload?.run && msg.payload?.automation) {
              get().handleAutomationRunCompleted(
                msg.payload.automationId,
                msg.payload.run,
                msg.payload.automation,
              );
            }
            break;
          }

          case 'automation:draft': {
            if (msg.payload?.draft) {
              get().handleAutomationDraft(msg.payload.draft);
            }
            break;
          }

          case 'automation:notification': {
            if (msg.payload?.notification) {
              get().handleAutomationNotification(msg.payload);
            }
            break;
          }

          case 'automation:trigger:event': {
            if (msg.payload) {
              get().handleAutomationTriggerEvent(msg.payload);
            }
            break;
          }

          case 'session:compacted': {
            const { sessions, currentSessionId } = get();
            const targetSessionId = msg.payload.sessionId || currentSessionId;
            const { beforeCount, afterCount, beforeTokens, afterTokens } = msg.payload;
            const noticeMessage: ChatMessage = {
              id: `compact_notice_${Date.now()}`,
              role: 'assistant',
              content: t('notifications.chat.compactedNotice', {
                beforeCount,
                afterCount,
                beforeTokens,
                afterTokens,
              }),
              timestamp: Date.now(),
            };
            const updatedSessions = sessions.map((s) => {
              if (s.id !== targetSessionId) return s;
              const sMessages = [...(s.messages || []), noticeMessage];
              return {
                ...s,
                messages: sMessages,
                messageCount: sMessages.length,
                updatedAt: Date.now(),
              };
            });
            if (targetSessionId === currentSessionId) {
              const currentS = updatedSessions.find((s) => s.id === currentSessionId);
              set({
                messages: currentS?.messages || [noticeMessage],
                sessions: updatedSessions,
              });
            } else {
              set({ sessions: updatedSessions });
            }
            saveSessionsToStorage(updatedSessions);
            const targetSession = updatedSessions.find((s) => s.id === targetSessionId);
            if (targetSession) syncSessionToDB(targetSession);
            break;
          }

          case 'workspace:tree':
            set({ fileTree: msg.payload.tree });
            break;

          case 'workspace:dir': {
            const { path: dirPath, children } = msg.payload;
            const normalized = (dirPath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
            if (!normalized) {
              set({ fileTree: children });
            } else {
              const currentTree = get().fileTree;
              const updateChildren = (nodes: import('@harni/types').FileNode[]): import('@harni/types').FileNode[] => {
                return nodes.map((node) => {
                  const nodeNorm = node.path.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
                  if (nodeNorm === normalized && node.type === 'directory') {
                    return { ...node, children };
                  }
                  if (node.type === 'directory' && node.children) {
                    return { ...node, children: updateChildren(node.children) };
                  }
                  return node;
                });
              };
              set({ fileTree: updateChildren(currentTree) });
            }
            break;
          }

          case 'workspace:info': {
            const info = msg.payload;
            const { folders } = get();
            let changed = false;
            const updatedFolders = folders.map((f) => {
              if (!f.path && f.id === 'folder_default') {
                changed = true;
                return { ...f, path: info.rootPath };
              }
              return f;
            });
            if (changed) {
              saveFoldersToStorage(updatedFolders);
              syncFoldersToDB(updatedFolders);
              set({
                workspaceInfo: info,
                folders: updatedFolders,
                ...(info.branch ? { currentBranch: info.branch } : {}),
              });
            } else {
              set({
                workspaceInfo: info,
                ...(info.branch ? { currentBranch: info.branch } : {}),
              });
            }
            get().fetchBranches(info.rootPath);
            break;
          }

          case 'terminal:data':
            if (get().onTerminalDataCallback) {
              get().onTerminalDataCallback!(msg.payload.data);
            }
            break;

          case 'error': {
            console.error('[WS Error]', msg.payload);
            const { sessions, currentSessionId } = get();
            const targetSessionId = msg.payload.sessionId || currentSessionId;
            const currentSession = sessions.find((s) => s.id === targetSessionId);
            const isLimit = isRateLimitError(msg.payload.message, msg.payload.code);
            const rawDetails = msg.payload.details;
            const payloadDetails =
              rawDetails &&
              typeof rawDetails === 'object' &&
              'isRateLimit' in rawDetails &&
              Boolean((rawDetails as { isRateLimit?: unknown }).isRateLimit)
                ? (rawDetails as ReturnType<typeof parseClientRateLimit> & {
                    formattedContent?: string;
                    formattedMessage?: string;
                  })
                : null;
            const callingModel = currentSession?.model || get().selectedModel;
            const parsedRateLimit = isLimit
              ? (payloadDetails
                  ? { ...payloadDetails, formattedContent: msg.payload.message }
                  : parseClientRateLimit(msg.payload.message, callingModel, currentSession?.provider))
              : null;

            const errMessage: ChatMessage = isLimit && parsedRateLimit
              ? {
                  id: `err_ratelimit_${Date.now()}`,
                  role: 'assistant',
                  content:
                    parsedRateLimit.formattedContent ||
                    ('formattedMessage' in parsedRateLimit &&
                    typeof parsedRateLimit.formattedMessage === 'string'
                      ? parsedRateLimit.formattedMessage
                      : undefined) ||
                    msg.payload.message,
                  rateLimitInfo: {
                    isRateLimit: true,
                    limitType: parsedRateLimit.limitType,
                    model: parsedRateLimit.model || callingModel,
                    provider: parsedRateLimit.provider || currentSession?.provider,
                    retryAfter: parsedRateLimit.retryAfter,
                    details: parsedRateLimit.details,
                  },
                  timestamp: Date.now(),
                }
              : {
                  id: `err_${Date.now()}`,
                  role: 'assistant',
                  content: t('notifications.chat.executionError', {
                    code: msg.payload.code,
                    message: msg.payload.message,
                  }),
                  timestamp: Date.now(),
                };

            const updatedSessions = sessions.map((s) => {
              if (s.id === targetSessionId) {
                const sMessages = [...(s.messages || []), errMessage];
                return {
                  ...s,
                  messages: sMessages,
                  messageCount: sMessages.length,
                  status: 'error' as AgentStatus,
                  activeThinking: '',
                  pendingApproval: null,
                  pendingQuestion: null,
                  updatedAt: Date.now(),
                };
              }
              return s;
            });

            if (targetSessionId === currentSessionId) {
              const currentS = updatedSessions.find((s) => s.id === currentSessionId);
              set({
                status: 'error',
                activeThinking: '',
                pendingApproval: null,
                pendingQuestion: null,
                messages: currentS?.messages || [],
                sessions: updatedSessions,
              });
            } else {
              set({ sessions: updatedSessions });
            }

            saveSessionsToStorage(updatedSessions);
            const targetSession = updatedSessions.find((s) => s.id === targetSessionId);
            if (targetSession) syncSessionToDB(targetSession);
            break;
          }
        }
      } catch (err) {
        console.error('[WS Client] Failed to parse message:', err);
      }
    };
  },

  createFolder: (name, path) => {
    const { folders, ws } = get();
    const newId = `folder_${Date.now()}`;
    const newFolder: WorkspaceFolder = {
      id: newId,
      name: name.trim() || t('notifications.defaults.numberedProjectFolder', { number: folders.length + 1 }),
      path: path?.trim(),
      createdAt: Date.now(),
      isCollapsed: false,
    };
    const updatedFolders = [...folders, newFolder];
    set({ folders: updatedFolders, activeFolderId: newId });
    saveFoldersToStorage(updatedFolders);
    const syncPromise = syncFoldersToDB(updatedFolders, Boolean(newFolder.path));
    get().newSession(newId);

    if (newFolder.path) {
      const targetPath = newFolder.path;
      void syncPromise.then(() => {
        get().fetchBranches(targetPath);
        const currentWs = get().ws;
        if (currentWs && currentWs.readyState === WebSocket.OPEN) {
          currentWs.send(
            JSON.stringify({
              type: 'workspace:set',
              payload: { path: targetPath, sessionId: get().currentSessionId },
            }),
          );
        }
      });
    }
    return newId;
  },

  updateFolderPath: (folderId, path) => {
    const { folders, activeFolderId } = get();
    const trimmed = path.trim();
    const updated = folders.map((f) =>
      f.id === folderId ? { ...f, path: trimmed || undefined } : f,
    );
    set({ folders: updated });
    saveFoldersToStorage(updated);
    const syncPromise = syncFoldersToDB(updated, Boolean(trimmed));

    if (folderId === activeFolderId && trimmed) {
      void syncPromise.then(() => {
        get().fetchBranches(trimmed);
        const currentWs = get().ws;
        if (currentWs && currentWs.readyState === WebSocket.OPEN) {
          currentWs.send(
            JSON.stringify({
              type: 'workspace:set',
              payload: { path: trimmed },
            }),
          );
        }
      });
    }
  },

  setActiveFolder: (folderId) => {
    const { folders, sessions } = get();
    const targetFolder = folders.find((f) => f.id === folderId);
    if (!targetFolder) return;

    const folderSessions = sessions.filter((s) => s.folderId === folderId);
    if (folderSessions.length > 0) {
      get().switchSession(folderSessions[0]!.id);
    } else {
      get().newSession(folderId);
    }
  },

  syncActiveWorkspace: (targetFolderId) => {
    const { ws, folders, activeFolderId, currentSessionId, sessions } = get();
    const currentSession = sessions.find((s) => s.id === currentSessionId);
    const folderId = targetFolderId || currentSession?.folderId || activeFolderId;
    const folder = folders.find((f) => f.id === folderId);
    if (folder?.path && ws && ws.readyState === WebSocket.OPEN) {
      ws.send(
        JSON.stringify({
          type: 'workspace:set',
          payload: { path: folder.path, sessionId: currentSessionId },
        }),
      );
    }
  },

  renameFolder: (folderId, name) => {
    const { folders } = get();
    const updated = folders.map((f) =>
      f.id === folderId ? { ...f, name: name.trim() || f.name } : f,
    );
    set({ folders: updated });
    saveFoldersToStorage(updated);
    syncFoldersToDB(updated);
  },

  deleteFolder: (folderId) => {
    const { folders, sessions } = get();
    if (folders.length <= 1) {
      console.warn('[createWorkspaceSlice] Cannot delete the only remaining workspace folder');
      return;
    }
    const remainingFolders = folders.filter((f) => f.id !== folderId);
    const fallbackFolderId = remainingFolders[0]?.id || 'folder_default';

    // Remap any sessions inside this folder to fallback folder
    const updatedSessions = sessions.map((s) =>
      s.folderId === folderId ? { ...s, folderId: fallbackFolderId } : s,
    );

    set({
      folders: remainingFolders,
      sessions: updatedSessions,
      activeFolderId: fallbackFolderId,
    });
    saveFoldersToStorage(remainingFolders);
    saveSessionsToStorage(updatedSessions);
    deleteFolderFromDB(folderId);
    syncFoldersToDB(remainingFolders);
  },

  toggleFolderCollapse: (folderId) => {
    const { folders } = get();
    const updated = folders.map((f) =>
      f.id === folderId ? { ...f, isCollapsed: !f.isCollapsed } : f,
    );
    set({ folders: updated });
    saveFoldersToStorage(updated);
    syncFoldersToDB(updated);
  },

  loadDirectory: (path: string) => {
    const { ws, folders, activeFolderId, currentSessionId, sessions } = get();
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    const currentSession = sessions.find((s) => s.id === currentSessionId);
    const targetFolderId = currentSession?.folderId || activeFolderId;
    const currentFolder = folders.find((f) => f.id === targetFolderId);

    const msg = {
      type: 'workspace:getDir',
      payload: { path, workspaceRoot: currentFolder?.path },
    };
    ws.send(JSON.stringify(msg));
  },

  openFile: (path) => {
    const { ws, folders, activeFolderId, currentSessionId, sessions } = get();
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    const currentSession = sessions.find((s) => s.id === currentSessionId);
    const targetFolderId = currentSession?.folderId || activeFolderId;
    const currentFolder = folders.find((f) => f.id === targetFolderId);

    const msg = {
      type: 'file:open',
      payload: { path, workspaceRoot: currentFolder?.path },
    };
    ws.send(JSON.stringify(msg));
  },

  saveActiveFile: (content) => {
    const { ws, activeFile, folders, activeFolderId, currentSessionId, sessions } = get();
    if (!ws || ws.readyState !== WebSocket.OPEN || !activeFile) return;
    const currentSession = sessions.find((s) => s.id === currentSessionId);
    const targetFolderId = currentSession?.folderId || activeFolderId;
    const currentFolder = folders.find((f) => f.id === targetFolderId);

    const msg = {
      type: 'file:save',
      payload: { path: activeFile.path, content, workspaceRoot: currentFolder?.path },
    };
    ws.send(JSON.stringify(msg));
    set({ activeFile: { ...activeFile, content } });
  },

  closeActiveFile: () => {
    set({ activeFile: null, isDocumentViewerOpen: false });
  },

  setActiveDiff: (diff) => {
    set({ activeDiff: diff });
  },

  setDocumentViewerOpen: (open) => {
    set({ isDocumentViewerOpen: open });
  },

  setDocumentViewerWidth: (width) => {
    set({ documentViewerWidth: width });
  },

  setDrawerActiveTab: (tab) => {
    set({ drawerActiveTab: tab });
  },

  fetchMcpApps: async () => {
    set({ isLoadingMcpApps: true });
    try {
      const res = await apiFetch('/api/mcp/apps');
      if (res.ok) {
        const data = (await res.json()) as { apps?: import('@harni/types').McpAppDescriptor[] };
        if (Array.isArray(data.apps)) {
          set({ mcpApps: data.apps });
        }
      }
    } catch (err) {
      console.warn('[createWorkspaceSlice] Failed to fetch MCP apps:', err);
    } finally {
      set({ isLoadingMcpApps: false });
    }
  },

  openGlobalMcpApp: (appId) => {
    set({
      activeGlobalMcpAppId: appId,
      activeWorkspaceView: 'mcp-app',
    });
  },

  openAuxMcpApp: (app) => {
    const prev = get().activeAuxMcpApp;
    const nextSeq = prev && prev.appId === app.appId ? prev.updateSeq + 1 : 0;
    set({
      activeAuxMcpApp: {
        ...app,
        updateSeq: nextSeq,
      },
      drawerActiveTab: 'mcp-app',
      isDocumentViewerOpen: true,
    });
  },

  closeAuxMcpApp: () => {
    set({
      activeAuxMcpApp: null,
      drawerActiveTab: 'editor',
    });
  },

  setDiffReviewOpen: (open) => {
    set(
      open
        ? { isDiffReviewOpen: true }
        : { isDiffReviewOpen: false, diffReviewTargetPath: null },
    );
  },

  setDiffReviewTargetPath: (path) => {
    set({ diffReviewTargetPath: path });
  },

  openDiffReviewForTarget: (worktreePath) => {
    set({
      diffReviewTargetPath: worktreePath ?? null,
      isDiffReviewOpen: true,
    });
  },

  setCommandPaletteOpen: (open) => {
    set({ isCommandPaletteOpen: open });
  },

  fetchSkills: async (refresh = false) => {
    set({ isLoadingSkills: true });
    try {
      const endpoint = refresh ? '/api/skills/refresh' : '/api/skills';
      const method = refresh ? 'POST' : 'GET';
      const res = await apiFetch(endpoint, { method });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.skills)) {
          set({ skills: data.skills });
        }
      }
    } catch (err) {
      console.warn('[createWorkspaceSlice] Failed to fetch skills:', err);
    } finally {
      set({ isLoadingSkills: false });
    }
  },

  rollbackCheckpoint: async (sessionId, checkpointId) => {
    const { currentSessionId } = get();
    const effectiveSessionId = sessionId || currentSessionId;
    set({ isRevertingCheckpoint: true });

    try {
      const res = await apiFetch('/api/checkpoints/rollback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: effectiveSessionId, checkpointId }),
      });
      const data = await res.json();
      if (data.success) {
        get().loadDirectory('');
        return true;
      }
      return false;
    } catch {
      return false;
    } finally {
      set({ isRevertingCheckpoint: false });
    }
  },

  mergeWorktree: async (sessionId, commitMessage) => {
    try {
      const res = await apiFetch('/api/worktrees/merge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId, commitMessage }),
      });
      const data = await res.json();
      if (data.success) {
        const { activeWorktrees } = get();
        const updated = { ...activeWorktrees };
        delete updated[sessionId];
        set({ activeWorktrees: updated });
        get().loadDirectory('');
        return true;
      }
      return false;
    } catch {
      return false;
    }
  },

  discardWorktree: async (sessionId) => {
    try {
      const res = await apiFetch('/api/worktrees/discard', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId }),
      });
      const data = await res.json();
      if (data.success) {
        const { activeWorktrees } = get();
        const updated = { ...activeWorktrees };
        delete updated[sessionId];
        set({ activeWorktrees: updated });
        return true;
      }
      return false;
    } catch {
      return false;
    }
  },

  fetchCheckpoints: async (workspaceRoot) => {
    const seq = ++fetchCheckpointsSeq;
    try {
      const { folders, activeFolderId, workspaceInfo } = get();
      const currentFolder = folders.find((f) => f.id === activeFolderId);
      const root = workspaceRoot || currentFolder?.path || workspaceInfo?.rootPath;
      const query = root ? `?workspaceRoot=${encodeURIComponent(root)}` : '';
      const res = await apiFetch(`/api/checkpoints${query}`);
      if (seq !== fetchCheckpointsSeq) return;
      if (res.ok) {
        const data = await res.json();
        if (seq !== fetchCheckpointsSeq) return;
        if (Array.isArray(data.checkpoints)) {
          set({ checkpoints: data.checkpoints });
        }
      }
    } catch (err) {
      if (seq !== fetchCheckpointsSeq) return;
      console.warn('[createWorkspaceSlice] Failed to fetch checkpoints:', err);
    }
  },

  pruneCheckpoints: async (maxRetained) => {
    const { folders, activeFolderId, workspaceInfo } = get();
    const currentFolder = folders.find((f) => f.id === activeFolderId);
    const root = currentFolder?.path || workspaceInfo?.rootPath;

    try {
      const res = await apiFetch('/api/checkpoints/prune', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspaceRoot: root, maxRetained }),
      });
      if (res.ok) {
        await get().fetchCheckpoints(root);
      }
    } catch (err) {
      console.warn('[createWorkspaceSlice] Failed to prune checkpoints:', err);
    }
  },

  fetchBranches: async (workspaceRoot) => {
    const seq = ++fetchBranchesSeq;
    const root = resolveTargetWorkspaceRoot(get, workspaceRoot);

    set({ isLoadingBranches: true });
    try {
      const query = root ? `?workspaceRoot=${encodeURIComponent(root)}` : '';
      const res = await apiFetch(`/api/git/branches${query}`);
      if (seq !== fetchBranchesSeq) return;
      if (res.ok) {
        const data = await res.json();
        if (seq !== fetchBranchesSeq) return;
        if (data && Array.isArray(data.branches)) {
          const nextBranch = typeof data.currentBranch === 'string' ? data.currentBranch : '';
          const currentWsInfo = get().workspaceInfo;
          const resolvedIsGitRepo =
            typeof data.isGitRepo === 'boolean'
              ? data.isGitRepo
              : (currentWsInfo?.isGitRepo ?? true);
          set({
            branches: data.branches,
            currentBranch: nextBranch,
            ...(currentWsInfo
              ? {
                  workspaceInfo: {
                    ...currentWsInfo,
                    isGitRepo: resolvedIsGitRepo,
                    branch: resolvedIsGitRepo
                      ? (nextBranch || currentWsInfo.branch)
                      : undefined,
                  },
                }
              : {}),
          });
        }
      }
    } catch (err) {
      if (seq === fetchBranchesSeq) {
        console.warn('[createWorkspaceSlice] Failed to fetch branches:', err);
      }
    } finally {
      if (seq === fetchBranchesSeq) {
        set({ isLoadingBranches: false });
      }
    }
  },

  switchBranch: async (branchName, options) => {
    const root = resolveTargetWorkspaceRoot(get, options?.workspaceRoot);

    set({ isSwitchingBranch: true });
    try {
      const res = await apiFetch('/api/git/branches/switch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspaceRoot: root,
          branch: branchName,
          create: options?.create,
        }),
      });
      const data = await res.json();
      if (res.ok && data?.success) {
        const nextBranch = data.currentBranch || branchName;
        const currentWsInfo = get().workspaceInfo;
        const updates: Partial<AgentStoreState> = {
          currentBranch: nextBranch,
          ...(currentWsInfo
            ? {
                workspaceInfo: {
                  ...currentWsInfo,
                  branch: nextBranch,
                },
              }
            : {}),
        };
        if (Array.isArray(data.branches)) {
          updates.branches = data.branches;
        }
        set(updates);
        if (!Array.isArray(data.branches)) {
          await get().fetchBranches(root);
        }
        get().loadDirectory('');
        return { success: true, message: data.message };
      }
      return { success: false, message: data?.message || t('notifications.workspace.switchBranchFailed') };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : t('notifications.workspace.switchBranchFailed');
      return { success: false, message };
    } finally {
      set({ isSwitchingBranch: false });
    }
  },

  sendTerminalInput: (data) => {
    const { ws } = get();
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    const msg = {
      type: 'terminal:input',
      payload: { data },
    };
    ws.send(JSON.stringify(msg));
  },

  resizeTerminal: (cols, rows) => {
    const { ws } = get();
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    const msg = {
      type: 'terminal:resize',
      payload: { cols, rows },
    };
    ws.send(JSON.stringify(msg));
  },

  registerTerminalDataCallback: (cb) => {
    set({ onTerminalDataCallback: cb });
  },
});
