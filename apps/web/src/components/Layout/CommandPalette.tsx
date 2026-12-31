import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Clock,
  Code2,
  Cpu,
  Download,
  FileCode,
  GitBranch,
  GitCompare,
  Globe,
  HelpCircle,
  LayoutDashboard,
  MessageSquare,
  Minimize2,
  Pin,
  Plus,
  Search,
  Settings,
  X,
} from 'lucide-react';
import { LOCALE_OPTIONS, type FileNode } from '@harni/types';
import { useI18n } from '../../i18n/useI18n.js';
import { useAgentStore, useShallow } from '../../store/useAgentStore.js';
import { downloadMarkdownFile, exportSessionToMarkdown } from '../../utils/sessionExport.js';

interface PaletteCommandItem {
  id: string;
  category: string;
  label: string;
  subtitle?: string;
  icon: React.ReactNode;
  onExecute: () => void;
}

function collectFilesFromTree(nodes: FileNode[], acc: Array<{ name: string; path: string }> = []): Array<{ name: string; path: string }> {
  for (const node of nodes) {
    if (node.type === 'file') {
      acc.push({ name: node.name, path: node.path });
    } else if (node.children && node.children.length > 0) {
      collectFilesFromTree(node.children, acc);
    }
  }
  return acc;
}

export const CommandPalette: React.FC = () => {
  const {
    isCommandPaletteOpen,
    setCommandPaletteOpen,
    newSession,
    switchSession,
    setMode,
    setModel,
    setActiveWorkspaceView,
    activeWorkspaceView,
    setDiffReviewOpen,
    compactSession,
    setSettingsOpen,
    switchBranch,
    openFile,
    setDocumentViewerOpen,
    sessions,
    currentSessionId,
    folders,
    selectedProvider,
    selectedModel,
    availableModels,
    branches,
    fileTree,
    status,
  } = useAgentStore(
    useShallow((s) => ({
      isCommandPaletteOpen: s.isCommandPaletteOpen,
      setCommandPaletteOpen: s.setCommandPaletteOpen,
      newSession: s.newSession,
      switchSession: s.switchSession,
      setMode: s.setMode,
      setModel: s.setModel,
      setActiveWorkspaceView: s.setActiveWorkspaceView,
      activeWorkspaceView: s.activeWorkspaceView,
      setDiffReviewOpen: s.setDiffReviewOpen,
      compactSession: s.compactSession,
      setSettingsOpen: s.setSettingsOpen,
      switchBranch: s.switchBranch,
      openFile: s.openFile,
      setDocumentViewerOpen: s.setDocumentViewerOpen,
      sessions: s.sessions,
      currentSessionId: s.currentSessionId,
      folders: s.folders,
      selectedProvider: s.selectedProvider,
      selectedModel: s.selectedModel,
      availableModels: s.availableModels,
      branches: s.branches,
      fileTree: s.fileTree,
      status: s.status,
    })),
  );

  const { locale, setLocale, t } = useI18n();
  const isBusy =
    status === 'thinking' ||
    status === 'executing_tool' ||
    status === 'streaming' ||
    status === 'testing';

  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  // Global Ctrl+K / Cmd+K shortcut
  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        const currentOpen = useAgentStore.getState().isCommandPaletteOpen;
        useAgentStore.getState().setCommandPaletteOpen(!currentOpen);
      }
    };
    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, []);

  useEffect(() => {
    if (isCommandPaletteOpen) {
      setQuery('');
      setActiveIndex(0);
      requestAnimationFrame(() => {
        inputRef.current?.focus();
      });
    }
  }, [isCommandPaletteOpen]);

  const allItems = useMemo<PaletteCommandItem[]>(() => {
    const folderNameMap = new Map(folders.map((f) => [f.id, f.name]));
    const currentSession = sessions.find((s) => s.id === currentSessionId);
    const quickCategory = t('layout.commandPalette.categories.quickActions');

    const quickActions: PaletteCommandItem[] = [
      {
        id: 'action-new-session',
        category: quickCategory,
        label: t('layout.commandPalette.newSessionTitle'),
        subtitle: t('layout.commandPalette.newSessionSubtitle'),
        icon: <Plus className="h-3.5 w-3.5 text-ag-primary" />,
        onExecute: () => newSession(),
      },
      {
        id: 'action-mode-code',
        category: quickCategory,
        label: t('layout.commandPalette.modeCodeTitle'),
        subtitle: t('layout.commandPalette.modeCodeSubtitle'),
        icon: <Code2 className="h-3.5 w-3.5 text-emerald-500" />,
        onExecute: () => setMode('code'),
      },
      {
        id: 'action-mode-ask',
        category: quickCategory,
        label: t('layout.commandPalette.modeAskTitle'),
        subtitle: t('layout.commandPalette.modeAskSubtitle'),
        icon: <HelpCircle className="h-3.5 w-3.5 text-sky-500" />,
        onExecute: () => setMode('ask'),
      },
      {
        id: 'action-toggle-view',
        category: quickCategory,
        label:
          activeWorkspaceView === 'orchestrator'
            ? t('layout.commandPalette.toggleToChatTitle')
            : t('layout.commandPalette.toggleToOrchestratorTitle'),
        subtitle: t('layout.commandPalette.toggleViewSubtitle'),
        icon: <LayoutDashboard className="h-3.5 w-3.5 text-indigo-500" />,
        onExecute: () =>
          setActiveWorkspaceView(
            activeWorkspaceView === 'orchestrator' ? 'chat' : 'orchestrator',
          ),
      },
      {
        id: 'action-open-automations',
        category: quickCategory,
        label: t('layout.commandPalette.openAutomationsTitle'),
        subtitle: t('layout.commandPalette.openAutomationsSubtitle'),
        icon: <Clock className="h-3.5 w-3.5 text-emerald-500" />,
        onExecute: () => setActiveWorkspaceView('automations'),
      },
      {
        id: 'action-diff-review',
        category: quickCategory,
        label: t('layout.commandPalette.diffReviewTitle'),
        subtitle: t('layout.commandPalette.diffReviewSubtitle'),
        icon: <GitCompare className="h-3.5 w-3.5 text-amber-500" />,
        onExecute: () => setDiffReviewOpen(true),
      },
      ...(!isBusy
        ? [
            {
              id: 'action-compact',
              category: quickCategory,
              label: t('layout.commandPalette.compactTitle'),
              subtitle: t('layout.commandPalette.compactSubtitle'),
              icon: <Minimize2 className="h-3.5 w-3.5 text-amber-600" />,
              onExecute: () => {
                if (isBusy) return;
                compactSession();
              },
            },
          ]
        : []),
      {
        id: 'action-export-md',
        category: quickCategory,
        label: t('layout.commandPalette.exportSessionTitle'),
        subtitle: t('layout.commandPalette.exportSessionSubtitle'),
        icon: <Download className="h-3.5 w-3.5 text-emerald-600" />,
        onExecute: () => {
          if (!currentSession) return;
          const md = exportSessionToMarkdown(currentSession);
          downloadMarkdownFile(`${currentSession.title || 'conversation'}.md`, md);
        },
      },
      {
        id: 'action-settings',
        category: quickCategory,
        label: t('layout.commandPalette.settingsTitle'),
        subtitle: t('layout.commandPalette.settingsSubtitle'),
        icon: <Settings className="h-3.5 w-3.5 text-ag-textSecondary" />,
        onExecute: () => setSettingsOpen(true),
      },
    ];

    const languageCategory = t('layout.commandPalette.categories.switchLanguage');
    const languageItems: PaletteCommandItem[] = LOCALE_OPTIONS.map((opt) => ({
      id: `locale-${opt.code}`,
      category: languageCategory,
      label: opt.label,
      subtitle:
        opt.code === locale
          ? t('layout.commandPalette.languageActiveSubtitle', { label: opt.label })
          : t('layout.commandPalette.switchLanguageSubtitle', { label: opt.label }),
      icon: <Globe className="h-3.5 w-3.5 text-ag-primary" />,
      onExecute: () => setLocale(opt.code),
    }));

    const sessionCategory = t('layout.commandPalette.categories.switchSession');
    const sessionItems: PaletteCommandItem[] = sessions.map((session) => {
      const folderName = session.folderId ? folderNameMap.get(session.folderId) : undefined;
      return {
        id: `session-${session.id}`,
        category: sessionCategory,
        label: session.title,
        subtitle: [
          session.pinned ? t('layout.commandPalette.pinnedTag') : undefined,
          folderName,
          session.mode,
        ]
          .filter(Boolean)
          .join(' · '),
        icon: session.pinned ? (
          <Pin className="h-3.5 w-3.5 text-amber-500" />
        ) : (
          <MessageSquare className="h-3.5 w-3.5 text-ag-primary" />
        ),
        onExecute: () => switchSession(session.id),
      };
    });

    const modelCategory = t('layout.commandPalette.categories.switchModel');
    const providerModels = availableModels[selectedProvider] || [];
    const modelItems: PaletteCommandItem[] = providerModels.map((model) => ({
      id: `model-${model.id}`,
      category: modelCategory,
      label: model.name || model.id,
      subtitle:
        model.id === selectedModel
          ? t('layout.commandPalette.activeModel', { provider: selectedProvider })
          : selectedProvider,
      icon: <Cpu className="h-3.5 w-3.5 text-purple-500" />,
      onExecute: () => setModel(model.id),
    }));

    const branchCategory = t('layout.commandPalette.categories.switchBranch');
    const branchItems: PaletteCommandItem[] = branches.map((branch) => ({
      id: `branch-${branch.name}`,
      category: branchCategory,
      label: branch.name,
      subtitle: branch.current
        ? t('layout.commandPalette.currentBranch')
        : branch.commit || t('layout.commandPalette.gitBranch'),
      icon: <GitBranch className="h-3.5 w-3.5 text-emerald-500" />,
      onExecute: () => {
        void switchBranch(branch.name);
      },
    }));

    const fileCategory = t('layout.commandPalette.categories.openFile');
    const files = collectFilesFromTree(fileTree);
    const fileItems: PaletteCommandItem[] = files.map((file) => ({
      id: `file-${file.path}`,
      category: fileCategory,
      label: file.name,
      subtitle: file.path,
      icon: <FileCode className="h-3.5 w-3.5 text-sky-500" />,
      onExecute: () => {
        openFile(file.path);
        setDocumentViewerOpen(true);
      },
    }));

    return [
      ...quickActions,
      ...languageItems,
      ...sessionItems,
      ...modelItems,
      ...branchItems,
      ...fileItems,
    ];
  }, [
    folders,
    sessions,
    currentSessionId,
    activeWorkspaceView,
    availableModels,
    selectedProvider,
    selectedModel,
    branches,
    fileTree,
    newSession,
    setMode,
    setActiveWorkspaceView,
    setDiffReviewOpen,
    compactSession,
    setSettingsOpen,
    switchSession,
    setModel,
    switchBranch,
    openFile,
    setDocumentViewerOpen,
    isBusy,
    locale,
    setLocale,
    t,
  ]);

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return allItems;
    return allItems.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        (item.subtitle && item.subtitle.toLowerCase().includes(q)) ||
        item.category.toLowerCase().includes(q),
    );
  }, [allItems, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  const executeItem = (item?: PaletteCommandItem) => {
    if (!item) return;
    setCommandPaletteOpen(false);
    item.onExecute();
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      setCommandPaletteOpen(false);
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (filteredItems.length > 0) {
        setActiveIndex((prev) => (prev + 1) % filteredItems.length);
      }
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (filteredItems.length > 0) {
        setActiveIndex((prev) => (prev - 1 + filteredItems.length) % filteredItems.length);
      }
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      const chosen = filteredItems[activeIndex] ?? filteredItems[0];
      executeItem(chosen);
    }
  };

  if (!isCommandPaletteOpen) {
    return null;
  }

  // Group filtered items by category while preserving flat index
  const groupedSections: Array<{ category: string; items: Array<{ item: PaletteCommandItem; flatIndex: number }> }> = [];
  const categoryIndexMap = new Map<string, number>();

  filteredItems.forEach((item, flatIndex) => {
    let sectionIdx = categoryIndexMap.get(item.category);
    if (sectionIdx === undefined) {
      sectionIdx = groupedSections.length;
      categoryIndexMap.set(item.category, sectionIdx);
      groupedSections.push({ category: item.category, items: [] });
    }
    groupedSections[sectionIdx]!.items.push({ item, flatIndex });
  });

  return (
    <div
      data-testid="command-palette-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={t('layout.commandPalette.dialogAriaLabel')}
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/45 backdrop-blur-xs pt-[12vh] px-4"
      onClick={() => setCommandPaletteOpen(false)}
    >
      <div
        className="flex w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-ag-border bg-ag-panel shadow-2xl animate-in fade-in zoom-in-95 duration-150"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Search Input */}
        <div className="flex items-center border-b border-ag-border bg-ag-sidebar/50 px-4 py-3 gap-2.5">
          <Search className="h-4 w-4 text-ag-primary shrink-0" />
          <input
            ref={inputRef}
            type="text"
            autoFocus
            data-testid="command-palette-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleInputKeyDown}
            placeholder={t('layout.commandPalette.placeholder')}
            className="flex-1 bg-transparent text-sm text-ag-textPrimary placeholder-slate-400 outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label={t('layout.commandPalette.clearSearchAriaLabel')}
              className="rounded p-0.5 text-ag-textMuted hover:text-ag-textPrimary cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
          <span className="rounded border border-ag-border bg-ag-panel px-1.5 py-0.5 font-mono text-[10px] text-ag-textMuted">
            {t('layout.commandPalette.escHint')}
          </span>
        </div>

        {/* Results */}
        <div
          role="listbox"
          aria-label={t('layout.commandPalette.listAriaLabel')}
          className="max-h-[55vh] overflow-y-auto p-2 space-y-2 custom-scrollbar"
        >
          {filteredItems.length === 0 ? (
            <div className="py-8 text-center text-xs text-ag-textMuted">
              {t('layout.commandPalette.noResultsForQuery', { query })}
            </div>
          ) : (
            groupedSections.map((section) => (
              <div key={section.category} className="space-y-1">
                <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-ag-textMuted">
                  {section.category}
                </div>
                {section.items.map(({ item, flatIndex }) => {
                  const isSelected = flatIndex === activeIndex;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      onClick={() => executeItem(item)}
                      onMouseEnter={() => setActiveIndex(flatIndex)}
                      className={`flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left text-xs transition-colors cursor-pointer border ${
                        isSelected
                          ? 'bg-ag-primaryLight/70 border-ag-primary/40 text-ag-textPrimary'
                          : 'border-transparent text-ag-textSecondary hover:bg-ag-sidebar/60'
                      }`}
                    >
                      <div className="flex items-center space-x-2.5 min-w-0">
                        <span className="shrink-0">{item.icon}</span>
                        <div className="min-w-0">
                          <div className="font-medium text-ag-textPrimary truncate">
                            {item.label}
                          </div>
                          {item.subtitle && (
                            <div className="text-[10.5px] text-ag-textMuted truncate font-mono">
                              {item.subtitle}
                            </div>
                          )}
                        </div>
                      </div>
                      <span className="shrink-0 rounded border border-ag-border bg-ag-sidebar px-1.5 py-0.5 font-mono text-[9.5px] text-ag-textMuted">
                        {t('layout.commandPalette.enterHint')}
                      </span>
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};

export default CommandPalette;
