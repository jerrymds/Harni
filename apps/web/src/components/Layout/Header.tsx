import React from 'react';
import {
  Activity,
  Brain,
  Check,
  Clock,
  Command,
  Compass,
  Cpu,
  FlaskConical,
  FolderGit2,
  Globe,
  KanbanSquare,
  LayoutDashboard,
  MessageSquare,
  Radio,
  Settings as SettingsIcon,
  Sparkles,
} from 'lucide-react';
import {
  LOCALE_OPTIONS,
  USER_AGENT_MODES,
  type LLMProviderType,
  type ModelInfo,
  type ThinkingDepth,
} from '@harni/types';
import { useI18n } from '../../i18n/useI18n.js';
import { useAgentStore, useShallow } from '../../store/useAgentStore.js';
import { resolveAllProviders } from '../Settings/Models/providerRegistry.js';
import { isLocalProviderConfig } from '../../utils/localOnly.js';
import { cleanAntigravityDisplayName } from '../../utils/modelContext.js';
import { HarniLogo } from './HarniLogo.js';
import { TokenCostPopover } from './TokenCostPopover.js';

export const Header: React.FC = () => {
  const {
    connected,
    status,
    selectedMode,
    selectedProvider,
    selectedModel,
    thinkingDepth,
    availableModels,
    isLoadingModels,
    tokenUsage,
    usageBreakdown,
    workspaceInfo,
    folders,
    activeFolderId,
    customProviderName,
    customProviders,
    providerBaseUrls,
    localOnlyMode,
    activeWorkspaceView,
    mcpApps,
    activeGlobalMcpAppId,
    sessions,
    subagents,
    setActiveWorkspaceView,
    openGlobalMcpApp,
    setMode,
    setProvider,
    setModel,
    setThinkingDepth,
    setSettingsOpen,
    openSettingsTab,
    setCommandPaletteOpen,
  } = useAgentStore(
    useShallow((s) => ({
      connected: s.connected,
      status: s.status,
      selectedMode: s.selectedMode,
      selectedProvider: s.selectedProvider,
      selectedModel: s.selectedModel,
      thinkingDepth: s.thinkingDepth,
      availableModels: s.availableModels,
      isLoadingModels: s.isLoadingModels,
      tokenUsage: s.tokenUsage,
      usageBreakdown: s.usageBreakdown,
      workspaceInfo: s.workspaceInfo,
      folders: s.folders,
      activeFolderId: s.activeFolderId,
      customProviderName: s.customProviderName,
      customProviders: s.customProviders,
      providerBaseUrls: s.providerBaseUrls,
      localOnlyMode: s.localOnlyMode,
      activeWorkspaceView: s.activeWorkspaceView,
      mcpApps: s.mcpApps,
      activeGlobalMcpAppId: s.activeGlobalMcpAppId,
      sessions: s.sessions,
      subagents: s.subagents,
      setActiveWorkspaceView: s.setActiveWorkspaceView,
      openGlobalMcpApp: s.openGlobalMcpApp,
      setMode: s.setMode,
      setProvider: s.setProvider,
      setModel: s.setModel,
      setThinkingDepth: s.setThinkingDepth,
      setSettingsOpen: s.setSettingsOpen,
      openSettingsTab: s.openSettingsTab,
      setCommandPaletteOpen: s.setCommandPaletteOpen,
    }))
  );

  const allProviders = resolveAllProviders(customProviders, customProviderName).filter(
    (p) => p.enabled !== false || p.id === selectedProvider,
  );

  const rawLiveModels: ModelInfo[] = availableModels[selectedProvider] || [];
  const liveModels = React.useMemo(() => {
    if (selectedProvider === 'antigravity') {
      const seen = new Set<string>();
      const result: ModelInfo[] = [];

      for (const m of rawLiveModels) {
        if (!m || !m.id) continue;
        const base = m.id.replace(/:acp$/i, '');
        // 去除 ID 帶有 -(low|medium|high|xhigh) 的多餘選項 (保留 gpt-oss-120b-medium 與 gemini-pro-orchestrator-*)
        if (
          base.toLowerCase() !== 'gpt-oss-120b-medium' &&
          !/^gemini-pro-orchestrator-/i.test(base) &&
          /-(low|medium|high|xhigh)$/i.test(base)
        ) {
          continue;
        }

        if (!seen.has(m.id)) {
          seen.add(m.id);
          result.push({
            ...m,
            name: cleanAntigravityDisplayName(m.name, m.id),
          });
        }
      }
      return result;
    }
    return rawLiveModels;
  }, [selectedProvider, rawLiveModels]);

  // 若當前 selectedModel 帶有 -(low|medium|high|xhigh)（例如歷史 localStorage 殘留的 gemini-3.8-flash-medium），自動校正為基礎模型
  React.useEffect(() => {
    if (selectedProvider === 'antigravity' && selectedModel) {
      const hasAcp = selectedModel.toLowerCase().endsWith(':acp');
      const base = hasAcp ? selectedModel.slice(0, -4) : selectedModel;
      if (
        base.toLowerCase() !== 'gpt-oss-120b-medium' &&
        !/^gemini-pro-orchestrator-/i.test(base) &&
        /-(low|medium|high|xhigh)$/i.test(base)
      ) {
        const cleanBase = base.replace(/-(low|medium|high|xhigh)$/i, '');
        const acpCandidate = `${cleanBase}:acp`;
        const corrected = hasAcp
          ? acpCandidate
          : liveModels.some((m) => m.id === acpCandidate)
            ? acpCandidate
            : cleanBase;
        if (corrected !== selectedModel) {
          setModel(corrected);
        }
      }
    }
  }, [selectedProvider, selectedModel, liveModels, setModel]);



  const { locale, setLocale, t } = useI18n();
  const [isLocaleMenuOpen, setIsLocaleMenuOpen] = React.useState(false);
  const localeMenuRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (!isLocaleMenuOpen) return;

    const handleMouseDown = (e: MouseEvent) => {
      if (localeMenuRef.current && !localeMenuRef.current.contains(e.target as Node)) {
        setIsLocaleMenuOpen(false);
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsLocaleMenuOpen(false);
      }
    };

    document.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isLocaleMenuOpen]);

  const activeFolder = folders.find((f) => f.id === activeFolderId);
  const currentPath = activeFolder?.path || workspaceInfo?.rootPath || '';
  const currentName =
    activeFolder?.name || currentPath.split(/[\\/]/).pop() || t('layout.header.workspaceDefaultName');

  const { activeTaskCount, pendingActionCount } = React.useMemo(() => {
    const safeSessions = sessions || [];
    const safeSubagents = subagents || {};
    let activeCount = 0;
    let pendingCount = 0;

    for (const s of safeSessions) {
      const st = s.status || 'idle';
      if (
        st === 'planning' ||
        st === 'thinking' ||
        st === 'streaming' ||
        st === 'tool_request' ||
        st === 'executing_tool' ||
        st === 'testing'
      ) {
        activeCount += 1;
      }
      if (s.pendingApproval || s.pendingQuestion) {
        pendingCount += 1;
      }
    }

    for (const list of Object.values(safeSubagents)) {
      for (const sub of list) {
        if (sub.status === 'pending' || sub.status === 'running' || sub.status === 'waiting_for_input') {
          activeCount += 1;
        }
      }
    }

    return { activeTaskCount: activeCount, pendingActionCount: pendingCount };
  }, [sessions, subagents]);

  const getStatusBeacon = () => {
    switch (status) {
      case 'planning':
        return (
          <div className="flex items-center space-x-2 rounded-full border border-sky-400/50 bg-sky-500/15 px-3 py-1 text-xs font-medium text-sky-700 dark:text-sky-300 shadow-soft animate-pulse">
            <Compass className="h-3.5 w-3.5 text-sky-500 animate-spin" />
            <span className="tracking-wide font-medium">{t('layout.header.status.planning')}</span>
          </div>
        );
      case 'thinking':
        return (
          <div className="flex items-center space-x-2 rounded-full border border-ag-primary/40 bg-ag-primaryLight px-3 py-1 text-xs font-medium text-ag-textPrimary shadow-soft">
            <span className="relative flex h-2 w-2">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-ag-primary opacity-75" />
              <span className="relative inline-flex h-2 w-2 rounded-full bg-ag-primary" />
            </span>
            <span className="tracking-wide font-medium">{t('layout.header.status.thinking')}</span>
          </div>
        );
      case 'executing_tool':
        return (
          <div className="flex items-center space-x-2 rounded-full border border-ag-primary/40 bg-ag-primaryLight px-3 py-1 text-xs font-medium text-ag-textPrimary shadow-soft">
            <Activity className="h-3.5 w-3.5 animate-spin text-ag-primary" />
            <span className="tracking-wide font-medium">{t('layout.header.status.executingTool')}</span>
          </div>
        );
      case 'testing':
        return (
          <div className="flex items-center space-x-2 rounded-full border border-indigo-400/50 bg-indigo-500/15 px-3 py-1 text-xs font-medium text-indigo-700 dark:text-indigo-300 shadow-soft animate-pulse">
            <FlaskConical className="h-3.5 w-3.5 text-indigo-500" />
            <span className="tracking-wide font-medium">{t('layout.header.status.testing')}</span>
          </div>
        );
      case 'waiting_approval':
        return (
          <div className="flex items-center space-x-2 rounded-full border border-amber-300 bg-amber-500/15 px-3 py-1 text-xs font-semibold text-amber-800 dark:text-amber-300 animate-pulse">
            <span className="h-2 w-2 rounded-full bg-amber-500" />
            <span className="tracking-wide">{t('layout.header.status.waitingApproval')}</span>
          </div>
        );
      case 'completed':
        return (
          <div className="flex items-center space-x-2 rounded-full border border-emerald-300 bg-emerald-500/15 px-3 py-1 text-xs font-medium text-emerald-800 dark:text-emerald-300">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
            <span>{t('layout.header.status.completed')}</span>
          </div>
        );
      default:
        return (
          <div className="flex items-center space-x-1.5 rounded-full border border-ag-border bg-ag-panel px-2.5 py-0.5 text-xs text-ag-textMuted shadow-soft">
            <span className="h-1.5 w-1.5 rounded-full bg-ag-borderHover" />
            <span>{t('layout.header.status.idle')}</span>
          </div>
        );
    }
  };

  return (
    <header className="flex h-13 items-center justify-between gap-2 border-b border-ag-border bg-ag-panel/95 px-2.5 sm:px-4 backdrop-blur-md select-none z-20">
      {/* Brand & Project Info */}
      <div className="flex items-center space-x-2 sm:space-x-3.5 shrink-0">
        <HarniLogo
          size={32}
          showText
          textClassName="text-base font-bold tracking-tight text-ag-textPrimary"
        />

        <div className="hidden md:block h-4 w-px bg-ag-border" />

        {/* Connection status */}
        <div className="hidden md:flex items-center space-x-1.5 text-xs text-ag-textMuted whitespace-nowrap">
          <Radio
            className={`h-3 w-3 shrink-0 ${
              connected ? 'text-emerald-500 animate-pulse' : 'text-rose-500'
            }`}
          />
          <span className="font-mono text-[11px]">
            {connected ? t('layout.header.wsConnected') : t('layout.header.wsDisconnected')}
          </span>
        </div>

        {/* Workspace Root Badge */}
        {currentPath && (
          <div
            className="hidden lg:flex items-center space-x-1.5 rounded-lg border border-ag-border bg-ag-sidebar px-2.5 py-1 text-xs text-ag-textSecondary shadow-soft cursor-default"
            title={t('layout.header.workspacePathTitle', { path: currentPath })}
          >
            <FolderGit2 className="h-3.5 w-3.5 text-ag-primary shrink-0" />
            <div className="flex items-center space-x-1 max-w-[220px] truncate">
              <span className="font-semibold text-ag-textPrimary text-[11px] truncate">
                {currentName}
              </span>
              <span className="font-mono text-[10px] text-ag-textMuted truncate">
                ({currentPath})
              </span>
            </div>
          </div>
        )}
      </div>

      {/* Middle Status Beacon & View Switcher */}
      <div className="flex items-center space-x-2 min-w-0">
        <div className="hidden md:flex items-center shrink-0">{getStatusBeacon()}</div>

        {(() => {
          const globalMcpApps = (mcpApps || []).filter((app) => app.hasGlobalEntrypoint);
          const selectedViewValue =
            activeWorkspaceView === 'mcp-app' && activeGlobalMcpAppId
              ? `mcp-app:${activeGlobalMcpAppId}`
              : activeWorkspaceView === 'orchestrator'
                ? 'orchestrator'
                : activeWorkspaceView === 'automations'
                  ? 'automations'
                  : 'chat';
          const handleViewChange = (value: string) => {
            if (value === 'chat') {
              setActiveWorkspaceView('chat');
            } else if (value === 'orchestrator') {
              setActiveWorkspaceView('orchestrator');
            } else if (value === 'automations') {
              setActiveWorkspaceView('automations');
            } else if (value.startsWith('mcp-app:')) {
              openGlobalMcpApp(value.slice('mcp-app:'.length));
            }
          };

          return (
            <div
              className="flex items-center space-x-1.5 rounded-xl border border-ag-border bg-ag-panel px-2.5 py-1 text-xs text-ag-textSecondary shadow-soft transition-all"
              title={
                selectedViewValue === 'orchestrator'
                  ? t('layout.header.viewOrchestratorTitle')
                  : selectedViewValue === 'automations'
                    ? t('layout.header.viewAutomationsTitle')
                    : t('layout.header.viewChat')
              }
            >
              {selectedViewValue === 'orchestrator' ? (
                <LayoutDashboard className="h-3.5 w-3.5 text-ag-primary shrink-0" />
              ) : selectedViewValue === 'automations' ? (
                <Clock className="h-3.5 w-3.5 text-ag-primary shrink-0" />
              ) : selectedViewValue.startsWith('mcp-app:') ? (
                <KanbanSquare className="h-3.5 w-3.5 text-ag-primary shrink-0" />
              ) : (
                <MessageSquare className="h-3.5 w-3.5 text-ag-primary shrink-0" />
              )}
              <select
                data-testid="workspace-view-select"
                aria-label={t('layout.header.viewChat')}
                value={selectedViewValue}
                onChange={(e) => handleViewChange(e.target.value)}
                className="bg-transparent font-medium text-xs text-ag-textPrimary outline-none cursor-pointer"
              >
                <option value="chat" className="bg-ag-panel text-ag-textPrimary">
                  {t('layout.header.viewChat')}
                </option>
                <option value="orchestrator" className="bg-ag-panel text-ag-textPrimary">
                  {t('layout.header.viewOrchestrator')}
                </option>
                <option value="automations" className="bg-ag-panel text-ag-textPrimary">
                  {t('layout.header.viewAutomations')}
                </option>
                {globalMcpApps.map((app) => (
                  <option
                    key={app.id}
                    value={`mcp-app:${app.id}`}
                    className="bg-ag-panel text-ag-textPrimary"
                  >
                    {app.globalTitle || app.title}
                  </option>
                ))}
              </select>
              {activeTaskCount > 0 && (
                <span
                  data-testid="orchestrator-active-count"
                  className="rounded-full bg-sky-500/20 px-1.5 py-0.2 text-[10px] font-mono font-bold text-sky-600 dark:text-sky-300"
                >
                  {activeTaskCount}
                </span>
              )}
              {pendingActionCount > 0 && (
                <span
                  data-testid="orchestrator-pending-count"
                  className="rounded-full bg-amber-500/25 px-1.5 py-0.2 text-[10px] font-mono font-bold text-amber-700 dark:text-amber-300 animate-pulse"
                >
                  {pendingActionCount}
                </span>
              )}
            </div>
          );
        })()}
      </div>

      {/* Controls: Mode Tabs, Provider, Dynamic Model Selector, Settings */}
      <div className="flex items-center space-x-1.5 sm:space-x-2.5 shrink-0">
        {/* Antigravity Mode Pills */}
        <div className="hidden md:flex items-center space-x-1 rounded-xl border border-ag-border bg-ag-sidebar p-1 shadow-soft">
          {USER_AGENT_MODES.map((mode) => (
            <button
              key={mode}
              onClick={() => setMode(mode)}
              title={
                mode === 'code'
                  ? t('layout.header.modeCodeTitle')
                  : t('layout.header.modeAskTitle')
              }
              className={`rounded-lg px-2.5 py-1 text-xs font-medium capitalize transition-all duration-150 cursor-pointer ${
                selectedMode === mode
                  ? 'bg-ag-primary text-white shadow-soft font-semibold'
                  : 'text-ag-textMuted hover:bg-ag-panel hover:text-ag-textPrimary'
              }`}
            >
              {mode}
            </button>
          ))}
        </div>

        {/* Provider Selector */}
        <div className="hidden md:flex items-center space-x-1.5 rounded-xl border border-ag-border bg-ag-panel px-2.5 py-1 text-xs text-ag-textSecondary shadow-soft">
          <Cpu className="h-3.5 w-3.5 text-ag-primary" />
          <select
            value={selectedProvider}
            onChange={(e) => setProvider(e.target.value as LLMProviderType)}
            className="bg-transparent font-medium text-ag-textPrimary outline-none cursor-pointer"
          >
            {allProviders.map((p) => {
              const pBaseUrl =
                providerBaseUrls?.[p.id] || (!p.isBuiltin ? p.defaultBaseUrl : undefined);
              const isLocked = Boolean(localOnlyMode) && !isLocalProviderConfig(p.id, pBaseUrl);
              return (
                <option
                  key={p.id}
                  value={p.id}
                  disabled={isLocked}
                  className="bg-ag-panel text-ag-textPrimary"
                >
                  {p.id === 'custom'
                    ? customProviderName
                      ? t('layout.header.customProviderNamed', { name: customProviderName })
                      : t('layout.header.customProviderDefault')
                    : p.name}
                </option>
              );
            })}
          </select>
        </div>

        {/* Dynamic Model Dropdown */}
        <div className="hidden md:flex items-center space-x-1.5 rounded-xl border border-ag-border bg-ag-panel px-2.5 py-1 text-xs text-ag-textSecondary shadow-soft">
          <Sparkles className="h-3.5 w-3.5 text-amber-500 shrink-0" />
          <select
            value={selectedModel}
            onChange={(e) => setModel(e.target.value)}
            disabled={isLoadingModels}
            className="bg-transparent font-mono text-xs text-ag-textPrimary outline-none cursor-pointer max-w-[160px] truncate"
          >
            {isLoadingModels && (
              <option disabled value="" className="bg-ag-panel text-ag-textMuted">
                {t('layout.header.fetchingModels')}
              </option>
            )}

            {liveModels.map((model) => (
              <option
                key={model.id}
                value={model.id}
                className="bg-ag-panel text-ag-textPrimary"
              >
                {model.name || model.id}
              </option>
            ))}

            {selectedModel &&
              !liveModels.some((m) => m.id === selectedModel) && (
                <option value={selectedModel} className="bg-ag-panel text-ag-textPrimary">
                  {selectedProvider === 'antigravity' ? cleanAntigravityDisplayName(selectedModel) : selectedModel}
                </option>
              )}

            {liveModels.length === 0 && !isLoadingModels && !selectedModel && (
              <option value="" className="bg-ag-panel text-ag-textMuted">
                {t('layout.header.configureModel')}
              </option>
            )}
          </select>
        </div>

        {/* 思考深度 (Thinking Depth / Reasoning Budget Selector) */}
        <div
          className="hidden md:flex items-center space-x-1.5 rounded-xl border border-ag-border bg-ag-panel px-2.5 py-1 text-xs text-ag-textSecondary shadow-soft transition-all"
          title={t('layout.header.thinkingDepthTitle')}
        >
          <Brain className="h-3.5 w-3.5 text-purple-500 shrink-0" />
          <select
            value={thinkingDepth}
            onChange={(e) => setThinkingDepth(e.target.value as ThinkingDepth)}
            className="bg-transparent font-medium text-xs text-ag-textPrimary outline-none cursor-pointer"
          >
            <option value="off" className="bg-ag-panel text-ag-textPrimary">
              {t('layout.header.thinkingDepthOptions.off')}
            </option>
            <option value="low" className="bg-ag-panel text-ag-textPrimary">
              {t('layout.header.thinkingDepthOptions.low')}
            </option>
            <option value="medium" className="bg-ag-panel text-ag-textPrimary">
              {t('layout.header.thinkingDepthOptions.medium')}
            </option>
            <option value="high" className="bg-ag-panel text-ag-textPrimary">
              {t('layout.header.thinkingDepthOptions.high')}
            </option>
            <option value="ultra" className="bg-ag-panel text-ag-textPrimary">
              {t('layout.header.thinkingDepthOptions.ultra')}
            </option>
          </select>
        </div>

        {/* Token Metrics & Dual-Layer Cost Popover */}
        <div className="hidden sm:block">
          <TokenCostPopover
            tokenUsage={tokenUsage}
            usageBreakdown={usageBreakdown}
            selectedProvider={selectedProvider}
            selectedModel={selectedModel}
            onOpenDecisionAnalytics={() => openSettingsTab('decision')}
          />
        </div>

        {/* Command Palette Trigger */}
        <button
          type="button"
          data-testid="command-palette-trigger"
          onClick={() => setCommandPaletteOpen(true)}
          aria-label={t('layout.header.commandPaletteTitle')}
          className="hidden sm:flex items-center justify-center rounded-xl border border-ag-border bg-ag-panel p-1.5 text-ag-textMuted hover:border-ag-primary/50 hover:bg-ag-sidebar hover:text-ag-textPrimary transition-all shadow-soft cursor-pointer"
          title={t('layout.header.commandPaletteTitle')}
        >
          <Command className="h-3.5 w-3.5 text-ag-primary" />
        </button>

        {/* Language Quick-Switcher */}
        <div ref={localeMenuRef} className="relative">
          <button
            type="button"
            data-testid="header-locale-switcher"
            onClick={() => setIsLocaleMenuOpen((prev) => !prev)}
            aria-label={t('layout.header.switchLanguage')}
            aria-expanded={isLocaleMenuOpen}
            aria-haspopup="menu"
            title={t('layout.header.switchLanguage')}
            className="flex items-center space-x-1 rounded-xl border border-ag-border bg-ag-panel px-2.5 py-1 text-xs font-medium text-ag-textSecondary hover:border-ag-primary/50 hover:bg-ag-sidebar hover:text-ag-textPrimary transition-all shadow-soft cursor-pointer"
          >
            <Globe className="h-3.5 w-3.5 text-ag-primary" />
            <span className="font-mono text-[11px] font-semibold">
              {t('layout.header.languageBadge')}
            </span>
          </button>

          {isLocaleMenuOpen && (
            <div
              role="menu"
              aria-label={t('layout.header.switchLanguage')}
              className="absolute right-0 mt-1.5 w-40 rounded-xl border border-ag-border bg-ag-panel p-1 shadow-xl z-50"
            >
              {LOCALE_OPTIONS.map((opt) => {
                const isActive = opt.code === locale;
                return (
                  <button
                    key={opt.code}
                    type="button"
                    role="menuitemradio"
                    aria-checked={isActive}
                    onClick={() => {
                      setLocale(opt.code);
                      setIsLocaleMenuOpen(false);
                    }}
                    className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-xs transition-colors cursor-pointer ${
                      isActive
                        ? 'bg-ag-primaryLight text-ag-primary font-semibold'
                        : 'text-ag-textSecondary hover:bg-ag-sidebar hover:text-ag-textPrimary'
                    }`}
                  >
                    <span>{opt.label}</span>
                    {isActive && <Check className="h-3.5 w-3.5 text-ag-primary shrink-0" />}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Settings Button */}
        <button
          onClick={() => setSettingsOpen(true)}
          className="flex items-center space-x-1 rounded-xl border border-ag-border bg-ag-panel px-2 sm:px-3 py-1 text-xs font-medium text-ag-textSecondary hover:border-ag-primary/50 hover:bg-ag-sidebar hover:text-ag-textPrimary transition-all shadow-soft cursor-pointer"
          title={t('layout.header.settingsTitle')}
        >
          <SettingsIcon className="h-3.5 w-3.5 text-ag-primary" />
          <span className="hidden sm:inline">{t('layout.header.settings')}</span>
        </button>
      </div>
    </header>
  );
};

