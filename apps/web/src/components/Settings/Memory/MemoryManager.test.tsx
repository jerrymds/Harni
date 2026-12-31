import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import type {
  MemoryItem,
  MemoryListResponse,
  MemoryPromoteResult,
  MemoryStalenessReport,
} from '@harni/types';
import { MemoryManager } from './MemoryManager.js';
import { useAgentStore } from '../../../store/useAgentStore.js';

const MOCK_MEMORIES: MemoryItem[] = [
  {
    id: 'mem_global_1',
    scope: 'global',
    category: 'preference',
    title: 'Always use ESM .js extensions',
    content: 'Use .js extensions on relative TypeScript imports.',
    tags: ['typescript', 'esm'],
    relatedFiles: ['tsconfig.json'],
    pinned: true,
    confidence: 0.95,
    source: 'explicit_tool',
    accessCount: 4,
    createdAt: 1700000000000,
    updatedAt: 1700000100000,
  },
  {
    id: 'mem_ws_1',
    scope: 'workspace',
    workspaceRoot: '/repo/harni',
    workspaceKey: 'abc123',
    category: 'pitfall',
    title: 'SQLite cleanup on Windows',
    content: 'Close DB connections before deleting temp directories.',
    triggerCondition: 'When Vitest cleanup fails with EBUSY',
    tags: ['sqlite', 'windows'],
    relatedFiles: ['apps/server/src/services/dbService.ts'],
    pinned: false,
    confidence: 0.9,
    source: 'user_ui',
    accessCount: 2,
    createdAt: 1700000000000,
    updatedAt: 1700000200000,
  },
];

const MOCK_LIST_RESPONSE: MemoryListResponse = {
  memories: MOCK_MEMORIES,
  total: 2,
  stats: {
    total: 2,
    globalCount: 1,
    workspaceCount: 1,
    pinnedCount: 1,
  },
};

const originalActions = {
  fetchMemories: useAgentStore.getState().fetchMemories,
  createMemory: useAgentStore.getState().createMemory,
  updateMemory: useAgentStore.getState().updateMemory,
  deleteMemory: useAgentStore.getState().deleteMemory,
  togglePinMemory: useAgentStore.getState().togglePinMemory,
  fetchMemorySettings: useAgentStore.getState().fetchMemorySettings,
  setMemoryLearningMode: useAgentStore.getState().setMemoryLearningMode,
  updateMemoryEmbeddingConfig: useAgentStore.getState().updateMemoryEmbeddingConfig,
  updateMemoryReflectionModel: useAgentStore.getState().updateMemoryReflectionModel,
  reindexMemoryEmbeddings: useAgentStore.getState().reindexMemoryEmbeddings,
  checkMemoryStaleness: useAgentStore.getState().checkMemoryStaleness,
  verifyMemory: useAgentStore.getState().verifyMemory,
  promoteMemory: useAgentStore.getState().promoteMemory,
  handleMemoryLearned: useAgentStore.getState().handleMemoryLearned,
  dismissRecentLearnedMemories: useAgentStore.getState().dismissRecentLearnedMemories,
  searchMemoryEpisodes: useAgentStore.getState().searchMemoryEpisodes,
  clearMemoryEpisodes: useAgentStore.getState().clearMemoryEpisodes,
  fetchModels: useAgentStore.getState().fetchModels,
};

const DEFAULT_EMBEDDING_CONFIG = {
  enabled: false,
  provider: 'ollama' as const,
  baseURL: 'http://127.0.0.1:11434/v1',
  model: 'nomic-embed-text',
  hasApiKey: false,
};

const initialFolders = useAgentStore.getState().folders;
const initialActiveFolderId = useAgentStore.getState().activeFolderId;
const initialWorkspaceInfo = useAgentStore.getState().workspaceInfo;
const initialSelectedProvider = useAgentStore.getState().selectedProvider;
const initialCustomProviders = useAgentStore.getState().customProviders;
const initialCustomProviderName = useAgentStore.getState().customProviderName;
const initialAvailableModels = useAgentStore.getState().availableModels;

function getUrlString(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof Request) return input.url;
  return String(input);
}

function isMemorySettingsUrl(input: RequestInfo | URL): boolean {
  return getUrlString(input).includes('/api/memories/settings');
}

describe('MemoryManager', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
    useAgentStore.setState({
      ...originalActions,
      memories: [],
      memoryTotal: 0,
      memoryStats: { total: 0, globalCount: 0, workspaceCount: 0, pinnedCount: 0 },
      isLoadingMemories: false,
      memoryError: null,
      memoryLearningMode: 'auto',
      isSavingMemorySettings: false,
      memoryEmbeddingConfig: { ...DEFAULT_EMBEDDING_CONFIG },
      memoryReflectionModel: {},
      isCheckingStaleness: false,
      isReindexingEmbeddings: false,
      lastStalenessReport: null,
      recentLearnedMemories: [],
      memoryEpisodes: [],
      isSearchingEpisodes: false,
      selectedProvider: 'cline',
      customProviders: [],
      customProviderName: '',
      availableModels: {},
      folders: [
        {
          id: 'folder_repo',
          name: 'Harni',
          path: '/repo/harni',
          createdAt: 1700000000000,
        },
      ],
      activeFolderId: 'folder_repo',
      workspaceInfo: null,
    });
  });

  afterEach(() => {
    useAgentStore.setState({
      ...originalActions,
      memories: [],
      memoryTotal: 0,
      memoryStats: { total: 0, globalCount: 0, workspaceCount: 0, pinnedCount: 0 },
      isLoadingMemories: false,
      memoryError: null,
      memoryLearningMode: 'auto',
      isSavingMemorySettings: false,
      memoryEmbeddingConfig: { ...DEFAULT_EMBEDDING_CONFIG },
      memoryReflectionModel: {},
      isCheckingStaleness: false,
      isReindexingEmbeddings: false,
      lastStalenessReport: null,
      recentLearnedMemories: [],
      memoryEpisodes: [],
      isSearchingEpisodes: false,
      selectedProvider: initialSelectedProvider,
      customProviders: initialCustomProviders,
      customProviderName: initialCustomProviderName,
      availableModels: initialAvailableModels,
      folders: initialFolders,
      activeFolderId: initialActiveFolderId,
      workspaceInfo: initialWorkspaceInfo,
    });
    vi.restoreAllMocks();
  });

  it('renders memory list and summary stats from GET /api/memories', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (isMemorySettingsUrl(input)) {
        return new Response(JSON.stringify({ learningMode: 'auto' }), { status: 200 });
      }
      return new Response(JSON.stringify(MOCK_LIST_RESPONSE), { status: 200 });
    });

    render(<MemoryManager />);

    await waitFor(() => {
      expect(screen.getByText('Always use ESM .js extensions')).toBeInTheDocument();
    });

    expect(screen.getByText('SQLite cleanup on Windows')).toBeInTheDocument();
    expect(screen.getByText('總計 2')).toBeInTheDocument();
    expect(screen.getByText('全域 1')).toBeInTheDocument();
    expect(screen.getByText('工作區 1')).toBeInTheDocument();
    expect(screen.getByText('已釘選 1')).toBeInTheDocument();

    expect(screen.getByText('Agent 記住')).toBeInTheDocument();
    expect(screen.getByText('手動建立')).toBeInTheDocument();
    expect(screen.getByText('命中 4 次')).toBeInTheDocument();
    expect(screen.getByText('命中 2 次')).toBeInTheDocument();
    expect(screen.getByText('When Vitest cleanup fails with EBUSY')).toBeInTheDocument();
  });

  it('filters by scope, category, search query, and pinnedOnly via GET /api/memories query params', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (isMemorySettingsUrl(input)) {
        return new Response(JSON.stringify({ learningMode: 'auto' }), { status: 200 });
      }
      return new Response(JSON.stringify(MOCK_LIST_RESPONSE), { status: 200 });
    });

    const getMemoryCalls = () =>
      fetchSpy.mock.calls.filter(([input]) => !isMemorySettingsUrl(input));

    render(<MemoryManager />);

    await waitFor(() => {
      expect(getMemoryCalls()).toHaveLength(1);
    });

    // 1. Scope pill -> 工作區
    fireEvent.click(screen.getByRole('button', { name: '工作區' }));
    await waitFor(() => {
      const memoryCalls = getMemoryCalls();
      const lastCall = memoryCalls[memoryCalls.length - 1];
      const url = new URL(getUrlString(lastCall![0]));
      expect(url.pathname).toBe('/api/memories');
      expect(url.searchParams.get('scope')).toBe('workspace');
      expect(url.searchParams.get('workspaceRoot')).toBe('/repo/harni');
    });

    // 2. Category select -> pitfall
    fireEvent.change(screen.getByLabelText('分類篩選'), { target: { value: 'pitfall' } });
    await waitFor(() => {
      const memoryCalls = getMemoryCalls();
      const lastCall = memoryCalls[memoryCalls.length - 1];
      const url = new URL(getUrlString(lastCall![0]));
      expect(url.searchParams.get('category')).toBe('pitfall');
    });

    // 3. Search input -> sqlite
    fireEvent.change(
      screen.getByPlaceholderText('搜尋記憶標題、內容、標籤或關聯檔案...'),
      { target: { value: 'sqlite' } },
    );
    await waitFor(() => {
      const memoryCalls = getMemoryCalls();
      const lastCall = memoryCalls[memoryCalls.length - 1];
      const url = new URL(getUrlString(lastCall![0]));
      expect(url.searchParams.get('q')).toBe('sqlite');
    });

    // 4. Pinned toggle -> pinned=true
    fireEvent.click(screen.getByRole('button', { name: /僅釘選/ }));
    await waitFor(() => {
      const memoryCalls = getMemoryCalls();
      const lastCall = memoryCalls[memoryCalls.length - 1];
      const url = new URL(getUrlString(lastCall![0]));
      expect(url.searchParams.get('pinned')).toBe('true');
    });
  });

  it('creates a new memory via POST /api/memories and updates list and stats', async () => {
    const createdMemory: MemoryItem = {
      id: 'mem_created_1',
      scope: 'workspace',
      workspaceRoot: '/repo/harni',
      category: 'decision',
      title: 'Use FTS5 unicode61 tokenizer',
      content: 'Tokenize CJK bigrams for Chinese search.',
      triggerCondition: 'Modifying memory search',
      tags: ['fts5', 'search'],
      relatedFiles: ['packages/agent-core/src/memory/memoryTokenizer.ts'],
      pinned: true,
      confidence: 0.9,
      source: 'user_ui',
      accessCount: 0,
      createdAt: 1700000300000,
      updatedAt: 1700000300000,
    };

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (isMemorySettingsUrl(input)) {
        return new Response(JSON.stringify({ learningMode: 'auto' }), { status: 200 });
      }
      const url = getUrlString(input);
      if (init?.method === 'POST' && url.endsWith('/api/memories')) {
        return new Response(JSON.stringify({ memory: createdMemory }), { status: 201 });
      }
      return new Response(JSON.stringify(MOCK_LIST_RESPONSE), { status: 200 });
    });

    render(<MemoryManager />);
    await waitFor(() => {
      expect(screen.getByText('Always use ESM .js extensions')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /\+ 新增記憶/ }));
    fireEvent.change(screen.getByLabelText('標題 *'), {
      target: { value: 'Use FTS5 unicode61 tokenizer' },
    });
    fireEvent.change(screen.getByLabelText('分類 (Category)'), {
      target: { value: 'decision' },
    });
    fireEvent.change(screen.getByLabelText('記憶內容 *'), {
      target: { value: 'Tokenize CJK bigrams for Chinese search.' },
    });
    fireEvent.change(screen.getByLabelText('觸發條件 (選填)'), {
      target: { value: 'Modifying memory search' },
    });
    fireEvent.change(screen.getByLabelText('標籤 (逗號分隔)'), {
      target: { value: 'fts5, search' },
    });
    fireEvent.change(screen.getByLabelText('關聯檔案 (逗號分隔)'), {
      target: { value: 'packages/agent-core/src/memory/memoryTokenizer.ts' },
    });
    fireEvent.click(screen.getByLabelText(/釘選此記憶/));

    fireEvent.click(screen.getByRole('button', { name: '建立記憶' }));

    await waitFor(() => {
      expect(screen.getByText('Use FTS5 unicode61 tokenizer')).toBeInTheDocument();
    });

    const postCall = fetchSpy.mock.calls.find((c) => c[1]?.method === 'POST');
    expect(postCall).toBeDefined();
    const sentBody = JSON.parse(String(postCall![1]?.body));
    expect(sentBody).toMatchObject({
      scope: 'workspace',
      workspaceRoot: '/repo/harni',
      category: 'decision',
      title: 'Use FTS5 unicode61 tokenizer',
      content: 'Tokenize CJK bigrams for Chinese search.',
      triggerCondition: 'Modifying memory search',
      tags: ['fts5', 'search'],
      relatedFiles: ['packages/agent-core/src/memory/memoryTokenizer.ts'],
      pinned: true,
    });

    expect(screen.getByText('總計 3')).toBeInTheDocument();
    expect(screen.getByText('工作區 2')).toBeInTheDocument();
    expect(screen.getByText('已釘選 2')).toBeInTheDocument();
  });

  it('edits a memory and toggles pin via PATCH /api/memories/:id', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (isMemorySettingsUrl(input)) {
        return new Response(JSON.stringify({ learningMode: 'auto' }), { status: 200 });
      }
      const url = getUrlString(input);
      if (init?.method === 'PATCH' && url.includes('/api/memories/mem_ws_1')) {
        const body = JSON.parse(String(init.body));
        const updated: MemoryItem = {
          ...MOCK_MEMORIES[1]!,
          ...body,
          updatedAt: 1700000500000,
        };
        return new Response(JSON.stringify({ memory: updated }), { status: 200 });
      }
      return new Response(JSON.stringify(MOCK_LIST_RESPONSE), { status: 200 });
    });

    render(<MemoryManager />);
    await waitFor(() => {
      expect(screen.getByText('SQLite cleanup on Windows')).toBeInTheDocument();
    });

    // 1. Toggle pin on second card (mem_ws_1)
    const pinBtn = screen.getByRole('button', { name: '釘選記憶' });
    fireEvent.click(pinBtn);

    await waitFor(() => {
      expect(screen.getByText('已釘選 2')).toBeInTheDocument();
    });

    const pinCall = fetchSpy.mock.calls.find((c) => c[1]?.method === 'PATCH');
    expect(pinCall).toBeDefined();
    expect(getUrlString(pinCall![0])).toContain('/api/memories/mem_ws_1');
    expect(JSON.parse(String(pinCall![1]?.body))).toEqual({
      pinned: true,
    });

    // 2. Edit mem_ws_1
    const editButtons = screen.getAllByRole('button', { name: '編輯記憶' });
    fireEvent.click(editButtons[1]!);

    fireEvent.change(screen.getByLabelText('記憶內容 *'), {
      target: { value: 'Updated Windows SQLite guidance.' },
    });
    fireEvent.change(screen.getByLabelText('標籤 (逗號分隔)'), {
      target: { value: 'sqlite, windows, testing' },
    });
    fireEvent.click(screen.getByRole('button', { name: '儲存變更' }));

    await waitFor(() => {
      expect(screen.getByText('Updated Windows SQLite guidance.')).toBeInTheDocument();
    });
    expect(screen.getByText('testing')).toBeInTheDocument();
  });

  it('requires 2-step confirmation before sending DELETE /api/memories/:id', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (isMemorySettingsUrl(input)) {
        return new Response(JSON.stringify({ learningMode: 'auto' }), { status: 200 });
      }
      const url = getUrlString(input);
      if (init?.method === 'DELETE' && url.includes('/api/memories/mem_ws_1')) {
        return new Response(JSON.stringify({ success: true, id: 'mem_ws_1' }), { status: 200 });
      }
      return new Response(JSON.stringify(MOCK_LIST_RESPONSE), { status: 200 });
    });

    render(<MemoryManager />);
    await waitFor(() => {
      expect(screen.getByText('SQLite cleanup on Windows')).toBeInTheDocument();
    });

    // Click delete on second card -> shows inline confirmation, no DELETE sent yet
    const deleteButtons = screen.getAllByRole('button', { name: '刪除記憶' });
    fireEvent.click(deleteButtons[1]!);

    const confirmBtn = screen.getByRole('button', { name: '確認刪除' });
    const cancelBtn = within(confirmBtn.parentElement!).getByRole('button', { name: '取消' });
    expect(confirmBtn).toBeInTheDocument();
    expect(cancelBtn).toBeInTheDocument();
    expect(fetchSpy.mock.calls.some((c) => c[1]?.method === 'DELETE')).toBe(false);

    // Click cancel -> dismisses confirmation without calling DELETE
    fireEvent.click(cancelBtn);
    expect(screen.queryByRole('button', { name: '確認刪除' })).not.toBeInTheDocument();
    expect(fetchSpy.mock.calls.some((c) => c[1]?.method === 'DELETE')).toBe(false);

    // Click delete again and confirm
    const deleteButtonsAgain = screen.getAllByRole('button', { name: '刪除記憶' });
    fireEvent.click(deleteButtonsAgain[1]!);
    fireEvent.click(screen.getByRole('button', { name: '確認刪除' }));

    await waitFor(() => {
      expect(screen.queryByText('SQLite cleanup on Windows')).not.toBeInTheDocument();
    });

    const deleteCall = fetchSpy.mock.calls.find((c) => c[1]?.method === 'DELETE');
    expect(deleteCall).toBeDefined();
    expect(getUrlString(deleteCall![0])).toContain('/api/memories/mem_ws_1');

    expect(screen.getByText('總計 1')).toBeInTheDocument();
    expect(screen.getByText('工作區 0')).toBeInTheDocument();
  });

  it('renders Phase 2 source badges (AI 反思, 回饋學習, 壓縮搶救) on memory cards', async () => {
    const phase2Memories: MemoryItem[] = [
      {
        ...MOCK_MEMORIES[0]!,
        id: 'mem_phase2_reflection',
        title: 'Reflection learned item',
        source: 'reflection',
      },
      {
        ...MOCK_MEMORIES[1]!,
        id: 'mem_phase2_feedback',
        title: 'Feedback learned item',
        source: 'user_feedback',
      },
      {
        ...MOCK_MEMORIES[1]!,
        id: 'mem_phase2_compaction',
        title: 'Compaction flushed item',
        source: 'compaction_flush',
      },
    ];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (isMemorySettingsUrl(input)) {
        return new Response(JSON.stringify({ learningMode: 'auto' }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          memories: phase2Memories,
          total: 3,
          stats: { total: 3, globalCount: 1, workspaceCount: 2, pinnedCount: 1 },
        } satisfies MemoryListResponse),
        { status: 200 },
      );
    });

    render(<MemoryManager />);

    await waitFor(() => {
      expect(screen.getByText('Reflection learned item')).toBeInTheDocument();
    });

    expect(screen.getByText('AI 反思')).toBeInTheDocument();
    expect(screen.getByText('回饋學習')).toBeInTheDocument();
    expect(screen.getByText('壓縮搶救')).toBeInTheDocument();
  });

  it('fetches initial learningMode from GET /api/memories/settings and updates via POST /api/memories/settings', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (isMemorySettingsUrl(input)) {
        if (init?.method === 'POST') {
          const body = JSON.parse(String(init.body)) as { learningMode: string };
          return new Response(
            JSON.stringify({ success: true, learningMode: body.learningMode }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ learningMode: 'manual' }), { status: 200 });
      }
      return new Response(JSON.stringify(MOCK_LIST_RESPONSE), { status: 200 });
    });

    render(<MemoryManager />);

    const manualBtn = screen.getByRole('button', { name: '手動' });
    const lightBtn = screen.getByRole('button', { name: '輕量' });
    const autoBtn = screen.getByRole('button', { name: '自動反思' });

    await waitFor(() => {
      expect(manualBtn).toHaveAttribute('aria-pressed', 'true');
    });
    expect(lightBtn).toHaveAttribute('aria-pressed', 'false');
    expect(autoBtn).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(lightBtn);

    await waitFor(() => {
      expect(lightBtn).toHaveAttribute('aria-pressed', 'true');
    });
    expect(manualBtn).toHaveAttribute('aria-pressed', 'false');

    const postSettingsCall = fetchSpy.mock.calls.find(
      ([input, init]) => isMemorySettingsUrl(input) && init?.method === 'POST',
    );
    expect(postSettingsCall).toBeDefined();
    expect(JSON.parse(String(postSettingsCall![1]?.body))).toEqual({ learningMode: 'light' });
  });

  it('renders stale warning banner and clicking 確認仍有效 calls POST /api/memories/:id/verify', async () => {
    const staleMemories: MemoryItem[] = [
      {
        ...MOCK_MEMORIES[1]!,
        stale: true,
        staleReason: '關聯檔案已不存在: apps/server/src/services/dbService.ts',
      },
    ];

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (isMemorySettingsUrl(input)) {
        return new Response(JSON.stringify({ learningMode: 'auto' }), { status: 200 });
      }
      const url = getUrlString(input);
      if (init?.method === 'POST' && url.includes('/api/memories/mem_ws_1/verify')) {
        return new Response(
          JSON.stringify({
            memory: {
              ...staleMemories[0]!,
              stale: false,
              staleReason: undefined,
            },
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          memories: staleMemories,
          total: 1,
          stats: { total: 1, globalCount: 0, workspaceCount: 1, pinnedCount: 0 },
        } satisfies MemoryListResponse),
        { status: 200 },
      );
    });

    render(<MemoryManager />);

    await waitFor(() => {
      expect(
        screen.getByText('關聯檔案已不存在: apps/server/src/services/dbService.ts'),
      ).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: '確認仍有效' }));

    await waitFor(() => {
      expect(
        screen.queryByText('關聯檔案已不存在: apps/server/src/services/dbService.ts'),
      ).not.toBeInTheDocument();
    });

    const verifyCall = fetchSpy.mock.calls.find(
      ([input, init]) =>
        getUrlString(input).includes('/api/memories/mem_ws_1/verify') && init?.method === 'POST',
    );
    expect(verifyCall).toBeDefined();
  });

  it('shows 建議晉升 badge for accessCount >= 3 and promotes via POST /api/memories/:id/promote', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (isMemorySettingsUrl(input)) {
        return new Response(JSON.stringify({ learningMode: 'auto' }), { status: 200 });
      }
      const url = getUrlString(input);
      if (init?.method === 'POST' && url.includes('/promote')) {
        const body = JSON.parse(String(init.body)) as { target: 'harnirules' | 'skill' };
        const id = url.includes('mem_global_1') ? 'mem_global_1' : 'mem_ws_1';
        const baseItem = id === 'mem_global_1' ? MOCK_MEMORIES[0]! : MOCK_MEMORIES[1]!;
        const promotedTo =
          body.target === 'harnirules'
            ? '.harnirules/learned-always-use-esm-123456.md'
            : '.skills/learned-sqlite-cleanup-654321/SKILL.md';
        const result: MemoryPromoteResult = {
          memory: { ...baseItem, promotedTo },
          target: body.target,
          promotedTo,
          absolutePath: `/repo/harni/${promotedTo}`,
        };
        return new Response(JSON.stringify(result), { status: 200 });
      }
      return new Response(JSON.stringify(MOCK_LIST_RESPONSE), { status: 200 });
    });

    render(<MemoryManager />);

    await waitFor(() => {
      expect(screen.getByText('Always use ESM .js extensions')).toBeInTheDocument();
    });

    // Only mem_global_1 has accessCount >= 3 (4 vs 2)
    expect(screen.getAllByText('建議晉升')).toHaveLength(1);

    // Promote first card (mem_global_1) to harnirules
    const ruleBtns = screen.getAllByRole('button', { name: '晉升規則' });
    fireEvent.click(ruleBtns[0]!);

    await waitFor(() => {
      expect(
        screen.getByText('已晉升: .harnirules/learned-always-use-esm-123456.md'),
      ).toBeInTheDocument();
    });

    const ruleCall = fetchSpy.mock.calls.find(
      ([input, init]) =>
        getUrlString(input).includes('/api/memories/mem_global_1/promote') &&
        init?.method === 'POST',
    );
    expect(ruleCall).toBeDefined();
    expect(JSON.parse(String(ruleCall![1]?.body))).toMatchObject({ target: 'harnirules' });

    // Promote second card (mem_ws_1) to skill (now only 1 card still has 晉升技能 button)
    fireEvent.click(screen.getByRole('button', { name: '晉升技能' }));

    await waitFor(() => {
      expect(
        screen.getByText('已晉升: .skills/learned-sqlite-cleanup-654321/SKILL.md'),
      ).toBeInTheDocument();
    });

    const skillCall = fetchSpy.mock.calls.find(
      ([input, init]) =>
        getUrlString(input).includes('/api/memories/mem_ws_1/promote') && init?.method === 'POST',
    );
    expect(skillCall).toBeDefined();
    expect(JSON.parse(String(skillCall![1]?.body))).toMatchObject({ target: 'skill' });
  });

  it('clicks 檢測過期 to call POST /api/memories/check-staleness and renders report summary', async () => {
    const report: MemoryStalenessReport = {
      checkedCount: 2,
      staleCount: 1,
      verifiedCount: 1,
      staleIds: ['mem_ws_1'],
    };

    let stalenessChecked = false;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (isMemorySettingsUrl(input)) {
        return new Response(JSON.stringify({ learningMode: 'auto' }), { status: 200 });
      }
      const url = getUrlString(input);
      if (init?.method === 'POST' && url.includes('/api/memories/check-staleness')) {
        stalenessChecked = true;
        return new Response(JSON.stringify(report), { status: 200 });
      }
      if (stalenessChecked) {
        return new Response(
          JSON.stringify({
            ...MOCK_LIST_RESPONSE,
            memories: MOCK_MEMORIES.map((m) =>
              m.id === 'mem_ws_1'
                ? { ...m, stale: true, staleReason: '關聯檔案已變動，建議核對' }
                : m,
            ),
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify(MOCK_LIST_RESPONSE), { status: 200 });
    });

    render(<MemoryManager />);

    await waitFor(() => {
      expect(screen.getByText('SQLite cleanup on Windows')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: '檢測過期' }));

    await waitFor(() => {
      expect(screen.getByText('已檢查 2 筆，發現 1 筆可能過期')).toBeInTheDocument();
    });

    const checkCall = fetchSpy.mock.calls.find(
      ([input, init]) =>
        getUrlString(input).includes('/api/memories/check-staleness') && init?.method === 'POST',
    );
    expect(checkCall).toBeDefined();
    expect(screen.getByText('關聯檔案已變動，建議核對')).toBeInTheDocument();
  });

  it('opens 語義向量 panel and saves embedding config via POST /api/memories/settings', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (isMemorySettingsUrl(input)) {
        if (init?.method === 'POST') {
          const body = JSON.parse(String(init.body)) as {
            embedding: {
              enabled: boolean;
              provider: 'openai' | 'ollama' | 'custom';
              baseURL: string;
              model: string;
              apiKey?: string;
            };
          };
          return new Response(
            JSON.stringify({
              success: true,
              learningMode: 'auto',
              embedding: {
                enabled: body.embedding.enabled,
                provider: body.embedding.provider,
                baseURL: body.embedding.baseURL,
                model: body.embedding.model,
                hasApiKey: Boolean(body.embedding.apiKey),
              },
            }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            learningMode: 'auto',
            embedding: DEFAULT_EMBEDDING_CONFIG,
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify(MOCK_LIST_RESPONSE), { status: 200 });
    });

    render(<MemoryManager />);

    await waitFor(() => {
      expect(screen.getByText('Always use ESM .js extensions')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: '語義向量' }));

    fireEvent.click(screen.getByLabelText('啟用語義向量混合檢索 (Embedding + RRF)'));
    fireEvent.change(screen.getByLabelText('Provider'), { target: { value: 'openai' } });
    fireEvent.change(screen.getByLabelText('Base URL'), {
      target: { value: 'https://api.openai.com/v1' },
    });
    fireEvent.change(screen.getByLabelText('Model'), {
      target: { value: 'text-embedding-3-small' },
    });
    fireEvent.change(screen.getByLabelText('API Key'), {
      target: { value: 'sk-embed-ui-key' },
    });

    fireEvent.click(screen.getByRole('button', { name: '儲存向量設定' }));

    await waitFor(() => {
      expect(screen.getByText('已儲存語義向量設定')).toBeInTheDocument();
    });

    const postSettingsCall = fetchSpy.mock.calls.find(
      ([input, init]) => isMemorySettingsUrl(input) && init?.method === 'POST',
    );
    expect(postSettingsCall).toBeDefined();
    expect(JSON.parse(String(postSettingsCall![1]?.body))).toEqual({
      embedding: {
        enabled: true,
        provider: 'openai',
        baseURL: 'https://api.openai.com/v1',
        model: 'text-embedding-3-small',
        apiKey: 'sk-embed-ui-key',
      },
    });
  });

  it('handles memory:learned events and refetches memories when active workspace changes', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (isMemorySettingsUrl(input)) {
        return new Response(JSON.stringify({ learningMode: 'auto' }), { status: 200 });
      }
      return new Response(JSON.stringify(MOCK_LIST_RESPONSE), { status: 200 });
    });

    useAgentStore.setState({
      folders: [
        { id: 'folder_repo', name: 'Harni', path: '/repo/harni', createdAt: 1700000000000 },
        { id: 'folder_other', name: 'Other', path: '/repo/other', createdAt: 1700000001000 },
      ],
      activeFolderId: 'folder_repo',
    });

    render(<MemoryManager />);

    await waitFor(() => {
      expect(screen.getByText('Always use ESM .js extensions')).toBeInTheDocument();
    });

    useAgentStore.getState().handleMemoryLearned({
      sessionId: 'default',
      memories: [
        {
          id: 'mem_learned_ws',
          title: 'Learned from WS',
          category: 'procedural',
          scope: 'workspace',
          source: 'reflection',
        },
      ],
    });

    expect(useAgentStore.getState().recentLearnedMemories).toHaveLength(1);
    expect(useAgentStore.getState().recentLearnedMemories[0]?.id).toBe('mem_learned_ws');

    useAgentStore.setState({ activeFolderId: 'folder_other' });

    await waitFor(() => {
      const urls = fetchSpy.mock.calls.map(([input]) => getUrlString(input));
      expect(
        urls.some((u) => u.includes('/api/memories?') && u.includes(encodeURIComponent('/repo/other'))),
      ).toBe(true);
    });
  });

  it('supports Load More pagination, Clear API Key, and provider preset auto-fill', async () => {
    const page1Item = MOCK_MEMORIES[0]!;
    const page2Item = MOCK_MEMORIES[1]!;

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const urlStr = getUrlString(input);
      if (isMemorySettingsUrl(input)) {
        if (init?.method === 'POST') {
          const body = JSON.parse(String(init.body)) as {
            embedding: { enabled: boolean; provider: 'ollama' | 'openai' | 'custom'; baseURL: string; model: string; apiKey?: string };
          };
          return new Response(
            JSON.stringify({
              success: true,
              learningMode: 'auto',
              embedding: {
                enabled: body.embedding.enabled,
                provider: body.embedding.provider,
                baseURL: body.embedding.baseURL,
                model: body.embedding.model,
                hasApiKey: body.embedding.apiKey === '' ? false : true,
              },
            }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            learningMode: 'auto',
            embedding: {
              ...DEFAULT_EMBEDDING_CONFIG,
              hasApiKey: true,
            },
          }),
          { status: 200 },
        );
      }

      const url = new URL(urlStr, 'http://localhost');
      const offset = Number(url.searchParams.get('offset') || '0');
      return new Response(
        JSON.stringify({
          memories: offset > 0 ? [page2Item] : [page1Item],
          total: 2,
          stats: MOCK_LIST_RESPONSE.stats,
        }),
        { status: 200 },
      );
    });

    render(<MemoryManager />);

    await waitFor(() => {
      expect(screen.getByText('Always use ESM .js extensions')).toBeInTheDocument();
    });
    expect(screen.queryByText('SQLite cleanup on Windows')).not.toBeInTheDocument();
    expect(screen.getByText('顯示 1 / 2 筆')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '載入更多' }));

    await waitFor(() => {
      expect(screen.getByText('SQLite cleanup on Windows')).toBeInTheDocument();
    });
    expect(fetchSpy.mock.calls.some(([input]) => getUrlString(input).includes('offset=1'))).toBe(true);

    // Open embedding panel, verify preset auto-fill on provider switch, and clear API key
    fireEvent.click(screen.getByRole('button', { name: '語義向量' }));
    fireEvent.change(screen.getByLabelText('Provider'), { target: { value: 'openai' } });
    expect((screen.getByLabelText('Base URL') as HTMLInputElement).value).toBe(
      'https://api.openai.com/v1',
    );
    expect((screen.getByLabelText('Model') as HTMLInputElement).value).toBe(
      'text-embedding-3-small',
    );

    fireEvent.click(screen.getByRole('button', { name: '清除金鑰' }));

    await waitFor(() => {
      expect(screen.getByText('已清除 API Key')).toBeInTheDocument();
    });
    const clearKeyCall = fetchSpy.mock.calls.find(
      ([input, init]) =>
        isMemorySettingsUrl(input) &&
        init?.method === 'POST' &&
        String(init.body).includes('"apiKey":""'),
    );
    expect(clearKeyCall).toBeDefined();
  });

  it('switches to Episodic Recall tab, calls GET /api/memories/episodes, and renders snippets', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const urlStr = getUrlString(input);
      if (isMemorySettingsUrl(input)) {
        return new Response(JSON.stringify({ learningMode: 'auto' }), { status: 200 });
      }
      if (urlStr.includes('/api/memories/episodes')) {
        return new Response(
          JSON.stringify({
            episodes: [
              {
                sessionId: 'sess_past_1',
                sessionTitle: 'Fix SQLite Busy Error',
                messageId: 'msg_1',
                role: 'assistant',
                snippet: 'Set PRAGMA busy_timeout = 5000 in SqliteMemoryStore.',
                timestamp: 1700000000000,
                score: 4.5,
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify(MOCK_LIST_RESPONSE), { status: 200 });
    });

    render(<MemoryManager />);

    await waitFor(() => {
      expect(screen.getByText('Always use ESM .js extensions')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: '歷史對話回溯' }));
    fireEvent.change(screen.getByPlaceholderText('搜尋過去的對話內容...'), {
      target: { value: 'busy_timeout' },
    });
    fireEvent.click(screen.getByRole('button', { name: '搜尋對話' }));

    await waitFor(() => {
      expect(screen.getByText('Fix SQLite Busy Error')).toBeInTheDocument();
    });
    expect(
      screen.getByText('Set PRAGMA busy_timeout = 5000 in SqliteMemoryStore.'),
    ).toBeInTheDocument();

    const episodeCall = fetchSpy.mock.calls.find(([input]) =>
      getUrlString(input).includes('/api/memories/episodes?'),
    );
    expect(episodeCall).toBeDefined();
    expect(getUrlString(episodeCall![0])).toContain('q=busy_timeout');
  });

  it('configures Auto-Reflection Model, excludes antigravity, and shows Antigravity notice when applicable', async () => {
    useAgentStore.setState({
      selectedProvider: 'antigravity',
      availableModels: {
        openai: [
          { id: 'gpt-4o', name: 'GPT-4o' },
          { id: 'gpt-4o-mini', name: 'GPT-4o mini' },
        ],
      },
    });

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (isMemorySettingsUrl(input)) {
        if (init?.method === 'POST') {
          const body = JSON.parse(String(init.body)) as {
            reflectionModel?: { provider?: string; model?: string };
          };
          return new Response(
            JSON.stringify({
              success: true,
              learningMode: 'auto',
              reflectionModel: body.reflectionModel ?? {},
            }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            learningMode: 'auto',
            reflectionModel: {},
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify(MOCK_LIST_RESPONSE), { status: 200 });
    });

    render(<MemoryManager />);

    await waitFor(() => {
      expect(screen.getByText('Always use ESM .js extensions')).toBeInTheDocument();
    });

    expect(
      screen.getByText(
        '目前對話使用 Antigravity ACP，無法直接執行 LLM 自動反思；請選擇其他供應商模型以啟用完整自動反思。',
      ),
    ).toBeInTheDocument();

    const providerSelect = screen.getByLabelText('自動反思模型供應商') as HTMLSelectElement;
    const optionValues = Array.from(providerSelect.options).map((o) => o.value);
    expect(optionValues).not.toContain('antigravity');
    expect(optionValues).toContain('openai');

    fireEvent.change(providerSelect, { target: { value: 'openai' } });

    const modelTrigger = screen.getByLabelText('自動反思模型');
    expect(modelTrigger).toHaveTextContent('GPT-4o (gpt-4o)');

    fireEvent.click(modelTrigger);
    const searchInput = screen.getByLabelText('搜尋模型');
    fireEvent.change(searchInput, { target: { value: 'mini' } });

    const miniOption = screen.getByRole('option', { name: /GPT-4o mini/ });
    fireEvent.click(miniOption);
    expect(modelTrigger).toHaveTextContent('GPT-4o mini (gpt-4o-mini)');

    fireEvent.click(screen.getByRole('button', { name: '儲存反思模型' }));

    await waitFor(() => {
      expect(screen.getByText('已儲存反思模型設定')).toBeInTheDocument();
    });

    const postCall = fetchSpy.mock.calls.find(
      ([input, init]) => isMemorySettingsUrl(input) && init?.method === 'POST',
    );
    expect(postCall).toBeDefined();
    expect(JSON.parse(String(postCall![1]?.body))).toEqual({
      reflectionModel: { provider: 'openai', model: 'gpt-4o-mini' },
    });

    expect(
      screen.queryByText(
        '目前對話使用 Antigravity ACP，無法直接執行 LLM 自動反思；請選擇其他供應商模型以啟用完整自動反思。',
      ),
    ).not.toBeInTheDocument();
  });

  it('filters Auto-Reflection Model options by search query and supports selecting a custom model ID', async () => {
    useAgentStore.setState({
      selectedProvider: 'openai',
      availableModels: {
        ollama: [
          { id: 'llama3.3', name: 'Llama 3.3' },
          { id: 'qwen2.5:7b-instruct', name: 'Qwen 2.5 7B Instruct' },
        ],
      },
    });

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (isMemorySettingsUrl(input)) {
        if (init?.method === 'POST') {
          const body = JSON.parse(String(init.body)) as {
            reflectionModel?: { provider?: string; model?: string };
          };
          return new Response(
            JSON.stringify({
              success: true,
              learningMode: 'auto',
              reflectionModel: body.reflectionModel ?? {},
            }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            learningMode: 'auto',
            reflectionModel: {},
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify(MOCK_LIST_RESPONSE), { status: 200 });
    });

    render(<MemoryManager />);

    await waitFor(() => {
      expect(screen.getByText('Always use ESM .js extensions')).toBeInTheDocument();
    });

    const providerSelect = screen.getByLabelText('自動反思模型供應商') as HTMLSelectElement;
    fireEvent.change(providerSelect, { target: { value: 'ollama' } });

    const modelTrigger = screen.getByLabelText('自動反思模型');
    fireEvent.click(modelTrigger);

    const searchInput = screen.getByLabelText('搜尋模型');
    fireEvent.change(searchInput, { target: { value: 'qwen' } });

    const listbox = screen.getByRole('listbox');
    expect(within(listbox).getByText('qwen2.5:7b-instruct')).toBeInTheDocument();
    expect(within(listbox).queryByText('llama3.3')).not.toBeInTheDocument();

    fireEvent.change(searchInput, { target: { value: 'deepseek-r1:8b' } });

    const customOption = within(listbox).getByRole('option', {
      name: '使用自訂模型 ID：「deepseek-r1:8b」',
    });
    expect(customOption).toBeInTheDocument();
    fireEvent.click(customOption);

    expect(modelTrigger).toHaveTextContent('deepseek-r1:8b');

    fireEvent.click(screen.getByRole('button', { name: '儲存反思模型' }));

    await waitFor(() => {
      expect(screen.getByText('已儲存反思模型設定')).toBeInTheDocument();
    });

    const postCall = fetchSpy.mock.calls.find(
      ([input, init]) => isMemorySettingsUrl(input) && init?.method === 'POST',
    );
    expect(postCall).toBeDefined();
    expect(JSON.parse(String(postCall![1]?.body))).toEqual({
      reflectionModel: { provider: 'ollama', model: 'deepseek-r1:8b' },
    });
  });

  it('opens edit form inline inside the target card without opening a top form or disturbing other cards', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (isMemorySettingsUrl(input)) {
        return new Response(JSON.stringify({ learningMode: 'auto' }), { status: 200 });
      }
      return new Response(JSON.stringify(MOCK_LIST_RESPONSE), { status: 200 });
    });

    render(<MemoryManager />);

    await waitFor(() => {
      expect(screen.getByText('SQLite cleanup on Windows')).toBeInTheDocument();
    });

    const card1 = screen.getByTestId('memory-card-mem_global_1');
    const card2 = screen.getByTestId('memory-card-mem_ws_1');

    fireEvent.click(within(card2).getByRole('button', { name: '編輯記憶' }));

    // Edit form is rendered inside card 2
    expect(within(card2).getByText('編輯記憶')).toBeInTheDocument();
    expect(within(card2).getByLabelText('標題 *')).toHaveValue('SQLite cleanup on Windows');
    expect(within(card2).getByRole('button', { name: '儲存變更' })).toBeInTheDocument();

    // No top create/edit form outside cards (only 1 '編輯記憶' text and 1 '標題 *' input)
    expect(screen.getAllByText('編輯記憶')).toHaveLength(1);
    expect(screen.queryByText('新增記憶')).not.toBeInTheDocument();

    // Card 1 remains in display mode unaffected
    expect(within(card1).getByText('Always use ESM .js extensions')).toBeInTheDocument();
    expect(within(card1).getByRole('button', { name: '編輯記憶' })).toBeInTheDocument();
    expect(within(card1).queryByLabelText('標題 *')).not.toBeInTheDocument();
  });

  it('returns card to display mode on Cancel (discarding unsaved edits) and on Save via PATCH', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (isMemorySettingsUrl(input)) {
        return new Response(JSON.stringify({ learningMode: 'auto' }), { status: 200 });
      }
      const url = getUrlString(input);
      if (init?.method === 'PATCH' && url.includes('/api/memories/mem_ws_1')) {
        const body = JSON.parse(String(init.body));
        const updated: MemoryItem = {
          ...MOCK_MEMORIES[1]!,
          ...body,
          updatedAt: 1700000600000,
        };
        return new Response(JSON.stringify({ memory: updated }), { status: 200 });
      }
      return new Response(JSON.stringify(MOCK_LIST_RESPONSE), { status: 200 });
    });

    render(<MemoryManager />);

    await waitFor(() => {
      expect(screen.getByText('SQLite cleanup on Windows')).toBeInTheDocument();
    });

    const card1 = screen.getByTestId('memory-card-mem_global_1');
    const card2 = screen.getByTestId('memory-card-mem_ws_1');

    // Open inline edit on card 2, modify content, then cancel
    fireEvent.click(within(card2).getByRole('button', { name: '編輯記憶' }));
    fireEvent.change(within(card2).getByLabelText('記憶內容 *'), {
      target: { value: 'Unsaved temporary edit' },
    });
    fireEvent.click(within(card2).getByRole('button', { name: '取消' }));

    expect(within(card2).queryByLabelText('記憶內容 *')).not.toBeInTheDocument();
    expect(
      within(card2).getByText('Close DB connections before deleting temp directories.'),
    ).toBeInTheDocument();
    expect(fetchSpy.mock.calls.some((c) => c[1]?.method === 'PATCH')).toBe(false);

    // Re-open inline edit on card 2, modify fields, and save
    fireEvent.click(within(card2).getByRole('button', { name: '編輯記憶' }));
    fireEvent.change(within(card2).getByLabelText('標題 *'), {
      target: { value: 'SQLite cleanup on Windows v2' },
    });
    fireEvent.change(within(card2).getByLabelText('記憶內容 *'), {
      target: { value: 'Always close DB pool before rmSync.' },
    });
    fireEvent.click(within(card2).getByRole('button', { name: '儲存變更' }));

    await waitFor(() => {
      expect(within(card2).getByText('SQLite cleanup on Windows v2')).toBeInTheDocument();
    });
    expect(within(card2).getByText('Always close DB pool before rmSync.')).toBeInTheDocument();
    expect(within(card2).queryByLabelText('標題 *')).not.toBeInTheDocument();

    const patchCall = fetchSpy.mock.calls.find((c) => c[1]?.method === 'PATCH');
    expect(patchCall).toBeDefined();
    expect(getUrlString(patchCall![0])).toContain('/api/memories/mem_ws_1');

    // Card 1 remains untouched
    expect(within(card1).getByText('Always use ESM .js extensions')).toBeInTheDocument();
  });

  it('auto-preserves unsaved drafts when switching cards and across unmount/remount, and clears on discard or cancel', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (isMemorySettingsUrl(input)) {
        return new Response(JSON.stringify({ learningMode: 'auto' }), { status: 200 });
      }
      return new Response(JSON.stringify(MOCK_LIST_RESPONSE), { status: 200 });
    });

    const { unmount } = render(<MemoryManager />);

    await waitFor(() => {
      expect(screen.getByText('Always use ESM .js extensions')).toBeInTheDocument();
    });

    const card1 = screen.getByTestId('memory-card-mem_global_1');
    const card2 = screen.getByTestId('memory-card-mem_ws_1');

    // Edit card 1 without saving -> shows 未儲存變更 pill
    fireEvent.click(within(card1).getByRole('button', { name: '編輯記憶' }));
    expect(within(card1).queryByText('未儲存變更')).not.toBeInTheDocument();

    fireEvent.change(within(card1).getByLabelText('記憶內容 *'), {
      target: { value: 'Draft ESM rule content not yet saved' },
    });
    expect(within(card1).getByText('未儲存變更')).toBeInTheDocument();

    // Switch directly to editing card 2 without saving card 1
    fireEvent.click(within(card2).getByRole('button', { name: '編輯記憶' }));

    // Card 1 returns to display mode with 未儲存草稿 badge, banner appears, card 2 enters inline edit
    expect(within(card1).queryByLabelText('記憶內容 *')).not.toBeInTheDocument();
    expect(within(card1).getByText('未儲存草稿')).toBeInTheDocument();
    expect(
      screen.getByText(
        '已自動保留「Always use ESM .js extensions」的未儲存草稿，點編輯可繼續修改。',
      ),
    ).toBeInTheDocument();
    expect(within(card2).getByLabelText('標題 *')).toHaveValue('SQLite cleanup on Windows');

    // Unmount and remount (simulating closing & reopening SettingsModal)
    unmount();
    render(<MemoryManager />);

    await waitFor(() => {
      expect(screen.getByText('Always use ESM .js extensions')).toBeInTheDocument();
    });

    const remountedCard1 = screen.getByTestId('memory-card-mem_global_1');
    expect(within(remountedCard1).getByText('未儲存草稿')).toBeInTheDocument();

    // Click Edit on card 1 -> restores unsaved draft text
    fireEvent.click(within(remountedCard1).getByRole('button', { name: '編輯記憶' }));
    expect(within(remountedCard1).getByLabelText('記憶內容 *')).toHaveValue(
      'Draft ESM rule content not yet saved',
    );
    expect(within(remountedCard1).getByText('未儲存變更')).toBeInTheDocument();

    // Click Cancel -> clears draft from state and localStorage
    fireEvent.click(within(remountedCard1).getByRole('button', { name: '取消' }));
    expect(within(remountedCard1).queryByText('未儲存草稿')).not.toBeInTheDocument();
    expect(localStorage.getItem('harni_memory_edit_drafts_v1')).toBeNull();

    // Edit again, switch to card 2, and test 捨棄草稿 button
    fireEvent.click(within(remountedCard1).getByRole('button', { name: '編輯記憶' }));
    fireEvent.change(within(remountedCard1).getByLabelText('記憶內容 *'), {
      target: { value: 'Another draft to discard' },
    });
    const remountedCard2 = screen.getByTestId('memory-card-mem_ws_1');
    fireEvent.click(within(remountedCard2).getByRole('button', { name: '編輯記憶' }));
    expect(within(remountedCard1).getByText('未儲存草稿')).toBeInTheDocument();
    expect(localStorage.getItem('harni_memory_edit_drafts_v1')).toContain(
      'Another draft to discard',
    );

    fireEvent.click(within(remountedCard1).getByRole('button', { name: '捨棄草稿' }));
    expect(within(remountedCard1).queryByText('未儲存草稿')).not.toBeInTheDocument();
    expect(localStorage.getItem('harni_memory_edit_drafts_v1')).toBeNull();
  });

  it('prevents beforeunload when inline edit has unsaved changes', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (isMemorySettingsUrl(input)) {
        return new Response(JSON.stringify({ learningMode: 'auto' }), { status: 200 });
      }
      return new Response(JSON.stringify(MOCK_LIST_RESPONSE), { status: 200 });
    });

    render(<MemoryManager />);

    await waitFor(() => {
      expect(screen.getByText('Always use ESM .js extensions')).toBeInTheDocument();
    });

    const card1 = screen.getByTestId('memory-card-mem_global_1');
    fireEvent.click(within(card1).getByRole('button', { name: '編輯記憶' }));

    // Before making changes, beforeunload is NOT prevented
    const cleanEvent = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(cleanEvent);
    expect(cleanEvent.defaultPrevented).toBe(false);

    // After making an edit, beforeunload IS prevented
    fireEvent.change(within(card1).getByLabelText('記憶內容 *'), {
      target: { value: 'Dirty unsaved content' },
    });
    const dirtyEvent = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(dirtyEvent);
    expect(dirtyEvent.defaultPrevented).toBe(true);

    // After canceling, beforeunload is NOT prevented
    fireEvent.click(within(card1).getByRole('button', { name: '取消' }));
    const afterCancelEvent = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(afterCancelEvent);
    expect(afterCancelEvent.defaultPrevented).toBe(false);
  });
});
