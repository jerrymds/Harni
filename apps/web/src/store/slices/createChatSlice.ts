import type { StateCreator } from 'zustand';
import { normalizeAgentMode, type AgentStatus, type ChatMessage, type ChatSession, type ModelInfo } from '@harni/types';
import type { AgentStoreState, ChatSlice, QueuedPromptItem } from '../types.js';
import { t } from '../../i18n/index.js';
import {
  apiFetch,
  cleanChangedFilePath,
  clearMessagesInDB,
  deleteSessionFromDB,
  generateClientId,
  getInitialSavedProviderAndModel,
  loadSavedFolders,
  loadSavedSessions,
  loadSavedSubagents,
  PROVIDER_DEFAULT_MODELS,
  safeStorageSet,
  saveFoldersToStorage,
  saveSessionsToStorage,
  saveSubagentsToStorage,
  syncFoldersToDB,
  syncSessionToDB,
  syncSettingsToDB,
} from '../utils.js';

const { savedProvider, savedModel } = getInitialSavedProviderAndModel();
const savedMode = normalizeAgentMode(localStorage.getItem('harni_web_mode'));
const initialFolders = loadSavedFolders();
const defaultFolderId = initialFolders[0]?.id || 'folder_default';
const initialSessionsData = loadSavedSessions(savedMode, defaultFolderId, savedProvider, savedModel);

export const createChatSlice: StateCreator<AgentStoreState, [], [], ChatSlice> = (set, get) => ({
  status: 'idle',
  sessions: initialSessionsData.sessions,
  currentSessionId: initialSessionsData.activeId,
  messages: initialSessionsData.initialMessages,
  activeThinking: '',
  pendingApproval: null,
  pendingQuestion: null,
  tokenUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
  usageBreakdown:
    initialSessionsData.sessions.find((s) => s.id === initialSessionsData.activeId)
      ?.usageBreakdown ?? null,
  selectedMode: savedMode,
  selectedProvider: initialSessionsData.initialProvider || savedProvider,
  selectedModel: initialSessionsData.initialModel || savedModel,
  availableModels: {},
  isLoadingModels: false,
  subagents: loadSavedSubagents(),
  activeWorkspaceView: 'chat',
  sessionChangedFiles: {},
  swarmBoards: {},
  swarmAlerts: {},
  sessionSchedules: {},
  wakeupLogs: {},
  queuedPrompts: {},

  sendPrompt: (prompt, contextFiles, attachments, options) => {
    const {
      ws,
      selectedMode,
      selectedProvider,
      selectedModel,
      customApiKey,
      customBaseUrl,
      sessions,
      currentSessionId,
      messages,
      folders,
      activeFolderId,
    } = get();

    if (!ws || ws.readyState !== WebSocket.OPEN) {
      console.warn('[sendPrompt] WebSocket is not connected!');
      get().connect();
      return;
    }

    // Determine current session's workspace root
    const currentSession = sessions.find((s) => s.id === currentSessionId);
    const targetFolderId = currentSession?.folderId || activeFolderId;
    const currentFolder = folders.find((f) => f.id === targetFolderId);
    const workspaceRoot = currentFolder?.path;

    // 1. Optimistically append user message to chat UI immediately
    const userMsg: ChatMessage = {
      id: `msg_user_${Date.now()}`,
      role: 'user',
      content: prompt,
      attachments: attachments && attachments.length > 0 ? attachments : undefined,
      timestamp: Date.now(),
    };

    const newMessages = [...messages, userMsg];

    // 2. Update current session in sessions list (with provider and model assigned)
    const updatedSessions = sessions.map((s) => {
      if (s.id === currentSessionId) {
        return {
          ...s,
          title: s.messageCount === 0 ? (prompt.trim() ? prompt.slice(0, 26) + (prompt.length > 26 ? '...' : '') : (attachments?.[0]?.name || t('notifications.defaults.newConversation'))) : s.title,
          messageCount: s.messageCount + 1,
          mode: selectedMode,
          provider: selectedProvider,
          model: selectedModel,
          status: 'thinking' as AgentStatus,
          activeThinking: '',
          updatedAt: Date.now(),
          messages: newMessages,
        };
      }
      return s;
    });

    set({
      messages: newMessages,
      sessions: updatedSessions,
      activeThinking: '',
      status: 'thinking',
    });

    saveSessionsToStorage(updatedSessions);
    const targetSession = updatedSessions.find((s) => s.id === currentSessionId);
    if (targetSession) syncSessionToDB(targetSession);

    // 3. Send WebSocket user:prompt message with sessionId, model, provider, workspaceRoot, and history
    ws.send(
      JSON.stringify({
        type: 'session:subscribe',
        payload: { sessionId: currentSessionId },
      }),
    );
    const workflowPlugins = get().workflowPlugins;
    const autoTestPlugin = workflowPlugins.find((p) => p.id === 'harni.auto-test-repair');
    const gitPlugin = workflowPlugins.find((p) => p.id === 'harni.git-workspace');
    const isAutoTestPluginEnabled = autoTestPlugin ? autoTestPlugin.enabled : get().autoTestEnabled;
    const isGitPluginEnabled = gitPlugin ? gitPlugin.enabled : true;
    const isSwarmSlash = /^\/swarm(?:\s|$)/i.test(prompt.trimStart());
    const resolvedSubagentsEnabled =
      options?.subagentsEnabled ?? (isSwarmSlash ? true : get().subagentsEnabled);

    const msg = {
      type: 'user:prompt',
      payload: {
        sessionId: currentSessionId,
        prompt,
        attachments: attachments && attachments.length > 0 ? attachments : undefined,
        mode: selectedMode,
        provider: selectedProvider,
        model: selectedModel || undefined,
        apiKey: selectedProvider === 'custom' ? (customApiKey || undefined) : undefined,
        baseURL:
          (selectedProvider === 'custom'
            ? customBaseUrl
            : get().providerBaseUrls[selectedProvider] ||
              (get().customProviders || []).find((p) => p.id === selectedProvider)?.defaultBaseUrl) ||
          undefined,
        autoApprove: get().autoApprove,
        autoTest: isAutoTestPluginEnabled,
        testCommand: get().autoTestCommand || undefined,
        enableWorktree: isGitPluginEnabled && get().worktreeIsolationEnabled,
        enableCheckpoint: isGitPluginEnabled && get().gitCheckpointEnabled,
        subagentsEnabled: resolvedSubagentsEnabled,
        modelTierMap: (get().subagentModelTierMaps || {})[selectedProvider] || {},
        strictOrchestration: Boolean(get().strictOrchestration),
        thinkingDepth: get().thinkingDepth,
        contextWindow:
          (selectedModel && get().modelContextWindows[selectedModel]) ||
          get().contextWindow ||
          undefined,
        contextFiles,
        workspaceRoot: workspaceRoot || undefined,
        history: messages,
        locale: get().locale,
      },
    };
    ws.send(JSON.stringify(msg));
  },

  enqueuePrompt: (sessionId, item) => {
    const newItem: QueuedPromptItem = {
      ...item,
      id: generateClientId('q'),
      createdAt: Date.now(),
    };
    set((state) => ({
      queuedPrompts: {
        ...state.queuedPrompts,
        [sessionId]: [...(state.queuedPrompts[sessionId] || []), newItem],
      },
    }));
  },

  removeQueuedPrompt: (sessionId, id) => {
    set((state) => {
      const existing = state.queuedPrompts[sessionId] || [];
      const filtered = existing.filter((item) => item.id !== id);
      const next = { ...state.queuedPrompts };
      if (filtered.length > 0) {
        next[sessionId] = filtered;
      } else {
        delete next[sessionId];
      }
      return { queuedPrompts: next };
    });
  },

  updateQueuedPrompt: (sessionId, id, prompt) => {
    set((state) => {
      const existing = state.queuedPrompts[sessionId] || [];
      const updated = existing.map((item) =>
        item.id === id ? { ...item, prompt } : item,
      );
      return {
        queuedPrompts: {
          ...state.queuedPrompts,
          [sessionId]: updated,
        },
      };
    });
  },

  clearQueuedPrompts: (sessionId) => {
    set((state) => {
      const next = { ...state.queuedPrompts };
      delete next[sessionId];
      return { queuedPrompts: next };
    });
  },

  flushNextQueuedPrompt: (sessionId) => {
    const queue = get().queuedPrompts[sessionId] || [];
    if (queue.length === 0) return;

    const { ws } = get();
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      get().connect();
      return;
    }

    const [nextItem, ...rest] = queue;
    if (!nextItem) return;

    const nextQueuedMap = { ...get().queuedPrompts };
    if (rest.length > 0) {
      nextQueuedMap[sessionId] = rest;
    } else {
      delete nextQueuedMap[sessionId];
    }
    set({ queuedPrompts: nextQueuedMap });

    if (sessionId === get().currentSessionId) {
      get().sendPrompt(
        nextItem.prompt,
        nextItem.contextFiles,
        nextItem.attachments,
        nextItem.options,
      );
      return;
    }

    // Background session flush
    const { sessions, folders, activeFolderId } = get();
    const targetSession = sessions.find((s) => s.id === sessionId);
    if (!targetSession) return;

    const targetFolderId = targetSession.folderId || activeFolderId;
    const targetFolder = folders.find((f) => f.id === targetFolderId);
    const workspaceRoot = targetFolder?.path;
    const prevMessages = Array.isArray(targetSession.messages) ? targetSession.messages : [];
    const userMsg: ChatMessage = {
      id: `msg_user_${Date.now()}`,
      role: 'user',
      content: nextItem.prompt,
      attachments: nextItem.attachments && nextItem.attachments.length > 0 ? nextItem.attachments : undefined,
      timestamp: Date.now(),
    };
    const newMessages = [...prevMessages, userMsg];
    const mode = normalizeAgentMode(targetSession.mode || get().selectedMode);
    const provider = targetSession.provider || get().selectedProvider;
    const model = targetSession.model || get().selectedModel;

    const updatedSessions = sessions.map((s) =>
      s.id === sessionId
        ? {
            ...s,
            title:
              s.messageCount === 0
                ? nextItem.prompt.trim()
                  ? nextItem.prompt.slice(0, 26) + (nextItem.prompt.length > 26 ? '...' : '')
                  : nextItem.attachments?.[0]?.name || t('notifications.defaults.newConversation')
                : s.title,
            messageCount: s.messageCount + 1,
            mode,
            provider,
            model,
            status: 'thinking' as AgentStatus,
            activeThinking: '',
            updatedAt: Date.now(),
            messages: newMessages,
          }
        : s,
    );

    set({ sessions: updatedSessions });
    saveSessionsToStorage(updatedSessions);
    const synced = updatedSessions.find((s) => s.id === sessionId);
    if (synced) syncSessionToDB(synced);

    ws.send(
      JSON.stringify({
        type: 'session:subscribe',
        payload: { sessionId },
      }),
    );

    const workflowPlugins = get().workflowPlugins;
    const autoTestPlugin = workflowPlugins.find((p) => p.id === 'harni.auto-test-repair');
    const gitPlugin = workflowPlugins.find((p) => p.id === 'harni.git-workspace');
    const isAutoTestPluginEnabled = autoTestPlugin ? autoTestPlugin.enabled : get().autoTestEnabled;
    const isGitPluginEnabled = gitPlugin ? gitPlugin.enabled : true;
    const isSwarmSlash = /^\/swarm(?:\s|$)/i.test(nextItem.prompt.trimStart());
    const resolvedSubagentsEnabled =
      nextItem.options?.subagentsEnabled ?? (isSwarmSlash ? true : get().subagentsEnabled);

    ws.send(
      JSON.stringify({
        type: 'user:prompt',
        payload: {
          sessionId,
          prompt: nextItem.prompt,
          attachments: nextItem.attachments && nextItem.attachments.length > 0 ? nextItem.attachments : undefined,
          mode,
          provider,
          model: model || undefined,
          apiKey: provider === 'custom' ? (get().customApiKey || undefined) : undefined,
          baseURL:
            (provider === 'custom'
              ? get().customBaseUrl
              : get().providerBaseUrls[provider] ||
                (get().customProviders || []).find((p) => p.id === provider)?.defaultBaseUrl) ||
            undefined,
          autoApprove: get().autoApprove,
          autoTest: isAutoTestPluginEnabled,
          testCommand: get().autoTestCommand || undefined,
          enableWorktree: isGitPluginEnabled && get().worktreeIsolationEnabled,
          enableCheckpoint: isGitPluginEnabled && get().gitCheckpointEnabled,
          subagentsEnabled: resolvedSubagentsEnabled,
          modelTierMap: (get().subagentModelTierMaps || {})[provider] || {},
          strictOrchestration: Boolean(get().strictOrchestration),
          thinkingDepth: get().thinkingDepth,
          contextWindow:
            (model && get().modelContextWindows[model]) ||
            get().contextWindow ||
            undefined,
          contextFiles: nextItem.contextFiles,
          workspaceRoot: workspaceRoot || undefined,
          history: prevMessages,
          locale: get().locale,
        },
      }),
    );
  },

  cancelTask: () => {
    get().cancelTaskForSession(get().currentSessionId);
  },

  cancelTaskForSession: (sessionId) => {
    const { ws, currentSessionId, sessions } = get();
    if (ws && ws.readyState === WebSocket.OPEN) {
      const msg = {
        type: 'task:cancel',
        payload: { taskId: '', sessionId },
      };
      ws.send(JSON.stringify(msg));
    }

    const updatedSessions = sessions.map((s) =>
      s.id === sessionId
        ? { ...s, status: 'cancelled' as AgentStatus, activeThinking: '', pendingApproval: null, pendingQuestion: null }
        : s,
    );
    if (sessionId === currentSessionId) {
      set({ status: 'cancelled', activeThinking: '', pendingApproval: null, pendingQuestion: null, sessions: updatedSessions });
    } else {
      set({ sessions: updatedSessions });
    }
    saveSessionsToStorage(updatedSessions);
  },

  approveTool: (toolCallId, approved, feedback) => {
    get().approveToolForSession(get().currentSessionId, toolCallId, approved, feedback);
  },

  approveToolForSession: (sessionId, toolCallId, approved, feedback) => {
    const { ws, currentSessionId, sessions } = get();
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    const msg = {
      type: 'tool:approve',
      payload: { toolCallId, approved, feedback, sessionId },
    };
    ws.send(JSON.stringify(msg));
    const updatedSessions = sessions.map((s) =>
      s.id === sessionId ? { ...s, pendingApproval: null } : s,
    );
    if (sessionId === currentSessionId) {
      set({ pendingApproval: null, sessions: updatedSessions });
    } else {
      set({ sessions: updatedSessions });
    }
    saveSessionsToStorage(updatedSessions);
  },

  answerQuestion: (toolCallId, answers, customInput) => {
    get().answerQuestionForSession(get().currentSessionId, toolCallId, answers, customInput);
  },

  answerQuestionForSession: (sessionId, toolCallId, answers, customInput) => {
    const { ws, currentSessionId, sessions } = get();
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    const msg = {
      type: 'question:answer',
      payload: { toolCallId, answers, customInput, sessionId },
    };
    ws.send(JSON.stringify(msg));
    const updatedSessions = sessions.map((s) =>
      s.id === sessionId ? { ...s, pendingQuestion: null } : s,
    );
    if (sessionId === currentSessionId) {
      set({ pendingQuestion: null, sessions: updatedSessions });
    } else {
      set({ sessions: updatedSessions });
    }
    saveSessionsToStorage(updatedSessions);
  },

  newSession: (targetFolderId) => {
    const {
      ws,
      sessions,
      selectedMode,
      selectedProvider,
      selectedModel,
      folders,
      activeFolderId,
    } = get();

    const folderId = targetFolderId || activeFolderId || folders[0]?.id || 'folder_default';
    const targetFolder = folders.find((f) => f.id === folderId);
    const newId = `session_${Date.now()}`;
    const newSessionItem: ChatSession = {
      id: newId,
      folderId,
      title: t('notifications.defaults.taskNumbered', { number: sessions.length + 1 }),
      createdAt: Date.now(),
      updatedAt: Date.now(),
      messageCount: 0,
      mode: selectedMode,
      provider: selectedProvider,
      model: selectedModel,
      messages: [],
      status: 'idle',
      activeThinking: '',
      pendingApproval: null,
      pendingQuestion: null,
      tokenUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
    };

    // Ensure target folder is expanded
    const updatedFolders = folders.map((f) =>
      f.id === folderId ? { ...f, isCollapsed: false } : f,
    );

    const updatedSessions = [newSessionItem, ...sessions];

    safeStorageSet('harni_web_current_session_id', newId);
    safeStorageSet('harni_web_active_folder_id', folderId);

    set({
      sessions: updatedSessions,
      folders: updatedFolders,
      currentSessionId: newId,
      activeFolderId: folderId,
      activeWorkspaceView: 'chat',
      messages: [],
      activeThinking: '',
      pendingApproval: null,
      pendingQuestion: null,
      status: 'idle',
      tokenUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      usageBreakdown: null,
    });

    saveSessionsToStorage(updatedSessions, true);
    saveFoldersToStorage(updatedFolders);
    syncSessionToDB(newSessionItem, true);
    syncFoldersToDB(updatedFolders);
    syncSettingsToDB({
      active_session_id: newId,
      active_folder_id: folderId,
    });

    if (targetFolder?.path) {
      get().fetchBranches(targetFolder.path);
    }

    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(
        JSON.stringify({
          type: 'session:subscribe',
          payload: { sessionId: newId },
        }),
      );
      if (targetFolder?.path) {
        ws.send(
          JSON.stringify({
            type: 'workspace:set',
            payload: { path: targetFolder.path, sessionId: newId },
          }),
        );
      }
    }
  },

  switchSession: (sessionId) => {
    const { sessions, folders, ws, currentSessionId } = get();
    if (currentSessionId === sessionId) {
      if (get().activeWorkspaceView !== 'chat') {
        set({ activeWorkspaceView: 'chat' });
      }
      return;
    }

    const target = sessions.find((s) => s.id === sessionId);
    if (target) {
      const folderId = target.folderId || get().activeFolderId;
      const targetFolder = folders.find((f) => f.id === folderId);

      // Auto-switch to model and provider bound to this session!
      const prevProvider = get().selectedProvider;
      const targetProvider = target.provider || prevProvider;
      const targetModel = target.model || get().selectedModel;

      safeStorageSet('harni_web_current_session_id', sessionId);
      safeStorageSet('harni_web_active_folder_id', folderId);
      if (target.provider) {
        safeStorageSet('harni_web_provider', target.provider);
      }
      if (target.model) {
        safeStorageSet('harni_web_model', target.model);
      }

      set({
        currentSessionId: sessionId,
        activeFolderId: folderId,
        activeWorkspaceView: 'chat',
        messages: Array.isArray(target.messages) ? target.messages : [],
        selectedMode: normalizeAgentMode(target.mode || get().selectedMode),
        selectedProvider: targetProvider,
        selectedModel: targetModel,
        activeThinking: target.activeThinking || '',
        pendingApproval: target.pendingApproval || null,
        pendingQuestion: target.pendingQuestion || null,
        status: target.status || 'idle',
        tokenUsage: target.tokenUsage || { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
        usageBreakdown: target.usageBreakdown || null,
      });

      if (target.provider && target.provider !== prevProvider) {
        get().fetchModels(target.provider);
      }

      syncSettingsToDB({
        active_session_id: sessionId,
        active_folder_id: folderId,
      });

      if (targetFolder?.path) {
        get().fetchBranches(targetFolder.path);
      }

      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(
          JSON.stringify({
            type: 'session:subscribe',
            payload: { sessionId },
          }),
        );
        if (targetFolder?.path) {
          ws.send(
            JSON.stringify({
              type: 'workspace:set',
              payload: { path: targetFolder.path, sessionId },
            }),
          );
        }
      }
    }
  },

  deleteSession: (sessionId) => {
    const { ws, sessions, currentSessionId, folders, activeFolderId, selectedProvider, selectedModel, selectedMode } = get();
    const filtered = sessions.filter((s) => s.id !== sessionId);

    const omitSessionKey = <T,>(map: Record<string, T>): Record<string, T> => {
      const next = { ...map };
      delete next[sessionId];
      return next;
    };

    const currentSubagents = omitSessionKey(get().subagents);
    const nextChangedFiles = omitSessionKey(get().sessionChangedFiles);
    const nextSwarmBoards = omitSessionKey(get().swarmBoards);
    const nextSwarmAlerts = omitSessionKey(get().swarmAlerts);
    const nextSchedules = omitSessionKey(get().sessionSchedules);
    const nextWakeupLogs = omitSessionKey(get().wakeupLogs);
    const nextQueuedPrompts = omitSessionKey(get().queuedPrompts);

    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(
        JSON.stringify({
          type: 'session:unsubscribe',
          payload: { sessionId },
        }),
      );
    }

    deleteSessionFromDB(sessionId);

    if (filtered.length === 0) {
      const defaultId = `session_${Date.now()}`;
      const folderId = activeFolderId || folders[0]?.id || 'folder_default';
      const defaultSession: ChatSession = {
        id: defaultId,
        folderId,
        title: t('notifications.defaults.currentTask'),
        createdAt: Date.now(),
        updatedAt: Date.now(),
        messageCount: 0,
        mode: selectedMode,
        provider: selectedProvider,
        model: selectedModel,
        messages: [],
      };
      safeStorageSet('harni_web_current_session_id', defaultId);
      set({
        sessions: [defaultSession],
        currentSessionId: defaultId,
        messages: [],
        status: 'idle',
        activeThinking: '',
        pendingApproval: null,
        pendingQuestion: null,
        tokenUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
        usageBreakdown: null,
        subagents: currentSubagents,
        sessionChangedFiles: nextChangedFiles,
        swarmBoards: nextSwarmBoards,
        swarmAlerts: nextSwarmAlerts,
        sessionSchedules: nextSchedules,
        wakeupLogs: nextWakeupLogs,
        queuedPrompts: nextQueuedPrompts,
      });
      saveSubagentsToStorage(currentSubagents);
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(
          JSON.stringify({
            type: 'session:subscribe',
            payload: { sessionId: defaultId },
          }),
        );
      }
      saveSessionsToStorage([defaultSession], true);
      syncSessionToDB(defaultSession, true);
      return;
    }

    if (currentSessionId !== sessionId) {
      set({
        sessions: filtered,
        subagents: currentSubagents,
        sessionChangedFiles: nextChangedFiles,
        swarmBoards: nextSwarmBoards,
        swarmAlerts: nextSwarmAlerts,
        sessionSchedules: nextSchedules,
        wakeupLogs: nextWakeupLogs,
        queuedPrompts: nextQueuedPrompts,
      });
      saveSubagentsToStorage(currentSubagents);
      saveSessionsToStorage(filtered, true);
      return;
    }

    const nextActiveId = filtered[0]?.id || '';
    const nextSession = filtered.find((s) => s.id === nextActiveId);

    safeStorageSet('harni_web_current_session_id', nextActiveId);
    if (nextSession?.folderId) {
      safeStorageSet('harni_web_active_folder_id', nextSession.folderId);
    }
    if (nextSession?.provider) {
      safeStorageSet('harni_web_provider', nextSession.provider);
    }
    if (nextSession?.model) {
      safeStorageSet('harni_web_model', nextSession.model);
    }

    const nextProvider = nextSession?.provider || selectedProvider;
    const nextModel = nextSession?.model || selectedModel;

    set({
      sessions: filtered,
      currentSessionId: nextActiveId,
      activeFolderId: nextSession?.folderId || activeFolderId,
      messages: Array.isArray(nextSession?.messages) ? nextSession.messages : [],
      selectedMode: normalizeAgentMode(nextSession?.mode || selectedMode),
      selectedProvider: nextProvider,
      selectedModel: nextModel,
      activeThinking: nextSession?.activeThinking || '',
      pendingApproval: nextSession?.pendingApproval || null,
      pendingQuestion: nextSession?.pendingQuestion || null,
      status: nextSession?.status || 'idle',
      tokenUsage: nextSession?.tokenUsage || { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      usageBreakdown: nextSession?.usageBreakdown || null,
      subagents: currentSubagents,
      sessionChangedFiles: nextChangedFiles,
      swarmBoards: nextSwarmBoards,
      swarmAlerts: nextSwarmAlerts,
      sessionSchedules: nextSchedules,
      wakeupLogs: nextWakeupLogs,
      queuedPrompts: nextQueuedPrompts,
    });
    saveSubagentsToStorage(currentSubagents);
    if (ws && ws.readyState === WebSocket.OPEN && nextActiveId) {
      ws.send(
        JSON.stringify({
          type: 'session:subscribe',
          payload: { sessionId: nextActiveId },
        }),
      );
    }
    saveSessionsToStorage(filtered, true);
    syncSettingsToDB({
      active_session_id: nextActiveId,
      active_folder_id: nextSession?.folderId || activeFolderId,
    });
  },

  renameSession: (sessionId, title) => {
    const trimmed = title.trim();
    if (!trimmed) return;
    const { sessions } = get();
    const updated = sessions.map((s) =>
      s.id === sessionId ? { ...s, title: trimmed, updatedAt: Date.now() } : s,
    );
    set({ sessions: updated });
    saveSessionsToStorage(updated, true);
    const targetSession = updated.find((s) => s.id === sessionId);
    if (targetSession) syncSessionToDB(targetSession, true);
  },

  togglePinSession: (sessionId) => {
    const { sessions } = get();
    const updated = sessions.map((s) =>
      s.id === sessionId ? { ...s, pinned: !s.pinned, updatedAt: Date.now() } : s,
    );
    set({ sessions: updated });
    saveSessionsToStorage(updated, true);
    const targetSession = updated.find((s) => s.id === sessionId);
    if (targetSession) syncSessionToDB(targetSession, true);
  },

  moveSessionToFolder: (sessionId, targetFolderId) => {
    const { sessions } = get();
    const updated = sessions.map((s) =>
      s.id === sessionId ? { ...s, folderId: targetFolderId, updatedAt: Date.now() } : s,
    );
    set({ sessions: updated, activeFolderId: targetFolderId });
    saveSessionsToStorage(updated, true);
    const targetSession = updated.find((s) => s.id === sessionId);
    if (targetSession) syncSessionToDB(targetSession, true);
  },

  clearMessages: () => {
    const { ws, sessions, currentSessionId } = get();
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'task:new', payload: { sessionId: currentSessionId } }));
    }

    const omitCurrent = <T,>(map: Record<string, T>): Record<string, T> => {
      const next = { ...map };
      delete next[currentSessionId];
      return next;
    };

    const currentSubagents = omitCurrent(get().subagents);
    const nextChangedFiles = omitCurrent(get().sessionChangedFiles);
    const nextSwarmBoards = omitCurrent(get().swarmBoards);
    const nextSwarmAlerts = omitCurrent(get().swarmAlerts);
    const nextSchedules = omitCurrent(get().sessionSchedules);
    const nextWakeupLogs = omitCurrent(get().wakeupLogs);
    const nextQueuedPrompts = omitCurrent(get().queuedPrompts);

    const updatedSessions = sessions.map((s) =>
      s.id === currentSessionId
        ? {
            ...s,
            messages: [],
            messageCount: 0,
            status: 'idle' as AgentStatus,
            activeThinking: '',
            pendingApproval: null,
            pendingQuestion: null,
            tokenUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
            usageBreakdown: undefined,
            updatedAt: Date.now(),
          }
        : s,
    );

    set({
      messages: [],
      sessions: updatedSessions,
      status: 'idle',
      activeThinking: '',
      pendingApproval: null,
      pendingQuestion: null,
      tokenUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      usageBreakdown: null,
      subagents: currentSubagents,
      sessionChangedFiles: nextChangedFiles,
      swarmBoards: nextSwarmBoards,
      swarmAlerts: nextSwarmAlerts,
      sessionSchedules: nextSchedules,
      wakeupLogs: nextWakeupLogs,
      queuedPrompts: nextQueuedPrompts,
    });
    saveSubagentsToStorage(currentSubagents);
    saveSessionsToStorage(updatedSessions, true);
    clearMessagesInDB(currentSessionId);
  },

  editAndResendFromMessage: async (messageId, newPrompt, options) => {
    const trimmed = newPrompt.trim();
    if (!trimmed) return;

    const { messages, currentSessionId } = get();
    const idx = messages.findIndex((m) => m.id === messageId);
    if (idx === -1) return;

    const originalAttachments = messages[idx]?.attachments;

    if (options?.rollbackCheckpointId) {
      const rolledBack = await get().rollbackCheckpoint(
        currentSessionId,
        options.rollbackCheckpointId,
      );
      if (!rolledBack || get().currentSessionId !== currentSessionId) {
        return;
      }
    }

    const truncatedMessages = messages.slice(0, idx);
    const updatedSessions = get().sessions.map((s) =>
      s.id === currentSessionId
        ? {
            ...s,
            messages: truncatedMessages,
            messageCount: truncatedMessages.length,
            updatedAt: Date.now(),
          }
        : s,
    );

    set({
      messages: truncatedMessages,
      sessions: updatedSessions,
      activeThinking: '',
      pendingApproval: null,
      pendingQuestion: null,
    });

    saveSessionsToStorage(updatedSessions);
    const targetSession = updatedSessions.find((s) => s.id === currentSessionId);
    if (targetSession) syncSessionToDB(targetSession);

    get().sendPrompt(trimmed, undefined, originalAttachments);
  },

  forkSessionFromMessage: (messageId) => {
    const {
      messages,
      sessions,
      currentSessionId,
      activeFolderId,
      selectedMode,
      selectedProvider,
      selectedModel,
      ws,
    } = get();

    const idx = messages.findIndex((m) => m.id === messageId);
    if (idx === -1) return;

    const forkedMessages = messages.slice(0, idx + 1).map((m) => ({ ...m }));
    const currentSession = sessions.find((s) => s.id === currentSessionId);
    const forkedId = generateClientId('session');
    const now = Date.now();
    const forkedFolderId = currentSession?.folderId || activeFolderId;

    const forkedSession: ChatSession = {
      id: forkedId,
      folderId: forkedFolderId,
      title: t('notifications.defaults.forkTitle', {
        title: (currentSession?.title || t('notifications.defaults.conversation')).replace(/\s*\(Fork\)$/, ''),
      }),
      createdAt: now,
      updatedAt: now,
      messageCount: forkedMessages.length,
      mode: selectedMode,
      provider: selectedProvider,
      model: selectedModel,
      status: 'idle',
      messages: forkedMessages,
    };

    const updatedSessions = [forkedSession, ...sessions];
    safeStorageSet('harni_web_current_session_id', forkedId);

    set({
      sessions: updatedSessions,
      currentSessionId: forkedId,
      activeFolderId: forkedFolderId,
      activeWorkspaceView: 'chat',
      messages: forkedMessages,
      status: 'idle',
      activeThinking: '',
      pendingApproval: null,
      pendingQuestion: null,
    });

    saveSessionsToStorage(updatedSessions, true);
    syncSessionToDB(forkedSession, true);
    syncSettingsToDB({
      active_session_id: forkedId,
      active_folder_id: forkedFolderId,
    });

    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(
        JSON.stringify({
          type: 'session:subscribe',
          payload: { sessionId: forkedId },
        }),
      );
    }
  },

  compactSession: () => {
    const { ws, currentSessionId, messages } = get();
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      console.warn('[compactSession] WebSocket is not connected!');
      return;
    }
    ws.send(
      JSON.stringify({
        type: 'session:compact',
        payload: { sessionId: currentSessionId, history: messages },
      }),
    );
  },

  setMode: (mode) => {
    const normalizedMode = normalizeAgentMode(mode);
    safeStorageSet('harni_web_mode', normalizedMode);
    const { sessions, currentSessionId } = get();
    const updatedSessions = sessions.map((s) =>
      s.id === currentSessionId ? { ...s, mode: normalizedMode, updatedAt: Date.now() } : s,
    );
    set({ selectedMode: normalizedMode, sessions: updatedSessions });
    saveSessionsToStorage(updatedSessions);
    const cur = updatedSessions.find((s) => s.id === currentSessionId);
    if (cur) syncSessionToDB(cur);
  },

  setProvider: (provider) => {
    safeStorageSet('harni_web_provider', provider);
    const customProv = (get().customProviders || []).find((p) => p.id === provider);
    const savedForProvider =
      localStorage.getItem(`harni_web_model_${provider}`) ||
      customProv?.defaultModel ||
      PROVIDER_DEFAULT_MODELS[provider] ||
      '';
    safeStorageSet('harni_web_model', savedForProvider);

    const providerBaseUrl =
      get().providerBaseUrls[provider] || customProv?.defaultBaseUrl || '';

    const { sessions, currentSessionId } = get();
    const updatedSessions = sessions.map((s) =>
      s.id === currentSessionId
        ? { ...s, provider, model: savedForProvider, updatedAt: Date.now() }
        : s,
    );

    set({
      selectedProvider: provider,
      selectedModel: savedForProvider,
      customBaseUrl: providerBaseUrl,
      sessions: updatedSessions,
    });

    saveSessionsToStorage(updatedSessions);
    const cur = updatedSessions.find((s) => s.id === currentSessionId);
    if (cur) syncSessionToDB(cur);
    get().fetchModels(provider, undefined, providerBaseUrl || undefined);
    if (provider === 'antigravity') {
      get().fetchModelQuota('antigravity');
    }
  },

  setModel: (model) => {
    safeStorageSet('harni_web_model', model);
    safeStorageSet(`harni_web_model_${get().selectedProvider}`, model);

    const { sessions, currentSessionId, selectedProvider } = get();
    const updatedSessions = sessions.map((s) =>
      s.id === currentSessionId
        ? { ...s, model, provider: selectedProvider, updatedAt: Date.now() }
        : s,
    );

    set({
      selectedModel: model,
      sessions: updatedSessions,
    });

    saveSessionsToStorage(updatedSessions);
    const cur = updatedSessions.find((s) => s.id === currentSessionId);
    if (cur) syncSessionToDB(cur);
  },

  fetchModels: async (providerParam, apiKeyParam, baseUrlParam) => {
    const provider = providerParam || get().selectedProvider;
    const customProv = (get().customProviders || []).find((p) => p.id === provider);
    const apiKey =
      apiKeyParam !== undefined
        ? apiKeyParam
        : provider === 'custom'
          ? (get().customApiKey || undefined)
          : undefined;
    const baseURL =
      baseUrlParam !== undefined
        ? baseUrlParam
        : provider === 'custom'
          ? (get().customBaseUrl || undefined)
          : (get().providerBaseUrls[provider] || customProv?.defaultBaseUrl || undefined);

    set({ isLoadingModels: true });
    try {
      const res = await apiFetch('/api/models', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider,
          ...(apiKey ? { apiKey } : {}),
          ...(baseURL ? { baseURL } : {}),
        }),
      });
      if (res.ok) {
        const data = await res.json();
        const models: ModelInfo[] = data.models || [];
        set((s) => ({
          availableModels: {
            ...s.availableModels,
            [provider]: models,
          },
        }));

        // Only default to first model if no model was ever selected
        const currentModel = get().selectedModel;
        if (!currentModel && models.length > 0) {
          const fallback = models[0]?.id || '';
          set({ selectedModel: fallback });
          safeStorageSet('harni_web_model', fallback);
        }
      }
    } catch (err) {
      console.warn('[createChatSlice] Failed to fetch models from /models API:', err);
    } finally {
      set({ isLoadingModels: false });
    }
  },

  killSubagent: (subagentId: string) => {
    get().killSubagentForSession(get().currentSessionId, subagentId);
  },

  killSubagentForSession: (sessionId: string, subagentId: string) => {
    const { subagents, ws } = get();
    const sessionSubagents = subagents[sessionId] || [];
    const updated = sessionSubagents.map((s) =>
      s.id === subagentId ? { ...s, status: 'cancelled' as const } : s,
    );
    set({
      subagents: {
        ...subagents,
        [sessionId]: updated,
      },
    });

    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(
        JSON.stringify({
          type: 'subagent:kill',
          payload: { subagentId, sessionId },
        }),
      );
    }
  },

  setActiveWorkspaceView: (view) => {
    set({ activeWorkspaceView: view });
  },

  openChangedFile: (sessionId, filePath) => {
    const { sessionChangedFiles, subagents, sessions, folders, activeFolderId, workspaceInfo, ws } = get();
    const entries = sessionChangedFiles[sessionId] || [];
    const sessionSubs = subagents[sessionId] || [];
    const targetSession = sessions.find((s) => s.id === sessionId);
    const targetFolder = folders.find((f) => f.id === (targetSession?.folderId || activeFolderId));
    const baseWorkspaceRoot = targetFolder?.path || workspaceInfo?.rootPath;

    const getEntryWorkspaceRoot = (entry?: (typeof entries)[number]) => {
      const matchedSubagent = entry?.subagentId
        ? sessionSubs.find((sub) => sub.id === entry.subagentId)
        : undefined;
      return matchedSubagent?.worktreePath || baseWorkspaceRoot;
    };

    const matchingEntries = entries.filter((f) => {
      if (f.path === filePath) return true;
      const entryRoot = getEntryWorkspaceRoot(f);
      const cleanRequested = cleanChangedFilePath(filePath, entryRoot);
      if (!cleanRequested) return false;
      return cleanChangedFilePath(f.path, entryRoot) === cleanRequested;
    });
    const matched = matchingEntries.find((f) => Boolean(f.diff)) || matchingEntries[0];

    if (matched?.diff) {
      set({ activeDiff: matched.diff, isDocumentViewerOpen: true });
      return;
    }

    const workspaceRoot = getEntryWorkspaceRoot(matched);
    const cleanPath = cleanChangedFilePath(filePath, workspaceRoot);
    if (!cleanPath) {
      return;
    }

    set({ activeDiff: null });
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(
        JSON.stringify({
          type: 'file:open',
          payload: { path: cleanPath, workspaceRoot },
        }),
      );
    }
  },

  postSwarmMessage: (sessionId, content, channel) => {
    const trimmed = content.trim();
    if (!sessionId || !trimmed) return;
    const { ws } = get();
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(
      JSON.stringify({
        type: 'swarm:post',
        payload: {
          sessionId,
          content: trimmed,
          ...(channel ? { channel } : {}),
        },
      }),
    );
  },

  switchSwarmMemberModel: (sessionId, name, model) => {
    const trimmedModel = model.trim();
    if (!sessionId || !name || !trimmedModel) return;
    const { ws } = get();
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(
      JSON.stringify({
        type: 'swarm:model',
        payload: { sessionId, name, model: trimmedModel },
      }),
    );
  },

  manageSwarmWorktree: (sessionId, subagentId, action, commitMessage) => {
    if (!sessionId || !subagentId) return;
    const { ws } = get();
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(
      JSON.stringify({
        type: 'swarm:worktree',
        payload: {
          sessionId,
          subagentId,
          action,
          ...(commitMessage ? { commitMessage } : {}),
        },
      }),
    );
  },

  updateSwarmPlan: (sessionId, plan) => {
    if (!sessionId) return;
    const { ws } = get();
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(
      JSON.stringify({
        type: 'swarm:plan',
        payload: { sessionId, plan },
      }),
    );
  },

  dismissSwarmAlert: (sessionId, alertId) => {
    const { swarmAlerts } = get();
    const prev = swarmAlerts[sessionId] || [];
    set({
      swarmAlerts: {
        ...swarmAlerts,
        [sessionId]: prev.filter((a) => a.id !== alertId),
      },
    });
  },
});
