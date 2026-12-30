import React, { useState } from 'react';
import {
  FileCode,
  KanbanSquare,
  Maximize2,
  Minimize2,
  RefreshCw,
  SquareArrowOutUpRight,
  X,
} from 'lucide-react';
import { useI18n } from '../../i18n/useI18n.js';
import { useAgentStore, useShallow } from '../../store/useAgentStore.js';
import { EditorPanel } from '../Editor/EditorPanel.js';
import { McpAppHostFrame } from '../McpApps/McpAppHostFrame.js';

export const DocumentViewerDrawer: React.FC = () => {
  const { t } = useI18n();
  const {
    isDocumentViewerOpen,
    documentViewerWidth,
    drawerActiveTab,
    mcpApps,
    activeAuxMcpApp,
    setDocumentViewerOpen,
    setDocumentViewerWidth,
    setDrawerActiveTab,
    openAuxMcpApp,
    closeAuxMcpApp,
    openGlobalMcpApp,
    activeFile,
  } = useAgentStore(
    useShallow((s) => ({
      isDocumentViewerOpen: s.isDocumentViewerOpen,
      documentViewerWidth: s.documentViewerWidth,
      drawerActiveTab: s.drawerActiveTab,
      mcpApps: s.mcpApps,
      activeAuxMcpApp: s.activeAuxMcpApp,
      setDocumentViewerOpen: s.setDocumentViewerOpen,
      setDocumentViewerWidth: s.setDocumentViewerWidth,
      setDrawerActiveTab: s.setDrawerActiveTab,
      openAuxMcpApp: s.openAuxMcpApp,
      closeAuxMcpApp: s.closeAuxMcpApp,
      openGlobalMcpApp: s.openGlobalMcpApp,
      activeFile: s.activeFile,
    })),
  );

  const [mcpReloadKey, setMcpReloadKey] = useState(0);

  const fileName = activeFile?.path.split(/[\\/]/).pop();
  const auxPaneApps = (mcpApps || []).filter((app) => app.hasAuxPaneEntrypoint);
  const showTabBar = auxPaneApps.length > 0 || activeAuxMcpApp !== null;
  const isShowingMcpApp = drawerActiveTab === 'mcp-app' && activeAuxMcpApp !== null;
  const matchingDescriptor = activeAuxMcpApp
    ? (mcpApps || []).find((a) => a.id === activeAuxMcpApp.appId)
    : undefined;

  const handleToggleWidth = () => {
    setDocumentViewerWidth(documentViewerWidth === 80 ? 50 : 80);
  };

  return (
    <>
      {/* Edge Rail / Floating Toggle Buttons when drawer is closed */}
      {!isDocumentViewerOpen && (
        <div className="absolute right-0 top-1/2 -translate-y-1/2 z-20 flex flex-col items-end space-y-2">
          <button
            type="button"
            data-testid="document-viewer-toggle-btn"
            onClick={() => setDocumentViewerOpen(true)}
            className="flex flex-col items-center space-y-1.5 rounded-l-xl border-l border-y border-ag-border bg-ag-panel/95 py-3 px-2 text-ag-textSecondary shadow-soft backdrop-blur-md hover:border-ag-primary/40 hover:bg-ag-primaryLight hover:text-ag-primary transition-all duration-200 cursor-pointer group select-none active:scale-95"
            title={
              fileName
                ? t('editor.viewer.openDrawerWithFile', { fileName })
                : t('editor.viewer.openDrawer')
            }
            aria-label={t('editor.viewer.openDrawer')}
          >
            <FileCode className="h-4 w-4 text-ag-primary transition-transform duration-200 group-hover:scale-110" />
            <span className="text-[10px] font-mono font-medium [writing-mode:vertical-rl] tracking-wider text-ag-textMuted group-hover:text-ag-primary transition-colors max-h-24 truncate">
              {fileName || t('editor.viewer.title')}
            </span>
          </button>

          {auxPaneApps.map((app) => {
            const label = app.auxPaneTitle || app.title;
            return (
              <button
                key={app.id}
                type="button"
                data-testid={`mcp-app-aux-toggle-btn-${app.id}`}
                onClick={() =>
                  openAuxMcpApp({
                    appId: app.id,
                    serverName: app.serverName,
                    toolName: app.toolName,
                    resourceUri: app.resourceUri,
                    title: label,
                    autoInvokeEntrypoint: true,
                  })
                }
                className="flex flex-col items-center space-y-1.5 rounded-l-xl border-l border-y border-ag-border bg-ag-panel/95 py-3 px-2 text-ag-textSecondary shadow-soft backdrop-blur-md hover:border-ag-primary/40 hover:bg-ag-primaryLight hover:text-ag-primary transition-all duration-200 cursor-pointer group select-none active:scale-95"
                title={t('mcp.apps.openAuxPaneTitle', { title: label })}
                aria-label={t('mcp.apps.openAuxPaneTitle', { title: label })}
              >
                <KanbanSquare className="h-4 w-4 text-ag-primary transition-transform duration-200 group-hover:scale-110" />
                <span className="text-[10px] font-mono font-medium [writing-mode:vertical-rl] tracking-wider text-ag-textMuted group-hover:text-ag-primary transition-colors max-h-24 truncate">
                  {label}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* Sliding Drawer Container */}
      <aside
        data-testid="document-viewer-drawer"
        aria-label={t('editor.viewer.drawerAriaLabel')}
        className={`absolute top-0 right-0 bottom-0 z-30 shadow-2xl border-l border-ag-border bg-ag-panel/95 backdrop-blur-md flex flex-col transition-all duration-300 ease-in-out ${
          isDocumentViewerOpen
            ? 'translate-x-0'
            : 'translate-x-full pointer-events-none'
        } ${
          documentViewerWidth === 80
            ? 'w-full md:w-[80%]'
            : 'w-full md:w-[50%]'
        }`}
      >
        {/* Slim Multi-Tab Bar (only shown when aux-pane MCP apps exist or one is active) */}
        {showTabBar && (
          <div className="flex h-9 shrink-0 items-center space-x-1 border-b border-ag-border bg-ag-sidebar/80 px-2 select-none overflow-x-auto">
            <button
              type="button"
              data-testid="drawer-tab-editor"
              onClick={() => setDrawerActiveTab('editor')}
              className={`flex items-center space-x-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition-all cursor-pointer shrink-0 ${
                !isShowingMcpApp
                  ? 'bg-ag-panel text-ag-textPrimary shadow-soft font-semibold'
                  : 'text-ag-textMuted hover:bg-ag-panel/60 hover:text-ag-textPrimary'
              }`}
            >
              <FileCode className="h-3.5 w-3.5 text-ag-primary" />
              <span>{t('editor.viewer.title')}</span>
            </button>

            {auxPaneApps.map((app) => {
              const label = app.auxPaneTitle || app.title;
              const isTabActive =
                isShowingMcpApp && activeAuxMcpApp?.appId === app.id;
              return (
                <button
                  key={app.id}
                  type="button"
                  data-testid={`drawer-tab-mcp-app-${app.id}`}
                  onClick={() => {
                    if (activeAuxMcpApp?.appId === app.id) {
                      setDrawerActiveTab('mcp-app');
                    } else {
                      openAuxMcpApp({
                        appId: app.id,
                        serverName: app.serverName,
                        toolName: app.toolName,
                        resourceUri: app.resourceUri,
                        title: label,
                        autoInvokeEntrypoint: true,
                      });
                    }
                  }}
                  className={`flex items-center space-x-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition-all cursor-pointer shrink-0 ${
                    isTabActive
                      ? 'bg-ag-panel text-ag-textPrimary shadow-soft font-semibold'
                      : 'text-ag-textMuted hover:bg-ag-panel/60 hover:text-ag-textPrimary'
                  }`}
                >
                  <KanbanSquare className="h-3.5 w-3.5 text-ag-primary" />
                  <span>{label}</span>
                </button>
              );
            })}

            {activeAuxMcpApp &&
              !auxPaneApps.some((a) => a.id === activeAuxMcpApp.appId) && (
                <button
                  type="button"
                  data-testid={`drawer-tab-mcp-app-${activeAuxMcpApp.appId}`}
                  onClick={() => setDrawerActiveTab('mcp-app')}
                  className={`flex items-center space-x-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition-all cursor-pointer shrink-0 ${
                    isShowingMcpApp
                      ? 'bg-ag-panel text-ag-textPrimary shadow-soft font-semibold'
                      : 'text-ag-textMuted hover:bg-ag-panel/60 hover:text-ag-textPrimary'
                  }`}
                >
                  <KanbanSquare className="h-3.5 w-3.5 text-ag-primary" />
                  <span>{activeAuxMcpApp.title || activeAuxMcpApp.toolName}</span>
                </button>
              )}
          </div>
        )}

        {/* Editor Panel (keeps its own toolbar to avoid duplicate width/close controls) */}
        <div
          hidden={isShowingMcpApp}
          className={isShowingMcpApp ? 'hidden' : 'flex-1 min-h-0 flex flex-col'}
        >
          <EditorPanel />
        </div>

        {/* Active MCP App Panel (kept mounted while switching to Editor tab to preserve state) */}
        {activeAuxMcpApp && (
          <div
            hidden={!isShowingMcpApp}
            className={isShowingMcpApp ? 'flex-1 min-h-0 flex flex-col bg-ag-bg' : 'hidden'}
          >
            <div className="flex h-10 shrink-0 items-center justify-between border-b border-ag-border bg-ag-panel px-3 select-none">
              <div className="flex items-center space-x-2 min-w-0">
                <KanbanSquare className="h-4 w-4 text-ag-primary shrink-0" />
                <span className="text-xs font-semibold text-ag-textPrimary truncate">
                  {activeAuxMcpApp.title || activeAuxMcpApp.toolName}
                </span>
                <span className="rounded-md border border-ag-border bg-ag-sidebar px-1.5 py-0.5 font-mono text-[10px] text-ag-textMuted shrink-0">
                  {t('mcp.apps.serverBadge', { serverName: activeAuxMcpApp.serverName })}
                </span>
              </div>

              <div className="flex items-center space-x-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setMcpReloadKey((k) => k + 1)}
                  className="rounded-lg border border-ag-border bg-ag-panel p-1.5 text-ag-textSecondary hover:bg-ag-sidebar hover:text-ag-textPrimary transition-all cursor-pointer shadow-soft"
                  title={t('mcp.apps.reload')}
                  aria-label={t('mcp.apps.reload')}
                >
                  <RefreshCw className="h-3.5 w-3.5 text-ag-primary" />
                </button>

                {matchingDescriptor?.hasGlobalEntrypoint && (
                  <button
                    type="button"
                    onClick={() => openGlobalMcpApp(matchingDescriptor.id)}
                    className="rounded-lg border border-ag-border bg-ag-panel p-1.5 text-ag-textSecondary hover:bg-ag-sidebar hover:text-ag-textPrimary transition-all cursor-pointer shadow-soft"
                    title={t('mcp.apps.openFullPage')}
                    aria-label={t('mcp.apps.openFullPage')}
                  >
                    <SquareArrowOutUpRight className="h-3.5 w-3.5 text-ag-primary" />
                  </button>
                )}

                <button
                  type="button"
                  onClick={handleToggleWidth}
                  className="flex items-center space-x-1 rounded-lg border border-ag-border bg-ag-panel px-2 py-1 text-xs font-medium text-ag-textSecondary hover:bg-ag-sidebar hover:text-ag-textPrimary transition-all cursor-pointer shadow-soft"
                  title={
                    documentViewerWidth === 80
                      ? t('editor.viewer.restoreWidthTitle')
                      : t('editor.viewer.expandWidthTitle')
                  }
                  aria-label={
                    documentViewerWidth === 80
                      ? t('editor.viewer.restoreWidth')
                      : t('editor.viewer.expandWidth')
                  }
                >
                  {documentViewerWidth === 80 ? (
                    <Minimize2 className="h-3.5 w-3.5" />
                  ) : (
                    <Maximize2 className="h-3.5 w-3.5" />
                  )}
                  <span className="hidden sm:inline font-mono text-[11px]">
                    {documentViewerWidth === 80 ? '50%' : '80%'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={closeAuxMcpApp}
                  className="rounded-lg border border-ag-border bg-ag-panel p-1.5 text-ag-textSecondary hover:bg-ag-sidebar hover:text-ag-textPrimary transition-all cursor-pointer shadow-soft"
                  title={t('mcp.apps.closeApp')}
                  aria-label={t('mcp.apps.closeApp')}
                >
                  <X className="h-3.5 w-3.5" />
                </button>

                <button
                  type="button"
                  onClick={() => setDocumentViewerOpen(false)}
                  className="rounded-lg border border-ag-border bg-ag-panel p-1.5 text-ag-textSecondary hover:bg-ag-sidebar hover:text-ag-textPrimary transition-all cursor-pointer shadow-soft"
                  title={t('editor.viewer.closeViewer')}
                  aria-label={t('editor.viewer.closeViewer')}
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="flex-1 min-h-0 overflow-hidden p-2">
              <McpAppHostFrame
                key={activeAuxMcpApp.appId}
                serverName={activeAuxMcpApp.serverName}
                toolName={activeAuxMcpApp.toolName}
                resourceUri={activeAuxMcpApp.resourceUri}
                title={activeAuxMcpApp.title}
                surface="aux_pane"
                toolInput={activeAuxMcpApp.toolInput}
                initialToolResult={activeAuxMcpApp.initialToolResult}
                autoInvokeEntrypoint={activeAuxMcpApp.autoInvokeEntrypoint}
                updateSeq={activeAuxMcpApp.updateSeq}
                reloadKey={mcpReloadKey}
              />
            </div>
          </div>
        )}
      </aside>
    </>
  );
};

export default DocumentViewerDrawer;
