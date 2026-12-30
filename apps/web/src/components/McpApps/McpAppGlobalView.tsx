import React, { useState } from 'react';
import { KanbanSquare, MessageSquare, PanelRightOpen, RefreshCw } from 'lucide-react';
import { useI18n } from '../../i18n/useI18n.js';
import { useAgentStore, useShallow } from '../../store/useAgentStore.js';
import { McpAppHostFrame } from './McpAppHostFrame.js';

export const McpAppGlobalView: React.FC = () => {
  const { t } = useI18n();
  const {
    mcpApps,
    activeGlobalMcpAppId,
    openAuxMcpApp,
    setActiveWorkspaceView,
  } = useAgentStore(
    useShallow((s) => ({
      mcpApps: s.mcpApps,
      activeGlobalMcpAppId: s.activeGlobalMcpAppId,
      openAuxMcpApp: s.openAuxMcpApp,
      setActiveWorkspaceView: s.setActiveWorkspaceView,
    })),
  );

  const [reloadKey, setReloadKey] = useState(0);

  const globalApps = mcpApps.filter((app) => app.hasGlobalEntrypoint);
  const activeApp =
    globalApps.find((app) => app.id === activeGlobalMcpAppId) ?? globalApps[0] ?? null;

  if (!activeApp) {
    return (
      <main className="flex flex-1 flex-col items-center justify-center bg-ag-bg p-6 text-center text-ag-textMuted">
        <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-ag-border bg-ag-panel text-ag-primary mb-4 shadow-soft">
          <KanbanSquare className="h-7 w-7" />
        </div>
        <p className="text-sm text-ag-textSecondary mb-4">{t('mcp.apps.noActiveApp')}</p>
        <button
          type="button"
          onClick={() => setActiveWorkspaceView('chat')}
          className="flex items-center space-x-1.5 rounded-xl bg-ag-primary px-4 py-2 text-xs font-semibold text-white hover:opacity-90 transition-opacity cursor-pointer shadow-soft"
        >
          <MessageSquare className="h-3.5 w-3.5" />
          <span>{t('mcp.apps.backToChat')}</span>
        </button>
      </main>
    );
  }

  const displayTitle = activeApp.globalTitle || activeApp.title;

  return (
    <main className="flex flex-1 flex-col min-w-0 overflow-hidden bg-ag-bg">
      <div className="flex h-10 shrink-0 items-center justify-between border-b border-ag-border bg-ag-panel px-4 select-none">
        <div className="flex items-center space-x-2.5 min-w-0">
          <KanbanSquare className="h-4 w-4 text-ag-primary shrink-0" />
          <span className="text-xs font-semibold text-ag-textPrimary truncate">
            {displayTitle}
          </span>
          <span className="rounded-md border border-ag-border bg-ag-sidebar px-2 py-0.5 font-mono text-[10px] text-ag-textMuted shrink-0">
            {t('mcp.apps.serverBadge', { serverName: activeApp.serverName })}
          </span>
        </div>

        <div className="flex items-center space-x-2 shrink-0">
          <button
            type="button"
            onClick={() => setReloadKey((k) => k + 1)}
            className="flex items-center space-x-1 rounded-lg border border-ag-border bg-ag-panel px-2.5 py-1 text-xs font-medium text-ag-textSecondary hover:bg-ag-sidebar hover:text-ag-textPrimary transition-all cursor-pointer shadow-soft"
            title={t('mcp.apps.reload')}
          >
            <RefreshCw className="h-3.5 w-3.5 text-ag-primary" />
            <span>{t('mcp.apps.reload')}</span>
          </button>

          {activeApp.hasAuxPaneEntrypoint && (
            <button
              type="button"
              onClick={() => {
                openAuxMcpApp({
                  appId: activeApp.id,
                  serverName: activeApp.serverName,
                  toolName: activeApp.toolName,
                  resourceUri: activeApp.resourceUri,
                  title: activeApp.auxPaneTitle || activeApp.title,
                  autoInvokeEntrypoint: true,
                });
                setActiveWorkspaceView('chat');
              }}
              className="flex items-center space-x-1 rounded-lg border border-ag-border bg-ag-panel px-2.5 py-1 text-xs font-medium text-ag-textSecondary hover:bg-ag-sidebar hover:text-ag-textPrimary transition-all cursor-pointer shadow-soft"
              title={t('mcp.apps.openInSidePane')}
            >
              <PanelRightOpen className="h-3.5 w-3.5 text-ag-primary" />
              <span>{t('mcp.apps.openInSidePane')}</span>
            </button>
          )}
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-hidden p-2">
        <McpAppHostFrame
          key={activeApp.id}
          serverName={activeApp.serverName}
          toolName={activeApp.toolName}
          resourceUri={activeApp.resourceUri}
          title={displayTitle}
          surface="global"
          autoInvokeEntrypoint
          reloadKey={reloadKey}
        />
      </div>
    </main>
  );
};

export default McpAppGlobalView;
