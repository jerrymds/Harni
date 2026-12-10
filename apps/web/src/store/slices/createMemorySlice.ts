import type { StateCreator } from 'zustand';
import type {
  CreateMemoryInput,
  EpisodicRecallItem,
  MemoryEmbeddingProvider,
  MemoryEmbeddingPublicConfig,
  MemoryItem,
  MemoryLearningMode,
  MemoryListResponse,
  MemoryPromoteResult,
  MemoryPromoteTarget,
  MemoryReflectionModelConfig,
  MemorySettingsResponse,
  MemoryStalenessReport,
  MemoryStats,
  UpdateMemoryInput,
} from '@harni/types';
import type { AgentStoreState, MemorySlice } from '../types.js';
import { apiFetch } from '../utils.js';
import { t } from '../../i18n/index.js';

const INITIAL_MEMORY_STATS: MemoryStats = {
  total: 0,
  globalCount: 0,
  workspaceCount: 0,
  pinnedCount: 0,
};

const INITIAL_EMBEDDING_CONFIG: MemoryEmbeddingPublicConfig = {
  enabled: false,
  provider: 'ollama',
  baseURL: 'http://127.0.0.1:11434/v1',
  model: 'nomic-embed-text',
  hasApiKey: false,
};

function resolveActiveWorkspaceRoot(state: AgentStoreState): string | undefined {
  const currentSession = state.sessions.find((s) => s.id === state.currentSessionId);
  const activeFolder =
    state.folders.find((f) => f.id === currentSession?.folderId) ||
    state.folders.find((f) => f.id === state.activeFolderId);
  const candidate = activeFolder?.path || state.workspaceInfo?.rootPath;
  return candidate && candidate.trim() ? candidate.trim() : undefined;
}

async function readApiErrorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const data = (await res.json()) as { error?: unknown };
    if (typeof data?.error === 'string' && data.error.trim()) {
      return data.error;
    }
  } catch {
    // ignore non-JSON error body
  }
  return fallback;
}

function adjustStatsForUpsert(
  stats: MemoryStats,
  nextItem: MemoryItem,
  prevItem?: MemoryItem,
): MemoryStats {
  if (!prevItem) {
    return {
      total: stats.total + 1,
      globalCount: stats.globalCount + (nextItem.scope === 'global' ? 1 : 0),
      workspaceCount: stats.workspaceCount + (nextItem.scope === 'workspace' ? 1 : 0),
      pinnedCount: stats.pinnedCount + (nextItem.pinned ? 1 : 0),
    };
  }

  let globalDelta = 0;
  let workspaceDelta = 0;
  if (prevItem.scope !== nextItem.scope) {
    if (nextItem.scope === 'global') {
      globalDelta = 1;
      workspaceDelta = -1;
    } else {
      globalDelta = -1;
      workspaceDelta = 1;
    }
  }

  let pinnedDelta = 0;
  if (prevItem.pinned !== nextItem.pinned) {
    pinnedDelta = nextItem.pinned ? 1 : -1;
  }

  return {
    total: stats.total,
    globalCount: Math.max(0, stats.globalCount + globalDelta),
    workspaceCount: Math.max(0, stats.workspaceCount + workspaceDelta),
    pinnedCount: Math.max(0, stats.pinnedCount + pinnedDelta),
  };
}

function adjustStatsForDelete(stats: MemoryStats, removedItem?: MemoryItem): MemoryStats {
  if (!removedItem) {
    return {
      ...stats,
      total: Math.max(0, stats.total - 1),
    };
  }
  return {
    total: Math.max(0, stats.total - 1),
    globalCount: Math.max(0, stats.globalCount - (removedItem.scope === 'global' ? 1 : 0)),
    workspaceCount: Math.max(0, stats.workspaceCount - (removedItem.scope === 'workspace' ? 1 : 0)),
    pinnedCount: Math.max(0, stats.pinnedCount - (removedItem.pinned ? 1 : 0)),
  };
}

export const createMemorySlice: StateCreator<AgentStoreState, [], [], MemorySlice> = (set, get) => ({
  memories: [],
  memoryTotal: 0,
  memoryStats: { ...INITIAL_MEMORY_STATS },
  isLoadingMemories: false,
  memoryError: null,
  memoryLearningMode: 'auto',
  isSavingMemorySettings: false,
  memoryEmbeddingConfig: { ...INITIAL_EMBEDDING_CONFIG },
  memoryReflectionModel: {},
  isCheckingStaleness: false,
  isReindexingEmbeddings: false,
  lastStalenessReport: null,
  recentLearnedMemories: [],
  memoryEpisodes: [],
  isSearchingEpisodes: false,

  fetchMemories: async (filters) => {
    set({ isLoadingMemories: true, memoryError: null });
    try {
      const params = new URLSearchParams();
      if (filters?.query?.trim()) {
        params.set('q', filters.query.trim());
      }
      if (filters?.scope) {
        params.set('scope', filters.scope);
      }
      if (filters?.category) {
        params.set('category', filters.category);
      }
      if (filters?.pinnedOnly) {
        params.set('pinned', 'true');
      }
      if (typeof filters?.offset === 'number' && filters.offset > 0) {
        params.set('offset', String(filters.offset));
      }
      if (typeof filters?.limit === 'number' && filters.limit > 0) {
        params.set('limit', String(filters.limit));
      }
      const workspaceRoot = filters?.workspaceRoot?.trim() || resolveActiveWorkspaceRoot(get());
      if (workspaceRoot) {
        params.set('workspaceRoot', workspaceRoot);
      }

      const qs = params.toString();
      const res = await apiFetch(qs ? `/api/memories?${qs}` : '/api/memories');
      if (!res.ok) {
        const message = await readApiErrorMessage(res, t('notifications.memory.fetchFailed', { status: res.status }));
        set({ memoryError: message });
        return;
      }

      const data = (await res.json()) as MemoryListResponse;
      const incoming = Array.isArray(data.memories) ? data.memories : [];
      const nextTotal = typeof data.total === 'number' ? data.total : incoming.length;

      set((state) => {
        if (filters?.append) {
          const existingIds = new Set(state.memories.map((m) => m.id));
          const appended = incoming.filter((m) => !existingIds.has(m.id));
          return {
            memories: [...state.memories, ...appended],
            memoryTotal: nextTotal,
            memoryStats: data.stats ?? { ...INITIAL_MEMORY_STATS },
            memoryError: null,
          };
        }
        return {
          memories: incoming,
          memoryTotal: nextTotal,
          memoryStats: data.stats ?? { ...INITIAL_MEMORY_STATS },
          memoryError: null,
        };
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : t('notifications.memory.fetchError');
      set({ memoryError: message });
    } finally {
      set({ isLoadingMemories: false });
    }
  },

  createMemory: async (input) => {
    set({ memoryError: null });
    try {
      const activeWorkspaceRoot = resolveActiveWorkspaceRoot(get());
      const payload: CreateMemoryInput = {
        ...input,
        ...(input.scope !== 'global' && !input.workspaceRoot && activeWorkspaceRoot
          ? { workspaceRoot: activeWorkspaceRoot }
          : {}),
      };

      const res = await apiFetch('/api/memories', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const message = await readApiErrorMessage(res, t('notifications.memory.createFailedStatus', { status: res.status }));
        set({ memoryError: message });
        return null;
      }

      const data = (await res.json()) as { memory: MemoryItem };
      const created = data.memory;
      set((state) => {
        const existing = state.memories.find((m) => m.id === created.id);
        const nextMemories = existing
          ? state.memories.map((m) => (m.id === created.id ? created : m))
          : [created, ...state.memories];
        return {
          memories: nextMemories,
          memoryTotal: existing ? state.memoryTotal : state.memoryTotal + 1,
          memoryStats: adjustStatsForUpsert(state.memoryStats, created, existing),
          memoryError: null,
        };
      });
      return created;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : t('notifications.memory.createFailed');
      set({ memoryError: message });
      return null;
    }
  },

  updateMemory: async (id, patch) => {
    set({ memoryError: null });
    try {
      const activeWorkspaceRoot = resolveActiveWorkspaceRoot(get());
      const payload: UpdateMemoryInput = {
        ...patch,
        ...(patch.scope === 'workspace' && !patch.workspaceRoot && activeWorkspaceRoot
          ? { workspaceRoot: activeWorkspaceRoot }
          : {}),
      };

      const res = await apiFetch(`/api/memories/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const message = await readApiErrorMessage(res, t('notifications.memory.updateFailedStatus', { status: res.status }));
        set({ memoryError: message });
        return null;
      }

      const data = (await res.json()) as { memory: MemoryItem };
      const updated = data.memory;
      set((state) => {
        const existing = state.memories.find((m) => m.id === id);
        return {
          memories: state.memories.map((m) => (m.id === id ? updated : m)),
          memoryStats: adjustStatsForUpsert(state.memoryStats, updated, existing),
          memoryError: null,
        };
      });
      return updated;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : t('notifications.memory.updateFailed');
      set({ memoryError: message });
      return null;
    }
  },

  deleteMemory: async (id) => {
    set({ memoryError: null });
    try {
      const res = await apiFetch(`/api/memories/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });

      if (!res.ok) {
        const message = await readApiErrorMessage(res, t('notifications.memory.deleteFailedStatus', { status: res.status }));
        set({ memoryError: message });
        return false;
      }

      set((state) => {
        const existing = state.memories.find((m) => m.id === id);
        return {
          memories: state.memories.filter((m) => m.id !== id),
          memoryTotal: Math.max(0, state.memoryTotal - 1),
          memoryStats: adjustStatsForDelete(state.memoryStats, existing),
          memoryError: null,
        };
      });
      return true;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : t('notifications.memory.deleteFailed');
      set({ memoryError: message });
      return false;
    }
  },

  togglePinMemory: async (id, pinned) => {
    return get().updateMemory(id, { pinned });
  },

  fetchMemorySettings: async () => {
    try {
      const res = await apiFetch('/api/memories/settings');
      if (!res.ok) return;
      const data = (await res.json()) as Partial<MemorySettingsResponse>;
      const updates: Partial<MemorySlice> = {};
      if (
        data.learningMode === 'manual' ||
        data.learningMode === 'light' ||
        data.learningMode === 'auto'
      ) {
        updates.memoryLearningMode = data.learningMode;
      }
      if (data.embedding) {
        updates.memoryEmbeddingConfig = data.embedding;
      }
      if (data.reflectionModel) {
        updates.memoryReflectionModel = data.reflectionModel;
      }
      if (Object.keys(updates).length > 0) {
        set(updates);
      }
    } catch {
      // ignore transient settings fetch errors
    }
  },

  setMemoryLearningMode: async (mode: MemoryLearningMode) => {
    set({ isSavingMemorySettings: true, memoryError: null });
    try {
      const res = await apiFetch('/api/memories/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ learningMode: mode }),
      });

      if (!res.ok) {
        const message = await readApiErrorMessage(res, t('notifications.memory.saveLearningModeFailedStatus', { status: res.status }));
        set({ memoryError: message });
        return false;
      }

      const data = (await res.json()) as Partial<MemorySettingsResponse>;
      const resolvedMode =
        data.learningMode === 'manual' ||
        data.learningMode === 'light' ||
        data.learningMode === 'auto'
          ? data.learningMode
          : mode;
      set({
        memoryLearningMode: resolvedMode,
        ...(data.embedding ? { memoryEmbeddingConfig: data.embedding } : {}),
        ...(data.reflectionModel ? { memoryReflectionModel: data.reflectionModel } : {}),
        memoryError: null,
      });
      return true;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : t('notifications.memory.saveLearningModeFailed');
      set({ memoryError: message });
      return false;
    } finally {
      set({ isSavingMemorySettings: false });
    }
  },

  updateMemoryEmbeddingConfig: async (config: {
    enabled: boolean;
    provider: MemoryEmbeddingProvider;
    baseURL: string;
    model: string;
    apiKey?: string;
  }) => {
    set({ isSavingMemorySettings: true, memoryError: null });
    try {
      const res = await apiFetch('/api/memories/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ embedding: config }),
      });

      if (!res.ok) {
        const message = await readApiErrorMessage(res, t('notifications.memory.saveEmbeddingFailedStatus', { status: res.status }));
        set({ memoryError: message });
        return false;
      }

      const data = (await res.json()) as Partial<MemorySettingsResponse>;
      set((state) => ({
        memoryEmbeddingConfig: data.embedding ?? {
          enabled: config.enabled,
          provider: config.provider,
          baseURL: config.baseURL,
          model: config.model,
          hasApiKey:
            typeof config.apiKey === 'string'
              ? config.apiKey !== ''
              : state.memoryEmbeddingConfig.hasApiKey,
        },
        ...(data.reflectionModel ? { memoryReflectionModel: data.reflectionModel } : {}),
        memoryError: null,
      }));
      return true;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : t('notifications.memory.saveEmbeddingFailed');
      set({ memoryError: message });
      return false;
    } finally {
      set({ isSavingMemorySettings: false });
    }
  },

  updateMemoryReflectionModel: async (config: MemoryReflectionModelConfig) => {
    set({ isSavingMemorySettings: true, memoryError: null });
    try {
      const res = await apiFetch('/api/memories/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reflectionModel: config }),
      });

      if (!res.ok) {
        const message = await readApiErrorMessage(res, t('notifications.memory.saveReflectionModelFailedStatus', { status: res.status }));
        set({ memoryError: message });
        return false;
      }

      const data = (await res.json()) as Partial<MemorySettingsResponse>;
      set({
        memoryReflectionModel: data.reflectionModel ?? config,
        ...(data.embedding ? { memoryEmbeddingConfig: data.embedding } : {}),
        memoryError: null,
      });
      return true;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : t('notifications.memory.saveReflectionModelFailed');
      set({ memoryError: message });
      return false;
    } finally {
      set({ isSavingMemorySettings: false });
    }
  },

  reindexMemoryEmbeddings: async () => {
    set({ isReindexingEmbeddings: true, memoryError: null });
    try {
      const workspaceRoot = resolveActiveWorkspaceRoot(get());
      const res = await apiFetch('/api/memories/reindex-embeddings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(workspaceRoot ? { workspaceRoot } : {}),
      });

      if (!res.ok) {
        const message = await readApiErrorMessage(res, t('notifications.memory.reindexFailedStatus', { status: res.status }));
        set({ memoryError: message });
        return null;
      }

      const result = (await res.json()) as { indexedCount: number; failedCount: number };
      return result;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : t('notifications.memory.reindexFailed');
      set({ memoryError: message });
      return null;
    } finally {
      set({ isReindexingEmbeddings: false });
    }
  },

  checkMemoryStaleness: async () => {
    set({ isCheckingStaleness: true, memoryError: null });
    try {
      const workspaceRoot = resolveActiveWorkspaceRoot(get());
      const res = await apiFetch('/api/memories/check-staleness', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(workspaceRoot ? { workspaceRoot } : {}),
      });

      if (!res.ok) {
        const message = await readApiErrorMessage(res, t('notifications.memory.checkStalenessFailedStatus', { status: res.status }));
        set({ memoryError: message });
        return null;
      }

      const report = (await res.json()) as MemoryStalenessReport;
      const staleSet = new Set(report.staleIds);
      set((state) => ({
        lastStalenessReport: report,
        memories:
          staleSet.size > 0
            ? state.memories.map((m) => (staleSet.has(m.id) ? { ...m, stale: true } : m))
            : state.memories,
        memoryError: null,
      }));
      await get().fetchMemories();
      return report;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : t('notifications.memory.checkStalenessFailed');
      set({ memoryError: message });
      return null;
    } finally {
      set({ isCheckingStaleness: false });
    }
  },

  verifyMemory: async (id: string) => {
    set({ memoryError: null });
    try {
      const workspaceRoot = resolveActiveWorkspaceRoot(get());
      const res = await apiFetch(`/api/memories/${encodeURIComponent(id)}/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(workspaceRoot ? { workspaceRoot } : {}),
      });

      if (!res.ok) {
        const message = await readApiErrorMessage(res, t('notifications.memory.verifyFailedStatus', { status: res.status }));
        set({ memoryError: message });
        return null;
      }

      const data = (await res.json()) as { memory: MemoryItem };
      const updated = data.memory;
      set((state) => ({
        memories: state.memories.map((m) => (m.id === id ? updated : m)),
        memoryError: null,
      }));
      return updated;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : t('notifications.memory.verifyFailed');
      set({ memoryError: message });
      return null;
    }
  },

  promoteMemory: async (id: string, target: MemoryPromoteTarget) => {
    set({ memoryError: null });
    try {
      const workspaceRoot = resolveActiveWorkspaceRoot(get());
      const res = await apiFetch(`/api/memories/${encodeURIComponent(id)}/promote`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          target,
          ...(workspaceRoot ? { workspaceRoot } : {}),
        }),
      });

      if (!res.ok) {
        const message = await readApiErrorMessage(res, t('notifications.memory.promoteFailedStatus', { status: res.status }));
        set({ memoryError: message });
        return null;
      }

      const result = (await res.json()) as MemoryPromoteResult;
      set((state) => ({
        memories: state.memories.map((m) => (m.id === id ? result.memory : m)),
        memoryError: null,
      }));
      return result;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : t('notifications.memory.promoteFailed');
      set({ memoryError: message });
      return null;
    }
  },

  handleMemoryLearned: (payload) => {
    const incoming = Array.isArray(payload?.memories)
      ? payload.memories.filter(
          (m) => Boolean(m && typeof m.id === 'string' && typeof m.title === 'string'),
        )
      : [];
    if (incoming.length === 0) return;

    const now = Date.now();
    let hasSummaryOnly = false;

    set((state) => {
      const activeRoot = resolveActiveWorkspaceRoot(state);
      let nextMemories = [...state.memories];
      let nextStats = state.memoryStats;

      for (const rawItem of incoming) {
        const isFullItem =
          'content' in rawItem &&
          typeof rawItem.content === 'string' &&
          'tags' in rawItem &&
          Array.isArray(rawItem.tags);
        if (!isFullItem) {
          hasSummaryOnly = true;
          continue;
        }

        const item = rawItem as MemoryItem;
        const matchesWorkspace =
          item.scope === 'global' ||
          !activeRoot ||
          !item.workspaceRoot ||
          item.workspaceRoot.toLowerCase() === activeRoot.toLowerCase();
        if (!matchesWorkspace) continue;

        const existingIndex = nextMemories.findIndex((m) => m.id === item.id);
        const prevItem = existingIndex >= 0 ? nextMemories[existingIndex] : undefined;
        if (existingIndex >= 0) {
          nextMemories[existingIndex] = item;
        } else {
          nextMemories = [item, ...nextMemories];
        }
        nextStats = adjustStatsForUpsert(nextStats, item, prevItem);
      }

      const newEntries = incoming.map((item) => ({
        id: item.id,
        title: item.title,
        category: item.category,
        scope: item.scope,
        source: item.source,
        receivedAt: now,
      }));
      const seen = new Set<string>();
      const mergedRecent = [...newEntries, ...state.recentLearnedMemories].filter((entry) => {
        if (seen.has(entry.id)) return false;
        seen.add(entry.id);
        return true;
      });

      return {
        memories: nextMemories,
        memoryStats: nextStats,
        recentLearnedMemories: mergedRecent.slice(0, 5),
      };
    });

    if (hasSummaryOnly && get().memories.length > 0) {
      void get().fetchMemories();
    }
  },

  dismissRecentLearnedMemories: () => {
    set({ recentLearnedMemories: [] });
  },

  searchMemoryEpisodes: async (query: string) => {
    const trimmed = query.trim();
    if (!trimmed) {
      set({ memoryEpisodes: [] });
      return;
    }

    set({ isSearchingEpisodes: true, memoryError: null });
    try {
      const params = new URLSearchParams({
        q: trimmed,
        limit: '10',
      });
      const workspaceRoot = resolveActiveWorkspaceRoot(get());
      if (workspaceRoot) {
        params.set('workspaceRoot', workspaceRoot);
      }

      const res = await apiFetch(`/api/memories/episodes?${params.toString()}`);
      if (!res.ok) {
        const message = await readApiErrorMessage(res, t('notifications.memory.searchEpisodesFailedStatus', { status: res.status }));
        set({ memoryError: message });
        return;
      }

      const data = (await res.json()) as { episodes?: EpisodicRecallItem[] };
      set({
        memoryEpisodes: Array.isArray(data.episodes) ? data.episodes : [],
        memoryError: null,
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : t('notifications.memory.searchEpisodesFailed');
      set({ memoryError: message });
    } finally {
      set({ isSearchingEpisodes: false });
    }
  },

  clearMemoryEpisodes: () => {
    set({ memoryEpisodes: [] });
  },
});
