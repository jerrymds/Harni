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
import { useI18n } from '../../../i18n/useI18n.js';
import { useAgentStore, useShallow } from '../../../store/useAgentStore.js';
import { resolveAllProviders } from '../Models/providerRegistry.js';
import { SearchableModelSelect } from '../Models/SearchableModelSelect.js';

const CATEGORY_BADGE_STYLES: Record<MemoryCategory, string> = {
  preference: 'bg-purple-50 text-purple-700 border-purple-200',
  fact: 'bg-blue-50 text-blue-700 border-blue-200',
  procedural: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  pitfall: 'bg-rose-50 text-rose-700 border-rose-200',
  decision: 'bg-amber-50 text-amber-700 border-amber-200',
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

const MEMORY_EDIT_DRAFTS_STORAGE_KEY = 'harni_memory_edit_drafts_v1';

function parseCommaList(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function areStringArraysEqual(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((val, idx) => val === b[idx]);
}

function memoryItemToFormState(item: MemoryItem): MemoryFormState {
  return {
    title: item.title,
    scope: item.scope,
    category: item.category,
    content: item.content,
    triggerCondition: item.triggerCondition || '',
    tagsText: item.tags.join(', '),
    relatedFilesText: item.relatedFiles.join(', '),
    pinned: item.pinned,
  };
}

function isEditFormDirty(item: MemoryItem, state: MemoryFormState): boolean {
  return (
    state.title.trim() !== item.title.trim() ||
    state.scope !== item.scope ||
    state.category !== item.category ||
    state.content !== item.content ||
    state.triggerCondition.trim() !== (item.triggerCondition || '').trim() ||
    !areStringArraysEqual(parseCommaList(state.tagsText), item.tags) ||
    !areStringArraysEqual(parseCommaList(state.relatedFilesText), item.relatedFiles) ||
    state.pinned !== item.pinned
  );
}

function isValidMemoryFormState(value: unknown): value is MemoryFormState {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.title === 'string' &&
    (v.scope === 'workspace' || v.scope === 'global') &&
    (v.category === 'preference' ||
      v.category === 'fact' ||
      v.category === 'procedural' ||
      v.category === 'pitfall' ||
      v.category === 'decision') &&
    typeof v.content === 'string' &&
    typeof v.triggerCondition === 'string' &&
    typeof v.tagsText === 'string' &&
    typeof v.relatedFilesText === 'string' &&
    typeof v.pinned === 'boolean'
  );
}

function loadMemoryEditDrafts(): Record<string, MemoryFormState> {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return {};
    const raw = window.localStorage.getItem(MEMORY_EDIT_DRAFTS_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const result: Record<string, MemoryFormState> = {};
    for (const [id, entry] of Object.entries(parsed as Record<string, unknown>)) {
      if (isValidMemoryFormState(entry)) {
        result[id] = entry;
      }
    }
    return result;
  } catch {
    return {};
  }
}

function saveMemoryEditDrafts(drafts: Record<string, MemoryFormState>): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    if (Object.keys(drafts).length === 0) {
      window.localStorage.removeItem(MEMORY_EDIT_DRAFTS_STORAGE_KEY);
      return;
    }
    window.localStorage.setItem(MEMORY_EDIT_DRAFTS_STORAGE_KEY, JSON.stringify(drafts));
  } catch {
    // Ignore storage quota or restricted environment errors
  }
}

interface MemoryFormFieldsProps {
  idPrefix: string;
  formState: MemoryFormState;
  onChange: (updater: (prev: MemoryFormState) => MemoryFormState) => void;
  categoryLabels: Record<MemoryCategory, string>;
  t: ReturnType<typeof useI18n>['t'];
}

const MemoryFormFields: React.FC<MemoryFormFieldsProps> = ({
  idPrefix,
  formState,
  onChange,
  categoryLabels,
  t,
}) => (
  <>
    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
      <div className="sm:col-span-1 space-y-1">
        <label
          htmlFor={`${idPrefix}-title`}
          className="block text-[11px] font-medium text-ag-textSecondary"
        >
          {t('memory.form.titleLabel')}
        </label>
        <input
          id={`${idPrefix}-title`}
          type="text"
          required
          value={formState.title}
          onChange={(e) => onChange((prev) => ({ ...prev, title: e.target.value }))}
          placeholder={t('memory.form.titlePlaceholder')}
          className="w-full rounded-xl border border-ag-border bg-ag-panel px-3 py-1.5 text-xs text-ag-textPrimary outline-none focus:border-ag-primary"
        />
      </div>

      <div className="space-y-1">
        <label
          htmlFor={`${idPrefix}-scope`}
          className="block text-[11px] font-medium text-ag-textSecondary"
        >
          {t('memory.form.scopeLabel')}
        </label>
        <select
          id={`${idPrefix}-scope`}
          value={formState.scope}
          onChange={(e) =>
            onChange((prev) => ({ ...prev, scope: e.target.value as MemoryScope }))
          }
          className="w-full rounded-xl border border-ag-border bg-ag-panel px-3 py-1.5 text-xs text-ag-textPrimary outline-none focus:border-ag-primary"
        >
          <option value="workspace">{t('memory.form.scopeWorkspace')}</option>
          <option value="global">{t('memory.form.scopeGlobal')}</option>
        </select>
      </div>

      <div className="space-y-1">
        <label
          htmlFor={`${idPrefix}-category`}
          className="block text-[11px] font-medium text-ag-textSecondary"
        >
          {t('memory.form.categoryLabel')}
        </label>
        <select
          id={`${idPrefix}-category`}
          value={formState.category}
          onChange={(e) =>
            onChange((prev) => ({
              ...prev,
              category: e.target.value as MemoryCategory,
            }))
          }
          className="w-full rounded-xl border border-ag-border bg-ag-panel px-3 py-1.5 text-xs text-ag-textPrimary outline-none focus:border-ag-primary"
        >
          {(Object.keys(categoryLabels) as MemoryCategory[]).map((cat) => (
            <option key={cat} value={cat}>
              {categoryLabels[cat]}
            </option>
          ))}
        </select>
      </div>
    </div>

    <div className="space-y-1">
      <label
        htmlFor={`${idPrefix}-content`}
        className="block text-[11px] font-medium text-ag-textSecondary"
      >
        {t('memory.form.contentLabel')}
      </label>
      <textarea
        id={`${idPrefix}-content`}
        required
        rows={3}
        value={formState.content}
        onChange={(e) => onChange((prev) => ({ ...prev, content: e.target.value }))}
        placeholder={t('memory.form.contentPlaceholder')}
        className="w-full rounded-xl border border-ag-border bg-ag-panel px-3 py-2 text-xs text-ag-textPrimary outline-none focus:border-ag-primary resize-y"
      />
    </div>

    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
      <div className="space-y-1">
        <label
          htmlFor={`${idPrefix}-trigger`}
          className="block text-[11px] font-medium text-ag-textSecondary"
        >
          {t('memory.form.triggerLabel')}
        </label>
        <input
          id={`${idPrefix}-trigger`}
          type="text"
          value={formState.triggerCondition}
          onChange={(e) =>
            onChange((prev) => ({ ...prev, triggerCondition: e.target.value }))
          }
          placeholder={t('memory.form.triggerPlaceholder')}
          className="w-full rounded-xl border border-ag-border bg-ag-panel px-3 py-1.5 text-xs text-ag-textPrimary outline-none focus:border-ag-primary"
        />
      </div>

      <div className="space-y-1">
        <label
          htmlFor={`${idPrefix}-tags`}
          className="block text-[11px] font-medium text-ag-textSecondary"
        >
          {t('memory.form.tagsLabel')}
        </label>
        <input
          id={`${idPrefix}-tags`}
          type="text"
          value={formState.tagsText}
          onChange={(e) => onChange((prev) => ({ ...prev, tagsText: e.target.value }))}
          placeholder={t('memory.form.tagsPlaceholder')}
          className="w-full rounded-xl border border-ag-border bg-ag-panel px-3 py-1.5 text-xs text-ag-textPrimary outline-none focus:border-ag-primary"
        />
      </div>

      <div className="space-y-1">
        <label
          htmlFor={`${idPrefix}-files`}
          className="block text-[11px] font-medium text-ag-textSecondary"
        >
          {t('memory.form.filesLabel')}
        </label>
        <input
          id={`${idPrefix}-files`}
          type="text"
          value={formState.relatedFilesText}
          onChange={(e) =>
            onChange((prev) => ({ ...prev, relatedFilesText: e.target.value }))
          }
          placeholder={t('memory.form.filesPlaceholder')}
          className="w-full rounded-xl border border-ag-border bg-ag-panel px-3 py-1.5 text-xs text-ag-textPrimary outline-none focus:border-ag-primary"
        />
      </div>
    </div>
  </>
);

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
  const { t } = useI18n();
  const CATEGORY_LABELS: Record<MemoryCategory, string> = {
    preference: t('memory.categories.preference'),
    fact: t('memory.categories.fact'),
    procedural: t('memory.categories.procedural'),
    pitfall: t('memory.categories.pitfall'),
    decision: t('memory.categories.decision'),
  };
  const SOURCE_LABELS: Record<MemorySource, string> = {
    explicit_tool: t('memory.sources.explicit_tool'),
    user_ui: t('memory.sources.user_ui'),
    auto_experience: t('memory.sources.auto_experience'),
    migrated: t('memory.sources.migrated'),
    reflection: t('memory.sources.reflection'),
    user_feedback: t('memory.sources.user_feedback'),
    compaction_flush: t('memory.sources.compaction_flush'),
  };
  const LEARNING_MODE_OPTIONS: ReadonlyArray<{
    id: MemoryLearningMode;
    label: string;
    title: string;
  }> = [
    {
      id: 'manual',
      label: t('memory.learningMode.manual'),
      title: t('memory.learningMode.manualTitle'),
    },
    {
      id: 'light',
      label: t('memory.learningMode.light'),
      title: t('memory.learningMode.lightTitle'),
    },
    {
      id: 'auto',
      label: t('memory.learningMode.auto'),
      title: t('memory.learningMode.autoTitle'),
    },
  ];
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

  const [isCreateFormOpen, setIsCreateFormOpen] = useState(false);
  const [createFormState, setCreateFormState] = useState<MemoryFormState>(DEFAULT_FORM_STATE);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editFormState, setEditFormState] = useState<MemoryFormState>(DEFAULT_FORM_STATE);
  const editFormStateRef = useRef<MemoryFormState>(DEFAULT_FORM_STATE);
  const [draftsById, setDraftsById] = useState<Record<string, MemoryFormState>>(() =>
    loadMemoryEditDrafts(),
  );
  const [draftNotice, setDraftNotice] = useState<{ id: string; title: string } | null>(null);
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
      : t('memory.reflection.followActive');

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

  const persistDrafts = useCallback(
    (updater: (prev: Record<string, MemoryFormState>) => Record<string, MemoryFormState>) => {
      setDraftsById((prev) => {
        const next = updater(prev);
        saveMemoryEditDrafts(next);
        return next;
      });
    },
    [],
  );

  const removeDraft = useCallback(
    (id: string) => {
      persistDrafts((prev) => {
        if (!(id in prev)) return prev;
        const { [id]: _removed, ...rest } = prev;
        return rest;
      });
      setDraftNotice((prev) => (prev?.id === id ? null : prev));
    },
    [persistDrafts],
  );

  const archiveActiveEditIfDirty = useCallback((): boolean => {
    if (!editingId) return false;
    const currentEditingItem = memories.find((m) => m.id === editingId);
    if (!currentEditingItem) return false;
    const currentState = editFormStateRef.current;
    if (!isEditFormDirty(currentEditingItem, currentState)) {
      return false;
    }
    persistDrafts((prev) => ({
      ...prev,
      [currentEditingItem.id]: currentState,
    }));
    setDraftNotice({ id: currentEditingItem.id, title: currentEditingItem.title });
    return true;
  }, [editingId, memories, persistDrafts]);

  const currentEditingItem = editingId ? memories.find((m) => m.id === editingId) : undefined;
  const isActiveInlineEditDirty = Boolean(
    currentEditingItem && isEditFormDirty(currentEditingItem, editFormState),
  );

  useEffect(() => {
    if (!isActiveInlineEditDirty) return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, [isActiveInlineEditDirty]);

  const openCreateForm = () => {
    archiveActiveEditIfDirty();
    setEditingId(null);
    setCreateFormState({
      ...DEFAULT_FORM_STATE,
      scope: scopeFilter === 'global' ? 'global' : 'workspace',
      category: categoryFilter || 'fact',
    });
    setIsCreateFormOpen(true);
  };

  const closeCreateForm = () => {
    setIsCreateFormOpen(false);
    setCreateFormState(DEFAULT_FORM_STATE);
  };

  const openInlineEdit = (item: MemoryItem) => {
    if (editingId && editingId !== item.id) {
      archiveActiveEditIfDirty();
    }
    const nextState = draftsById[item.id] ?? memoryItemToFormState(item);
    editFormStateRef.current = nextState;
    setEditFormState(nextState);
    setEditingId(item.id);
    setIsCreateFormOpen(false);
    if (confirmDeleteId === item.id) {
      setConfirmDeleteId(null);
    }
    if (draftNotice?.id === item.id) {
      setDraftNotice(null);
    }
  };

  const handleInlineFormChange = (updater: (prev: MemoryFormState) => MemoryFormState) => {
    const next = updater(editFormStateRef.current);
    editFormStateRef.current = next;
    setEditFormState(next);
    if (!editingId) return;
    const activeItem = memories.find((m) => m.id === editingId);
    if (!activeItem) return;
    if (isEditFormDirty(activeItem, next)) {
      persistDrafts((prev) => ({
        ...prev,
        [activeItem.id]: next,
      }));
    } else {
      persistDrafts((prev) => {
        if (!(activeItem.id in prev)) return prev;
        const { [activeItem.id]: _removed, ...rest } = prev;
        return rest;
      });
    }
  };

  const cancelInlineEdit = (id: string) => {
    removeDraft(id);
    setEditingId(null);
    editFormStateRef.current = DEFAULT_FORM_STATE;
    setEditFormState(DEFAULT_FORM_STATE);
  };

  const discardDraft = (id: string) => {
    removeDraft(id);
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedTitle = createFormState.title.trim();
    const trimmedContent = createFormState.content.trim();
    if (!trimmedTitle || !trimmedContent || isSubmitting) return;

    setIsSubmitting(true);
    try {
      const tags = parseCommaList(createFormState.tagsText);
      const relatedFiles = parseCommaList(createFormState.relatedFilesText);
      const trimmedTrigger = createFormState.triggerCondition.trim();

      const created = await createMemory({
        scope: createFormState.scope,
        category: createFormState.category,
        title: trimmedTitle,
        content: createFormState.content,
        ...(trimmedTrigger ? { triggerCondition: trimmedTrigger } : {}),
        tags,
        relatedFiles,
        pinned: createFormState.pinned,
      });
      if (created) {
        closeCreateForm();
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleInlineSubmit = async (e: React.FormEvent, item: MemoryItem) => {
    e.preventDefault();
    const trimmedTitle = editFormState.title.trim();
    const trimmedContent = editFormState.content.trim();
    if (!trimmedTitle || !trimmedContent || isSubmitting) return;

    setIsSubmitting(true);
    try {
      const tags = parseCommaList(editFormState.tagsText);
      const relatedFiles = parseCommaList(editFormState.relatedFilesText);
      const trimmedTrigger = editFormState.triggerCondition.trim();

      const updated = await updateMemory(item.id, {
        scope: editFormState.scope,
        category: editFormState.category,
        title: trimmedTitle,
        content: editFormState.content,
        triggerCondition: trimmedTrigger ? trimmedTrigger : null,
        tags,
        relatedFiles,
        pinned: editFormState.pinned,
      });
      if (updated) {
        removeDraft(item.id);
        setEditingId(null);
        editFormStateRef.current = DEFAULT_FORM_STATE;
        setEditFormState(DEFAULT_FORM_STATE);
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
        removeDraft(id);
        if (editingId === id) {
          setEditingId(null);
          editFormStateRef.current = DEFAULT_FORM_STATE;
          setEditFormState(DEFAULT_FORM_STATE);
        }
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
      setEmbeddingFeedback(t('memory.embeddings.keyCleared'));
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
      setReflectionFeedback(
        trimmedProvider ? t('memory.reflection.savedFeedback') : t('memory.reflection.resetFeedback'),
      );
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
      setEmbeddingFeedback(t('memory.embeddings.settingsSaved'));
    }
  };

  const handleReindexEmbeddings = async () => {
    setEmbeddingFeedback(null);
    const res = await reindexMemoryEmbeddings();
    if (res) {
      setEmbeddingFeedback(
        t('memory.embeddings.reindexDone', {
          indexed: res.indexedCount,
          failed: res.failedCount,
        }),
      );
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
              {t('memory.header.title')}
            </h3>
            <div className="flex flex-wrap items-center gap-1.5 mt-1 text-[10.5px]">
              <span className="rounded-full border border-ag-border bg-ag-panel px-2 py-0.5 text-ag-textSecondary font-medium">
                {t('memory.header.total', { count: memoryStats.total })}
              </span>
              <span className="inline-flex items-center space-x-1 rounded-full border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-indigo-700 font-medium">
                <Globe className="h-2.5 w-2.5" />
                <span>{t('memory.header.global', { count: memoryStats.globalCount })}</span>
              </span>
              <span className="inline-flex items-center space-x-1 rounded-full border border-sky-200 bg-sky-50 px-2 py-0.5 text-sky-700 font-medium">
                <Folder className="h-2.5 w-2.5" />
                <span>{t('memory.header.workspace', { count: memoryStats.workspaceCount })}</span>
              </span>
              <span className="inline-flex items-center space-x-1 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-amber-700 font-medium">
                <Pin className="h-2.5 w-2.5" />
                <span>{t('memory.header.pinned', { count: memoryStats.pinnedCount })}</span>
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
            <span>{t('memory.header.checkStaleness')}</span>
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
            <span>{t('memory.header.embeddings')}</span>
          </button>
          <button
            type="button"
            onClick={runFetch}
            disabled={isLoadingMemories}
            className="flex items-center space-x-1.5 rounded-xl border border-ag-border bg-ag-panel px-3 py-1.5 text-xs text-ag-textSecondary hover:text-ag-primary hover:border-ag-primary/40 transition-colors cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isLoadingMemories ? 'animate-spin' : ''}`} />
            <span>{t('memory.header.refresh')}</span>
          </button>
          <button
            type="button"
            onClick={openCreateForm}
            className="flex items-center space-x-1.5 rounded-xl bg-ag-primary px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90 transition-opacity cursor-pointer shadow-soft"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{t('memory.header.addMemory')}</span>
          </button>
        </div>
      </div>

      {/* Staleness Check Report Banner */}
      {lastStalenessReport && dismissedReport !== lastStalenessReport && (
        <div className="flex items-center justify-between gap-2 rounded-2xl border border-amber-200 bg-amber-50/80 px-3.5 py-2 text-xs text-amber-800">
          <span>
            {t('memory.staleness.report', {
              checked: lastStalenessReport.checkedCount,
              stale: lastStalenessReport.staleCount,
            })}
          </span>
          <button
            type="button"
            aria-label={t('memory.staleness.dismissAriaLabel')}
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
              <span>{t('memory.embeddings.enableLabel')}</span>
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
                {t('memory.embeddings.providerLabel')}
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
                {t('memory.embeddings.baseUrlLabel')}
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
                {t('memory.embeddings.modelLabel')}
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
                {t('memory.embeddings.apiKeyLabel')}
              </label>
              <input
                id="memory-embedding-apikey"
                type="password"
                value={embeddingApiKey}
                onChange={(e) => setEmbeddingApiKey(e.target.value)}
                placeholder={
                  memoryEmbeddingConfig.hasApiKey
                    ? t('memory.embeddings.apiKeyPlaceholderSaved')
                    : t('memory.embeddings.apiKeyPlaceholderEmpty')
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
                {t('memory.embeddings.clearKey')}
              </button>
            )}
            <button
              type="button"
              onClick={() => void handleReindexEmbeddings()}
              disabled={isReindexingEmbeddings || isSavingMemorySettings}
              className="rounded-xl border border-ag-border bg-ag-panel px-3 py-1.5 text-xs font-medium text-ag-textSecondary hover:text-ag-primary hover:border-ag-primary/40 disabled:opacity-50 cursor-pointer"
            >
              {isReindexingEmbeddings ? t('memory.embeddings.reindexing') : t('memory.embeddings.reindex')}
            </button>
            <button
              type="submit"
              disabled={isSavingMemorySettings}
              className="rounded-xl bg-ag-primary px-3.5 py-1.5 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
            >
              {t('memory.embeddings.saveSettings')}
            </button>
          </div>
        </form>
      )}

      {/* Learning Mode Selector */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-2xl border border-ag-border bg-ag-sidebar/30 px-3.5 py-2.5">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-[11px] font-semibold text-ag-textPrimary shrink-0">
            {t('memory.learningMode.label')}
          </span>
          <span className="text-[10.5px] text-ag-textMuted truncate">
            {LEARNING_MODE_OPTIONS.find((opt) => opt.id === memoryLearningMode)?.title}
          </span>
        </div>
        <div
          role="group"
          aria-label={t('memory.learningMode.label')}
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
              {t('memory.reflection.label')}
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
            {t('memory.reflection.antigravityNotice')}
          </div>
        )}

        <div className="flex flex-col sm:flex-row sm:items-center gap-2">
          <select
            aria-label={t('memory.reflection.providerAriaLabel')}
            value={reflectionProvider}
            onChange={(e) => handleReflectionProviderChange(e.target.value)}
            disabled={isSavingMemorySettings}
            className="rounded-xl border border-ag-border bg-ag-panel px-2.5 py-1.5 text-xs text-ag-textPrimary outline-none focus:border-ag-primary sm:min-w-[200px]"
          >
            <option value="">{t('memory.reflection.followActiveDefault')}</option>
            {eligibleReflectionProviders.map((p) => (
              <option key={p.id} value={p.id}>
                {`${p.icon} ${p.name}`}
              </option>
            ))}
          </select>

          {reflectionProvider && (
            <div className="flex flex-1 items-center gap-1.5 min-w-0">
              <SearchableModelSelect
                ariaLabel={t('memory.reflection.modelAriaLabel')}
                value={reflectionModel}
                models={modelsForReflectionProvider}
                onChange={(nextModel) => {
                  setReflectionModel(nextModel);
                  setReflectionFeedback(null);
                }}
                disabled={isSavingMemorySettings}
                placeholder={selectedReflectionProviderCfg?.defaultModel || t('memory.reflection.modelPlaceholder')}
              />

              <button
                type="button"
                title={t('memory.reflection.refreshModelsTitle')}
                aria-label={t('memory.reflection.refreshModelsAriaLabel')}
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
            {t('memory.reflection.saveButton')}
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
          {t('memory.views.memories')}
        </button>
        <button
          type="button"
          onClick={() => {
            archiveActiveEditIfDirty();
            setEditingId(null);
            setActiveView('episodes');
          }}
          className={`rounded-lg px-3 py-1 text-xs font-medium transition-colors cursor-pointer ${
            activeView === 'episodes'
              ? 'bg-ag-panel text-ag-primary shadow-soft font-semibold'
              : 'text-ag-textMuted hover:text-ag-textPrimary'
          }`}
        >
          {t('memory.views.episodes')}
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
                placeholder={t('memory.episodes.searchPlaceholder')}
                className="w-full rounded-xl border border-ag-border bg-ag-panel pl-9 pr-3 py-1.5 text-xs text-ag-textPrimary placeholder-ag-textMuted outline-none focus:border-ag-primary"
              />
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="submit"
                disabled={isSearchingEpisodes || !episodeQuery.trim()}
                className="rounded-xl bg-ag-primary px-3.5 py-1.5 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
              >
                {isSearchingEpisodes ? t('memory.episodes.searchingButton') : t('memory.episodes.searchButton')}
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
                  {t('memory.episodes.clearButton')}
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
                  ? t('memory.episodes.searchingEmpty')
                  : t('memory.episodes.idleEmpty')}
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
                        {ep.role === 'user' ? t('memory.episodes.roleUser') : t('memory.episodes.roleAssistant')}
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
              { id: 'all', label: t('memory.filters.all') },
              { id: 'workspace', label: t('memory.filters.workspace') },
              { id: 'global', label: t('memory.filters.global') },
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
          aria-label={t('memory.filters.categoryAriaLabel')}
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value as MemoryCategory | '')}
          className="rounded-xl border border-ag-border bg-ag-panel px-3 py-1.5 text-xs text-ag-textPrimary outline-none focus:border-ag-primary cursor-pointer"
        >
          <option value="">{t('memory.filters.allCategories')}</option>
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
            placeholder={t('memory.filters.searchPlaceholder')}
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
          <span>{t('memory.filters.pinnedOnly')}</span>
        </button>
      </div>

      {/* Error Banner */}
      {memoryError && (
        <div className="rounded-2xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700">
          {memoryError}
        </div>
      )}

      {/* Create Form Panel */}
      {isCreateFormOpen && (
        <form
          onSubmit={handleCreateSubmit}
          className="rounded-2xl border border-ag-primary/40 bg-ag-sidebar/40 p-4 space-y-3.5"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-ag-textPrimary">
              {t('memory.form.createTitle')}
            </span>
            <button
              type="button"
              onClick={closeCreateForm}
              aria-label={t('memory.form.closeAriaLabel')}
              className="rounded-lg p-1 text-ag-textMuted hover:bg-ag-panel hover:text-ag-textPrimary cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <MemoryFormFields
            idPrefix="memory-create"
            formState={createFormState}
            onChange={setCreateFormState}
            categoryLabels={CATEGORY_LABELS}
            t={t}
          />

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-1">
            <label className="inline-flex items-center space-x-2 cursor-pointer text-xs text-ag-textPrimary">
              <input
                type="checkbox"
                checked={createFormState.pinned}
                onChange={(e) =>
                  setCreateFormState((prev) => ({ ...prev, pinned: e.target.checked }))
                }
                className="rounded border-ag-border text-ag-primary focus:ring-ag-primary"
              />
              <span>{t('memory.form.pinCheckbox')}</span>
            </label>

            <div className="flex items-center space-x-2 justify-end">
              <button
                type="button"
                onClick={closeCreateForm}
                className="rounded-xl border border-ag-border bg-ag-panel px-3.5 py-1.5 text-xs font-medium text-ag-textSecondary hover:text-ag-textPrimary cursor-pointer"
              >
                {t('memory.form.cancel')}
              </button>
              <button
                type="submit"
                disabled={
                  isSubmitting || !createFormState.title.trim() || !createFormState.content.trim()
                }
                className="inline-flex items-center space-x-1.5 rounded-xl bg-ag-primary px-4 py-1.5 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
              >
                <Check className="h-3.5 w-3.5" />
                <span>{t('memory.form.createMemory')}</span>
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Draft Preserved Reminder Banner */}
      {draftNotice && (
        <div className="flex items-center justify-between gap-2 rounded-2xl border border-amber-200 bg-amber-50/80 px-3.5 py-2 text-xs text-amber-800">
          <span>
            {t('memory.inlineEdit.draftPreservedNotice', { title: draftNotice.title })}
          </span>
          <button
            type="button"
            aria-label={t('memory.inlineEdit.dismissDraftNoticeAriaLabel')}
            onClick={() => setDraftNotice(null)}
            className="rounded-lg p-1 text-amber-700 hover:bg-amber-100 cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Memory List */}
      {memories.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-ag-border bg-ag-sidebar/20 p-8 text-center text-ag-textMuted space-y-2">
          <Brain className="h-6 w-6 mx-auto text-ag-textMuted" />
          <p className="text-xs">
            {isLoadingMemories ? t('memory.list.loading') : t('memory.list.empty')}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {memories.map((item) => {
            const isDeletingThis = confirmDeleteId === item.id;
            const isBusy = busyMemoryIds.has(item.id);
            const isEditingThis = editingId === item.id;
            const hasDraft = Boolean(draftsById[item.id]);
            return (
              <div
                key={item.id}
                data-testid={`memory-card-${item.id}`}
                className={`rounded-2xl border p-4 transition-all space-y-2.5 ${
                  isEditingThis
                    ? 'border-ag-primary/50 bg-ag-sidebar/40 shadow-soft'
                    : item.pinned
                      ? 'border-amber-300/80 bg-ag-panel shadow-soft'
                      : 'border-ag-border bg-ag-panel hover:border-ag-primary/40'
                }`}
              >
                {isEditingThis ? (
                  <form
                    onSubmit={(e) => void handleInlineSubmit(e, item)}
                    className="space-y-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-semibold text-ag-textPrimary">
                          {t('memory.form.editTitle')}
                        </span>
                        {isEditFormDirty(item, editFormState) && (
                          <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-700">
                            {t('memory.inlineEdit.unsavedBadge')}
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => cancelInlineEdit(item.id)}
                        aria-label={t('memory.form.closeAriaLabel')}
                        className="rounded-lg p-1 text-ag-textMuted hover:bg-ag-panel hover:text-ag-textPrimary cursor-pointer"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>

                    <MemoryFormFields
                      idPrefix={`memory-inline-${item.id}`}
                      formState={editFormState}
                      onChange={handleInlineFormChange}
                      categoryLabels={CATEGORY_LABELS}
                      t={t}
                    />

                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-1">
                      <label className="inline-flex items-center space-x-2 cursor-pointer text-xs text-ag-textPrimary">
                        <input
                          type="checkbox"
                          checked={editFormState.pinned}
                          onChange={(e) =>
                            handleInlineFormChange((prev) => ({
                              ...prev,
                              pinned: e.target.checked,
                            }))
                          }
                          className="rounded border-ag-border text-ag-primary focus:ring-ag-primary"
                        />
                        <span>{t('memory.form.pinCheckbox')}</span>
                      </label>

                      <div className="flex items-center space-x-2 justify-end">
                        <button
                          type="button"
                          onClick={() => cancelInlineEdit(item.id)}
                          className="rounded-xl border border-ag-border bg-ag-panel px-3.5 py-1.5 text-xs font-medium text-ag-textSecondary hover:text-ag-textPrimary cursor-pointer"
                        >
                          {t('memory.form.cancel')}
                        </button>
                        <button
                          type="submit"
                          disabled={
                            isSubmitting ||
                            !editFormState.title.trim() ||
                            !editFormState.content.trim()
                          }
                          className="inline-flex items-center space-x-1.5 rounded-xl bg-ag-primary px-4 py-1.5 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
                        >
                          <Check className="h-3.5 w-3.5" />
                          <span>{t('memory.form.saveChanges')}</span>
                        </button>
                      </div>
                    </div>
                  </form>
                ) : (
                  <>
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
                        <span>{item.scope === 'global' ? t('memory.card.scopeGlobal') : t('memory.card.scopeWorkspace')}</span>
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
                          <span>{t('memory.card.pinnedBadge')}</span>
                        </span>
                      )}

                      {hasDraft && (
                        <span className="rounded-md border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-700">
                          {t('memory.inlineEdit.draftBadge')}
                        </span>
                      )}
                    </div>

                    <h4 className="text-xs font-semibold text-ag-textPrimary break-words">
                      {item.title}
                    </h4>
                  </div>

                  {/* Card Actions */}
                  <div className="flex items-center space-x-1 shrink-0">
                    {hasDraft && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => discardDraft(item.id)}
                        className="rounded-lg border border-amber-200 bg-amber-50 px-2 py-1 text-[10.5px] font-medium text-amber-700 hover:bg-amber-100 transition-colors cursor-pointer disabled:opacity-50"
                      >
                        {t('memory.inlineEdit.discardDraft')}
                      </button>
                    )}

                    <button
                      type="button"
                      aria-label={item.pinned ? t('memory.card.unpinAriaLabel') : t('memory.card.pinAriaLabel')}
                      title={item.pinned ? t('memory.card.unpinAriaLabel') : t('memory.card.pinAriaLabel')}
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
                      aria-label={t('memory.card.editAriaLabel')}
                      title={t('memory.card.editAriaLabel')}
                      disabled={isBusy}
                      onClick={() => openInlineEdit(item)}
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
                          {t('memory.card.confirmDelete')}
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => setConfirmDeleteId(null)}
                          className="rounded-lg border border-ag-border bg-ag-panel px-2 py-1 text-[10.5px] text-ag-textSecondary hover:text-ag-textPrimary cursor-pointer disabled:opacity-50"
                        >
                          {t('memory.card.cancelDelete')}
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        aria-label={t('memory.card.deleteAriaLabel')}
                        title={t('memory.card.deleteAriaLabel')}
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
                        {item.staleReason || t('memory.staleness.defaultReason')}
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
                      <span>{t('memory.staleness.verifyButton')}</span>
                    </button>
                  </div>
                )}

                {/* Trigger Condition */}
                {item.triggerCondition && (
                  <div className="rounded-xl border border-ag-border bg-ag-sidebar/40 px-2.5 py-1.5 text-[11px] text-ag-textSecondary">
                    <span className="font-semibold text-ag-textPrimary">{t('memory.card.triggerPrefix')}</span>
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
                    <span>{t('memory.card.accessCount', { count: item.accessCount })}</span>
                    <span>{t('memory.card.updatedAt', { time: formatTimestamp(item.updatedAt) })}</span>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {item.promotedTo ? (
                      <span className="inline-flex items-center space-x-1 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-medium text-emerald-700">
                        <CheckCircle2 className="h-2.5 w-2.5" />
                        <span>{t('memory.card.promotedBadge', { path: item.promotedTo })}</span>
                      </span>
                    ) : (
                      <>
                        {item.accessCount >= 3 && (
                          <span className="inline-flex items-center space-x-1 rounded-md border border-violet-200 bg-violet-50 px-1.5 py-0.5 text-[10px] font-semibold text-violet-700">
                            <Sparkles className="h-2.5 w-2.5" />
                            <span>{t('memory.card.suggestPromote')}</span>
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
                          <span>{t('memory.card.promoteRule')}</span>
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
                          <span>{t('memory.card.promoteSkill')}</span>
                        </button>
                      </>
                    )}
                  </div>
                </div>
                  </>
                )}
              </div>
            );
          })}
          {memories.length < memoryTotal && (
            <div className="flex items-center justify-between gap-2 rounded-2xl border border-ag-border bg-ag-sidebar/30 px-3.5 py-2 text-xs text-ag-textSecondary">
              <span>
                {t('memory.list.showing', { shown: memories.length, total: memoryTotal })}
              </span>
              <button
                type="button"
                onClick={handleLoadMore}
                disabled={isLoadingMemories}
                className="rounded-xl border border-ag-border bg-ag-panel px-3 py-1 text-xs font-medium text-ag-textPrimary hover:border-ag-primary/40 hover:text-ag-primary disabled:opacity-50 cursor-pointer"
              >
                {isLoadingMemories ? t('memory.list.loadingMore') : t('memory.list.loadMore')}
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
