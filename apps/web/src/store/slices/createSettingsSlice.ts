import type { StateCreator } from 'zustand';
import {
  normalizeAgentMode,
  normalizeLocale,
  type ThinkingDepth,
  type WorkflowPluginMetadata,
} from '@harni/types';
import {
  applyDocumentLocale,
  getInitialLocale,
  LOCALE_STORAGE_KEY,
  setCurrentLocale,
} from '../../i18n/index.js';
import type { AgentStoreState, SettingsSlice } from '../types.js';
import { isLocalProviderConfig } from '../../utils/localOnly.js';
import {
  apiFetch,
  DEFAULT_MCP_CONFIG,
  getInitialSavedProviderAndModel,
  getServerAuthToken,
  loadSavedCustomProviders,
  loadSavedProviderBaseUrls,
  loadSavedSessions,
  loadSavedSubagentModelTierMaps,
  safeStorageSet,
  sanitizeSubagentTierMap,
  syncSettingsToDB,
} from '../utils.js';

const { savedProvider, savedModel } = getInitialSavedProviderAndModel();
const savedMode = normalizeAgentMode(localStorage.getItem('harni_web_mode'));
const initialSessionsData = loadSavedSessions(savedMode, 'folder_default', savedProvider, savedModel);
const initialProviderBaseUrls = loadSavedProviderBaseUrls();

const loadSavedModelContextWindows = (): Record<string, number> => {
  try {
    const raw = localStorage.getItem('harni_web_context_windows');
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
};

const savedContextWindow = (() => {
  const raw = localStorage.getItem('harni_web_context_window');
  if (!raw) return null;
  const num = parseInt(raw, 10);
  return Number.isFinite(num) && num > 0 ? num : null;
})();

const VALID_THEMES = new Set(['slate', 'indigo', 'lavender', 'grass', 'khaki', 'dark', 'charcoal']);

/** Resolve initial theme from localStorage, normalizing legacy or unknown values to 'slate'. */
const getInitialTheme = (): string => {
  const saved = localStorage.getItem('harni_web_theme');
  if (!saved || saved === 'eye-friendly' || saved === 'void' || !VALID_THEMES.has(saved)) {
    return 'slate';
  }
  return saved;
};

const ensureGitWorkspacePluginEnabled = (get: () => AgentStoreState): void => {
  const gitPlugin = get().workflowPlugins.find((p) => p.id === 'harni.git-workspace');
  if (gitPlugin && !gitPlugin.enabled) {
    void get().toggleWorkflowPlugin('harni.git-workspace', true);
  }
};

export const createSettingsSlice: StateCreator<AgentStoreState, [], [], SettingsSlice> = (set, get) => ({
  thinkingDepth: ((localStorage.getItem('harni_web_thinking_depth') as ThinkingDepth) || 'medium'),
  autoApprove: localStorage.getItem('harni_web_auto_approve') === 'true',
  customApiKey: '',
  customBaseUrl: initialProviderBaseUrls[initialSessionsData.initialProvider || savedProvider] || '',
  providerBaseUrls: initialProviderBaseUrls,
  customProviderName: localStorage.getItem('harni_web_custom_provider_name') || '',
  customProviders: loadSavedCustomProviders(),
  isSettingsOpen: false,
  settingsInitialTab: null,
  theme: getInitialTheme(),
  locale: getInitialLocale(),
  fontSize: localStorage.getItem('harni_web_font_size') || 'sm',
  codeFont: localStorage.getItem('harni_web_code_font') || 'fira',
  compactMode: localStorage.getItem('harni_web_compact_mode') === 'true',
  notificationsEnabled: localStorage.getItem('harni_web_notifications_enabled') !== 'false',
  notificationSoundEnabled: localStorage.getItem('harni_web_notification_sound_enabled') !== 'false',
  notifyOnlyWhenHidden: localStorage.getItem('harni_web_notify_only_when_hidden') !== 'false',
  mcpEnabled: localStorage.getItem('harni_web_mcp_enabled') === 'true',
  mcpConfig: localStorage.getItem('harni_web_mcp_config') || DEFAULT_MCP_CONFIG,
  serverAuthToken: getServerAuthToken(),
  autoTestEnabled: localStorage.getItem('harni_web_auto_test_enabled') !== 'false',
  autoTestCommand: localStorage.getItem('harni_web_auto_test_command') || '',
  gitCheckpointEnabled: localStorage.getItem('harni_web_git_checkpoint_enabled') !== 'false',
  worktreeIsolationEnabled: localStorage.getItem('harni_web_worktree_isolation_enabled') === 'true',
  subagentsEnabled: localStorage.getItem('harni_web_subagents_enabled') !== 'false',
  subagentModelTierMaps: loadSavedSubagentModelTierMaps(),
  strictOrchestration: localStorage.getItem('harni_web_strict_orchestration') === 'true',
  localOnlyMode: localStorage.getItem('harni_web_local_only_mode') === 'true',
  contextWindow: savedContextWindow,
  modelContextWindows: loadSavedModelContextWindows(),
  quotaInfo: null,
  isLoadingQuota: false,
  workflowPlugins: [],
  isLoadingPlugins: false,

  setThinkingDepth: (depth) => {
    safeStorageSet('harni_web_thinking_depth', depth);
    set({ thinkingDepth: depth });
    syncSettingsToDB({ thinking_depth: depth });
  },

  setAutoApprove: (enabled) => {
    safeStorageSet('harni_web_auto_approve', String(enabled));
    set({ autoApprove: enabled });
    syncSettingsToDB({ auto_approve: String(enabled) });
  },

  setCustomApiKey: (key) => {
    set({ customApiKey: key });
  },

  setCustomBaseUrl: (url) => {
    get().setProviderBaseUrl(get().selectedProvider, url);
  },

  setProviderBaseUrl: (provider, url) => {
    const trimmed = url.trim();
    const updated = { ...get().providerBaseUrls, [provider]: trimmed };
    safeStorageSet('harni_web_provider_base_urls', JSON.stringify(updated));
    safeStorageSet(`harni_web_base_url_${provider}`, trimmed);
    if (provider === get().selectedProvider) {
      set({ customBaseUrl: trimmed, providerBaseUrls: updated });
    } else {
      set({ providerBaseUrls: updated });
    }
    syncSettingsToDB({ [`base_url_${provider}`]: trimmed });
  },

  setCustomProviderName: (name) => {
    safeStorageSet('harni_web_custom_provider_name', name);
    set({ customProviderName: name });
    syncSettingsToDB({ custom_provider_name: name });
  },

  setCustomProviders: (providers) => {
    const serialized = JSON.stringify(providers);
    safeStorageSet('harni_web_custom_providers', serialized);
    set({ customProviders: providers });
    syncSettingsToDB({ custom_providers: serialized });
  },

  upsertCustomProvider: (provider) => {
    const current = get().customProviders || [];
    const idx = current.findIndex((p) => p.id === provider.id);
    const updated =
      idx >= 0
        ? current.map((p, i) => (i === idx ? { ...p, ...provider } : p))
        : [...current, provider];
    get().setCustomProviders(updated);
    if (provider.defaultBaseUrl && !get().providerBaseUrls[provider.id]) {
      get().setProviderBaseUrl(provider.id, provider.defaultBaseUrl);
    }
  },

  deleteCustomProvider: (providerId) => {
    const current = get().customProviders || [];
    const updated = current.filter((p) => p.id !== providerId);
    get().setCustomProviders(updated);
    get().deleteCredential(providerId);
    if (get().selectedProvider === providerId) {
      get().setProvider(get().localOnlyMode ? 'ollama' : 'antigravity');
    }
  },

  setTheme: (theme) => {
    safeStorageSet('harni_web_theme', theme);
    set({ theme });
    syncSettingsToDB({ theme });
  },

  setLocale: (next) => {
    const normalized = normalizeLocale(next);
    safeStorageSet(LOCALE_STORAGE_KEY, normalized);
    setCurrentLocale(normalized);
    set({ locale: normalized });
    applyDocumentLocale(normalized);
    syncSettingsToDB({ locale: normalized });
    const ws = get().ws;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'locale:set', payload: { locale: normalized } }));
    }
  },

  setFontSize: (fontSize) => {
    safeStorageSet('harni_web_font_size', fontSize);
    set({ fontSize });
    syncSettingsToDB({ font_size: fontSize });
  },

  setCodeFont: (codeFont) => {
    safeStorageSet('harni_web_code_font', codeFont);
    set({ codeFont });
    syncSettingsToDB({ code_font: codeFont });
  },

  setCompactMode: (compactMode) => {
    safeStorageSet('harni_web_compact_mode', String(compactMode));
    set({ compactMode });
    syncSettingsToDB({ compact_mode: String(compactMode) });
  },

  setNotificationsEnabled: (notificationsEnabled) => {
    safeStorageSet('harni_web_notifications_enabled', String(notificationsEnabled));
    set({ notificationsEnabled });
    syncSettingsToDB({ notifications_enabled: String(notificationsEnabled) });
  },

  setNotificationSoundEnabled: (notificationSoundEnabled) => {
    safeStorageSet('harni_web_notification_sound_enabled', String(notificationSoundEnabled));
    set({ notificationSoundEnabled });
    syncSettingsToDB({ notification_sound_enabled: String(notificationSoundEnabled) });
  },

  setNotifyOnlyWhenHidden: (notifyOnlyWhenHidden) => {
    safeStorageSet('harni_web_notify_only_when_hidden', String(notifyOnlyWhenHidden));
    set({ notifyOnlyWhenHidden });
    syncSettingsToDB({ notify_only_when_hidden: String(notifyOnlyWhenHidden) });
  },

  setServerAuthToken: (token: string) => {
    safeStorageSet('harni_web_server_auth_token', token);
    set({ serverAuthToken: token });
  },

  setMcpEnabled: (mcpEnabled) => {
    safeStorageSet('harni_web_mcp_enabled', String(mcpEnabled));
    set({ mcpEnabled });
    syncSettingsToDB({ mcp_enabled: String(mcpEnabled) });
  },

  setMcpConfig: (mcpConfig) => {
    safeStorageSet('harni_web_mcp_config', mcpConfig);
    set({ mcpConfig });
    syncSettingsToDB({ mcp_config: mcpConfig });
  },

  setAutoTestEnabled: (enabled) => {
    safeStorageSet('harni_web_auto_test_enabled', String(enabled));
    set({ autoTestEnabled: enabled });
    syncSettingsToDB({ auto_test_enabled: String(enabled) });
  },

  setAutoTestCommand: (cmd) => {
    safeStorageSet('harni_web_auto_test_command', cmd);
    set({ autoTestCommand: cmd });
    syncSettingsToDB({ auto_test_command: cmd });
  },

  setGitCheckpointEnabled: (enabled) => {
    safeStorageSet('harni_web_git_checkpoint_enabled', String(enabled));
    set({ gitCheckpointEnabled: enabled });
    syncSettingsToDB({ git_checkpoint_enabled: String(enabled) });
    if (enabled) {
      ensureGitWorkspacePluginEnabled(get);
    }
  },

  setWorktreeIsolationEnabled: (enabled) => {
    safeStorageSet('harni_web_worktree_isolation_enabled', String(enabled));
    set({ worktreeIsolationEnabled: enabled });
    syncSettingsToDB({ worktree_isolation_enabled: String(enabled) });
    if (enabled) {
      ensureGitWorkspacePluginEnabled(get);
    }
  },

  setSubagentsEnabled: (enabled) => {
    safeStorageSet('harni_web_subagents_enabled', String(enabled));
    set({ subagentsEnabled: enabled });
    syncSettingsToDB({ subagents_enabled: String(enabled) });
  },

  setSubagentModelTierMap: (provider, tierMap) => {
    const clean = sanitizeSubagentTierMap(tierMap);
    const next = { ...(get().subagentModelTierMaps || {}) };
    if (Object.keys(clean).length > 0) {
      next[provider] = clean;
    } else {
      delete next[provider];
    }
    const serialized = JSON.stringify(next);
    safeStorageSet('harni_web_subagent_model_tier_maps', serialized);
    set({ subagentModelTierMaps: next });
    syncSettingsToDB({ subagent_model_tier_maps: serialized });
  },

  setStrictOrchestration: (enabled) => {
    safeStorageSet('harni_web_strict_orchestration', String(enabled));
    set({ strictOrchestration: enabled });
    syncSettingsToDB({ strict_orchestration: String(enabled) });
  },

  setLocalOnlyMode: (enabled) => {
    const next = Boolean(enabled);
    safeStorageSet('harni_web_local_only_mode', String(next));
    set({ localOnlyMode: next });
    syncSettingsToDB({ local_only_mode: String(next) });
    if (next) {
      const state = get();
      const currentProvider = state.selectedProvider;
      const customProv = (state.customProviders || []).find((p) => p.id === currentProvider);
      const currentBaseUrl =
        state.providerBaseUrls[currentProvider] ||
        (currentProvider === 'custom' ? state.customBaseUrl : undefined) ||
        customProv?.defaultBaseUrl;
      if (!isLocalProviderConfig(currentProvider, currentBaseUrl)) {
        state.setProvider('ollama');
      }
    }
  },

  setContextWindow: (contextWindow) => {
    if (contextWindow && contextWindow > 0) {
      safeStorageSet('harni_web_context_window', String(contextWindow));
      syncSettingsToDB({ context_window: String(contextWindow) });
    } else {
      localStorage.removeItem('harni_web_context_window');
      syncSettingsToDB({ context_window: '' });
    }
    set({ contextWindow });
  },

  setModelContextWindow: (modelId, contextWindow) => {
    const current = { ...get().modelContextWindows };
    if (contextWindow && contextWindow > 0) {
      current[modelId] = contextWindow;
      syncSettingsToDB({ [`context_window_${modelId}`]: String(contextWindow) });
    } else {
      delete current[modelId];
      syncSettingsToDB({ [`context_window_${modelId}`]: '' });
    }
    safeStorageSet('harni_web_context_windows', JSON.stringify(current));
    set({ modelContextWindows: current });
  },

  setSettingsOpen: (open) => {
    set({ isSettingsOpen: open, ...(open ? {} : { settingsInitialTab: null }) });
    if (open) {
      get().fetchWorkflowPlugins();
      if (get().selectedProvider === 'antigravity') {
        get().fetchModelQuota('antigravity');
      }
    }
  },

  openSettingsTab: (tab) => {
    set({ settingsInitialTab: tab });
    get().setSettingsOpen(true);
  },

  fetchModelQuota: async (providerParam, forceRefresh = false) => {
    const provider = providerParam || get().selectedProvider;
    set({ isLoadingQuota: true });
    try {
      const query = new URLSearchParams({
        provider,
        ...(forceRefresh ? { refresh: 'true' } : {}),
      });
      const res = await apiFetch(`/api/models/quota?${query.toString()}`);
      if (res.ok) {
        const data = await res.json();
        set({ quotaInfo: data });
        return data;
      }
    } catch (err) {
      console.warn('[createSettingsSlice] Failed to fetch quota info:', err);
    } finally {
      set({ isLoadingQuota: false });
    }
    return null;
  },
  fetchWorkflowPlugins: async () => {
    set({ isLoadingPlugins: true });
    try {
      const res = await apiFetch('/api/plugins');
      if (res.ok) {
        const data = await res.json();
        const plugins: WorkflowPluginMetadata[] = data.plugins || [];
        const autoTestPlugin = plugins.find((p) => p.id === 'harni.auto-test-repair');
        if (autoTestPlugin) {
          safeStorageSet('harni_web_auto_test_enabled', String(autoTestPlugin.enabled));
          set({ workflowPlugins: plugins, autoTestEnabled: autoTestPlugin.enabled });
        } else {
          set({ workflowPlugins: plugins });
        }
      }
    } catch (err) {
      console.warn('[createSettingsSlice] Failed to fetch workflow plugins:', err);
    } finally {
      set({ isLoadingPlugins: false });
    }
  },

  toggleWorkflowPlugin: async (id: string, enabled: boolean) => {
    const prev = get().workflowPlugins;
    const optimistic = prev.map((p) => (p.id === id ? { ...p, enabled } : p));
    set({
      workflowPlugins: optimistic,
    });

    try {
      const res = await apiFetch('/api/plugins/toggle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, enabled }),
      });
      if (res.ok) {
        const data = await res.json();
        const nextPlugins: WorkflowPluginMetadata[] = data.plugins || optimistic;
        if (data.plugins) {
          set({ workflowPlugins: nextPlugins });
        }
        if (id === 'harni.auto-test-repair') {
          const updatedPlugin = nextPlugins.find((p) => p.id === id);
          const nextEnabled = updatedPlugin ? updatedPlugin.enabled : enabled;
          safeStorageSet('harni_web_auto_test_enabled', String(nextEnabled));
          set({ autoTestEnabled: nextEnabled });
          syncSettingsToDB({ auto_test_enabled: String(nextEnabled) });
        } else if (id === 'harni.git-workspace') {
          const updatedPlugin = nextPlugins.find((p) => p.id === id);
          const nextEnabled = updatedPlugin ? updatedPlugin.enabled : enabled;
          if (nextEnabled && !get().gitCheckpointEnabled && !get().worktreeIsolationEnabled) {
            get().setGitCheckpointEnabled(true);
          }
        }
      } else {
        set({ workflowPlugins: prev });
      }
    } catch (err) {
      console.warn('[createSettingsSlice] Failed to toggle workflow plugin:', err);
      set({ workflowPlugins: prev });
    }
  },
});
