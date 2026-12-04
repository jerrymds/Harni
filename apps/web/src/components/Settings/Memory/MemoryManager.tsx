import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Brain,
  Check,
  CheckCircle2,
  Database,
  Edit2,
  FileCode,
  Folder,
  Globe,
  Pin,
  PinOff,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import type {
  MemoryCategory,
  MemoryEmbeddingProvider,
  MemoryItem,
  MemoryLearningMode,
  MemoryScope,
  MemorySource,
  MemoryStalenessReport,
} from '@harni/types';
import { useAgentStore, useShallow } from '../../../store/useAgentStore.js';
import { resolveAllProviders } from '../Models/providerRegistry.js';
import { SearchableModelSelect } from '../Models/SearchableModelSelect.js';

const CATEGORY_LABELS: Record<MemoryCategory, string> = {
  preference: '偏好 preference',
  fact: '事實 fact',
  procedural: '程序 procedural',
  pitfall: '避坑 pitfall',
  decision: '決策 decision',
};

const CATEGORY_BADGE_STYLES: Record<MemoryCategory, string> = {
  preference: 'bg-purple-50 text-purple-700 border-purple-200',
  fact: 'bg-blue-50 text-blue-700 border-blue-200',
  procedural: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  pitfall: 'bg-rose-50 text-rose-700 border-rose-200',
  decision: 'bg-amber-50 text-amber-700 border-amber-200',
};

const SOURCE_LABELS: Record<MemorySource, string> = {
  explicit_tool: 'Agent 記住',
  user_ui: '手動建立',
  auto_experience: '自動學習',
  migrated: '已遷移',
  reflection: 'AI 反思',
  user_feedback: '回饋學習',
  compaction_flush: '壓縮搶救',
};

const SOURCE_BADGE_STYLES: Record<MemorySource, string> = {
  explicit_tool: 'border-ag-border bg-ag-sidebar text-ag-textMuted',
  user_ui: 'border-ag-border bg-ag-sidebar text-ag-textMuted',
  auto_experience: 'border-ag-border bg-ag-sidebar text-ag-textMuted',
  migrated: 'border-ag-border bg-ag-sidebar text-ag-textMuted',
  reflection: 'border-violet-200 bg-violet-50 text-violet-700',
  user_feedback: 'border-teal-200 bg-teal-50 text-teal-700',
  compaction_flush: 'border-orange-200 bg-orange-50 text-orange-700',
};

const LEARNING_MODE_OPTIONS: ReadonlyArray<{
  id: MemoryLearningMode;
  label: string;
  title: string;
}> = [
  {
    id: 'manual',
    label: '手動',
    title: '僅透過明確指令或 memory_save 寫入，不自動反思',
  },
  {
    id: 'light',
    label: '輕量',
    title: '以低成本規則記錄回饋與經驗，不額外呼叫 Fast 模型',
  },
  {
    id: 'auto',
    label: '自動反思',
    title:
      '使用 Fast 模型進行背景反思、衝突整合與壓縮前搶救（Google Antigravity 會自動降級為本機規則萃取，不啟動背景 agy 呼叫）',
  },
];

interface MemoryFormState {
  title: string;
  scope: MemoryScope;
  category: MemoryCategory;
  content: string;
  triggerCondition: string;
  tagsText: string;
  relatedFilesText: string;
  pinned: boolean;
}

const DEFAULT_FORM_STATE: MemoryFormState = {
  title: '',
  scope: 'workspace',
  category: 'fact',
  content: '',
  triggerCondition: '',
  tagsText: '',
  relatedFilesText: '',
  pinned: false,
};

function parseCommaList(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function formatTimestamp(ts: number): string {
  try {
    return new Date(ts).toLocaleString();
  } catch {
    return String(ts);
  }
}

const EMBEDDING_PRESETS: Partial<
  Record<MemoryEmbeddingProvider, { baseURL: string; model: string }>
> = {
  ollama: { baseURL: 'http://127.0.0.1:11434/v1', model: 'nomic-embed-text' },
  openai: { baseURL: 'https://api.openai.com/v1', model: 'text-embedding-3-small' },
};

const KNOWN_PRESET_URLS = new Set(
  Object.values(EMBEDDING_PRESETS)
    .map((p) => p?.baseURL)
    .filter((v): v is string => Boolean(v)),
);

const KNOWN_PRESET_MODELS = new Set(
  Object.values(EMBEDDING_PRESETS)
    .map((p) => p?.model)
    .filter((v): v is string => Boolean(v)),
);

export const MemoryManager: React.FC = () => {
  const {
    memories,
    memoryTotal,
    memoryStats,
    isLoadingMemories,
    memoryError,
    memoryLearningMode,
    isSavingMemorySettings,
    memoryEmbeddingConfig,
    memoryReflectionModel,
    isCheckingStaleness,
    isReindexingEmbeddings,
    lastStalenessReport,
    fetchMemories,
    createMemory,
    updateMemory,
    deleteMemory,
    togglePinMemory,
    fetchMemorySettings,
    setMemoryLearningMode,
    updateMemoryEmbeddingConfig,
    updateMemoryReflectionModel,
    reindexMemoryEmbeddings,
    checkMemoryStaleness,
    verifyMemory,
    promoteMemory,
    fetchSkills,
    memoryEpisodes,
    isSearchingEpisodes,
    searchMemoryEpisodes,
    clearMemoryEpisodes,
    selectedProvider,
    customProviders,
    customProviderName,
    availableModels,
    isLoadingModels,
    fetchModels,
    sessions,
    currentSessionId,
    activeFolderId,
    folders,
    workspaceRootPath,
  } = useAgentStore(
    useShallow((s) => ({
      memories: s.memories,
      memoryTotal: s.memoryTotal,
      memoryStats: s.memoryStats,
      isLoadingMemories: s.isLoadingMemories,
      memoryError: s.memoryError,
      memoryLearningMode: s.memoryLearningMode,
      isSavingMemorySettings: s.isSavingMemorySettings,
      memoryEmbeddingConfig: s.memoryEmbeddingConfig,
      memoryReflectionModel: s.memoryReflectionModel,
      isCheckingStaleness: s.isCheckingStaleness,
      isReindexingEmbeddings: s.isReindexingEmbeddings,
      lastStalenessReport: s.lastStalenessReport,
      fetchMemories: s.fetchMemories,
      createMemory: s.createMemory,
      updateMemory: s.updateMemory,
      deleteMemory: s.deleteMemory,
      togglePinMemory: s.togglePinMemory,
      fetchMemorySettings: s.fetchMemorySettings,
      setMemoryLearningMode: s.setMemoryLearningMode,
      updateMemoryEmbeddingConfig: s.updateMemoryEmbeddingConfig,
      updateMemoryReflectionModel: s.updateMemoryReflectionModel,
      reindexMemoryEmbeddings: s.reindexMemoryEmbeddings,
      checkMemoryStaleness: s.checkMemoryStaleness,
      verifyMemory: s.verifyMemory,
      promoteMemory: s.promoteMemory,
      fetchSkills: s.fetchSkills,
      memoryEpisodes: s.memoryEpisodes,
      isSearchingEpisodes: s.isSearchingEpisodes,
      searchMemoryEpisodes: s.searchMemoryEpisodes,
      clearMemoryEpisodes: s.clearMemoryEpisodes,
      selectedProvider: s.selectedProvider,
      customProviders: s.customProviders,
      customProviderName: s.customProviderName,
      availableModels: s.availableModels,
      isLoadingModels: s.isLoadingModels,
      fetchModels: s.fetchModels,
      sessions: s.sessions,
      currentSessionId: s.currentSessionId,
      activeFolderId: s.activeFolderId,
      folders: s.folders,
      workspaceRootPath: s.workspaceInfo?.rootPath,
    })),
  );

  const currentSession = sessions.find((s) => s.id === currentSessionId);
  const activeFolder =
    folders.find((f) => f.id === currentSession?.folderId) ||
    folders.find((f) => f.id === activeFolderId);
  const activeWorkspaceRoot = (activeFolder?.path || workspaceRootPath || '').trim() || undefined;

  const [scopeFilter, setScopeFilter] = useState<MemoryScope | 'all'>('all');
  const [categoryFilter, setCategoryFilter] = useState<MemoryCategory | ''>('');
  const [searchQuery, setSearchQuery] = useState('');
  const [pinnedOnly, setPinnedOnly] = useState(false);
  const [activeView, setActiveView] = useState<'memories' | 'episodes'>('memories');
  const [episodeQuery, setEpisodeQuery] = useState('');

  const [isFormOpen, setIsFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formState, setFormState] = useState<MemoryFormState>(DEFAULT_FORM_STATE);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busyMemoryIds, setBusyMemoryIds] = useState<ReadonlySet<string>>(() => new Set());

  const [isEmbeddingPanelOpen, setIsEmbeddingPanelOpen] = useState(false);
  const [embeddingEnabled, setEmbeddingEnabled] = useState(memoryEmbeddingConfig.enabled);
  const [embeddingProvider, setEmbeddingProvider] = useState<MemoryEmbeddingProvider>(
    memoryEmbeddingConfig.provider,
  );
  const [embeddingBaseURL, setEmbeddingBaseURL] = useState(memoryEmbeddingConfig.baseURL);
  const [embeddingModel, setEmbeddingModel] = useState(memoryEmbeddingConfig.model);
  const [embeddingApiKey, setEmbeddingApiKey] = useState('');
  const [embeddingFeedback, setEmbeddingFeedback] = useState<string | null>(null);
  const [reflectionProvider, setReflectionProvider] = useState(
    memoryReflectionModel.provider || '',
  );
  const [reflectionModel, setReflectionModel] = useState(memoryReflectionModel.model || '');
  const [reflectionFeedback, setReflectionFeedback] = useState<string | null>(null);
  const [dismissedReport, setDismissedReport] = useState<MemoryStalenessReport | null>(null);

  const hasMountedRef = useRef(false);

  const eligibleReflectionProviders = resolveAllProviders(
    customProviders,
    customProviderName,
  ).filter((p) => p.enabled !== false && p.id !== 'antigravity');

  const selectedReflectionProviderCfg = eligibleReflectionProviders.find(
    (p) => p.id === reflectionProvider,
  );
  const modelsForReflectionProvider = reflectionProvider
    ? availableModels[reflectionProvider] ?? []
    : [];
  const activeReflectionProviderCfg = memoryReflectionModel.provider
    ? eligibleReflectionProviders.find((p) => p.id === memoryReflectionModel.provider)
    : undefined;
  const activeReflectionStatus =
    memoryReflectionModel.provider && memoryReflectionModel.model
      ? `${activeReflectionProviderCfg?.name || memoryReflectionModel.provider} / ${memoryReflectionModel.model}`
      : '跟隨當前對話模型';

  useEffect(() => {
    setEmbeddingEnabled(memoryEmbeddingConfig.enabled);
    setEmbeddingProvider(memoryEmbeddingConfig.provider);
    setEmbeddingBaseURL(memoryEmbeddingConfig.baseURL);
    setEmbeddingModel(memoryEmbeddingConfig.model);
  }, [memoryEmbeddingConfig]);

  useEffect(() => {
    setReflectionProvider(memoryReflectionModel.provider || '');
    setReflectionModel(memoryReflectionModel.model || '');
  }, [memoryReflectionModel]);

  const runFetch = useCallback(() => {
    void fetchMemories({
      ...(searchQuery.trim() ? { query: searchQuery.trim() } : {}),
      scope: scopeFilter,
      ...(categoryFilter ? { category: categoryFilter } : {}),
      ...(pinnedOnly ? { pinnedOnly: true } : {}),
      ...(activeWorkspaceRoot ? { workspaceRoot: activeWorkspaceRoot } : {}),
    });
  }, [fetchMemories, searchQuery, scopeFilter, categoryFilter, pinnedOnly, activeWorkspaceRoot]);

  useEffect(() => {
    void fetchMemorySettings();
  }, [fetchMemorySettings]);

  useEffect(() => {
    if (!hasMountedRef.current) {
      hasMountedRef.current = true;
      runFetch();
      return;
    }

    const timer = setTimeout(() => {
      runFetch();
    }, 120);
    return () => clearTimeout(timer);
  }, [runFetch]);

  const openCreateForm = () => {
    setEditingId(null);
    setFormState({
      ...DEFAULT_FORM_STATE,
      scope: scopeFilter === 'global' ? 'global' : 'workspace',
      category: categoryFilter || 'fact',
    });
    setIsFormOpen(true);
  };

  const openEditForm = (item: MemoryItem) => {
    setEditingId(item.id);
    setFormState({
      title: item.title,
      scope: item.scope,
      category: item.category,
      content: item.content,
      triggerCondition: item.triggerCondition || '',
      tagsText: item.tags.join(', '),
      relatedFilesText: item.relatedFiles.join(', '),
      pinned: item.pinned,
    });
    setIsFormOpen(true);
  };

  const closeForm = () => {
    setIsFormOpen(false);
    setEditingId(null);
    setFormState(DEFAULT_FORM_STATE);
  };

  const handleFormSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedTitle = formState.title.trim();
    const trimmedContent = formState.content.trim();
    if (!trimmedTitle || !trimmedContent || isSubmitting) return;

    setIsSubmitting(true);
    try {
      const tags = parseCommaList(formState.tagsText);
      const relatedFiles = parseCommaList(formState.relatedFilesText);
      const trimmedTrigger = formState.triggerCondition.trim();

      if (editingId) {
        const updated = await updateMemory(editingId, {
          scope: formState.scope,
          category: formState.category,
          title: trimmedTitle,
          content: formState.content,
          triggerCondition: trimmedTrigger ? trimmedTrigger : null,
          tags,
          relatedFiles,
          pinned: formState.pinned,
        });
        if (updated) {
          closeForm();
        }
      } else {
        const created = await createMemory({
          scope: formState.scope,
          category: formState.category,
          title: trimmedTitle,
          content: formState.content,
          ...(trimmedTrigger ? { triggerCondition: trimmedTrigger } : {}),
          tags,
          relatedFiles,
          pinned: formState.pinned,
        });
        if (created) {
          closeForm();
        }
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const runCardAction = async (id: string, fn: () => Promise<void>) => {
    if (busyMemoryIds.has(id)) return;
    setBusyMemoryIds((prev) => new Set(prev).add(id));
    try {
      await fn();
    } finally {
      setBusyMemoryIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }
  };

  const handleConfirmDelete = async (id: string) => {
    await runCardAction(id, async () => {
      const ok = await deleteMemory(id);
      if (ok) {
        setConfirmDeleteId(null);
      }
    });
  };

  const handleEmbeddingProviderChange = (nextProvider: MemoryEmbeddingProvider) => {
    setEmbeddingProvider(nextProvider);
    const preset = EMBEDDING_PRESETS[nextProvider];
    if (!preset) return;
    const trimmedUrl = embeddingBaseURL.trim();
    const trimmedModel = embeddingModel.trim();
    if (!trimmedUrl || KNOWN_PRESET_URLS.has(trimmedUrl)) {
      setEmbeddingBaseURL(preset.baseURL);
    }
    if (!trimmedModel || KNOWN_PRESET_MODELS.has(trimmedModel)) {
      setEmbeddingModel(preset.model);
    }
  };

  const handleClearEmbeddingApiKey = async () => {
    setEmbeddingFeedback(null);
    const ok = await updateMemoryEmbeddingConfig({
      enabled: embeddingEnabled,
      provider: embeddingProvider,
      baseURL: embeddingBaseURL.trim(),
      model: embeddingModel.trim(),
      apiKey: '',
    });
    if (ok) {
      setEmbeddingApiKey('');
      setEmbeddingFeedback('已清除 API Key');
    }
  };

  const handleReflectionProviderChange = (nextProvider: string) => {
    setReflectionProvider(nextProvider);
    setReflectionFeedback(null);
    if (!nextProvider) {
      setReflectionModel('');
      return;
    }
    const providerCfg = eligibleReflectionProviders.find((p) => p.id === nextProvider);
    const cachedModels = availableModels[nextProvider] ?? [];
    setReflectionModel(cachedModels[0]?.id || providerCfg?.defaultModel || '');
    if (cachedModels.length === 0) {
      void fetchModels(nextProvider);
    }
  };

  const handleSaveReflectionModel = async (e: React.FormEvent) => {
    e.preventDefault();
    setReflectionFeedback(null);
    const trimmedProvider = reflectionProvider.trim();
    const trimmedModel = reflectionModel.trim();
    if (trimmedProvider && !trimmedModel) {
      return;
    }
    const ok = await updateMemoryReflectionModel(
      trimmedProvider ? { provider: trimmedProvider, model: trimmedModel } : {},
    );
    if (ok) {
      setReflectionFeedback(trimmedProvider ? '已儲存反思模型設定' : '已恢復跟隨當前對話模型');
    }
  };

  const handleLoadMore = () => {
    void fetchMemories({
      ...(searchQuery.trim() ? { query: searchQuery.trim() } : {}),
      scope: scopeFilter,
      ...(categoryFilter ? { category: categoryFilter } : {}),
      ...(pinnedOnly ? { pinnedOnly: true } : {}),
      ...(activeWorkspaceRoot ? { workspaceRoot: activeWorkspaceRoot } : {}),
      offset: memories.length,
      append: true,
    });
  };

  const handleSaveEmbeddingSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setEmbeddingFeedback(null);
    const trimmedKey = embeddingApiKey.trim();
    const ok = await updateMemoryEmbeddingConfig({
      enabled: embeddingEnabled,
      provider: embeddingProvider,
      baseURL: embeddingBaseURL.trim(),
      model: embeddingModel.trim(),
      ...(trimmedKey ? { apiKey: trimmedKey } : {}),
    });
    if (ok) {
      setEmbeddingApiKey('');
      setEmbeddingFeedback('已儲存語義向量設定');
    }
  };

  const handleReindexEmbeddings = async () => {
    setEmbeddingFeedback(null);
    const res = await reindexMemoryEmbeddings();
    if (res) {
      setEmbeddingFeedback(`索引完成：成功 ${res.indexedCount} 筆，失敗 ${res.failedCount} 筆`);
    }
  };

  return (
    <div className="space-y-4 animate-in fade-in duration-150">
      {/* Top Bar: Header & Summary Stats */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-2xl border border-ag-border bg-ag-sidebar/50 p-3.5">
        <div className="flex items-center space-x-2.5">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-ag-primaryLight text-ag-primary border border-ag-primary/20">
            <Brain className="h-4 w-4" />
          </div>
          <div>
            <h3 className="text-xs font-semibold text-ag-textPrimary">
              長期記憶管理 (Long-Term Memory)
            </h3>
            <div className="flex flex-wrap items-center gap-1.5 mt-1 text-[10.5px]">
              <span className="rounded-full border border-ag-border bg-ag-panel px-2 py-0.5 text-ag-textSecondary font-medium">
                總計 {memoryStats.total}
              </span>
              <span className="inline-flex items-center space-x-1 rounded-full border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-indigo-700 font-medium">
                <Globe className="h-2.5 w-2.5" />
                <span>全域 {memoryStats.globalCount}</span>
              </span>
              <span className="inline-flex items-center space-x-1 rounded-full border border-sky-200 bg-sky-50 px-2 py-0.5 text-sky-700 font-medium">
                <Folder className="h-2.5 w-2.5" />
                <span>工作區 {memoryStats.workspaceCount}</span>
              </span>
              <span className="inline-flex items-center space-x-1 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-amber-700 font-medium">
                <Pin className="h-2.5 w-2.5" />
                <span>已釘選 {memoryStats.pinnedCount}</span>
              </span>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void checkMemoryStaleness()}
            disabled={isCheckingStaleness}
            className="flex items-center space-x-1.5 rounded-xl border border-ag-border bg-ag-panel px-3 py-1.5 text-xs text-ag-textSecondary hover:text-ag-primary hover:border-ag-primary/40 transition-colors cursor-pointer disabled:opacity-50"
          >
            <AlertTriangle className={`h-3.5 w-3.5 ${isCheckingStaleness ? 'animate-pulse' : ''}`} />
            <span>檢測過期</span>
          </button>
          <button
            type="button"
            aria-expanded={isEmbeddingPanelOpen}
            onClick={() => setIsEmbeddingPanelOpen((prev) => !prev)}
            className={`flex items-center space-x-1.5 rounded-xl border px-3 py-1.5 text-xs transition-colors cursor-pointer ${
              isEmbeddingPanelOpen || memoryEmbeddingConfig.enabled
                ? 'border-ag-primary/40 bg-ag-primaryLight/60 text-ag-primary font-medium'
                : 'border-ag-border bg-ag-panel text-ag-textSecondary hover:text-ag-primary hover:border-ag-primary/40'
            }`}
          >
            <Database className="h-3.5 w-3.5" />
            <span>語義向量</span>
          </button>
          <button
            type="button"
            onClick={runFetch}
            disabled={isLoadingMemories}
            className="flex items-center space-x-1.5 rounded-xl border border-ag-border bg-ag-panel px-3 py-1.5 text-xs text-ag-textSecondary hover:text-ag-primary hover:border-ag-primary/40 transition-colors cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isLoadingMemories ? 'animate-spin' : ''}`} />
            <span>重新整理</span>
          </button>
          <button
            type="button"
            onClick={openCreateForm}
            className="flex items-center space-x-1.5 rounded-xl bg-ag-primary px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90 transition-opacity cursor-pointer shadow-soft"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>+ 新增記憶</span>
          </button>
        </div>
      </div>

      {/* Staleness Check Report Banner */}
      {lastStalenessReport && dismissedReport !== lastStalenessReport && (
        <div className="flex items-center justify-between gap-2 rounded-2xl border border-amber-200 bg-amber-50/80 px-3.5 py-2 text-xs text-amber-800">
          <span>
            已檢查 {lastStalenessReport.checkedCount} 筆，發現 {lastStalenessReport.staleCount} 筆可能過期
          </span>
          <button
            type="button"
            aria-label="關閉過期檢查報告"
            onClick={() => setDismissedReport(lastStalenessReport)}
            className="rounded-lg p-1 text-amber-700 hover:bg-amber-100 cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Collapsible Semantic Embedding Settings Panel */}
      {isEmbeddingPanelOpen && (
        <form
          onSubmit={handleSaveEmbeddingSettings}
          className="rounded-2xl border border-ag-primary/30 bg-ag-sidebar/40 p-3.5 space-y-3"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <label className="inline-flex items-center space-x-2 cursor-pointer text-xs font-medium text-ag-textPrimary">
              <input
                type="checkbox"
                checked={embeddingEnabled}
                onChange={(e) => setEmbeddingEnabled(e.target.checked)}
                className="rounded border-ag-border text-ag-primary focus:ring-ag-primary"
              />
              <span>啟用語義向量混合檢索 (Embedding + RRF)</span>
            </label>
            {embeddingFeedback && (
              <span className="text-[11px] font-medium text-emerald-700">{embeddingFeedback}</span>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
            <div className="space-y-1">
              <label
                htmlFor="memory-embedding-provider"
                className="block text-[11px] font-medium text-ag-textSecondary"
              >
                Provider
              </label>
              <select
                id="memory-embedding-provider"
                value={embeddingProvider}
                onChange={(e) => handleEmbeddingProviderChange(e.target.value as MemoryEmbeddingProvider)}
                className="w-full rounded-xl border border-ag-border bg-ag-panel px-2.5 py-1.5 text-xs text-ag-textPrimary outline-none focus:border-ag-primary"
              >
                <option value="ollama">ollama</option>
                <option value="openai">openai</option>
                <option value="custom">custom</option>
              </select>
            </div>

            <div className="space-y-1">
              <label
                htmlFor="memory-embedding-baseurl"
                className="block text-[11px] font-medium text-ag-textSecondary"
              >
                Base URL
              </label>
              <input
                id="memory-embedding-baseurl"
                type="text"
                value={embeddingBaseURL}
                onChange={(e) => setEmbeddingBaseURL(e.target.value)}
                placeholder="http://127.0.0.1:11434/v1"
                className="w-full rounded-xl border border-ag-border bg-ag-panel px-2.5 py-1.5 text-xs text-ag-textPrimary outline-none focus:border-ag-primary"
              />
            </div>

            <div className="space-y-1">
              <label
                htmlFor="memory-embedding-model"
                className="block text-[11px] font-medium text-ag-textSecondary"
              >
                Model
              </label>
              <input
                id="memory-embedding-model"
                type="text"
                value={embeddingModel}
                onChange={(e) => setEmbeddingModel(e.target.value)}
                placeholder="nomic-embed-text"
                className="w-full rounded-xl border border-ag-border bg-ag-panel px-2.5 py-1.5 text-xs text-ag-textPrimary outline-none focus:border-ag-primary"
              />
            </div>

            <div className="space-y-1">
              <label
                htmlFor="memory-embedding-apikey"
                className="block text-[11px] font-medium text-ag-textSecondary"
              >
                API Key
              </label>
              <input
                id="memory-embedding-apikey"
                type="password"
                value={embeddingApiKey}
                onChange={(e) => setEmbeddingApiKey(e.target.value)}
                placeholder={
                  memoryEmbeddingConfig.hasApiKey
                    ? '已設定金鑰（留空保持不變）'
                    : '輸入 API Key（本機可留空）'
                }
                className="w-full rounded-xl border border-ag-border bg-ag-panel px-2.5 py-1.5 text-xs text-ag-textPrimary outline-none focus:border-ag-primary"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2">
            {memoryEmbeddingConfig.hasApiKey && (
              <button
                type="button"
                onClick={() => void handleClearEmbeddingApiKey()}
                disabled={isSavingMemorySettings}
                className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-100 disabled:opacity-50 cursor-pointer"
              >
                清除金鑰
              </button>
            )}
            <button
              type="button"
              onClick={() => void handleReindexEmbeddings()}
              disabled={isReindexingEmbeddings || isSavingMemorySettings}
              className="rounded-xl border border-ag-border bg-ag-panel px-3 py-1.5 text-xs font-medium text-ag-textSecondary hover:text-ag-primary hover:border-ag-primary/40 disabled:opacity-50 cursor-pointer"
            >
              {isReindexingEmbeddings ? '重建索引中...' : '重建向量索引'}
            </button>
            <button
              type="submit"
              disabled={isSavingMemorySettings}
              className="rounded-xl bg-ag-primary px-3.5 py-1.5 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
            >
              儲存向量設定
            </button>
          </div>
        </form>
      )}

      {/* Learning Mode Selector */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-2xl border border-ag-border bg-ag-sidebar/30 px-3.5 py-2.5">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-[11px] font-semibold text-ag-textPrimary shrink-0">
            學習模式
          </span>
          <span className="text-[10.5px] text-ag-textMuted truncate">
            {LEARNING_MODE_OPTIONS.find((opt) => opt.id === memoryLearningMode)?.title}
          </span>
        </div>
        <div
          role="group"
          aria-label="學習模式"
          className="inline-flex rounded-xl border border-ag-border bg-ag-sidebar p-0.5 shrink-0"
        >
          {LEARNING_MODE_OPTIONS.map((opt) => {
            const active = memoryLearningMode === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                aria-pressed={active}
                title={opt.title}
                disabled={isSavingMemorySettings}
                onClick={() => void setMemoryLearningMode(opt.id)}
                className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-50 ${
                  active
                    ? 'bg-ag-panel text-ag-primary shadow-soft font-semibold'
                    : 'text-ag-textMuted hover:text-ag-textPrimary'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Auto-Reflection Model Configuration Card */}
      <form
        onSubmit={(e) => void handleSaveReflectionModel(e)}
        className="rounded-2xl border border-ag-border bg-ag-sidebar/30 px-3.5 py-2.5 space-y-2.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-[11px] font-semibold text-ag-textPrimary shrink-0">
              自動反思模型
            </span>
            <span className="text-[10.5px] text-ag-textMuted truncate">
              {activeReflectionStatus}
            </span>
          </div>
          {reflectionFeedback && (
            <span className="text-[11px] text-emerald-600">{reflectionFeedback}</span>
          )}
        </div>

        {selectedProvider === 'antigravity' && !memoryReflectionModel.provider && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-800">
            目前對話使用 Antigravity ACP，無法直接執行 LLM 自動反思；請選擇其他供應商模型以啟用完整自動反思。
          </div>
        )}

        <div className="flex flex-col sm:flex-row sm:items-center gap-2">
          <select
            aria-label="自動反思模型供應商"
            value={reflectionProvider}
            onChange={(e) => handleReflectionProviderChange(e.target.value)}
            disabled={isSavingMemorySettings}
            className="rounded-xl border border-ag-border bg-ag-panel px-2.5 py-1.5 text-xs text-ag-textPrimary outline-none focus:border-ag-primary sm:min-w-[200px]"
          >
            <option value="">跟隨當前對話模型（預設）</option>
            {eligibleReflectionProviders.map((p) => (
              <option key={p.id} value={p.id}>
                {`${p.icon} ${p.name}`}
              </option>
            ))}
          </select>

          {reflectionProvider && (
            <div className="flex flex-1 items-center gap-1.5 min-w-0">
              <SearchableModelSelect
                ariaLabel="自動反思模型"
                value={reflectionModel}
                models={modelsForReflectionProvider}
                onChange={(nextModel) => {
                  setReflectionModel(nextModel);
                  setReflectionFeedback(null);
                }}
                disabled={isSavingMemorySettings}
                placeholder={selectedReflectionProviderCfg?.defaultModel || '選擇或搜尋 Model ID'}
              />

              <button
                type="button"
                title="重新整理模型清單"
                aria-label="重新整理反思模型清單"
                disabled={isLoadingModels || isSavingMemorySettings}
                onClick={() => void fetchModels(reflectionProvider)}
                className="inline-flex items-center justify-center rounded-xl border border-ag-border bg-ag-panel p-1.5 text-ag-textSecondary hover:text-ag-primary hover:border-ag-primary/40 disabled:opacity-50 cursor-pointer shrink-0"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${isLoadingModels ? 'animate-spin' : ''}`} />
              </button>
            </div>
          )}

          <button
            type="submit"
            disabled={
              isSavingMemorySettings || (Boolean(reflectionProvider) && !reflectionModel.trim())
            }
            className="rounded-xl bg-ag-primary px-3.5 py-1.5 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50 cursor-pointer shrink-0"
          >
            儲存反思模型
          </button>
        </div>
      </form>

      {/* View Tabs: Long-Term Memories vs Episodic Recall */}
      <div className="inline-flex rounded-xl border border-ag-border bg-ag-sidebar p-0.5">
        <button
          type="button"
          onClick={() => setActiveView('memories')}
          className={`rounded-lg px-3 py-1 text-xs font-medium transition-colors cursor-pointer ${
            activeView === 'memories'
              ? 'bg-ag-panel text-ag-primary shadow-soft font-semibold'
              : 'text-ag-textMuted hover:text-ag-textPrimary'
          }`}
        >
          長期記憶
        </button>
        <button
          type="button"
          onClick={() => setActiveView('episodes')}
          className={`rounded-lg px-3 py-1 text-xs font-medium transition-colors cursor-pointer ${
            activeView === 'episodes'
              ? 'bg-ag-panel text-ag-primary shadow-soft font-semibold'
              : 'text-ag-textMuted hover:text-ag-textPrimary'
          }`}
        >
          歷史對話回溯
        </button>
      </div>

      {activeView === 'episodes' ? (
        <div className="space-y-3">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void searchMemoryEpisodes(episodeQuery);
            }}
            className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2"
          >
            <div className="relative flex-1 min-w-0">
              <Search className="absolute left-3 top-2 h-3.5 w-3.5 text-ag-textMuted" />
              <input
                type="text"
                value={episodeQuery}
                onChange={(e) => setEpisodeQuery(e.target.value)}
                placeholder="搜尋過去的對話內容..."
                className="w-full rounded-xl border border-ag-border bg-ag-panel pl-9 pr-3 py-1.5 text-xs text-ag-textPrimary placeholder-ag-textMuted outline-none focus:border-ag-primary"
              />
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="submit"
                disabled={isSearchingEpisodes || !episodeQuery.trim()}
                className="rounded-xl bg-ag-primary px-3.5 py-1.5 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
              >
                {isSearchingEpisodes ? '搜尋中...' : '搜尋對話'}
              </button>
              {memoryEpisodes.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setEpisodeQuery('');
                    clearMemoryEpisodes();
                  }}
                  className="rounded-xl border border-ag-border bg-ag-panel px-3 py-1.5 text-xs text-ag-textSecondary hover:text-ag-textPrimary cursor-pointer"
                >
                  清除
                </button>
              )}
            </div>
          </form>

          {memoryError && (
            <div className="rounded-2xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700">
              {memoryError}
            </div>
          )}

          {memoryEpisodes.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-ag-border bg-ag-sidebar/20 p-8 text-center text-ag-textMuted space-y-2">
              <Search className="h-6 w-6 mx-auto text-ag-textMuted" />
              <p className="text-xs">
                {isSearchingEpisodes
                  ? '正在檢索歷史對話...'
                  : '輸入關鍵字即可從過去工作區對話中回溯上下文片段'}
              </p>
            </div>
          ) : (
            <div className="space-y-2.5">
              {memoryEpisodes.map((ep) => (
                <div
                  key={`${ep.sessionId}-${ep.messageId}`}
                  className="rounded-2xl border border-ag-border bg-ag-panel p-3.5 space-y-1.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[10.5px]">
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className={`rounded-md border px-1.5 py-0.5 font-medium ${
                          ep.role === 'user'
                            ? 'border-sky-200 bg-sky-50 text-sky-700'
                            : 'border-indigo-200 bg-indigo-50 text-indigo-700'
                        }`}
                      >
                        {ep.role === 'user' ? '使用者' : '助手'}
                      </span>
                      <span className="font-semibold text-xs text-ag-textPrimary truncate">
                        {ep.sessionTitle}
                      </span>
                    </div>
                    <span className="text-ag-textMuted">{formatTimestamp(ep.timestamp)}</span>
                  </div>
                  <p className="text-[11.5px] text-ag-textSecondary whitespace-pre-wrap leading-relaxed">
                    {ep.snippet}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <>
      {/* Filters Row */}
      <div className="flex flex-col md:flex-row md:items-center gap-2.5">
        {/* Scope Pills */}
        <div className="inline-flex rounded-xl border border-ag-border bg-ag-sidebar p-0.5 shrink-0">
          {(
            [
              { id: 'all', label: '全部' },
              { id: 'workspace', label: '工作區' },
              { id: 'global', label: '全域' },
            ] as const
          ).map((pill) => {
            const active = scopeFilter === pill.id;
            return (
              <button
                key={pill.id}
                type="button"
                onClick={() => setScopeFilter(pill.id)}
                className={`rounded-lg px-3 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                  active
                    ? 'bg-ag-panel text-ag-primary shadow-soft font-semibold'
                    : 'text-ag-textMuted hover:text-ag-textPrimary'
                }`}
              >
                {pill.label}
              </button>
            );
          })}
        </div>

        {/* Category Select */}
        <select
          aria-label="分類篩選"
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value as MemoryCategory | '')}
          className="rounded-xl border border-ag-border bg-ag-panel px-3 py-1.5 text-xs text-ag-textPrimary outline-none focus:border-ag-primary cursor-pointer"
        >
          <option value="">全部分類</option>
          {(Object.keys(CATEGORY_LABELS) as MemoryCategory[]).map((cat) => (
            <option key={cat} value={cat}>
              {CATEGORY_LABELS[cat]}
            </option>
          ))}
        </select>

        {/* Search Input */}
        <div className="relative flex-1 min-w-0">
          <Search className="absolute left-3 top-2 h-3.5 w-3.5 text-ag-textMuted" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="搜尋記憶標題、內容、標籤或關聯檔案..."
            className="w-full rounded-xl border border-ag-border bg-ag-panel pl-9 pr-3 py-1.5 text-xs text-ag-textPrimary placeholder-ag-textMuted outline-none focus:border-ag-primary"
          />
        </div>

        {/* Pinned Only Toggle */}
        <button
          type="button"
          aria-pressed={pinnedOnly}
          onClick={() => setPinnedOnly((prev) => !prev)}
          className={`inline-flex items-center space-x-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer shrink-0 ${
            pinnedOnly
              ? 'border-amber-300 bg-amber-50 text-amber-700'
              : 'border-ag-border bg-ag-panel text-ag-textSecondary hover:text-ag-textPrimary'
          }`}
        >
          <Pin className="h-3.5 w-3.5" />
          <span>僅釘選</span>
        </button>
      </div>

      {/* Error Banner */}
      {memoryError && (
        <div className="rounded-2xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700">
          {memoryError}
        </div>
      )}

      {/* Create / Edit Form Panel */}
      {isFormOpen && (
        <form
          onSubmit={handleFormSubmit}
          className="rounded-2xl border border-ag-primary/40 bg-ag-sidebar/40 p-4 space-y-3.5"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-ag-textPrimary">
              {editingId ? '編輯記憶' : '新增記憶'}
            </span>
            <button
              type="button"
              onClick={closeForm}
              aria-label="關閉表單"
              className="rounded-lg p-1 text-ag-textMuted hover:bg-ag-panel hover:text-ag-textPrimary cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="sm:col-span-1 space-y-1">
              <label htmlFor="memory-form-title" className="block text-[11px] font-medium text-ag-textSecondary">
                標題 *
              </label>
              <input
                id="memory-form-title"
                type="text"
                required
                value={formState.title}
                onChange={(e) => setFormState((prev) => ({ ...prev, title: e.target.value }))}
                placeholder="例如：TypeScript ESM 規範"
                className="w-full rounded-xl border border-ag-border bg-ag-panel px-3 py-1.5 text-xs text-ag-textPrimary outline-none focus:border-ag-primary"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="memory-form-scope" className="block text-[11px] font-medium text-ag-textSecondary">
                範圍 (Scope)
              </label>
              <select
                id="memory-form-scope"
                value={formState.scope}
                onChange={(e) =>
                  setFormState((prev) => ({ ...prev, scope: e.target.value as MemoryScope }))
                }
                className="w-full rounded-xl border border-ag-border bg-ag-panel px-3 py-1.5 text-xs text-ag-textPrimary outline-none focus:border-ag-primary"
              >
                <option value="workspace">工作區 (workspace)</option>
                <option value="global">全域 (global)</option>
              </select>
            </div>

            <div className="space-y-1">
              <label htmlFor="memory-form-category" className="block text-[11px] font-medium text-ag-textSecondary">
                分類 (Category)
              </label>
              <select
                id="memory-form-category"
                value={formState.category}
                onChange={(e) =>
                  setFormState((prev) => ({
                    ...prev,
                    category: e.target.value as MemoryCategory,
                  }))
                }
                className="w-full rounded-xl border border-ag-border bg-ag-panel px-3 py-1.5 text-xs text-ag-textPrimary outline-none focus:border-ag-primary"
              >
                {(Object.keys(CATEGORY_LABELS) as MemoryCategory[]).map((cat) => (
                  <option key={cat} value={cat}>
                    {CATEGORY_LABELS[cat]}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="space-y-1">
            <label htmlFor="memory-form-content" className="block text-[11px] font-medium text-ag-textSecondary">
              記憶內容 *
            </label>
            <textarea
              id="memory-form-content"
              required
              rows={3}
              value={formState.content}
              onChange={(e) => setFormState((prev) => ({ ...prev, content: e.target.value }))}
              placeholder="輸入具體偏好、專案知識、步驟或避坑經驗..."
              className="w-full rounded-xl border border-ag-border bg-ag-panel px-3 py-2 text-xs text-ag-textPrimary outline-none focus:border-ag-primary resize-y"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="space-y-1">
              <label htmlFor="memory-form-trigger" className="block text-[11px] font-medium text-ag-textSecondary">
                觸發條件 (選填)
              </label>
              <input
                id="memory-form-trigger"
                type="text"
                value={formState.triggerCondition}
                onChange={(e) =>
                  setFormState((prev) => ({ ...prev, triggerCondition: e.target.value }))
                }
                placeholder="例如：編輯資料庫設定時"
                className="w-full rounded-xl border border-ag-border bg-ag-panel px-3 py-1.5 text-xs text-ag-textPrimary outline-none focus:border-ag-primary"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="memory-form-tags" className="block text-[11px] font-medium text-ag-textSecondary">
                標籤 (逗號分隔)
              </label>
              <input
                id="memory-form-tags"
                type="text"
                value={formState.tagsText}
                onChange={(e) => setFormState((prev) => ({ ...prev, tagsText: e.target.value }))}
                placeholder="例如：sqlite, vitest, ui"
                className="w-full rounded-xl border border-ag-border bg-ag-panel px-3 py-1.5 text-xs text-ag-textPrimary outline-none focus:border-ag-primary"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="memory-form-files" className="block text-[11px] font-medium text-ag-textSecondary">
                關聯檔案 (逗號分隔)
              </label>
              <input
                id="memory-form-files"
                type="text"
                value={formState.relatedFilesText}
                onChange={(e) =>
                  setFormState((prev) => ({ ...prev, relatedFilesText: e.target.value }))
                }
                placeholder="例如：apps/server/src/server.ts"
                className="w-full rounded-xl border border-ag-border bg-ag-panel px-3 py-1.5 text-xs text-ag-textPrimary outline-none focus:border-ag-primary"
              />
            </div>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-1">
            <label className="inline-flex items-center space-x-2 cursor-pointer text-xs text-ag-textPrimary">
              <input
                type="checkbox"
                checked={formState.pinned}
                onChange={(e) => setFormState((prev) => ({ ...prev, pinned: e.target.checked }))}
                className="rounded border-ag-border text-ag-primary focus:ring-ag-primary"
              />
              <span>釘選此記憶（總是優先注入於 System Prompt）</span>
            </label>

            <div className="flex items-center space-x-2 justify-end">
              <button
                type="button"
                onClick={closeForm}
                className="rounded-xl border border-ag-border bg-ag-panel px-3.5 py-1.5 text-xs font-medium text-ag-textSecondary hover:text-ag-textPrimary cursor-pointer"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={isSubmitting || !formState.title.trim() || !formState.content.trim()}
                className="inline-flex items-center space-x-1.5 rounded-xl bg-ag-primary px-4 py-1.5 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
              >
                <Check className="h-3.5 w-3.5" />
                <span>{editingId ? '儲存變更' : '建立記憶'}</span>
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Memory List */}
      {memories.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-ag-border bg-ag-sidebar/20 p-8 text-center text-ag-textMuted space-y-2">
          <Brain className="h-6 w-6 mx-auto text-ag-textMuted" />
          <p className="text-xs">
            {isLoadingMemories ? '正在載入長期記憶...' : '目前沒有符合條件的長期記憶'}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {memories.map((item) => {
            const isDeletingThis = confirmDeleteId === item.id;
            const isBusy = busyMemoryIds.has(item.id);
            return (
              <div
                key={item.id}
                className={`rounded-2xl border p-4 transition-all space-y-2.5 ${
                  item.pinned
                    ? 'border-amber-300/80 bg-ag-panel shadow-soft'
                    : 'border-ag-border bg-ag-panel hover:border-ag-primary/40'
                }`}
              >
                {/* Card Header: Badges & Actions */}
                <div className="flex items-start justify-between gap-2">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {/* Scope Badge */}
                      <span
                        className={`inline-flex items-center space-x-1 rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${
                          item.scope === 'global'
                            ? 'border-indigo-200 bg-indigo-50 text-indigo-700'
                            : 'border-sky-200 bg-sky-50 text-sky-700'
                        }`}
                      >
                        {item.scope === 'global' ? (
                          <Globe className="h-2.5 w-2.5" />
                        ) : (
                          <Folder className="h-2.5 w-2.5" />
                        )}
                        <span>{item.scope === 'global' ? '全域' : '工作區'}</span>
                      </span>

                      {/* Category Badge */}
                      <span
                        className={`rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${
                          CATEGORY_BADGE_STYLES[item.category]
                        }`}
                      >
                        {CATEGORY_LABELS[item.category]}
                      </span>

                      {/* Source Badge */}
                      <span
                        className={`rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${SOURCE_BADGE_STYLES[item.source]}`}
                      >
                        {SOURCE_LABELS[item.source]}
                      </span>

                      {item.pinned && (
                        <span className="inline-flex items-center space-x-0.5 rounded-md border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-700">
                          <Pin className="h-2.5 w-2.5" />
                          <span>已釘選</span>
                        </span>
                      )}
                    </div>

                    <h4 className="text-xs font-semibold text-ag-textPrimary break-words">
                      {item.title}
                    </h4>
                  </div>

                  {/* Card Actions */}
                  <div className="flex items-center space-x-1 shrink-0">
                    <button
                      type="button"
                      aria-label={item.pinned ? '取消釘選' : '釘選記憶'}
                      title={item.pinned ? '取消釘選' : '釘選記憶'}
                      disabled={isBusy}
                      onClick={() =>
                        void runCardAction(item.id, async () => {
                          await togglePinMemory(item.id, !item.pinned);
                        })
                      }
                      className={`rounded-lg p-1.5 border transition-colors cursor-pointer disabled:opacity-50 ${
                        item.pinned
                          ? 'border-amber-200 bg-amber-50 text-amber-700 hover:bg-amber-100'
                          : 'border-ag-border bg-ag-sidebar text-ag-textMuted hover:text-ag-primary hover:bg-ag-panel'
                      }`}
                    >
                      {item.pinned ? <PinOff className="h-3.5 w-3.5" /> : <Pin className="h-3.5 w-3.5" />}
                    </button>

                    <button
                      type="button"
                      aria-label="編輯記憶"
                      title="編輯記憶"
                      disabled={isBusy}
                      onClick={() => openEditForm(item)}
                      className="rounded-lg border border-ag-border bg-ag-sidebar p-1.5 text-ag-textMuted hover:text-ag-primary hover:bg-ag-panel transition-colors cursor-pointer disabled:opacity-50"
                    >
                      <Edit2 className="h-3.5 w-3.5" />
                    </button>

                    {isDeletingThis ? (
                      <div className="inline-flex items-center space-x-1 ml-1">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleConfirmDelete(item.id)}
                          className="rounded-lg border border-rose-300 bg-rose-600 px-2 py-1 text-[10.5px] font-semibold text-white hover:bg-rose-700 cursor-pointer disabled:opacity-50"
                        >
                          確認刪除
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => setConfirmDeleteId(null)}
                          className="rounded-lg border border-ag-border bg-ag-panel px-2 py-1 text-[10.5px] text-ag-textSecondary hover:text-ag-textPrimary cursor-pointer disabled:opacity-50"
                        >
                          取消
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        aria-label="刪除記憶"
                        title="刪除記憶"
                        disabled={isBusy}
                        onClick={() => setConfirmDeleteId(item.id)}
                        className="rounded-lg border border-ag-border bg-ag-sidebar p-1.5 text-ag-textMuted hover:text-rose-600 hover:border-rose-200 hover:bg-rose-50 transition-colors cursor-pointer disabled:opacity-50"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                {/* Content */}
                <p className="text-[11.5px] text-ag-textSecondary whitespace-pre-wrap leading-relaxed">
                  {item.content}
                </p>

                {/* Stale Warning Banner */}
                {item.stale === true && (
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] text-amber-800">
                    <div className="flex items-center space-x-1.5 min-w-0">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600" />
                      <span className="break-words">
                        {item.staleReason || '關聯檔案已變動，建議核對'}
                      </span>
                    </div>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() =>
                        void runCardAction(item.id, async () => {
                          await verifyMemory(item.id);
                        })
                      }
                      className="inline-flex items-center space-x-1 rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-[10.5px] font-semibold text-amber-800 hover:bg-amber-100 shrink-0 cursor-pointer disabled:opacity-50"
                    >
                      <CheckCircle2 className="h-3 w-3" />
                      <span>確認仍有效</span>
                    </button>
                  </div>
                )}

                {/* Trigger Condition */}
                {item.triggerCondition && (
                  <div className="rounded-xl border border-ag-border bg-ag-sidebar/40 px-2.5 py-1.5 text-[11px] text-ag-textSecondary">
                    <span className="font-semibold text-ag-textPrimary">觸發條件：</span>
                    {item.triggerCondition}
                  </div>
                )}

                {/* Tags & Related Files */}
                {(item.tags.length > 0 || item.relatedFiles.length > 0) && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                    {item.tags.map((tag) => (
                      <span
                        key={tag}
                        className="inline-flex items-center space-x-1 rounded-md border border-ag-border bg-ag-sidebar px-1.5 py-0.5 font-mono text-[10px] text-ag-textSecondary"
                      >
                        <Tag className="h-2.5 w-2.5 text-ag-primary" />
                        <span>{tag}</span>
                      </span>
                    ))}
                    {item.relatedFiles.map((file) => (
                      <span
                        key={file}
                        className="inline-flex items-center space-x-1 rounded-md border border-blue-200 bg-blue-50/70 px-1.5 py-0.5 font-mono text-[10px] text-blue-700"
                      >
                        <FileCode className="h-2.5 w-2.5" />
                        <span>{file}</span>
                      </span>
                    ))}
                  </div>
                )}

                {/* Footer Metadata & Promotion Controls */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-1.5 border-t border-ag-border/50 text-[10.5px] text-ag-textMuted">
                  <div className="flex flex-wrap items-center gap-2">
                    <span>命中 {item.accessCount} 次</span>
                    <span>更新於 {formatTimestamp(item.updatedAt)}</span>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {item.promotedTo ? (
                      <span className="inline-flex items-center space-x-1 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-medium text-emerald-700">
                        <CheckCircle2 className="h-2.5 w-2.5" />
                        <span>已晉升: {item.promotedTo}</span>
                      </span>
                    ) : (
                      <>
                        {item.accessCount >= 3 && (
                          <span className="inline-flex items-center space-x-1 rounded-md border border-violet-200 bg-violet-50 px-1.5 py-0.5 text-[10px] font-semibold text-violet-700">
                            <Sparkles className="h-2.5 w-2.5" />
                            <span>建議晉升</span>
                          </span>
                        )}
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() =>
                            void runCardAction(item.id, async () => {
                              await promoteMemory(item.id, 'harnirules');
                            })
                          }
                          className="inline-flex items-center space-x-1 rounded-lg border border-ag-border bg-ag-sidebar px-2 py-0.5 text-[10px] font-medium text-ag-textSecondary hover:text-ag-primary hover:border-ag-primary/40 cursor-pointer disabled:opacity-50"
                        >
                          <ArrowUpRight className="h-2.5 w-2.5" />
                          <span>晉升規則</span>
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() =>
                            void runCardAction(item.id, async () => {
                              const res = await promoteMemory(item.id, 'skill');
                              if (res) {
                                void fetchSkills(true);
                              }
                            })
                          }
                          className="inline-flex items-center space-x-1 rounded-lg border border-ag-border bg-ag-sidebar px-2 py-0.5 text-[10px] font-medium text-ag-textSecondary hover:text-ag-primary hover:border-ag-primary/40 cursor-pointer disabled:opacity-50"
                        >
                          <ArrowUpRight className="h-2.5 w-2.5" />
                          <span>晉升技能</span>
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
          {memories.length < memoryTotal && (
            <div className="flex items-center justify-between gap-2 rounded-2xl border border-ag-border bg-ag-sidebar/30 px-3.5 py-2 text-xs text-ag-textSecondary">
              <span>
                顯示 {memories.length} / {memoryTotal} 筆
              </span>
              <button
                type="button"
                onClick={handleLoadMore}
                disabled={isLoadingMemories}
                className="rounded-xl border border-ag-border bg-ag-panel px-3 py-1 text-xs font-medium text-ag-textPrimary hover:border-ag-primary/40 hover:text-ag-primary disabled:opacity-50 cursor-pointer"
              >
                {isLoadingMemories ? '載入中...' : '載入更多'}
              </button>
            </div>
          )}
        </div>
      )}
        </>
      )}
    </div>
  );
};
