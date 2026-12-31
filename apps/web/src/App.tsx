import React, { useEffect } from 'react';
import { Header } from './components/Layout/Header.js';
import { LeftSidebar } from './components/Sidebar/LeftSidebar.js';
import { ChatPanel } from './components/Chat/ChatPanel.js';
import { OrchestratorPanel } from './components/Orchestrator/OrchestratorPanel.js';
import { AutomationsPanel } from './components/Automations/AutomationsPanel.js';
import { AutomationNotificationBanner } from './components/Automations/AutomationNotificationBanner.js';
import { McpAppGlobalView } from './components/McpApps/McpAppGlobalView.js';
import { DocumentViewerDrawer } from './components/Viewer/DocumentViewerDrawer.js';
import { DiffReviewPanel } from './components/Viewer/DiffReviewPanel.js';
import { CommandPalette } from './components/Layout/CommandPalette.js';
import { SettingsModal } from './components/Settings/SettingsModal.js';
import { useAgentStore } from './store/useAgentStore.js';
import { useThemeClasses } from './hooks/useThemeClasses.js';
import { applyDocumentLocale, setCurrentLocale } from './i18n/index.js';

export function App() {
  const connect = useAgentStore((s) => s.connect);
  const activeWorkspaceView = useAgentStore((s) => s.activeWorkspaceView);
  const locale = useAgentStore((s) => s.locale);
  const combinedClasses = useThemeClasses();

  useEffect(() => {
    connect();
  }, [connect]);

  useEffect(() => {
    setCurrentLocale(locale);
    applyDocumentLocale(locale);
  }, [locale]);

  return (
    <div className={`flex h-screen w-screen flex-col bg-ag-void text-ag-textPrimary font-sans overflow-hidden transition-colors duration-200 ${combinedClasses}`}>
      {/* Settings Dialog */}
      <SettingsModal />

      {/* Global Command Palette (Ctrl/Cmd + K) */}
      <CommandPalette />

      {/* Git Diff Review Overlay */}
      <DiffReviewPanel />

      {/* Proactive Automation Notification Banner */}
      <AutomationNotificationBanner />

      {/* Top Application Navigation & Status Beacon */}
      <Header />

      {/* Main 2-Column Antigravity Layout with Floating Document Viewer */}
      <div className="relative flex flex-1 overflow-hidden">
        {/* Left: Project Explorer & Conversation History */}
        <LeftSidebar />

        {/* Right: Main Agent Conversation Workspace, Orchestrator Mission Control, Automations, or Global MCP App */}
        {activeWorkspaceView === 'orchestrator' ? (
          <OrchestratorPanel />
        ) : activeWorkspaceView === 'automations' ? (
          <AutomationsPanel />
        ) : activeWorkspaceView === 'mcp-app' ? (
          <McpAppGlobalView />
        ) : (
          <ChatPanel />
        )}

        {/* Floating Right Document Viewer Drawer */}
        <DocumentViewerDrawer />
      </div>
    </div>
  );
}

export default App;
