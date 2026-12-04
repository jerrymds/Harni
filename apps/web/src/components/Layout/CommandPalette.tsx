import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Code2,
  Cpu,
  Download,
  FileCode,
  GitBranch,
  GitCompare,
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
import type { FileNode } from '@harni/types';
import { useAgentStore, useShallow } from '../../store/useAgentStore.js';
import { downloadMarkdownFile, exportSessionToMarkdown } from '../../utils/sessionExport.js';

interface PaletteCommandItem {
  id: string;
  category: '快速操作' | '切換對話' | '切換模型' | '切換 Git 分支' | '開啟工作區檔案';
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

    const quickActions: PaletteCommandItem[] = [
      {
        id: 'action-new-session',
        category: '快速操作',
        label: '新增對話',
        subtitle: '在目前專案目錄建立新任務對話',
        icon: <Plus className="h-3.5 w-3.5 text-ag-primary" />,
        onExecute: () => newSession(),
      },
      {
        id: 'action-mode-code',
        category: '快速操作',
        label: '切換至 Code 模式',
        subtitle: '全功能開發與多代理人調度模式',
        icon: <Code2 className="h-3.5 w-3.5 text-emerald-500" />,
        onExecute: () => setMode('code'),
      },
      {
        id: 'action-mode-ask',
        category: '快速操作',
        label: '切換至 Ask 模式',
        subtitle: '純問答與唯讀架構分析模式',
        icon: <HelpCircle className="h-3.5 w-3.5 text-sky-500" />,
        onExecute: () => setMode('ask'),
      },
      {
        id: 'action-toggle-view',
        category: '快速操作',
        label:
          activeWorkspaceView === 'orchestrator'
            ? '切換至對話視圖 (Chat)'
            : '切換至調度中心 (Orchestrator)',
        subtitle: '在對話串與跨 Session 調度中心之間切換',
        icon: <LayoutDashboard className="h-3.5 w-3.5 text-indigo-500" />,
        onExecute: () =>
          setActiveWorkspaceView(
            activeWorkspaceView === 'orchestrator' ? 'chat' : 'orchestrator',
          ),
      },
      {
        id: 'action-diff-review',
        category: '快速操作',
        label: '開啟變更總覽 (Diff Review)',
        subtitle: '檢視 Git 工作區變更檔案與單檔還原',
        icon: <GitCompare className="h-3.5 w-3.5 text-amber-500" />,
        onExecute: () => setDiffReviewOpen(true),
      },
      ...(!isBusy
        ? [
            {
              id: 'action-compact',
              category: '快速操作' as const,
              label: '壓縮當前上下文 (Compact)',
              subtitle: '精簡對話歷史並保留核心記憶',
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
        category: '快速操作',
        label: '匯出當前對話 Markdown',
        subtitle: '下載為 .md 文件',
        icon: <Download className="h-3.5 w-3.5 text-emerald-600" />,
        onExecute: () => {
          if (!currentSession) return;
          const md = exportSessionToMarkdown(currentSession);
          downloadMarkdownFile(`${currentSession.title || 'conversation'}.md`, md);
        },
      },
      {
        id: 'action-settings',
        category: '快速操作',
        label: '開啟設定 (Settings)',
        subtitle: '設定模型、憑證、插件與記憶管理',
        icon: <Settings className="h-3.5 w-3.5 text-ag-textSecondary" />,
        onExecute: () => setSettingsOpen(true),
      },
    ];

    const sessionItems: PaletteCommandItem[] = sessions.map((session) => {
      const folderName = session.folderId ? folderNameMap.get(session.folderId) : undefined;
      return {
        id: `session-${session.id}`,
        category: '切換對話',
        label: session.title,
        subtitle: [session.pinned ? '📌 已釘選' : undefined, folderName, session.mode]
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

    const providerModels = availableModels[selectedProvider] || [];
    const modelItems: PaletteCommandItem[] = providerModels.map((model) => ({
      id: `model-${model.id}`,
      category: '切換模型',
      label: model.name || model.id,
      subtitle: model.id === selectedModel ? `目前使用中 (${selectedProvider})` : selectedProvider,
      icon: <Cpu className="h-3.5 w-3.5 text-purple-500" />,
      onExecute: () => setModel(model.id),
    }));

    const branchItems: PaletteCommandItem[] = branches.map((branch) => ({
      id: `branch-${branch.name}`,
      category: '切換 Git 分支',
      label: branch.name,
      subtitle: branch.current ? '目前分支' : branch.commit || 'Git 分支',
      icon: <GitBranch className="h-3.5 w-3.5 text-emerald-500" />,
      onExecute: () => {
        void switchBranch(branch.name);
      },
    }));

    const files = collectFilesFromTree(fileTree);
    const fileItems: PaletteCommandItem[] = files.map((file) => ({
      id: `file-${file.path}`,
      category: '開啟工作區檔案',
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
      aria-label="全域指令面板"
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
            placeholder="輸入指令、對話名稱、模型、分支或檔案名稱..."
            className="flex-1 bg-transparent text-sm text-ag-textPrimary placeholder-slate-400 outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label="清除搜尋"
              className="rounded p-0.5 text-ag-textMuted hover:text-ag-textPrimary cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
          <span className="rounded border border-ag-border bg-ag-panel px-1.5 py-0.5 font-mono text-[10px] text-ag-textMuted">
            ESC
          </span>
        </div>

        {/* Results */}
        <div
          role="listbox"
          aria-label="指令列表"
          className="max-h-[55vh] overflow-y-auto p-2 space-y-2 custom-scrollbar"
        >
          {filteredItems.length === 0 ? (
            <div className="py-8 text-center text-xs text-ag-textMuted">
              找不到符合「{query}」的指令或項目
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
                        Enter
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
