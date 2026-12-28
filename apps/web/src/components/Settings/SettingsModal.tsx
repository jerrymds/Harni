import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Bell,
  BookOpen,
  Bot,
  Brain,
  Check,
  Code2,
  Copy,
  Cpu,
  FileCode,
  FlaskConical,
  FolderTree,
  GitBranch,
  Globe,
  Hash,
  Key,
  Layers,
  Lock,
  Palette,
  Plus,
  RefreshCw,
  RotateCcw,
  Scale,
  Search,
  Server,
  Shield,
  ShieldCheck,
  Sliders,
  Sparkles,
  Tag,
  Terminal,
  Trash2,
  Type,
  Volume2,
  Wrench,
  X,
  Zap,
} from 'lucide-react';
import type { AgentSkill, LLMProviderConfig, LLMProviderType, ModelInfo } from '@harni/types';
import { LOCALE_OPTIONS, type AppLocale } from '../../i18n/index.js';
import { useI18n } from '../../i18n/useI18n.js';
import type { TranslationKey, TranslationParams } from '../../i18n/types.js';
import { useAgentStore, useShallow } from '../../store/useAgentStore.js';
import { isLocalProviderConfig, isLocalUrl } from '../../utils/localOnly.js';
import { formatTokenCount, resolveModelContextWindow } from '../../utils/modelContext.js';
import {
  getNotificationPermission,
  requestNotificationPermission,
  sendDesktopNotification,
} from '../../utils/notifications.js';
import { McpManager } from './Mcp/McpManager.js';
import { MemoryManager } from './Memory/MemoryManager.js';
import { ProviderModal } from './Models/ProviderModal.js';
import { AntigravityQuotaPool } from './Models/AntigravityQuotaPool.js';
import { DecisionModelSection } from './Models/DecisionModelSection.js';
import { OsSandboxSection } from './Tools/OsSandboxSection.js';
import { UserHooksSection } from './Tools/UserHooksSection.js';
import { getProviderConfig, resolveAllProviders } from './Models/providerRegistry.js';

type SettingsTab = 'models' | 'decision' | 'tools' | 'skills' | 'memory' | 'mcp' | 'appearance';

function getDefaultTierPlaceholder(
  provider: string,
  tier: 'fast' | 'reasoning',
  translate: (key: TranslationKey, params?: TranslationParams) => string,
): string {
  if (provider === 'antigravity') {
    return translate('settings.tools.tierDefault', {
      model: tier === 'fast' ? 'gemini-3.8-flash' : 'gemini-3.8-pro',
    });
  }
  if (provider === 'anthropic') {
    return translate('settings.tools.tierDefault', {
      model: tier === 'fast' ? 'claude-3-5-haiku-latest' : 'claude-3-7-sonnet-latest',
    });
  }
  if (provider === 'openai') {
    return translate('settings.tools.tierDefault', {
      model: tier === 'fast' ? 'gpt-4o-mini' : 'o3-mini',
    });
  }
  return translate('settings.tools.tierDefaultFallback');
}

export const SettingsModal: React.FC = () => {
  const { t, locale, setLocale } = useI18n();
  const {
    isSettingsOpen,
    setSettingsOpen,
    settingsInitialTab,
    selectedProvider,
    setProvider,
    selectedModel,
    setModel,
    contextWindow,
    setContextWindow,
    modelContextWindows,
    setModelContextWindow,
    serverAuthToken,
    setServerAuthToken,
    availableModels,
    isLoadingModels,
    fetchModels,
    customApiKey,
    setCustomApiKey,
    customBaseUrl,
    setCustomBaseUrl,
    customProviderName,
    setCustomProviderName,
    customProviders,
    upsertCustomProvider,
    deleteCustomProvider,
    autoApprove,
    setAutoApprove,
    autoTestCommand,
    setAutoTestCommand,
    subagentsEnabled,
    setSubagentsEnabled,
    subagentModelTierMaps,
    setSubagentModelTierMap,
    strictOrchestration,
    setStrictOrchestration,
    localOnlyMode,
    setLocalOnlyMode,
    theme,
    setTheme,
    fontSize,
    setFontSize,
    codeFont,
    setCodeFont,
    compactMode,
    setCompactMode,
    notificationsEnabled,
    setNotificationsEnabled,
    notificationSoundEnabled,
    setNotificationSoundEnabled,
    notifyOnlyWhenHidden,
    setNotifyOnlyWhenHidden,
    mcpEnabled,
    setMcpEnabled,
    mcpConfig,
    setMcpConfig,
    skills,
    isLoadingSkills,
    fetchSkills,
    credentials,
    fetchCredentials,
    saveCredential,
    deleteCredential,
    providerBaseUrls,
    setProviderBaseUrl,

    anthropicAuthInfo,
    fetchAnthropicAuthStatus,
    startAnthropicLogin,
    submitAnthropicCode,
    logoutAnthropic,
    openaiAuthInfo,
    fetchOpenAIAuthStatus,
    loginWithOpenAI,
    logoutOpenAI,
    gitCheckpointEnabled,
    setGitCheckpointEnabled,
    worktreeIsolationEnabled,
    setWorktreeIsolationEnabled,
    checkpoints,
    rollbackCheckpoint,
    isRevertingCheckpoint,
    currentSessionId,
    workflowPlugins,
    isLoadingPlugins,
    fetchWorkflowPlugins,
    toggleWorkflowPlugin,
  } = useAgentStore(
    useShallow((s) => ({
      isSettingsOpen: s.isSettingsOpen,
      setSettingsOpen: s.setSettingsOpen,
      settingsInitialTab: s.settingsInitialTab,
      selectedProvider: s.selectedProvider,
      setProvider: s.setProvider,
      selectedModel: s.selectedModel,
      setModel: s.setModel,
      contextWindow: s.contextWindow,
      setContextWindow: s.setContextWindow,
      modelContextWindows: s.modelContextWindows,
      setModelContextWindow: s.setModelContextWindow,
      serverAuthToken: s.serverAuthToken,
      setServerAuthToken: s.setServerAuthToken,
      availableModels: s.availableModels,
      isLoadingModels: s.isLoadingModels,
      fetchModels: s.fetchModels,
      customApiKey: s.customApiKey,
      setCustomApiKey: s.setCustomApiKey,
      customBaseUrl: s.customBaseUrl,
      setCustomBaseUrl: s.setCustomBaseUrl,
      customProviderName: s.customProviderName,
      setCustomProviderName: s.setCustomProviderName,
      customProviders: s.customProviders,
      upsertCustomProvider: s.upsertCustomProvider,
      deleteCustomProvider: s.deleteCustomProvider,
      autoApprove: s.autoApprove,
      setAutoApprove: s.setAutoApprove,
      autoTestCommand: s.autoTestCommand,
      setAutoTestCommand: s.setAutoTestCommand,
      gitCheckpointEnabled: s.gitCheckpointEnabled,
      setGitCheckpointEnabled: s.setGitCheckpointEnabled,
      worktreeIsolationEnabled: s.worktreeIsolationEnabled,
      setWorktreeIsolationEnabled: s.setWorktreeIsolationEnabled,
      subagentsEnabled: s.subagentsEnabled,
      setSubagentsEnabled: s.setSubagentsEnabled,
      subagentModelTierMaps: s.subagentModelTierMaps,
      setSubagentModelTierMap: s.setSubagentModelTierMap,
      strictOrchestration: s.strictOrchestration,
      setStrictOrchestration: s.setStrictOrchestration,
      localOnlyMode: s.localOnlyMode,
      setLocalOnlyMode: s.setLocalOnlyMode,
      checkpoints: s.checkpoints,
      rollbackCheckpoint: s.rollbackCheckpoint,
      isRevertingCheckpoint: s.isRevertingCheckpoint,
      currentSessionId: s.currentSessionId,
      theme: s.theme,
      setTheme: s.setTheme,
      fontSize: s.fontSize,
      setFontSize: s.setFontSize,
      codeFont: s.codeFont,
      setCodeFont: s.setCodeFont,
      compactMode: s.compactMode,
      setCompactMode: s.setCompactMode,
      notificationsEnabled: s.notificationsEnabled,
      setNotificationsEnabled: s.setNotificationsEnabled,
      notificationSoundEnabled: s.notificationSoundEnabled,
      setNotificationSoundEnabled: s.setNotificationSoundEnabled,
      notifyOnlyWhenHidden: s.notifyOnlyWhenHidden,
      setNotifyOnlyWhenHidden: s.setNotifyOnlyWhenHidden,
      mcpEnabled: s.mcpEnabled,
      setMcpEnabled: s.setMcpEnabled,
      mcpConfig: s.mcpConfig,
      setMcpConfig: s.setMcpConfig,
      skills: s.skills,
      isLoadingSkills: s.isLoadingSkills,
      fetchSkills: s.fetchSkills,
      credentials: s.credentials,
      fetchCredentials: s.fetchCredentials,
      saveCredential: s.saveCredential,
      deleteCredential: s.deleteCredential,
      providerBaseUrls: s.providerBaseUrls,
      setProviderBaseUrl: s.setProviderBaseUrl,

      anthropicAuthInfo: s.anthropicAuthInfo,
      fetchAnthropicAuthStatus: s.fetchAnthropicAuthStatus,
      startAnthropicLogin: s.startAnthropicLogin,
      submitAnthropicCode: s.submitAnthropicCode,
      logoutAnthropic: s.logoutAnthropic,
      openaiAuthInfo: s.openaiAuthInfo,
      fetchOpenAIAuthStatus: s.fetchOpenAIAuthStatus,
      loginWithOpenAI: s.loginWithOpenAI,
      logoutOpenAI: s.logoutOpenAI,
      workflowPlugins: s.workflowPlugins,
      isLoadingPlugins: s.isLoadingPlugins,
      fetchWorkflowPlugins: s.fetchWorkflowPlugins,
      toggleWorkflowPlugin: s.toggleWorkflowPlugin,
    }))
  );


  const [activeTab, setActiveTab] = useState<SettingsTab>('models');
  const [isAuthenticating, setIsAuthenticating] = useState(false);
  const [googleClientIdInput, setGoogleClientIdInput] = useState('');
  const [googleClientSecretInput, setGoogleClientSecretInput] = useState('');
  const [showGcpConfig, setShowGcpConfig] = useState(false);
  const [claudeCodeInput, setClaudeCodeInput] = useState('');
  const [claudeLoginStarted, setClaudeLoginStarted] = useState(false);
  const [claudeSubmitting, setClaudeSubmitting] = useState(false);
  const [claudeError, setClaudeError] = useState<string | null>(null);
  const [openaiLoggingIn, setOpenaiLoggingIn] = useState(false);
  const [openaiError, setOpenaiError] = useState<string | null>(null);

  // Provider Registry Modal State
  const [providerSearchQuery, setProviderSearchQuery] = useState('');
  const [isProviderModalOpen, setIsProviderModalOpen] = useState(false);
  const [providerModalTab, setProviderModalTab] = useState<'presets' | 'custom'>('presets');
  const [editingProviderConfig, setEditingProviderConfig] = useState<LLMProviderConfig | null>(null);

  // Form State
  const [customModelInput, setCustomModelInput] = useState(selectedModel);
  const [contextInput, setContextInput] = useState('');
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [serverAuthTokenInput, setServerAuthTokenInput] = useState(serverAuthToken);
  const [baseUrlInput, setBaseUrlInput] = useState(providerBaseUrls[selectedProvider] || '');
  const [providerNameInput, setProviderNameInput] = useState(customProviderName);
  const [autoApproveInput, setAutoApproveInput] = useState(autoApprove);
  const [autoTestCommandInput, setAutoTestCommandInput] = useState(autoTestCommand);
  const [gitCheckpointEnabledInput, setGitCheckpointEnabledInput] = useState(gitCheckpointEnabled);
  const [worktreeIsolationEnabledInput, setWorktreeIsolationEnabledInput] = useState(worktreeIsolationEnabled);
  const [subagentsEnabledInput, setSubagentsEnabledInput] = useState(subagentsEnabled);
  const [strictOrchestrationInput, setStrictOrchestrationInput] = useState(Boolean(strictOrchestration));
  const [tierFastInput, setTierFastInput] = useState(
    (subagentModelTierMaps || {})[selectedProvider]?.fast || '',
  );
  const [tierReasoningInput, setTierReasoningInput] = useState(
    (subagentModelTierMaps || {})[selectedProvider]?.reasoning || '',
  );
  const [themeInput, setThemeInput] = useState(theme);
  const [localeInput, setLocaleInput] = useState<AppLocale>(locale);
  const initialLocaleRef = useRef<AppLocale>(locale);
  const [fontSizeInput, setFontSizeInput] = useState(fontSize);
  const [codeFontInput, setCodeFontInput] = useState(codeFont);
  const [compactModeInput, setCompactModeInput] = useState(compactMode);
  const [notificationsEnabledInput, setNotificationsEnabledInput] = useState(notificationsEnabled);
  const [notificationSoundEnabledInput, setNotificationSoundEnabledInput] = useState(notificationSoundEnabled);
  const [notifyOnlyWhenHiddenInput, setNotifyOnlyWhenHiddenInput] = useState(notifyOnlyWhenHidden);
  const [notificationPermission, setNotificationPermission] = useState<NotificationPermission | 'unsupported'>(() =>
    getNotificationPermission(),
  );
  const [mcpEnabledInput, setMcpEnabledInput] = useState(mcpEnabled);
  const [mcpConfigInput, setMcpConfigInput] = useState(mcpConfig);
  const [mcpJsonError, setMcpJsonError] = useState<string | null>(null);

  // Store initial appearance to revert on cancel
  const [initialAppearance, setInitialAppearance] = useState({
    theme,
    fontSize,
    codeFont,
    compactMode,
  });

  const [searchQuery, setSearchQuery] = useState('');
  const [skillSearchQuery, setSkillSearchQuery] = useState('');
  const [viewingSkill, setViewingSkill] = useState<AgentSkill | null>(null);
  const [isSaved, setIsSaved] = useState(false);
  const [copiedTemplate, setCopiedTemplate] = useState(false);
  const handleCancelRef = useRef<() => void>(() => {});

  useEffect(() => {
    if (!isSettingsOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (isProviderModalOpen) {
        setIsProviderModalOpen(false);
        setEditingProviderConfig(null);
        return;
      }
      if (viewingSkill) {
        setViewingSkill(null);
        return;
      }
      handleCancelRef.current();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isSettingsOpen, isProviderModalOpen, viewingSkill]);

  useEffect(() => {
    if (isSettingsOpen) {
      fetchWorkflowPlugins();
      setCustomModelInput(selectedModel);
      const initialCtx = (selectedModel && modelContextWindows[selectedModel]) || contextWindow;
      setContextInput(initialCtx ? String(initialCtx) : '');
      setServerAuthTokenInput(serverAuthToken);
      const currentProviderBaseUrl = providerBaseUrls[selectedProvider] || '';
      setBaseUrlInput(currentProviderBaseUrl);
      setApiKeyInput(credentials[selectedProvider]?.maskedKey || '');
      setProviderNameInput(customProviderName);
      setAutoApproveInput(autoApprove);
      setAutoTestCommandInput(autoTestCommand);
      setGitCheckpointEnabledInput(gitCheckpointEnabled);
      setWorktreeIsolationEnabledInput(worktreeIsolationEnabled);
      setSubagentsEnabledInput(subagentsEnabled);
      setStrictOrchestrationInput(Boolean(strictOrchestration));
      const activeTierMap = (subagentModelTierMaps || {})[selectedProvider] || {};
      setTierFastInput(activeTierMap.fast || '');
      setTierReasoningInput(activeTierMap.reasoning || '');
      setThemeInput(theme);
      setLocaleInput(locale);
      initialLocaleRef.current = locale;
      setFontSizeInput(fontSize);
      setCodeFontInput(codeFont);
      setCompactModeInput(compactMode);
      setNotificationsEnabledInput(notificationsEnabled);
      setNotificationSoundEnabledInput(notificationSoundEnabled);
      setNotifyOnlyWhenHiddenInput(notifyOnlyWhenHidden);
      setNotificationPermission(getNotificationPermission());
      if (
        settingsInitialTab &&
        (['models', 'decision', 'tools', 'skills', 'memory', 'mcp', 'appearance'] as const).includes(
          settingsInitialTab as SettingsTab,
        )
      ) {
        setActiveTab(settingsInitialTab as SettingsTab);
      }
      setInitialAppearance({
        theme,
        fontSize,
        codeFont,
        compactMode,
      });
      setMcpEnabledInput(mcpEnabled);
      setMcpConfigInput(mcpConfig);
      fetchCredentials().then(() => {
        const latest = useAgentStore.getState().credentials[selectedProvider];
        if (latest?.maskedKey) {
          setApiKeyInput(latest.maskedKey);
        }
      });
      fetchAnthropicAuthStatus();
      fetchOpenAIAuthStatus();
      fetchModels(selectedProvider, undefined, currentProviderBaseUrl || undefined);
      fetchSkills();
    }
  }, [isSettingsOpen]);

  useEffect(() => {
    if (isSettingsOpen) {
      setGitCheckpointEnabledInput(gitCheckpointEnabled);
      setWorktreeIsolationEnabledInput(worktreeIsolationEnabled);
    }
  }, [isSettingsOpen, gitCheckpointEnabled, worktreeIsolationEnabled]);




  if (!isSettingsOpen) return null;

  // Real, live models returned from the ModelService / API
  const rawLiveModels: ModelInfo[] = availableModels[selectedProvider] || [];
  const liveModels = rawLiveModels;

  // Filter models based on search query
  const filteredModels = liveModels.filter(
    (m) =>
      m.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      m.id.toLowerCase().includes(searchQuery.toLowerCase()),
  );

  const currentTargetModel = customModelInput.trim() || selectedModel;
  const currentModelInfo = rawLiveModels.find((m) => m.id === currentTargetModel);
  const defaultModelContext = resolveModelContextWindow(
    currentTargetModel,
    selectedProvider,
    currentModelInfo,
  );
  const parsedCustomContext = parseInt(contextInput.trim(), 10);
  const hasCustomContext = Number.isFinite(parsedCustomContext) && parsedCustomContext > 0;

  const allProviders = resolveAllProviders(customProviders, providerNameInput || customProviderName);
  const filteredProviders = allProviders.filter((p) => {
    if (!providerSearchQuery.trim()) return true;
    const q = providerSearchQuery.toLowerCase();
    return (
      p.name.toLowerCase().includes(q) ||
      p.id.toLowerCase().includes(q) ||
      p.description.toLowerCase().includes(q) ||
      (p.badge && p.badge.toLowerCase().includes(q))
    );
  });
  const activeProviderConfig = getProviderConfig(
    selectedProvider,
    customProviders,
    providerNameInput || customProviderName,
  );

  const isProviderConfigured = (providerId: string): boolean => {
    if (providerId === 'antigravity' || providerId === 'ollama' || providerId === 'lmstudio' || providerId === 'vllm') {
      return true;
    }
    if (providerId === 'anthropic' && (anthropicAuthInfo?.authenticated || credentials['anthropic-oauth']?.configured)) {
      return true;
    }
    if (providerId === 'openai' && (openaiAuthInfo?.authenticated || credentials['openai-oauth']?.configured)) {
      return true;
    }
    return Boolean(credentials[providerId]?.configured);
  };

  const handleProviderChange = (newProvider: LLMProviderType) => {
    setProvider(newProvider);
    const latestState = useAgentStore.getState();
    const targetConfig = getProviderConfig(newProvider, latestState.customProviders, providerNameInput || customProviderName);
    const targetBaseUrl = latestState.providerBaseUrls[newProvider] || '';
    setBaseUrlInput(targetBaseUrl);
    setApiKeyInput(latestState.credentials[newProvider]?.maskedKey || '');
    const nextModel = latestState.selectedModel || targetConfig.defaultModel || '';
    setCustomModelInput(nextModel);
    const existingCtx = nextModel ? latestState.modelContextWindows[nextModel] : undefined;
    setContextInput(existingCtx ? String(existingCtx) : '');
    const nextTierMap = (latestState.subagentModelTierMaps || {})[newProvider] || {};
    setTierFastInput(nextTierMap.fast || '');
    setTierReasoningInput(nextTierMap.reasoning || '');

    if (newProvider === 'anthropic') {
      fetchAnthropicAuthStatus();
    }
    if (newProvider === 'openai') fetchOpenAIAuthStatus();
    fetchModels(newProvider, undefined, targetBaseUrl || targetConfig.defaultBaseUrl || undefined);
  };

  const handleSelectModel = (modelId: string) => {
    setCustomModelInput(modelId);
    const existing = modelContextWindows[modelId];
    if (existing) {
      setContextInput(String(existing));
    } else {
      setContextInput('');
    }
  };

  const handleToggleLocalOnlyMode = () => {
    const prevProvider = selectedProvider;
    const next = !localOnlyMode;
    setLocalOnlyMode(next);
    const latestState = useAgentStore.getState();
    if (latestState.selectedProvider !== prevProvider) {
      const newProvider = latestState.selectedProvider;
      const targetConfig = getProviderConfig(
        newProvider,
        latestState.customProviders,
        providerNameInput || customProviderName,
      );
      const targetBaseUrl = latestState.providerBaseUrls[newProvider] || '';
      setBaseUrlInput(targetBaseUrl);
      setApiKeyInput(latestState.credentials[newProvider]?.maskedKey || '');
      const nextModel = latestState.selectedModel || targetConfig.defaultModel || '';
      setCustomModelInput(nextModel);
      const existingCtx = nextModel ? latestState.modelContextWindows[nextModel] : undefined;
      setContextInput(existingCtx ? String(existingCtx) : '');
      const nextTierMap = (latestState.subagentModelTierMaps || {})[newProvider] || {};
      setTierFastInput(nextTierMap.fast || '');
      setTierReasoningInput(nextTierMap.reasoning || '');
    }
  };

  // Live preview handlers for appearance
  const handleLiveThemeChange = (newTheme: string) => {
    setThemeInput(newTheme);
    setTheme(newTheme); // Live preview immediately!
  };

  const handleLiveLocaleChange = (nextLocale: AppLocale) => {
    setLocaleInput(nextLocale);
    setLocale(nextLocale); // Live preview immediately!
  };

  const handleLiveFontSizeChange = (newSize: string) => {
    setFontSizeInput(newSize);
    setFontSize(newSize); // Live preview immediately!
  };

  const handleLiveCodeFontChange = (newFont: string) => {
    setCodeFontInput(newFont);
    setCodeFont(newFont); // Live preview immediately!
  };

  const handleLiveCompactToggle = () => {
    const next = !compactModeInput;
    setCompactModeInput(next);
    setCompactMode(next); // Live preview immediately!
  };

  const handleCancel = () => {
    // Revert live changes
    setTheme(initialAppearance.theme);
    setFontSize(initialAppearance.fontSize);
    setCodeFont(initialAppearance.codeFont);
    setCompactMode(initialAppearance.compactMode);
    if (locale !== initialLocaleRef.current) {
      setLocale(initialLocaleRef.current);
    }
    setSettingsOpen(false);
  };
  handleCancelRef.current = handleCancel;

  const handleSave = () => {
    // Validate MCP JSON if modified
    if (mcpEnabledInput) {
      try {
        JSON.parse(mcpConfigInput);
        setMcpJsonError(null);
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        setMcpJsonError(t('settings.mcpJsonError', { message }));
        setActiveTab('mcp');
        return;
      }
    }

    const currentMasked = credentials[selectedProvider]?.maskedKey || '';
    const trimmedKey = apiKeyInput.trim();

    if (!trimmedKey) {
      if (credentials[selectedProvider]?.configured) {
        deleteCredential(selectedProvider);
      }
    } else if (trimmedKey !== currentMasked) {
      saveCredential(selectedProvider, trimmedKey);
    }

    const trimmedModel = customModelInput.trim();
    setModel(trimmedModel);
    const parsedCtx = parseInt(contextInput.trim(), 10);
    const validCustomCtx = Number.isFinite(parsedCtx) && parsedCtx > 0 ? parsedCtx : null;
    setContextWindow(validCustomCtx);
    if (trimmedModel) {
      setModelContextWindow(trimmedModel, validCustomCtx);
    }

    setServerAuthToken(serverAuthTokenInput.trim());
    setProviderBaseUrl(selectedProvider, baseUrlInput.trim());
    setCustomProviderName(providerNameInput.trim());
    setAutoApprove(autoApproveInput);
    setAutoTestCommand(autoTestCommandInput.trim());
    setGitCheckpointEnabled(gitCheckpointEnabledInput);
    setWorktreeIsolationEnabled(worktreeIsolationEnabledInput);
    setSubagentsEnabled(subagentsEnabledInput);
    setStrictOrchestration?.(strictOrchestrationInput);
    setSubagentModelTierMap?.(selectedProvider, {
      ...(tierFastInput.trim() ? { fast: tierFastInput.trim() } : {}),
      ...(tierReasoningInput.trim() ? { reasoning: tierReasoningInput.trim() } : {}),
    });
    setTheme(themeInput);
    setLocale(localeInput);
    setFontSize(fontSizeInput);
    setCodeFont(codeFontInput);
    setCompactMode(compactModeInput);
    setNotificationsEnabled?.(notificationsEnabledInput);
    setNotificationSoundEnabled?.(notificationSoundEnabledInput);
    setNotifyOnlyWhenHidden?.(notifyOnlyWhenHiddenInput);
    setMcpEnabled(mcpEnabledInput);
    setMcpConfig(mcpConfigInput);

    setIsSaved(true);
    setTimeout(() => {
      setIsSaved(false);
      setSettingsOpen(false);
    }, 400);
  };

  const handleRefreshModels = () => {
    const currentMasked = credentials[selectedProvider]?.maskedKey || '';
    const trimmedKey = apiKeyInput.trim();
    const effectiveKey = trimmedKey && trimmedKey !== currentMasked ? trimmedKey : undefined;
    fetchModels(selectedProvider, effectiveKey, baseUrlInput.trim() || undefined);
  };

  const handleCopySkillTemplate = () => {
    const template = `---
name: my_custom_skill
description: ${t('settings.skills.templateDescription')}
category: workflow
tools: run_command, read_file, edit_file
---

${t('settings.skills.templateSopHeader')}
${t('settings.skills.templateStep1')}
${t('settings.skills.templateStep2')}
${t('settings.skills.templateStep3')}
`;
    navigator.clipboard.writeText(template);
    setCopiedTemplate(true);
    setTimeout(() => setCopiedTemplate(false), 2000);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4 select-none animate-in fade-in duration-200">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t('settings.dialogTitle')}
        className="flex w-full max-w-4xl flex-col rounded-3xl border border-ag-border bg-ag-panel shadow-2xl overflow-hidden"
      >
        {/* Header */}
        <div className="flex h-14 items-center justify-between border-b border-ag-border px-6 bg-ag-sidebar">
          <div className="flex items-center space-x-2.5 text-sm font-semibold text-ag-textPrimary">
            <div className="flex h-7 w-7 items-center justify-center rounded-xl bg-ag-primaryLight text-ag-primary border border-ag-border shadow-soft">
              <Zap className="h-4 w-4" />
            </div>
            <span>{t('settings.dialogTitle')}</span>
          </div>
          <button
            onClick={handleCancel}
            aria-label={t('settings.closeAriaLabel')}
            className="rounded-xl p-1.5 text-ag-textMuted hover:bg-ag-panel hover:text-ag-textPrimary transition-colors cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Tab Navigation Bar */}
        <div className="flex border-b border-ag-border bg-ag-sidebar/70 px-4 pt-2 gap-1.5 overflow-x-auto custom-scrollbar">
          {[
            { id: 'models', label: t('settings.tabs.modelsTab'), icon: Cpu },
            { id: 'decision', label: t('settings.tabs.decisionTab'), icon: Scale },
            { id: 'tools', label: t('settings.tabs.toolsTab'), icon: Wrench },
            { id: 'skills', label: t('settings.tabs.skillsTab'), icon: Sparkles },
            { id: 'memory', label: t('settings.tabs.memoryTab'), icon: Brain },
            { id: 'mcp', label: t('settings.tabs.mcpTab'), icon: Server },
            { id: 'appearance', label: t('settings.tabs.appearanceTab'), icon: Palette },
          ].map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id as SettingsTab)}
                className={`flex shrink-0 whitespace-nowrap items-center space-x-2 py-2 px-3.5 text-xs font-medium rounded-t-xl transition-all cursor-pointer ${
                  isActive
                    ? 'border-b-2 border-ag-primary bg-ag-panel text-ag-primary font-semibold shadow-soft'
                    : 'text-ag-textMuted hover:text-ag-textPrimary hover:bg-ag-panel/50'
                }`}
              >
                <Icon className={`h-3.5 w-3.5 ${isActive ? 'text-ag-primary' : 'text-ag-textMuted'}`} />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {/* Tab Contents */}
        <div className="max-h-[70vh] overflow-y-auto p-6 space-y-6 text-xs text-ag-textSecondary bg-ag-panel">
          {/* ================= TAB 1: MODELS (MASTER-DETAIL) ================= */}
          {activeTab === 'models' && (
            <div className="space-y-4 animate-in fade-in duration-150">
              {/* Local-Only Privacy Mode Card */}
              <div
                className={`rounded-2xl border p-4 shadow-soft transition-colors ${
                  localOnlyMode
                    ? 'border-emerald-300 bg-gradient-to-r from-emerald-50/90 via-teal-50/70 to-slate-50/60'
                    : 'border-ag-border bg-ag-sidebar/40'
                }`}
              >
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                  <div className="flex items-start space-x-3">
                    <div
                      className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border shadow-soft ${
                        localOnlyMode
                          ? 'border-emerald-300 bg-emerald-100 text-emerald-700'
                          : 'border-ag-border bg-white text-slate-600'
                      }`}
                    >
                      {localOnlyMode ? <Lock className="h-4 w-4" /> : <Shield className="h-4 w-4" />}
                    </div>
                    <div className="space-y-1.5">
                      <div className="flex items-center flex-wrap gap-2">
                        <span className="font-semibold text-slate-900 text-xs">
                          {t('settings.models.localOnly.title')}
                        </span>
                        {localOnlyMode && (
                          <span className="inline-flex items-center space-x-1 rounded-full bg-emerald-100 border border-emerald-300 px-2 py-0.5 text-[10px] font-semibold text-emerald-800">
                            <ShieldCheck className="h-3 w-3" />
                            <span>{t('settings.models.localOnly.activeBadge')}</span>
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-600 leading-relaxed">
                        {t('settings.models.localOnly.desc')}
                      </p>
                      <div className="flex flex-wrap gap-1.5 pt-0.5">
                        {[
                          t('settings.models.localOnly.scopePrimary'),
                          t('settings.models.localOnly.scopeSubagent'),
                          t('settings.models.localOnly.scopeEmbedding'),
                          t('settings.models.localOnly.scopeReflection'),
                        ].map((scopeLabel) => (
                          <span
                            key={scopeLabel}
                            className={`inline-flex items-center space-x-1 rounded-lg border px-2 py-0.5 text-[10px] font-medium ${
                              localOnlyMode
                                ? 'border-emerald-200 bg-white/80 text-emerald-800'
                                : 'border-ag-border bg-white text-slate-600'
                            }`}
                          >
                            <Check className={`h-2.5 w-2.5 ${localOnlyMode ? 'text-emerald-600' : 'text-slate-400'}`} />
                            <span>{scopeLabel}</span>
                          </span>
                        ))}
                      </div>
                    </div>
                  </div>

                  <button
                    type="button"
                    role="switch"
                    aria-checked={Boolean(localOnlyMode)}
                    aria-label={t('settings.models.localOnly.toggleAria')}
                    onClick={handleToggleLocalOnlyMode}
                    className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent transition-colors focus:outline-none ${
                      localOnlyMode ? 'bg-emerald-600' : 'bg-slate-300'
                    }`}
                  >
                    <span
                      className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-sm ring-0 transition duration-200 ease-in-out ${
                        localOnlyMode ? 'translate-x-5' : 'translate-x-0'
                      }`}
                    />
                  </button>
                </div>

                {localOnlyMode && (
                  <div className="mt-3 flex items-center space-x-2 rounded-xl border border-emerald-200 bg-white/80 px-3 py-2 text-[11px] font-medium text-emerald-900">
                    <ShieldCheck className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                    <span>{t('settings.models.localOnly.activeBanner')}</span>
                  </div>
                )}
              </div>

              <div className="flex flex-col md:flex-row gap-5">
              {/* LEFT SIDEBAR: Provider List & Add/Marketplace Action */}
              <div className="w-full md:w-64 shrink-0 flex flex-col space-y-3 border-b md:border-b-0 md:border-r border-ag-border pb-4 md:pb-0 md:pr-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center space-x-1.5 font-semibold text-slate-800 text-xs">
                    <Cpu className="h-3.5 w-3.5 text-ag-blue" />
                    <span>{t('settings.models.providersTitle', { count: allProviders.length })}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingProviderConfig(null);
                      setProviderModalTab('presets');
                      setIsProviderModalOpen(true);
                    }}
                    className="flex items-center space-x-1 rounded-xl bg-ag-primary px-2.5 py-1 text-[11px] font-semibold text-white hover:opacity-90 shadow-soft transition-all cursor-pointer"
                  >
                    <Plus className="h-3 w-3" />
                    <span>{t('settings.models.addPresetButton')}</span>
                  </button>
                </div>

                {/* Provider Search Input */}
                <div className="relative">
                  <Search className="absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
                  <input
                    type="text"
                    value={providerSearchQuery}
                    onChange={(e) => setProviderSearchQuery(e.target.value)}
                    placeholder={t('settings.models.searchProvidersPlaceholder')}
                    className="w-full rounded-xl border border-ag-border bg-white pl-8 pr-2.5 py-1.5 text-[11px] text-slate-800 placeholder-slate-400 outline-none focus:border-ag-blue shadow-soft"
                  />
                </div>

                {/* Scrollable Provider List */}
                <div className="space-y-1.5 max-h-[420px] overflow-y-auto pr-0.5 custom-scrollbar">
                  {filteredProviders.map((p) => {
                    const isSelected = selectedProvider === p.id;
                    const configured = isProviderConfigured(p.id);
                    const pBaseUrl =
                      providerBaseUrls[p.id] || (!p.isBuiltin ? p.defaultBaseUrl : undefined);
                    const isLockedByLocalOnly =
                      Boolean(localOnlyMode) && !isLocalProviderConfig(p.id, pBaseUrl);
                    return (
                      <button
                        key={p.id}
                        type="button"
                        disabled={isLockedByLocalOnly}
                        title={
                          isLockedByLocalOnly
                            ? t('settings.models.localOnly.lockedProviderTitle')
                            : undefined
                        }
                        onClick={() => {
                          if (!isLockedByLocalOnly) {
                            handleProviderChange(p.id as LLMProviderType);
                          }
                        }}
                        className={`w-full flex items-center justify-between rounded-2xl border px-3 py-2.5 text-left transition-all group ${
                          isLockedByLocalOnly
                            ? 'border-ag-border bg-slate-50/70 text-slate-400 opacity-55 cursor-not-allowed'
                            : isSelected
                              ? 'border-ag-blue bg-blue-50/90 text-blue-950 shadow-soft cursor-pointer'
                              : 'border-ag-border bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50/70 cursor-pointer'
                        }`}
                      >
                        <div className="flex items-center space-x-2.5 min-w-0">
                          <span className="text-base shrink-0">{p.icon}</span>
                          <div className="min-w-0">
                            <div className="flex items-center space-x-1.5">
                              <span className="font-semibold text-slate-800 truncate text-xs">
                                {p.name}
                              </span>
                            </div>
                            <div className="flex items-center space-x-1.5 mt-0.5">
                              {p.badge && (
                                <span
                                  className={`rounded px-1 py-0.2 text-[9px] font-medium ${
                                    isSelected
                                      ? 'bg-blue-100/90 text-blue-800'
                                      : 'bg-slate-100 text-slate-500'
                                  }`}
                                >
                                  {p.badge}
                                </span>
                              )}
                              {!p.isBuiltin && (
                                <span className="font-mono text-[9px] text-ag-blue">{t('settings.models.customBadge')}</span>
                              )}
                              {isLockedByLocalOnly && (
                                <span className="inline-flex items-center space-x-0.5 rounded bg-amber-100 px-1 py-0.2 text-[9px] font-medium text-amber-800">
                                  <Lock className="h-2.5 w-2.5" />
                                  <span>{t('settings.models.localOnly.lockedProviderBadge')}</span>
                                </span>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center space-x-1.5 shrink-0 ml-2">
                          {isLockedByLocalOnly ? (
                            <Lock className="h-3 w-3 text-amber-600" />
                          ) : (
                            <span
                              title={configured ? t('settings.models.configuredTitle') : t('settings.models.unconfiguredTitle')}
                              className={`h-2 w-2 rounded-full ${
                                configured ? 'bg-emerald-500' : 'bg-slate-300'
                              }`}
                            />
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>

                {/* Bottom Quick Marketplace CTA */}
                <button
                  type="button"
                  onClick={() => {
                    setEditingProviderConfig(null);
                    setProviderModalTab('presets');
                    setIsProviderModalOpen(true);
                  }}
                  className="w-full flex items-center justify-center space-x-1.5 rounded-2xl border border-dashed border-ag-blue/50 bg-blue-50/30 hover:bg-blue-50/70 py-2 text-[11px] font-medium text-ag-blue transition-colors cursor-pointer"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>{t('settings.models.browseMarketplace')}</span>
                </button>
              </div>

              {/* RIGHT DETAIL PANEL: Selected Provider Credentials, Endpoint & Models */}
              <div className="flex-1 min-w-0 space-y-5">
                {/* 1. Selected Provider Header Banner */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-2xl border border-ag-border bg-ag-sidebar/40 p-3.5 shadow-soft">
                  <div className="flex items-center space-x-3 min-w-0">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl border border-ag-border bg-white text-xl shadow-soft">
                      {activeProviderConfig.icon}
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center flex-wrap gap-2">
                        <span className="font-bold text-slate-900 text-sm truncate">
                          {activeProviderConfig.name}
                        </span>
                        <span className="rounded-full bg-blue-50 border border-blue-200 px-2 py-0.5 font-mono text-[10px] font-medium text-blue-700">
                          {activeProviderConfig.protocol === 'openai-compatible'
                            ? t('settings.models.protocolOpenAi')
                            : activeProviderConfig.protocol === 'anthropic'
                              ? t('settings.models.protocolAnthropic')
                              : activeProviderConfig.protocol === 'ollama'
                                ? t('settings.models.protocolOllama')
                                : t('settings.models.protocolAntigravity')}
                        </span>
                        {isProviderConfigured(selectedProvider) && (
                          <span className="inline-flex items-center space-x-1 rounded-full bg-emerald-50 border border-emerald-200 px-2 py-0.5 text-[10px] font-medium text-emerald-700">
                            <Check className="h-2.5 w-2.5" />
                            <span>{t('settings.models.readyBadge')}</span>
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-500 truncate mt-0.5">
                        {activeProviderConfig.description}
                      </p>
                    </div>
                  </div>

                  {!activeProviderConfig.isBuiltin && (
                    <div className="flex items-center space-x-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingProviderConfig(activeProviderConfig);
                          setProviderModalTab('custom');
                          setIsProviderModalOpen(true);
                        }}
                        className="rounded-xl border border-ag-border bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50 cursor-pointer shadow-xs"
                      >
                        {t('settings.models.editButton')}
                      </button>
                      <button
                        type="button"
                        onClick={() => deleteCustomProvider(activeProviderConfig.id)}
                        title={t('settings.models.deleteCustomTitle')}
                        className="rounded-xl border border-rose-200 bg-rose-50/70 p-1.5 text-rose-600 hover:bg-rose-100 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}
                </div>

                {/* Custom Provider Name Input (for built-in 'custom' slot) */}
                {selectedProvider === 'custom' && (
                  <div className="space-y-1.5 p-3.5 border border-ag-blue/40 rounded-2xl bg-blue-50/40">
                    <label className="flex items-center space-x-1.5 font-medium text-blue-900">
                      <Tag className="h-3.5 w-3.5 text-ag-blue" />
                      <span>{t('settings.models.customProviderNameLabel')}</span>
                    </label>
                    <input
                      type="text"
                      value={providerNameInput}
                      onChange={(e) => setProviderNameInput(e.target.value)}
                      placeholder={t('settings.models.customProviderNamePlaceholder')}
                      className="w-full rounded-xl border border-ag-border bg-white px-3.5 py-2 font-mono text-xs text-slate-800 placeholder-slate-400 outline-none focus:border-ag-blue shadow-soft"
                    />
                  </div>
                )}

                {/* 2. Provider Config: Antigravity ACP Direct, or OAuth + Base URL & API Key */}
                {selectedProvider === 'antigravity' ? (
                  <div className="space-y-4">
                    <div className="rounded-2xl border border-blue-200 bg-gradient-to-r from-blue-50/80 via-indigo-50/50 to-slate-50/60 p-4 space-y-3 shadow-soft">
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-start space-x-3">
                          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-white border border-blue-200 shadow-soft text-lg">
                            <Terminal className="h-5 w-5 text-ag-blue" />
                          </div>
                          <div className="space-y-1">
                            <div className="flex items-center flex-wrap gap-2">
                              <span className="text-xs font-semibold text-slate-900">
                                {t('settings.models.antigravity.title')}
                              </span>
                              <span className="rounded-full bg-blue-100 text-blue-800 border border-blue-200 px-2 py-0.5 text-[10px] font-medium">
                                {t('settings.models.antigravity.badge')}
                              </span>
                            </div>
                            <p className="text-[11px] text-slate-600 leading-relaxed">
                              {t('settings.models.antigravity.descBefore')}
                              <code className="rounded bg-white/80 px-1 py-0.5 font-mono text-[10px] border border-slate-200">agy acp</code>
                              {t('settings.models.antigravity.descAfter')}
                            </p>
                          </div>
                        </div>
                      </div>

                      <div className="rounded-xl border border-slate-200/80 bg-white/80 p-3 space-y-2 text-[11px] text-slate-600">
                        <div className="flex items-start space-x-2">
                          <Key className="h-3.5 w-3.5 text-ag-blue shrink-0 mt-0.5" />
                          <span>
                            {t('settings.models.antigravity.oauthBefore')}
                            <code className="font-mono text-[10px] bg-slate-100 px-1 py-0.5 rounded">agy</code>
                            {t('settings.models.antigravity.oauthMiddle')}
                            <code className="font-mono text-[10px] bg-slate-100 px-1 py-0.5 rounded text-slate-800">agy acp --login</code>
                            {t('settings.models.antigravity.oauthAfter')}
                          </span>
                        </div>
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-1 border-t border-slate-100">
                          <div className="flex items-center space-x-2">
                            <ShieldCheck className={`h-3.5 w-3.5 shrink-0 ${autoApproveInput ? 'text-emerald-600' : 'text-amber-600'}`} />
                            <span>
                              {t('settings.models.antigravity.autoApprovePrefix')}
                              <strong>{t('settings.models.antigravity.autoApproveStrong')}</strong>
                              {t('settings.models.antigravity.autoApproveSuffix')}
                              <span className={`ml-1 font-semibold ${autoApproveInput ? 'text-emerald-700' : 'text-amber-700'}`}>
                                {autoApproveInput ? t('settings.models.antigravity.autoApproveOn') : t('settings.models.antigravity.autoApproveOff')}
                              </span>
                            </span>
                          </div>
                          <div className="flex items-center space-x-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => setAutoApproveInput(!autoApproveInput)}
                              className="rounded-lg border border-ag-border bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                            >
                              {autoApproveInput ? t('settings.models.antigravity.disableAutoApprove') : t('settings.models.antigravity.enableAutoApprove')}
                            </button>
                            <button
                              type="button"
                              onClick={() => setActiveTab('tools')}
                              className="rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1 text-[11px] font-medium text-blue-700 hover:bg-blue-100 cursor-pointer"
                            >
                              {t('settings.models.antigravity.goToTools')}
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Google Antigravity Model Quota Pool Display */}
                    <AntigravityQuotaPool />
                  </div>
                ) : (
                  <div className="space-y-4">
                    {selectedProvider === 'anthropic' && (
                      <div className="rounded-2xl border border-orange-200 bg-gradient-to-r from-orange-50/80 via-amber-50/60 to-yellow-50/60 p-4 space-y-3.5 shadow-soft">
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                          <div className="flex items-start space-x-3">
                            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-white border border-orange-200 shadow-soft text-xl">
                              🧡
                            </div>
                            <div className="space-y-1">
                              <div className="flex items-center space-x-2">
                                <span className="font-semibold text-slate-900 text-xs">{t('settings.models.claudeOAuth.title')}</span>
                                {anthropicAuthInfo?.authenticated || credentials['anthropic-oauth']?.configured ? (
                                  <span className="inline-flex items-center space-x-1 rounded-full bg-emerald-100 text-emerald-800 px-2 py-0.5 font-medium text-[10px] border border-emerald-300">
                                    <Check className="h-3 w-3" />
                                    <span>{t('settings.models.claudeOAuth.authenticated')}</span>
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center space-x-1 rounded-full bg-amber-100 text-amber-800 px-2 py-0.5 font-medium text-[10px] border border-amber-300">
                                    <AlertCircle className="h-3 w-3" />
                                    <span>{t('settings.models.claudeOAuth.notLoggedIn')}</span>
                                  </span>
                                )}
                              </div>
                              <p className="text-[11px] text-slate-600 leading-relaxed">
                                {t('settings.models.claudeOAuth.descPart1')}
                                <strong>{t('settings.models.claudeOAuth.descStrong1')}</strong>
                                {t('settings.models.claudeOAuth.descPart2')}
                                <strong>{t('settings.models.claudeOAuth.descStrong2')}</strong>
                                {t('settings.models.claudeOAuth.descPart3')}
                              </p>
                              {(anthropicAuthInfo?.email || credentials['anthropic-oauth']?.configured) && (
                                <div className="flex items-center space-x-1.5 font-mono text-[10.5px] text-orange-900 font-medium pt-0.5">
                                  <ShieldCheck className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                                  <span>
                                    {t('settings.models.claudeOAuth.authorizedAccount', {
                                      account:
                                        anthropicAuthInfo?.email ||
                                        credentials['anthropic-oauth']?.maskedKey ||
                                        t('settings.models.claudeOAuth.defaultAccountName'),
                                    })}
                                    {anthropicAuthInfo?.plan ? `（${anthropicAuthInfo.plan}）` : ''}
                                  </span>
                                </div>
                              )}
                            </div>
                          </div>

                          <div className="flex sm:flex-col items-center sm:items-end justify-end gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={async () => {
                                setClaudeError(null);
                                const ok = await startAnthropicLogin();
                                setClaudeLoginStarted(ok);
                                if (!ok) setClaudeError(t('settings.models.claudeOAuth.openAuthError'));
                              }}
                              className="flex items-center space-x-1.5 rounded-xl bg-gradient-to-r from-orange-600 to-amber-600 hover:from-orange-700 hover:to-amber-700 text-white px-3.5 py-1.5 text-xs font-semibold shadow-soft cursor-pointer transition-all"
                            >
                              <Key className="h-3.5 w-3.5" />
                              <span>
                                {anthropicAuthInfo?.authenticated || credentials['anthropic-oauth']?.configured
                                  ? t('settings.models.claudeOAuth.relogin')
                                  : t('settings.models.claudeOAuth.login')}
                              </span>
                            </button>
                            {(anthropicAuthInfo?.authenticated || credentials['anthropic-oauth']?.configured) && (
                              <button
                                type="button"
                                onClick={() => logoutAnthropic()}
                                className="text-[10.5px] text-slate-500 hover:text-rose-600 transition-colors cursor-pointer"
                              >
                                {t('settings.models.claudeOAuth.unlink')}
                              </button>
                            )}
                          </div>
                        </div>

                        {claudeLoginStarted && (
                          <div className="space-y-2 rounded-xl border border-orange-200 bg-white/70 p-3">
                            <p className="text-[11px] text-slate-600">
                              {t('settings.models.claudeOAuth.pastePromptBefore')}
                              <code className="font-mono">code#state</code>
                              {t('settings.models.claudeOAuth.pastePromptAfter')}
                            </p>
                            <div className="flex items-center gap-2">
                              <input
                                type="text"
                                value={claudeCodeInput}
                                onChange={(e) => setClaudeCodeInput(e.target.value)}
                                placeholder={t('settings.models.claudeOAuth.codePlaceholder')}
                                className="flex-1 rounded-lg border border-ag-border bg-white px-3 py-1.5 font-mono text-xs text-slate-800 placeholder-slate-400 outline-none focus:border-orange-400"
                              />
                              <button
                                type="button"
                                disabled={claudeSubmitting || !claudeCodeInput.trim()}
                                onClick={async () => {
                                  setClaudeSubmitting(true);
                                  setClaudeError(null);
                                  const r = await submitAnthropicCode(claudeCodeInput);
                                  setClaudeSubmitting(false);
                                  if (r.ok) {
                                    setClaudeCodeInput('');
                                    setClaudeLoginStarted(false);
                                  } else {
                                    setClaudeError(r.error || t('settings.models.claudeOAuth.exchangeFailed'));
                                  }
                                }}
                                className="rounded-lg bg-orange-600 hover:bg-orange-700 text-white px-3 py-1.5 text-xs font-semibold shadow-soft cursor-pointer disabled:opacity-50"
                              >
                                {claudeSubmitting ? t('settings.models.claudeOAuth.verifying') : t('settings.models.claudeOAuth.completeLogin')}
                              </button>
                            </div>
                            {claudeError && (
                              <p className="text-[10.5px] text-rose-600 flex items-center space-x-1">
                                <AlertCircle className="h-3 w-3" />
                                <span>{claudeError}</span>
                              </p>
                            )}
                          </div>
                        )}
                      </div>
                    )}

                    {selectedProvider === 'openai' && (
                      <div className="rounded-2xl border border-emerald-200 bg-gradient-to-r from-emerald-50/80 via-teal-50/60 to-cyan-50/60 p-4 space-y-3.5 shadow-soft">
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                          <div className="flex items-start space-x-3">
                            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-white border border-emerald-200 shadow-soft text-xl">🤖</div>
                            <div className="space-y-1">
                              <div className="flex items-center space-x-2">
                                <span className="font-semibold text-slate-900 text-xs">{t('settings.models.openaiOAuth.title')}</span>
                                {openaiAuthInfo?.authenticated || credentials['openai-oauth']?.configured ? (
                                  <span className="inline-flex items-center space-x-1 rounded-full bg-emerald-100 text-emerald-800 px-2 py-0.5 font-medium text-[10px] border border-emerald-300"><Check className="h-3 w-3" /><span>{t('settings.models.openaiOAuth.authenticated')}</span></span>
                                ) : (
                                  <span className="inline-flex items-center space-x-1 rounded-full bg-amber-100 text-amber-800 px-2 py-0.5 font-medium text-[10px] border border-amber-300"><AlertCircle className="h-3 w-3" /><span>{t('settings.models.openaiOAuth.notLoggedIn')}</span></span>
                                )}
                              </div>
                              <p className="text-[11px] text-slate-600 leading-relaxed">
                                {t('settings.models.openaiOAuth.descBefore')}
                                <strong>{t('settings.models.openaiOAuth.descStrong')}</strong>
                                {t('settings.models.openaiOAuth.descAfter')}
                              </p>
                              {(openaiAuthInfo?.email || credentials['openai-oauth']?.configured) && (
                                <div className="flex items-center space-x-1.5 font-mono text-[10.5px] text-emerald-900 font-medium pt-0.5">
                                  <ShieldCheck className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                                  <span>
                                    {t('settings.models.openaiOAuth.authorizedAccount', {
                                      account:
                                        openaiAuthInfo?.email ||
                                        credentials['openai-oauth']?.maskedKey ||
                                        t('settings.models.openaiOAuth.defaultAccountName'),
                                    })}
                                    {openaiAuthInfo?.plan ? `（${openaiAuthInfo.plan}）` : ''}
                                  </span>
                                </div>
                              )}
                              {openaiError && <p className="text-[10.5px] text-rose-600">{openaiError}</p>}
                            </div>
                          </div>
                          <div className="flex sm:flex-col items-center sm:items-end justify-end gap-1.5 shrink-0">
                            <button type="button" disabled={openaiLoggingIn} onClick={async () => {
                              setOpenaiLoggingIn(true); setOpenaiError(null);
                              const ok = await loginWithOpenAI();
                              if (!ok) setOpenaiError(t('settings.models.openaiOAuth.loginFailed'));
                              setOpenaiLoggingIn(false);
                            }} className="flex items-center space-x-1.5 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700 text-white px-3.5 py-1.5 text-xs font-semibold shadow-soft cursor-pointer transition-all disabled:opacity-50">
                              <Key className="h-3.5 w-3.5" /><span>{openaiLoggingIn ? t('settings.models.openaiOAuth.waitingLogin') : openaiAuthInfo?.authenticated || credentials['openai-oauth']?.configured ? t('settings.models.openaiOAuth.relogin') : t('settings.models.openaiOAuth.login')}</span>
                            </button>
                            {(openaiAuthInfo?.authenticated || credentials['openai-oauth']?.configured) && (
                              <button type="button" onClick={async () => {
                                setOpenaiError(null);
                                try {
                                  await logoutOpenAI();
                                } catch (err) {
                                  setOpenaiError(t('settings.models.openaiOAuth.unlinkFailed', { error: err instanceof Error ? err.message : String(err) }));
                                }
                              }} className="text-[10.5px] text-slate-500 hover:text-rose-600 transition-colors cursor-pointer">{t('settings.models.openaiOAuth.unlink')}</button>
                            )}
                          </div>
                        </div>
                      </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                      <div className="space-y-1.5">
                        <label className="flex items-center space-x-1.5 font-medium text-slate-800">
                          <Globe className="h-3.5 w-3.5 text-ag-blue" />
                          <span>{t('settings.models.baseUrlLabel')}</span>
                        </label>
                        <input
                          type="text"
                          value={baseUrlInput}
                          onChange={(e) => setBaseUrlInput(e.target.value)}
                          placeholder={t('settings.models.baseUrlPlaceholder', { url: activeProviderConfig.defaultBaseUrl })}
                          className="w-full rounded-xl border border-ag-border bg-white px-3.5 py-2 font-mono text-xs text-slate-800 placeholder-slate-400 outline-none focus:border-ag-blue shadow-soft"
                        />
                        {localOnlyMode && baseUrlInput.trim() && !isLocalUrl(baseUrlInput.trim()) && (
                          <p className="text-[10.5px] text-amber-700 flex items-center space-x-1">
                            <AlertCircle className="h-3 w-3 shrink-0" />
                            <span>{t('settings.models.localOnly.remoteBaseUrlWarning')}</span>
                          </p>
                        )}
                      </div>

                      <div className="space-y-1.5">
                        <label className="flex items-center space-x-1.5 font-medium text-slate-800">
                          <Key className="h-3.5 w-3.5 text-amber-500" />
                          <span>{t('settings.models.apiKeyLabel')}</span>
                          {activeProviderConfig.requiresApiKey === false && (
                            <span className="text-[10px] text-slate-400 font-normal">{t('settings.models.apiKeyOptionalHint')}</span>
                          )}
                        </label>
                        <div className="relative">
                          <input
                            type="text"
                            value={apiKeyInput}
                            onChange={(e) => setApiKeyInput(e.target.value)}
                            placeholder={
                              activeProviderConfig.apiKeyPlaceholder ||
                              t('settings.models.apiKeyPlaceholderDefault')
                            }
                            className="w-full rounded-xl border border-ag-border bg-white px-3.5 py-2 font-mono text-xs text-slate-800 placeholder-slate-400 outline-none focus:border-ag-blue shadow-soft pr-8"
                          />
                          {apiKeyInput && (
                            <button
                              type="button"
                              onClick={() => setApiKeyInput('')}
                              title={t('settings.models.clearKeyTitle')}
                              className="absolute right-2.5 top-2 text-slate-400 hover:text-slate-600 p-0.5 rounded cursor-pointer transition-colors"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                        <div className="flex items-center space-x-1 text-[10px] text-slate-400">
                          <Lock className="h-3 w-3 text-slate-400" />
                          <span>{t('settings.models.encryptionNote')}</span>
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {/* 3. Live Model Selection & Search */}
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <label className="flex items-center space-x-1.5 font-medium text-slate-800">
                      <Layers className="h-3.5 w-3.5 text-ag-blue" />
                      <span>{t('settings.models.availableModelsLabel', { count: liveModels.length })}</span>
                    </label>
                    <button
                      onClick={handleRefreshModels}
                      disabled={isLoadingModels}
                      className="flex items-center space-x-1.5 text-xs text-ag-blue hover:text-blue-700 disabled:opacity-50 transition-colors cursor-pointer"
                    >
                      <RefreshCw className={`h-3 w-3 ${isLoadingModels ? 'animate-spin' : ''}`} />
                      <span>{t('settings.models.refreshFromApi')}</span>
                    </button>
                  </div>

                  {/* Search filter input */}
                  <div className="relative">
                    <Search className="absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-400" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder={t('settings.models.searchModelsPlaceholder')}
                      className="w-full rounded-xl border border-ag-border bg-white pl-9 pr-3.5 py-2 font-mono text-xs text-slate-800 placeholder-slate-400 outline-none focus:border-ag-blue shadow-soft"
                    />
                  </div>

                  {/* Models list */}
                  {filteredModels.length > 0 ? (
                    <div className="space-y-2.5 max-h-48 overflow-y-auto p-2 border border-ag-border rounded-2xl bg-ag-sidebar/30 custom-scrollbar">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {filteredModels.slice(0, 60).map((model) => (
                          <button
                            key={model.id}
                            type="button"
                            onClick={() => handleSelectModel(model.id)}
                            className={`flex flex-col rounded-xl border p-2.5 text-left transition-all cursor-pointer ${
                              customModelInput === model.id
                                ? 'border-ag-blue bg-blue-50/80 text-blue-900 shadow-soft'
                                : 'border-ag-border bg-white text-slate-700 hover:border-slate-300 hover:text-slate-900'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-1.5">
                              <span className="font-semibold text-slate-800 truncate text-xs">
                                {model.name || model.id}
                              </span>
                              {model.contextWindow && (
                                <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.2 font-mono text-[9.5px] text-slate-500">
                                  {formatTokenCount(model.contextWindow)}
                                </span>
                              )}
                            </div>
                            <span className="font-mono text-[10px] truncate mt-0.5 text-slate-400">
                              {model.id}
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <div className="rounded-2xl border border-dashed border-ag-border bg-ag-sidebar/20 p-4 text-center text-slate-500">
                      {isLoadingModels ? (
                        <div className="flex items-center justify-center space-x-2 text-ag-blue">
                          <RefreshCw className="h-4 w-4 animate-spin" />
                          <span>{t('settings.models.loadingModels')}</span>
                        </div>
                      ) : (
                        <p>{t('settings.models.emptyModels')}</p>
                      )}
                    </div>
                  )}
                </div>

                {/* 4. Selected Model & Context Window Configuration */}
                <div className="space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    {/* Model ID */}
                    <div className="space-y-1.5">
                      <label className="flex items-center space-x-1.5 font-medium text-slate-800 text-xs">
                        <Sparkles className="h-3.5 w-3.5 text-amber-500" />
                        <span>{t('settings.models.selectedModelLabel')}</span>
                      </label>
                      <input
                        type="text"
                        value={customModelInput}
                        onChange={(e) => setCustomModelInput(e.target.value)}
                        placeholder={t('settings.models.selectedModelPlaceholder', { model: activeProviderConfig.defaultModel || 'llama-3.3-70b-versatile' })}
                        className="w-full rounded-xl border border-ag-border bg-white px-3.5 py-2 font-mono text-xs text-slate-800 placeholder-slate-400 outline-none focus:border-ag-blue shadow-soft"
                      />
                    </div>

                    {/* Context Window */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <label className="flex items-center space-x-1.5 font-medium text-slate-800 text-xs">
                          <Sliders className="h-3.5 w-3.5 text-ag-blue" />
                          <span>{t('settings.models.contextWindowLabel')}</span>
                        </label>
                        <span className="font-mono text-[10.5px]">
                          {hasCustomContext ? (
                            <span className="text-ag-blue font-semibold">
                              {t('settings.models.contextCustomized', { count: formatTokenCount(parsedCustomContext) })}
                            </span>
                          ) : (
                            <span className="text-slate-400">
                              {t('settings.models.contextDefault', { count: formatTokenCount(defaultModelContext) })}
                            </span>
                          )}
                        </span>
                      </div>
                      <div className="relative">
                        <input
                          type="number"
                          min="1024"
                          max="10000000"
                          step="1024"
                          value={contextInput}
                          onChange={(e) => setContextInput(e.target.value)}
                          placeholder={t('settings.models.contextPlaceholder', {
                            raw: defaultModelContext.toLocaleString(),
                            formatted: formatTokenCount(defaultModelContext),
                          })}
                          className="w-full rounded-xl border border-ag-border bg-white px-3.5 py-2 font-mono text-xs text-slate-800 placeholder-slate-400 outline-none focus:border-ag-blue shadow-soft pr-14"
                        />
                        {contextInput && (
                          <button
                            type="button"
                            onClick={() => setContextInput('')}
                            title={t('settings.models.resetContextTitle')}
                            className="absolute right-2.5 top-2 text-[11px] text-slate-400 hover:text-rose-600 transition-colors cursor-pointer"
                          >
                            {t('settings.models.resetContextButton')}
                          </button>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Quick Presets for Context Window */}
                  <div className="flex items-center flex-wrap gap-1.5 text-[11px]">
                    <span className="text-slate-500 mr-1 flex items-center space-x-1">
                      <Hash className="h-3 w-3 text-slate-400" />
                      <span>{t('settings.models.contextPresetsLabel')}</span>
                    </span>
                    {[
                      { label: t('settings.models.contextPresetDefault', { count: formatTokenCount(defaultModelContext) }), val: '' },
                      { label: '32k', val: '32768' },
                      { label: '64k', val: '65536' },
                      { label: '128k', val: '128000' },
                      { label: '200k', val: '200000' },
                      { label: '1M', val: '1048576' },
                      { label: '2M', val: '2097152' },
                    ].map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() => setContextInput(preset.val)}
                        className={`px-2 py-0.5 rounded-lg border text-[11px] font-mono transition-all cursor-pointer ${
                          (preset.val === '' && !contextInput) || (preset.val && contextInput === preset.val)
                            ? 'border-ag-blue bg-blue-50 text-blue-700 font-semibold shadow-xs'
                            : 'border-ag-border bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50'
                        }`}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
              </div>
            </div>
          )}

          {/* ================= TAB: DECISION MODEL ================= */}
          {activeTab === 'decision' && (
            <div className="space-y-4 animate-in fade-in duration-150">
              <DecisionModelSection />
            </div>
          )}

          {/* ================= TAB 2: TOOLS ================= */}
          {activeTab === 'tools' && (
            <div className="space-y-6 animate-in fade-in duration-150">
              {/* Auto Approval Banner (Theme Adaptive) */}
              <div
                className={`rounded-2xl border p-4 space-y-3 shadow-soft transition-all duration-200 ${
                  autoApproveInput
                    ? 'border-ag-primary/40 bg-ag-primaryLight text-ag-textPrimary'
                    : 'border-ag-border bg-ag-sidebar/40 text-ag-textSecondary'
                }`}
              >
                <div className="flex items-center justify-between">
                  <div className="space-y-1 max-w-[80%]">
                    <div className="flex items-center space-x-2 text-xs font-semibold text-ag-textPrimary">
                      <Zap
                        className={`h-4 w-4 transition-colors ${
                          autoApproveInput ? 'text-ag-primary fill-ag-primary/25' : 'text-ag-textMuted'
                        }`}
                      />
                      <span>{t('settings.tools.autoApproveTitle')}</span>
                      {autoApproveInput && (
                        <span className="rounded-full bg-ag-primary/15 border border-ag-primary/30 px-2 py-0.5 font-mono text-[9.5px] text-ag-primary font-semibold">
                          {t('settings.tools.enabledBadge')}
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-ag-textSecondary leading-relaxed">
                      {t('settings.tools.autoApproveDesc')}
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={() => setAutoApproveInput(!autoApproveInput)}
                    className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                      autoApproveInput ? 'bg-ag-primary shadow-glow-primary' : 'bg-ag-borderHover'
                    }`}
                  >
                    <span
                      className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-md ring-0 transition duration-200 ease-in-out ${
                        autoApproveInput ? 'translate-x-5' : 'translate-x-0'
                      }`}
                    />
                  </button>
                </div>
              </div>

              {/* Hierarchical Subagents Banner */}
              <div
                className={`rounded-2xl border p-4 space-y-3 shadow-soft transition-all duration-200 ${
                  subagentsEnabledInput
                    ? 'border-purple-400/40 bg-purple-500/10 text-ag-textPrimary'
                    : 'border-ag-border bg-ag-sidebar/40 text-ag-textSecondary'
                }`}
              >
                <div className="flex items-center justify-between">
                  <div className="space-y-1 max-w-[80%]">
                    <div className="flex items-center space-x-2 text-xs font-semibold text-ag-textPrimary">
                      <Bot
                        className={`h-4 w-4 transition-colors ${
                          subagentsEnabledInput ? 'text-purple-500' : 'text-ag-textMuted'
                        }`}
                      />
                      <span>{t('settings.tools.subagentsTitle')}</span>
                      {subagentsEnabledInput ? (
                        <span className="rounded-full bg-purple-500/15 border border-purple-500/30 px-2 py-0.5 font-mono text-[9.5px] text-purple-700 dark:text-purple-300 font-semibold">
                          {t('settings.tools.subagentsModeMulti')}
                        </span>
                      ) : (
                        <span className="rounded-full bg-ag-border/30 px-2 py-0.5 font-mono text-[9.5px] text-ag-textMuted font-semibold">
                          {t('settings.tools.subagentsModeSingle')}
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-ag-textSecondary leading-relaxed">
                      {t('settings.tools.subagentsDesc')}
                    </p>
                  </div>

                  <button
                    type="button"
                    aria-label={t('settings.tools.toggleSubagentsAria')}
                    onClick={() => setSubagentsEnabledInput(!subagentsEnabledInput)}
                    className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                      subagentsEnabledInput ? 'bg-purple-600 shadow-glow-primary' : 'bg-ag-borderHover'
                    }`}
                  >
                    <span
                      className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-md ring-0 transition duration-200 ease-in-out ${
                        subagentsEnabledInput ? 'translate-x-5' : 'translate-x-0'
                      }`}
                    />
                  </button>
                </div>

                {subagentsEnabledInput && (
                  <div className="pt-3 border-t border-purple-400/25 space-y-3.5">
                    {/* Strict Orchestration Toggle */}
                    <div className="flex items-center justify-between gap-3 rounded-xl border border-purple-400/25 bg-ag-panel/70 p-3">
                      <div className="space-y-0.5 max-w-[82%]">
                        <div className="flex items-center space-x-2 text-xs font-semibold text-ag-textPrimary">
                          <span>{t('settings.tools.strictTitle')}</span>
                          {strictOrchestrationInput && (
                            <span className="rounded-full bg-amber-500/15 border border-amber-500/30 px-2 py-0.5 font-mono text-[9.5px] text-amber-700 dark:text-amber-300 font-semibold">
                              {t('settings.tools.strictBadge')}
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-ag-textSecondary leading-relaxed">
                          {t('settings.tools.strictDesc')}
                        </p>
                      </div>

                      <button
                        type="button"
                        aria-label={t('settings.tools.toggleStrictAria')}
                        onClick={() => setStrictOrchestrationInput(!strictOrchestrationInput)}
                        className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                          strictOrchestrationInput ? 'bg-amber-500 shadow-soft' : 'bg-ag-borderHover'
                        }`}
                      >
                        <span
                          className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow-md ring-0 transition duration-200 ease-in-out ${
                            strictOrchestrationInput ? 'translate-x-4' : 'translate-x-0'
                          }`}
                        />
                      </button>
                    </div>

                    {/* Per-Provider Model Tier Map */}
                    <div className="rounded-xl border border-purple-400/25 bg-ag-panel/70 p-3 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center space-x-1.5 text-xs font-semibold text-ag-textPrimary">
                          <Cpu className="h-3.5 w-3.5 text-purple-500" />
                          <span>{t('settings.tools.tierMapTitle', { provider: activeProviderConfig.name })}</span>
                        </div>
                        <span className="font-mono text-[10px] text-ag-textMuted">
                          {t('settings.tools.tierMapHint')}
                        </span>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        {/* Fast Tier */}
                        <div className="space-y-1">
                          <label
                            htmlFor="subagent-tier-fast-input"
                            className="flex items-center justify-between text-[11px] font-medium text-ag-textPrimary"
                          >
                            <span>{t('settings.tools.tierFastLabel')}</span>
                            {tierFastInput && (
                              <button
                                type="button"
                                onClick={() => setTierFastInput('')}
                                className="text-[10px] text-ag-textMuted hover:text-rose-500 cursor-pointer"
                              >
                                {t('settings.tools.clearTier')}
                              </button>
                            )}
                          </label>
                          <input
                            id="subagent-tier-fast-input"
                            aria-label={t('settings.tools.tierFastAria')}
                            type="text"
                            list="subagent-tier-fast-models"
                            value={tierFastInput}
                            onChange={(e) => setTierFastInput(e.target.value)}
                            placeholder={getDefaultTierPlaceholder(selectedProvider, 'fast', t)}
                            className="w-full rounded-xl border border-ag-border bg-ag-panel px-3 py-1.5 font-mono text-xs text-ag-textPrimary placeholder-ag-textMuted outline-none focus:border-purple-500 shadow-xs"
                          />
                        </div>

                        {/* Reasoning Tier */}
                        <div className="space-y-1">
                          <label
                            htmlFor="subagent-tier-reasoning-input"
                            className="flex items-center justify-between text-[11px] font-medium text-ag-textPrimary"
                          >
                            <span>{t('settings.tools.tierReasoningLabel')}</span>
                            {tierReasoningInput && (
                              <button
                                type="button"
                                onClick={() => setTierReasoningInput('')}
                                className="text-[10px] text-ag-textMuted hover:text-rose-500 cursor-pointer"
                              >
                                {t('settings.tools.clearTier')}
                              </button>
                            )}
                          </label>
                          <input
                            id="subagent-tier-reasoning-input"
                            aria-label={t('settings.tools.tierReasoningAria')}
                            type="text"
                            list="subagent-tier-reasoning-models"
                            value={tierReasoningInput}
                            onChange={(e) => setTierReasoningInput(e.target.value)}
                            placeholder={getDefaultTierPlaceholder(selectedProvider, 'reasoning', t)}
                            className="w-full rounded-xl border border-ag-border bg-ag-panel px-3 py-1.5 font-mono text-xs text-ag-textPrimary placeholder-ag-textMuted outline-none focus:border-purple-500 shadow-xs"
                          />
                        </div>
                      </div>

                      <datalist id="subagent-tier-fast-models">
                        {liveModels.map((m) => (
                          <option key={`fast-${m.id}`} value={m.id}>
                            {m.name || m.id}
                          </option>
                        ))}
                      </datalist>
                      <datalist id="subagent-tier-reasoning-models">
                        {liveModels.map((m) => (
                          <option key={`reasoning-${m.id}`} value={m.id}>
                            {m.name || m.id}
                          </option>
                        ))}
                      </datalist>

                      <p className="text-[10.5px] text-ag-textMuted leading-relaxed">
                        {t('settings.tools.tierMapFooter')}
                      </p>
                    </div>
                  </div>
                )}
              </div>

              {/* Checkpoints History Card */}
              {checkpoints.length > 0 && (
                <div className="space-y-3 rounded-2xl border border-ag-border bg-ag-sidebar/30 p-4">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center space-x-2 text-xs font-semibold text-ag-textPrimary">
                      <RotateCcw className="h-3.5 w-3.5 text-amber-500" />
                      <span>{t('settings.tools.checkpointsTitle')}</span>
                    </div>
                    <span className="text-[10.5px] text-ag-textMuted font-mono">
                      {t('settings.tools.checkpointsCount', { count: checkpoints.length })}
                    </span>
                  </div>
                  <div className="space-y-2 max-h-48 overflow-y-auto custom-scrollbar pr-1">
                    {checkpoints.slice(0, 5).map((cp) => (
                      <div
                        key={cp.id}
                        className="flex items-center justify-between rounded-xl border border-ag-border bg-ag-panel p-2.5 text-xs shadow-soft"
                      >
                        <div className="flex flex-col space-y-0.5 max-w-[70%]">
                          <div className="flex items-center space-x-2">
                            <span className="font-mono text-[11px] font-semibold text-ag-textPrimary">
                              {cp.id}
                            </span>
                            {cp.stashRef && (
                              <span className="rounded bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-500/30 px-1.5 py-0.5 text-[9.5px]">
                                {t('settings.tools.unstagedIncluded')}
                              </span>
                            )}
                          </div>
                          <span className="text-[10px] text-ag-textMuted">
                            {new Date(cp.createdAt).toLocaleString()} • Commit: {cp.commitHash.slice(0, 7)}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => rollbackCheckpoint(cp.sessionId, cp.id)}
                          disabled={isRevertingCheckpoint}
                          className="flex items-center space-x-1 rounded-lg border border-amber-300/80 bg-amber-500/10 hover:bg-amber-500/20 text-amber-800 dark:text-amber-300 px-2.5 py-1 text-[11px] font-medium transition-all shadow-soft cursor-pointer disabled:opacity-50"
                        >
                          <RotateCcw className={`h-3 w-3 ${isRevertingCheckpoint ? 'animate-spin' : ''}`} />
                          <span>{t('settings.tools.rollbackButton')}</span>
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Core Workflow Plugins Pipeline Section */}
              <div className="space-y-3 rounded-2xl border border-ag-border bg-ag-sidebar/30 p-4 shadow-soft">
                <div className="flex items-center justify-between">
                  <div className="flex items-center space-x-2 text-xs font-semibold text-ag-textPrimary">
                    <Layers className="h-4 w-4 text-ag-primary" />
                    <span>{t('settings.tools.pluginsTitle')}</span>
                    <span className="rounded-full bg-ag-primary/10 border border-ag-primary/20 px-2 py-0.5 font-mono text-[9.5px] text-ag-primary font-semibold">
                      {t('settings.tools.pluginsCount', { count: workflowPlugins.length })}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => fetchWorkflowPlugins()}
                    disabled={isLoadingPlugins}
                    title={t('settings.tools.refreshPluginsTitle')}
                    className="flex items-center space-x-1 rounded-lg border border-ag-border bg-ag-panel hover:bg-ag-sidebar text-ag-textSecondary px-2.5 py-1 text-[11px] font-medium transition-all shadow-soft cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3 w-3 ${isLoadingPlugins ? 'animate-spin' : ''}`} />
                    <span>{t('settings.tools.refreshButton')}</span>
                  </button>
                </div>

                <p className="text-[11px] text-ag-textSecondary leading-relaxed">
                  {t('settings.tools.pluginsDesc')}
                </p>

                {isLoadingPlugins && workflowPlugins.length === 0 ? (
                  <div className="py-6 text-center text-xs text-ag-textMuted flex items-center justify-center space-x-2">
                    <RefreshCw className="h-3.5 w-3.5 animate-spin text-ag-primary" />
                    <span>{t('settings.tools.loadingPlugins')}</span>
                  </div>
                ) : workflowPlugins.length === 0 ? (
                  <div className="py-4 text-center text-xs text-ag-textMuted">
                    {t('settings.tools.noPlugins')}
                  </div>
                ) : (
                  <div className="space-y-2.5 max-h-[420px] overflow-y-auto custom-scrollbar pr-1">
                    {[...workflowPlugins]
                      .sort((a, b) => a.priority - b.priority)
                      .map((plugin) => (
                        <div
                          key={plugin.id}
                          className={`rounded-xl border p-3 space-y-2 transition-all duration-200 ${
                            plugin.enabled
                              ? 'border-ag-border bg-ag-panel shadow-soft'
                              : 'border-ag-border/60 bg-ag-sidebar/40 opacity-70'
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="space-y-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-semibold text-xs text-ag-textPrimary">
                                  {plugin.name}
                                </span>
                                <span className="rounded-full bg-ag-sidebar border border-ag-border px-1.5 py-0.5 font-mono text-[9px] text-ag-textSecondary">
                                  {t('settings.tools.pluginPriority', { priority: plugin.priority })}
                                </span>
                                {plugin.category && (
                                  <span className="rounded-full bg-indigo-500/10 border border-indigo-500/20 px-1.5 py-0.5 font-mono text-[9px] text-indigo-600 dark:text-indigo-400">
                                    {plugin.category}
                                  </span>
                                )}
                                {plugin.applyToSubagents && (
                                  <span className="rounded-full bg-purple-500/10 border border-purple-500/20 px-1.5 py-0.5 font-mono text-[9px] text-purple-700 dark:text-purple-300">
                                    {t('settings.tools.pluginSubagentShared')}
                                  </span>
                                )}
                              </div>
                              <div className="font-mono text-[10px] text-ag-textMuted">
                                {plugin.id}
                              </div>
                            </div>

                            <button
                              type="button"
                              aria-label={t('settings.tools.togglePluginAria', { name: plugin.name })}
                              onClick={() => toggleWorkflowPlugin(plugin.id, !plugin.enabled)}
                              className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none mt-0.5 ${
                                plugin.enabled ? 'bg-ag-primary shadow-glow-primary' : 'bg-ag-borderHover'
                              }`}
                            >
                              <span
                                className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow-md ring-0 transition duration-200 ease-in-out ${
                                  plugin.enabled ? 'translate-x-4' : 'translate-x-0'
                                }`}
                              />
                            </button>
                          </div>

                          <p className="text-[11px] text-ag-textSecondary leading-relaxed">
                            {plugin.description}
                          </p>

                          {plugin.id === 'harni.git-workspace' && plugin.enabled && (
                            <div className="mt-2 pt-2.5 border-t border-ag-border/60 space-y-2.5">
                              {/* Safe Rollback Checkpoint Toggle */}
                              <div className="flex items-center justify-between gap-2 rounded-lg border border-ag-border/60 bg-ag-sidebar/40 px-3 py-2">
                                <div className="space-y-0.5 max-w-[82%]">
                                  <div className="flex items-center space-x-1.5 text-[11px] font-medium text-ag-textPrimary">
                                    <RotateCcw
                                      className={`h-3.5 w-3.5 transition-colors ${
                                        gitCheckpointEnabledInput ? 'text-amber-500' : 'text-ag-textMuted'
                                      }`}
                                    />
                                    <span>{t('settings.tools.gitCheckpointTitle')}</span>
                                  </div>
                                  <p className="text-[10.5px] text-ag-textMuted leading-relaxed">
                                    {t('settings.tools.gitCheckpointDesc')}
                                  </p>
                                </div>
                                <button
                                  type="button"
                                  aria-label={t('settings.tools.toggleGitCheckpointAria')}
                                  onClick={() => setGitCheckpointEnabledInput(!gitCheckpointEnabledInput)}
                                  className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                                    gitCheckpointEnabledInput ? 'bg-amber-500 shadow-glow-primary' : 'bg-ag-borderHover'
                                  }`}
                                >
                                  <span
                                    className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow-md ring-0 transition duration-200 ease-in-out ${
                                      gitCheckpointEnabledInput ? 'translate-x-4' : 'translate-x-0'
                                    }`}
                                  />
                                </button>
                              </div>

                              {/* Worktree Isolation Toggle */}
                              <div className="flex items-center justify-between gap-2 rounded-lg border border-ag-border/60 bg-ag-sidebar/40 px-3 py-2">
                                <div className="space-y-0.5 max-w-[82%]">
                                  <div className="flex items-center space-x-1.5 text-[11px] font-medium text-ag-textPrimary">
                                    <GitBranch
                                      className={`h-3.5 w-3.5 transition-colors ${
                                        worktreeIsolationEnabledInput ? 'text-emerald-500' : 'text-ag-textMuted'
                                      }`}
                                    />
                                    <span>{t('settings.tools.worktreeTitle')}</span>
                                  </div>
                                  <p className="text-[10.5px] text-ag-textMuted leading-relaxed">
                                    {t('settings.tools.worktreeDesc')}
                                  </p>
                                </div>
                                <button
                                  type="button"
                                  aria-label={t('settings.tools.toggleWorktreeAria')}
                                  onClick={() => setWorktreeIsolationEnabledInput(!worktreeIsolationEnabledInput)}
                                  className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                                    worktreeIsolationEnabledInput ? 'bg-emerald-600 shadow-glow-primary' : 'bg-ag-borderHover'
                                  }`}
                                >
                                  <span
                                    className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow-md ring-0 transition duration-200 ease-in-out ${
                                      worktreeIsolationEnabledInput ? 'translate-x-4' : 'translate-x-0'
                                    }`}
                                  />
                                </button>
                              </div>
                            </div>
                          )}

                          {plugin.id === 'harni.auto-test-repair' && plugin.enabled && (
                            <div className="mt-2 pt-2.5 border-t border-ag-border/60 space-y-1.5">
                              <label
                                htmlFor="auto-test-command-input"
                                className="flex items-center space-x-1.5 text-[11px] font-medium text-ag-textSecondary"
                              >
                                <FlaskConical className="h-3.5 w-3.5 text-indigo-500" />
                                <span>{t('settings.tools.autoTestCommandLabel')}</span>
                              </label>
                              <input
                                id="auto-test-command-input"
                                type="text"
                                value={autoTestCommandInput}
                                onChange={(e) => setAutoTestCommandInput(e.target.value)}
                                placeholder={t('settings.tools.autoTestCommandPlaceholder')}
                                className="w-full rounded-xl border border-ag-border bg-ag-sidebar/40 px-3 py-1.5 font-mono text-xs text-ag-textPrimary placeholder:text-ag-textMuted focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                              />
                            </div>
                          )}
                        </div>
                      ))}
                  </div>
                )}
              </div>

              {/* Built-in Tools List */}
              <div className="space-y-3">
                <label className="flex items-center space-x-2 font-medium text-slate-800 text-[12.5px]">
                  <Wrench className="h-4 w-4 text-ag-blue" />
                  <span>{t('settings.tools.builtinToolsTitle')}</span>
                </label>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {[
                    {
                      name: 'write_file',
                      desc: t('settings.tools.toolDescriptions.write_file'),
                      tag: t('settings.tools.toolTags.write'),
                      color: 'text-blue-800 border-blue-200 bg-blue-50',
                    },
                    {
                      name: 'edit_file',
                      desc: t('settings.tools.toolDescriptions.edit_file'),
                      tag: t('settings.tools.toolTags.write'),
                      color: 'text-amber-800 border-amber-200 bg-amber-50',
                    },
                    {
                      name: 'read_file',
                      desc: t('settings.tools.toolDescriptions.read_file'),
                      tag: t('settings.tools.toolTags.read'),
                      color: 'text-emerald-800 border-emerald-200 bg-emerald-50',
                    },
                    {
                      name: 'run_command',
                      desc: t('settings.tools.toolDescriptions.run_command'),
                      tag: t('settings.tools.toolTags.terminal'),
                      color: 'text-rose-800 border-rose-200 bg-rose-50',
                    },
                    {
                      name: 'search_files',
                      desc: t('settings.tools.toolDescriptions.search_files'),
                      tag: t('settings.tools.toolTags.read'),
                      color: 'text-indigo-800 border-indigo-200 bg-indigo-50',
                    },
                    {
                      name: 'list_files',
                      desc: t('settings.tools.toolDescriptions.list_files'),
                      tag: t('settings.tools.toolTags.read'),
                      color: 'text-slate-700 border-slate-200 bg-slate-50',
                    },
                    {
                      name: 'use_skill',
                      desc: t('settings.tools.toolDescriptions.use_skill'),
                      tag: t('settings.tools.toolTags.skill'),
                      color: 'text-purple-800 border-purple-200 bg-purple-50',
                    },
                  ].map((tool) => (
                    <div
                      key={tool.name}
                      className="flex flex-col p-3 rounded-2xl border border-ag-border bg-white hover:border-slate-300 transition-all shadow-soft"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-mono font-semibold text-slate-800">{tool.name}</span>
                        <span className={`rounded-md border px-1.5 py-0.5 font-mono text-[9.5px] ${tool.color}`}>
                          {tool.tag}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-500 mt-1.5 leading-relaxed">{tool.desc}</p>
                    </div>
                  ))}
                </div>
              </div>

              {/* Server Connection & Security Auth Token */}
              <div className="space-y-2 p-4 rounded-2xl border border-ag-border bg-ag-sidebar/30">
                <label className="flex items-center space-x-2 font-medium text-slate-800 text-[12.5px]">
                  <Lock className="h-4 w-4 text-ag-blue" />
                  <span>{t('settings.tools.authTokenTitle')}</span>
                </label>
                <p className="text-[11px] text-slate-500 leading-relaxed">
                  {t('settings.tools.authTokenDescBefore')}
                  <code>AUTH_TOKEN</code>
                  {t('settings.tools.authTokenDescAfter')}
                </p>
                <div className="relative">
                  <Key className="absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-400" />
                  <input
                    type="password"
                    value={serverAuthTokenInput}
                    onChange={(e) => setServerAuthTokenInput(e.target.value)}
                    placeholder={t('settings.tools.authTokenPlaceholder')}
                    className="w-full rounded-xl border border-ag-border bg-white pl-9 pr-3.5 py-2 font-mono text-xs text-slate-800 placeholder-slate-400 outline-none focus:border-ag-blue shadow-soft"
                  />
                </div>
              </div>

              {/* OS-Level Shell Sandbox */}
              <OsSandboxSection />

              {/* User Lifecycle Hooks */}
              <UserHooksSection />

              {/* Safety Sandbox Notice */}
              <div className="flex items-start space-x-2.5 rounded-2xl border border-blue-200 bg-blue-50/60 p-3.5 text-[11px] text-slate-700">
                <Shield className="h-4 w-4 text-ag-blue shrink-0 mt-0.5" />
                <p>
                  <strong>{t('settings.tools.sandboxStrong')}</strong>
                  {t('settings.tools.sandboxDesc')}
                </p>
              </div>
            </div>
          )}

          {/* ================= TAB 3: SKILLS ================= */}
          {activeTab === 'skills' && (
            <div className="space-y-5 animate-in fade-in duration-150">
              {/* Skills Overview Header & Search & Refresh */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                <div className="flex items-center space-x-2">
                  <div className="flex h-6 w-6 items-center justify-center rounded-lg bg-ag-primaryLight text-ag-primary border border-ag-primary/20">
                    <Sparkles className="h-3.5 w-3.5" />
                  </div>
                  <div>
                    <span className="font-semibold text-ag-textPrimary text-xs">
                      {t('settings.skills.loadedTitle')}
                    </span>
                    <span className="ml-2 font-mono text-[10.5px] text-ag-primary bg-ag-primaryLight px-2 py-0.5 rounded-full border border-ag-primary/20">
                      {t('settings.skills.availableCount', { count: skills.length })}
                    </span>
                  </div>
                </div>

                <div className="flex items-center space-x-2">
                  <button
                    onClick={() => fetchSkills(true)}
                    disabled={isLoadingSkills}
                    className="flex items-center space-x-1.5 rounded-xl border border-ag-border bg-ag-panel px-3 py-1.5 text-xs text-ag-primary hover:bg-ag-primaryLight transition-all cursor-pointer shadow-soft disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3 w-3 ${isLoadingSkills ? 'animate-spin' : ''}`} />
                    <span>{isLoadingSkills ? t('settings.skills.scanning') : t('settings.skills.rescanDisk')}</span>
                  </button>
                </div>
              </div>

              {/* Search Box */}
              <div className="relative">
                <Search className="absolute left-3 top-2.5 h-3.5 w-3.5 text-ag-textMuted" />
                <input
                  type="text"
                  value={skillSearchQuery}
                  onChange={(e) => setSkillSearchQuery(e.target.value)}
                  placeholder={t('settings.skills.searchPlaceholder')}
                  className="w-full rounded-xl border border-ag-border bg-ag-panel pl-9 pr-3.5 py-2 font-mono text-xs text-ag-textPrimary placeholder-ag-textMuted outline-none focus:border-ag-primary shadow-soft"
                />
              </div>

              {/* Skills Grid */}
              {(() => {
                const filteredSkills = skills.filter((s) => {
                  const q = skillSearchQuery.toLowerCase().trim();
                  if (!q) return true;
                  return (
                    s.name.toLowerCase().includes(q) ||
                    s.description.toLowerCase().includes(q) ||
                    (s.category && s.category.toLowerCase().includes(q)) ||
                    (s.sourcePath && s.sourcePath.toLowerCase().includes(q)) ||
                    (s.requiredTools && s.requiredTools.some((tool) => tool.toLowerCase().includes(q)))
                  );
                });

                if (filteredSkills.length === 0) {
                  return (
                    <div className="rounded-2xl border border-dashed border-ag-border bg-ag-sidebar/20 p-8 text-center text-ag-textMuted space-y-2">
                      <Sparkles className="h-6 w-6 mx-auto text-ag-textMuted" />
                      <p className="text-xs">
                        {isLoadingSkills ? t('settings.skills.loading') : t('settings.skills.empty')}
                      </p>
                    </div>
                  );
                }

                return (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 max-h-[46vh] overflow-y-auto p-1 custom-scrollbar">
                    {filteredSkills.map((skill) => {
                      const getSkillIcon = (name: string, cat?: string) => {
                        if (name.includes('test')) return '🧪';
                        if (name.includes('git') || name.includes('commit')) return '📦';
                        if (name.includes('review') || name.includes('verify') || name.includes('verifier')) return '🛡️';
                        if (name.includes('arch') || name.includes('structure')) return '🏗️';
                        if (name.includes('design') || name.includes('ui') || name.includes('frontend')) return '🎨';
                        if (name.includes('memory') || name.includes('bank')) return '🧠';
                        if (name.includes('find') || name.includes('search')) return '🔍';
                        if (name.includes('creator') || name.includes('custom')) return '⚙️';
                        switch (cat) {
                          case 'testing': return '🧪';
                          case 'git': return '📦';
                          case 'refactor': return '🛡️';
                          case 'architecture': return '🏗️';
                          case 'workflow': return '⚡';
                          default: return '✨';
                        }
                      };

                      const getSourceBadge = (sourcePath?: string) => {
                        if (!sourcePath) {
                          return {
                            label: t('settings.skills.sourceBuiltin'),
                            className: 'bg-ag-primaryLight text-ag-primary border-ag-primary/20',
                          };
                        }
                        if (sourcePath.includes('.agents') || sourcePath.includes('.agent')) {
                          return {
                            label: '~/.agents/skills',
                            className: 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800',
                          };
                        }
                        if (sourcePath.includes('.gemini') || sourcePath.includes('antigravity')) {
                          return {
                            label: t('settings.skills.sourceSystem'),
                            className: 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800',
                          };
                        }
                        return {
                          label: t('settings.skills.sourceWorkspace'),
                          className: 'bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-800',
                        };
                      };

                      const sourceBadge = getSourceBadge(skill.sourcePath);

                      return (
                        <div
                          key={skill.name}
                          className="flex flex-col justify-between p-3.5 rounded-2xl border border-ag-border bg-ag-panel hover:border-ag-primary/40 hover:shadow-soft transition-all space-y-2.5"
                        >
                          <div className="space-y-2">
                            <div className="flex items-start justify-between gap-1.5">
                              <div className="flex items-center space-x-2 truncate">
                                <span className="text-base shrink-0">{getSkillIcon(skill.name, skill.category)}</span>
                                <span className="font-mono font-semibold text-ag-textPrimary text-xs truncate" title={skill.name}>
                                  {skill.name}
                                </span>
                              </div>
                              <div className="flex items-center space-x-1 shrink-0">
                                <span className={`rounded-md border px-1.5 py-0.5 font-mono text-[9px] ${sourceBadge.className}`}>
                                  {sourceBadge.label}
                                </span>
                                {skill.category && (
                                  <span className="rounded-md border border-ag-border bg-ag-sidebar px-1.5 py-0.5 font-mono text-[9px] uppercase text-ag-textMuted">
                                    {skill.category}
                                  </span>
                                )}
                              </div>
                            </div>

                            <p className="text-[11px] text-ag-textSecondary leading-relaxed line-clamp-2" title={skill.description}>
                              {skill.description}
                            </p>
                          </div>

                          <div className="pt-2 border-t border-ag-border/50 flex items-center justify-between text-[10px]">
                            <div className="truncate text-ag-textMuted font-mono max-w-[70%]">
                              {skill.requiredTools && skill.requiredTools.length > 0 ? (
                                <span>
                                  <span className="text-ag-primary font-medium">{t('settings.skills.toolsPrefix')}</span>
                                  {skill.requiredTools.join(', ')}
                                </span>
                              ) : (
                                <span>{t('settings.skills.generalAnalysis')}</span>
                              )}
                            </div>

                            <button
                              onClick={() => setViewingSkill(skill)}
                              className="text-ag-primary hover:underline font-medium cursor-pointer shrink-0 ml-2"
                            >
                              {t('settings.skills.viewSop')}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                );
              })()}

              {/* Custom Workspace Skills Info & Template Copy */}
              <div className="rounded-2xl border border-ag-border bg-ag-sidebar/40 p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center space-x-2 text-xs font-semibold text-ag-textPrimary">
                    <BookOpen className="h-4 w-4 text-ag-primary" />
                    <span>{t('settings.skills.customSkillsTitle')}</span>
                  </div>
                  <button
                    onClick={handleCopySkillTemplate}
                    className="flex items-center space-x-1 rounded-lg border border-ag-border bg-ag-panel px-2.5 py-1 text-[11px] text-ag-textPrimary hover:border-ag-primary transition-all cursor-pointer shadow-soft"
                  >
                    {copiedTemplate ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3 text-ag-textMuted" />}
                    <span>{copiedTemplate ? t('settings.skills.copiedTemplate') : t('settings.skills.copyTemplate')}</span>
                  </button>
                </div>
                <p className="text-[11px] text-ag-textSecondary leading-relaxed">
                  {t('settings.skills.customSkillsInfoPart1')}
                  <code className="text-ag-code bg-ag-codeBg px-1.5 py-0.5 rounded border border-ag-code/25">~/.agents/skills/&lt;name&gt;/SKILL.md</code>
                  {t('settings.skills.customSkillsInfoPart2')}
                  <code className="text-ag-code bg-ag-codeBg px-1.5 py-0.5 rounded border border-ag-code/25">.skills/&lt;name&gt;/SKILL.md</code>
                  {t('settings.skills.customSkillsInfoPart3')}
                </p>
              </div>
            </div>
          )}


          {/* ================= TAB 4: MEMORY ================= */}
          {activeTab === 'memory' && <MemoryManager />}

          {/* ================= TAB 5: MCP ================= */}
          {activeTab === 'mcp' && (
            <McpManager
              mcpEnabled={mcpEnabledInput}
              onMcpEnabledChange={setMcpEnabledInput}
              mcpConfig={mcpConfigInput}
              onMcpConfigChange={setMcpConfigInput}
              mcpJsonError={mcpJsonError}
              setMcpJsonError={setMcpJsonError}
            />
          )}

          {/* ================= TAB 6: APPEARANCE ================= */}
          {activeTab === 'appearance' && (
            <div className="space-y-6 animate-in fade-in duration-150">
              {/* Language Selector (Live Preview) */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <label className="flex items-center space-x-2 font-medium text-ag-textPrimary text-[12.5px]">
                    <Globe className="h-4 w-4 text-ag-primary" />
                    <span>{t('settings.language.label')}</span>
                  </label>
                  <span className="text-[10.5px] text-ag-textMuted">
                    {t('settings.language.livePreviewHint')}
                  </span>
                </div>
                <p className="text-[11px] text-ag-textMuted leading-relaxed">
                  {t('settings.language.description')}
                </p>
                <div className="grid grid-cols-3 gap-3">
                  {LOCALE_OPTIONS.map((opt) => (
                    <button
                      key={opt.code}
                      type="button"
                      data-testid={`settings-locale-${opt.code}`}
                      onClick={() => handleLiveLocaleChange(opt.code)}
                      className={`flex items-center justify-between rounded-2xl border p-3.5 text-left transition-all cursor-pointer ${
                        localeInput === opt.code
                          ? 'border-ag-primary bg-ag-primaryLight text-ag-textPrimary shadow-soft font-medium ring-2 ring-ag-primary/40'
                          : 'border-ag-border bg-ag-panel text-ag-textSecondary hover:border-ag-borderHover hover:text-ag-textPrimary'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="font-semibold text-ag-textPrimary text-xs truncate">
                          {opt.label}
                        </div>
                        <div className="font-mono text-[10px] text-ag-textMuted mt-0.5">
                          {opt.code}
                        </div>
                      </div>
                      {localeInput === opt.code && (
                        <Check className="h-3.5 w-3.5 shrink-0 text-ag-primary" />
                      )}
                    </button>
                  ))}
                </div>
              </div>

              {/* Theme Preset */}
              <div className="space-y-2.5">
                <label className="flex items-center space-x-2 font-medium text-ag-textPrimary text-[12.5px]">
                  <Palette className="h-4 w-4 text-ag-primary" />
                  <span>{t('settings.appearance.themePresetLabel')}</span>
                </label>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                  {[
                    { id: 'slate', name: t('settings.appearance.themes.slate.name'), desc: t('settings.appearance.themes.slate.desc'), bg: 'bg-[#475569]' },
                    { id: 'indigo', name: t('settings.appearance.themes.indigo.name'), desc: t('settings.appearance.themes.indigo.desc'), bg: 'bg-[#7DA4E8]' },
                    { id: 'lavender', name: t('settings.appearance.themes.lavender.name'), desc: t('settings.appearance.themes.lavender.desc'), bg: 'bg-[#B2A8E6]' },
                    { id: 'grass', name: t('settings.appearance.themes.grass.name'), desc: t('settings.appearance.themes.grass.desc'), bg: 'bg-[#7AC3AA]' },
                    { id: 'khaki', name: t('settings.appearance.themes.khaki.name'), desc: t('settings.appearance.themes.khaki.desc'), bg: 'bg-[#E2B272]' },
                    { id: 'dark', name: t('settings.appearance.themes.dark.name'), desc: t('settings.appearance.themes.dark.desc'), bg: 'bg-[#0F172A]' },
                  ].map((themeOpt) => (
                    <button
                      key={themeOpt.id}
                      type="button"
                      onClick={() => handleLiveThemeChange(themeOpt.id)}
                      className={`flex flex-col rounded-2xl border p-3.5 text-left transition-all cursor-pointer ${
                        themeInput === themeOpt.id
                          ? 'border-ag-primary bg-ag-primaryLight text-ag-textPrimary shadow-soft font-medium ring-2 ring-ag-primary/40'
                          : 'border-ag-border bg-ag-panel text-ag-textSecondary hover:border-ag-borderHover hover:text-ag-textPrimary'
                      }`}
                    >
                      <div className="flex items-center space-x-2">
                        <div className={`h-4 w-4 rounded-full border border-slate-300 shrink-0 ${themeOpt.bg}`} />
                        <span className="font-semibold text-ag-textPrimary text-xs truncate">{themeOpt.name}</span>
                      </div>
                      <span className="text-[10.5px] text-ag-textMuted mt-1 leading-tight line-clamp-2">{themeOpt.desc}</span>
                    </button>
                  ))}
                </div>
              </div>

              {/* Font Size & Code Font */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-2">
                  <label className="flex items-center space-x-1.5 font-medium text-ag-textPrimary">
                    <Type className="h-3.5 w-3.5 text-ag-primary" />
                    <span>{t('settings.appearance.fontSizeLabel')}</span>
                  </label>
                  <select
                    value={fontSizeInput}
                    onChange={(e) => handleLiveFontSizeChange(e.target.value)}
                    className="w-full rounded-xl border border-ag-border bg-ag-panel px-3.5 py-2.5 font-medium text-xs text-ag-textPrimary outline-none focus:border-ag-primary cursor-pointer shadow-soft"
                  >
                    <option value="sm" className="bg-ag-panel text-ag-textPrimary">{t('settings.appearance.fontSizes.sm')}</option>
                    <option value="base" className="bg-ag-panel text-ag-textPrimary">{t('settings.appearance.fontSizes.base')}</option>
                    <option value="lg" className="bg-ag-panel text-ag-textPrimary">{t('settings.appearance.fontSizes.lg')}</option>
                  </select>
                </div>

                <div className="space-y-2">
                  <label className="flex items-center space-x-1.5 font-medium text-ag-textPrimary">
                    <Code2 className="h-3.5 w-3.5 text-ag-primary" />
                    <span>{t('settings.appearance.codeFontLabel')}</span>
                  </label>
                  <select
                    value={codeFontInput}
                    onChange={(e) => handleLiveCodeFontChange(e.target.value)}
                    className="w-full rounded-xl border border-ag-border bg-ag-panel px-3.5 py-2.5 font-mono text-xs text-ag-textPrimary outline-none focus:border-ag-primary cursor-pointer shadow-soft"
                  >
                    <option value="fira" className="bg-ag-panel text-ag-textPrimary">{t('settings.appearance.codeFonts.fira')}</option>
                    <option value="jetbrains" className="bg-ag-panel text-ag-textPrimary">{t('settings.appearance.codeFonts.jetbrains')}</option>
                    <option value="consolas" className="bg-ag-panel text-ag-textPrimary">{t('settings.appearance.codeFonts.consolas')}</option>
                    <option value="system" className="bg-ag-panel text-ag-textPrimary">{t('settings.appearance.codeFonts.system')}</option>
                  </select>
                </div>
              </div>

              {/* Message Density Toggle */}
              <div className="rounded-2xl border border-ag-border bg-ag-sidebar/40 p-4 space-y-3 shadow-soft">
                <div className="flex items-center justify-between">
                  <div className="space-y-0.5">
                    <div className="flex items-center space-x-2 text-xs font-semibold text-ag-textPrimary">
                      <Sliders className="h-4 w-4 text-ag-primary" />
                      <span>{t('settings.appearance.compactTitle')}</span>
                    </div>
                    <p className="text-[11px] text-ag-textMuted leading-relaxed">
                      {t('settings.appearance.compactDesc')}
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={handleLiveCompactToggle}
                    className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                      compactModeInput ? 'bg-ag-primary' : 'bg-slate-300'
                    }`}
                  >
                    <span
                      className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-lg ring-0 transition duration-200 ease-in-out ${
                        compactModeInput ? 'translate-x-5' : 'translate-x-0'
                      }`}
                    />
                  </button>
                </div>
              </div>

              {/* System Desktop Notifications & Sound Alerts */}
              <div className="rounded-2xl border border-ag-border bg-ag-sidebar/40 p-4 space-y-4 shadow-soft">
                <div className="flex items-center justify-between gap-3">
                  <div className="space-y-0.5">
                    <div className="flex items-center space-x-2 text-xs font-semibold text-ag-textPrimary">
                      <Bell className="h-4 w-4 text-ag-primary" />
                      <span>{t('settings.notifications.title')}</span>
                    </div>
                    <p className="text-[11px] text-ag-textMuted leading-relaxed">
                      {t('settings.notifications.description')}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span
                      data-testid="notification-permission-status"
                      className={`rounded-lg px-2 py-0.5 text-[10.5px] font-medium border ${
                        notificationPermission === 'granted'
                          ? 'border-emerald-300/80 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                          : notificationPermission === 'denied'
                            ? 'border-rose-300/80 bg-rose-500/10 text-rose-700 dark:text-rose-300'
                            : 'border-ag-border bg-ag-panel text-ag-textSecondary'
                      }`}
                    >
                      {notificationPermission === 'granted'
                        ? t('settings.notifications.statusGranted')
                        : notificationPermission === 'default'
                          ? t('settings.notifications.statusDefault')
                          : notificationPermission === 'denied'
                            ? t('settings.notifications.statusDenied')
                            : t('settings.notifications.statusUnsupported')}
                    </span>
                    {notificationPermission === 'default' && (
                      <button
                        type="button"
                        onClick={async () => {
                          const perm = await requestNotificationPermission();
                          setNotificationPermission(perm);
                        }}
                        className="rounded-xl border border-ag-primary/40 bg-ag-primaryLight px-2.5 py-1 text-[11px] font-semibold text-ag-primary hover:bg-ag-primary hover:text-white transition-colors cursor-pointer"
                      >
                        {t('settings.notifications.authorizeButton')}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        sendDesktopNotification({
                          title: t('settings.notifications.testTitle'),
                          body: t('settings.notifications.testBody'),
                          tag: 'harni-test-notification',
                          kind: 'completed',
                          enabled: true,
                          soundEnabled: notificationSoundEnabledInput,
                          onlyWhenHidden: false,
                        });
                      }}
                      className="rounded-xl border border-ag-border bg-ag-panel px-2.5 py-1 text-[11px] font-medium text-ag-textPrimary hover:border-ag-primary/50 hover:text-ag-primary transition-colors cursor-pointer"
                    >
                      {t('settings.notifications.testNotification')}
                    </button>
                  </div>
                </div>

                {/* Toggle 1: Enable Desktop Notifications */}
                <div className="flex items-center justify-between pt-2 border-t border-ag-border/50">
                  <div className="space-y-0.5">
                    <span className="text-xs font-medium text-ag-textPrimary">{t('settings.notifications.enableDesktop')}</span>
                    <p className="text-[11px] text-ag-textMuted">{t('settings.notifications.enableDesktopDesc')}</p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-label={t('settings.notifications.enableDesktop')}
                    aria-checked={notificationsEnabledInput}
                    onClick={async () => {
                      const next = !notificationsEnabledInput;
                      setNotificationsEnabledInput(next);
                      if (next && getNotificationPermission() === 'default') {
                        const perm = await requestNotificationPermission();
                        setNotificationPermission(perm);
                      }
                    }}
                    className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                      notificationsEnabledInput ? 'bg-ag-primary' : 'bg-slate-300'
                    }`}
                  >
                    <span
                      className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-lg ring-0 transition duration-200 ease-in-out ${
                        notificationsEnabledInput ? 'translate-x-5' : 'translate-x-0'
                      }`}
                    />
                  </button>
                </div>

                {/* Toggle 2: Notify Only When Hidden */}
                <div className="flex items-center justify-between pt-2 border-t border-ag-border/50">
                  <div className="space-y-0.5">
                    <span className="text-xs font-medium text-ag-textPrimary">{t('settings.notifications.onlyWhenHidden')}</span>
                    <p className="text-[11px] text-ag-textMuted">{t('settings.notifications.onlyWhenHiddenDesc')}</p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-label={t('settings.notifications.onlyWhenHidden')}
                    aria-checked={notifyOnlyWhenHiddenInput}
                    onClick={() => setNotifyOnlyWhenHiddenInput((prev) => !prev)}
                    className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                      notifyOnlyWhenHiddenInput ? 'bg-ag-primary' : 'bg-slate-300'
                    }`}
                  >
                    <span
                      className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-lg ring-0 transition duration-200 ease-in-out ${
                        notifyOnlyWhenHiddenInput ? 'translate-x-5' : 'translate-x-0'
                      }`}
                    />
                  </button>
                </div>

                {/* Toggle 3: Enable Notification Sound */}
                <div className="flex items-center justify-between pt-2 border-t border-ag-border/50">
                  <div className="space-y-0.5">
                    <div className="flex items-center space-x-1.5 text-xs font-medium text-ag-textPrimary">
                      <Volume2 className="h-3.5 w-3.5 text-ag-primary" />
                      <span>{t('settings.notifications.enableSound')}</span>
                    </div>
                    <p className="text-[11px] text-ag-textMuted">{t('settings.notifications.enableSoundDesc')}</p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-label={t('settings.notifications.enableSound')}
                    aria-checked={notificationSoundEnabledInput}
                    onClick={() => setNotificationSoundEnabledInput((prev) => !prev)}
                    className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                      notificationSoundEnabledInput ? 'bg-ag-primary' : 'bg-slate-300'
                    }`}
                  >
                    <span
                      className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-lg ring-0 transition duration-200 ease-in-out ${
                        notificationSoundEnabledInput ? 'translate-x-5' : 'translate-x-0'
                      }`}
                    />
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex h-16 items-center justify-between border-t border-ag-border bg-ag-sidebar px-6">
          <span className="text-[11px] text-ag-textMuted">
            {t('settings.footer.hint')}
          </span>
          <div className="flex items-center space-x-2.5">
            <button
              onClick={handleCancel}
              className="rounded-xl border border-ag-border bg-ag-panel px-4 py-2 text-xs font-medium text-ag-textSecondary hover:bg-ag-sidebar hover:text-ag-textPrimary transition-colors cursor-pointer shadow-soft"
            >
              {t('settings.footer.cancel')}
            </button>
            <button
              onClick={handleSave}
              className="flex items-center space-x-1.5 rounded-xl bg-ag-primary px-5 py-2 text-xs font-semibold text-white hover:opacity-90 shadow-soft transition-all cursor-pointer active:scale-98"
            >
              {isSaved ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-300" />
                  <span>{t('settings.footer.saved')}</span>
                </>
              ) : (
                <span>{t('settings.footer.save')}</span>
              )}
            </button>
          </div>
        </div>
      </div>

      {/* Skill SOP Preview Modal */}
      {viewingSkill && (
        <div className="fixed inset-0 z-60 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4 select-none animate-in fade-in duration-150">
          <div className="flex w-full max-w-xl max-h-[82vh] flex-col rounded-3xl border border-ag-border bg-ag-panel shadow-2xl overflow-hidden">
            <div className="flex h-12 items-center justify-between border-b border-ag-border px-5 bg-ag-sidebar">
              <div className="flex items-center space-x-2 text-xs font-semibold text-ag-textPrimary">
                <Sparkles className="h-4 w-4 text-ag-primary" />
                <span>{t('settings.skills.sopModalTitle', { name: viewingSkill.name })}</span>
              </div>
              <button
                onClick={() => setViewingSkill(null)}
                className="rounded-xl p-1 text-ag-textMuted hover:text-ag-textPrimary hover:bg-ag-panel transition-colors cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-4 text-xs custom-scrollbar">
              <div className="space-y-1">
                <span className="font-semibold text-ag-textPrimary">{t('settings.skills.sopDescLabel')}</span>
                <p className="text-ag-textSecondary leading-relaxed bg-ag-sidebar/40 p-3 rounded-xl border border-ag-border">
                  {viewingSkill.description}
                </p>
              </div>

              {viewingSkill.sourcePath && (
                <div className="space-y-1">
                  <span className="font-semibold text-ag-textPrimary">{t('settings.skills.sopSourcePathLabel')}</span>
                  <div className="font-mono text-[10.5px] text-ag-textMuted bg-ag-sidebar/40 px-3 py-1.5 rounded-xl border border-ag-border truncate" title={viewingSkill.sourcePath}>
                    {viewingSkill.sourcePath}
                  </div>
                </div>
              )}

              {viewingSkill.requiredTools && viewingSkill.requiredTools.length > 0 && (
                <div className="space-y-1">
                  <span className="font-semibold text-ag-textPrimary">{t('settings.skills.sopToolsLabel')}</span>
                  <div className="flex flex-wrap gap-1.5">
                    {viewingSkill.requiredTools.map((tool) => (
                      <span key={tool} className="rounded-md border border-ag-primary/30 bg-ag-primaryLight px-2 py-0.5 font-mono text-[10px] text-ag-primary font-medium">
                        {tool}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div className="space-y-1">
                <span className="font-semibold text-ag-textPrimary">{t('settings.skills.sopInstructionsLabel')}</span>
                <pre className="font-mono text-[11px] whitespace-pre-wrap text-ag-textSecondary bg-ag-void/70 p-3.5 rounded-2xl border border-ag-border leading-relaxed max-h-64 overflow-y-auto custom-scrollbar">
                  {viewingSkill.instructions}
                </pre>
              </div>
            </div>

            <div className="flex items-center justify-end border-t border-ag-border px-5 py-3 bg-ag-sidebar">
              <button
                onClick={() => setViewingSkill(null)}
                className="rounded-xl border border-ag-border bg-ag-panel px-4 py-1.5 text-xs font-semibold text-ag-textPrimary hover:border-ag-primary transition-all cursor-pointer shadow-soft"
              >
                {t('settings.skills.closeButton')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Provider Marketplace & Custom Provider Modal */}
      <ProviderModal
        isOpen={isProviderModalOpen}
        onClose={() => {
          setIsProviderModalOpen(false);
          setEditingProviderConfig(null);
        }}
        existingIds={allProviders.map((p) => p.id)}
        initialEditProvider={editingProviderConfig}
        initialTab={providerModalTab}
        onSaveProvider={(provider) => {
          upsertCustomProvider(provider);
        }}
        onSelectProvider={(providerId) => {
          handleProviderChange(providerId);
        }}
      />
    </div>
  );
};
