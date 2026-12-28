import { describe, it, expect, beforeEach, vi } from 'vitest';
import { useAgentStore } from './useAgentStore.js';

describe('useAgentStore and Slices', () => {
  beforeEach(() => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      return new Response(JSON.stringify({ sessions: [], folders: [] }), { status: 200 });
    });

    // Reset store state
    useAgentStore.setState({
      ws: null,
      status: 'idle',
      messages: [],
      selectedMode: 'code',
      selectedProvider: 'antigravity',
      selectedModel: 'gemini-3.7-flash',
      thinkingDepth: 'medium',
      isSettingsOpen: false,
      activeFile: null,
      fileTree: [],
    });
  });

  it('updates mode, provider, model and thinking depth', () => {
    const { setMode, setProvider, setModel, setThinkingDepth } = useAgentStore.getState();

    setMode('ask');
    expect(useAgentStore.getState().selectedMode).toBe('ask');

    setMode('architect' as any);
    expect(useAgentStore.getState().selectedMode).toBe('code');

    setProvider('openai');
    expect(useAgentStore.getState().selectedProvider).toBe('openai');

    setModel('gpt-4o');
    expect(useAgentStore.getState().selectedModel).toBe('gpt-4o');

    setThinkingDepth('high');
    expect(useAgentStore.getState().thinkingDepth).toBe('high');
  });

  it('toggles settings modal state', () => {
    const { setSettingsOpen } = useAgentStore.getState();

    setSettingsOpen(true);
    expect(useAgentStore.getState().isSettingsOpen).toBe(true);

    setSettingsOpen(false);
    expect(useAgentStore.getState().isSettingsOpen).toBe(false);
  });

  it('adds, updates, and deletes dynamic custom providers without code changes', () => {
    const { upsertCustomProvider, deleteCustomProvider, setProvider } = useAgentStore.getState();

    upsertCustomProvider({
      id: 'groq',
      name: 'Groq Cloud',
      icon: '🚀',
      description: 'Groq LPU API',
      protocol: 'openai-compatible',
      defaultBaseUrl: 'https://api.groq.com/openai/v1',
      defaultModel: 'llama-3.3-70b-versatile',
    });

    expect(useAgentStore.getState().customProviders.some((p) => p.id === 'groq')).toBe(true);
    expect(useAgentStore.getState().providerBaseUrls['groq']).toBe('https://api.groq.com/openai/v1');

    setProvider('groq');
    expect(useAgentStore.getState().selectedProvider).toBe('groq');
    expect(useAgentStore.getState().selectedModel).toBe('llama-3.3-70b-versatile');

    deleteCustomProvider('groq');
    expect(useAgentStore.getState().customProviders.some((p) => p.id === 'groq')).toBe(false);
    expect(useAgentStore.getState().selectedProvider).toBe('antigravity');
  });

  it('updates global and per-model context window settings', () => {
    const { setContextWindow, setModelContextWindow } = useAgentStore.getState();

    setContextWindow(200000);
    expect(useAgentStore.getState().contextWindow).toBe(200000);

    setModelContextWindow('gemini-3.7-flash', 1048576);
    expect(useAgentStore.getState().modelContextWindows['gemini-3.7-flash']).toBe(1048576);

    setModelContextWindow('gemini-3.7-flash', null);
    expect(useAgentStore.getState().modelContextWindows['gemini-3.7-flash']).toBeUndefined();

    setContextWindow(null);
    expect(useAgentStore.getState().contextWindow).toBeNull();
  });

  it('manages workspace fileTree, activeFile and closeActiveFile', () => {
    const { closeActiveFile, setDocumentViewerOpen, setDocumentViewerWidth } = useAgentStore.getState();

    const mockTree = [
      { name: 'src', path: 'src', type: 'directory' as const, children: [{ name: 'index.ts', path: 'src/index.ts', type: 'file' as const }] },
    ];
    useAgentStore.setState({ fileTree: mockTree });
    expect(useAgentStore.getState().fileTree.length).toBe(1);

    useAgentStore.setState({ activeFile: { path: 'src/index.ts', content: 'test' }, isDocumentViewerOpen: true });
    expect(useAgentStore.getState().activeFile?.path).toBe('src/index.ts');
    expect(useAgentStore.getState().isDocumentViewerOpen).toBe(true);

    closeActiveFile();
    expect(useAgentStore.getState().activeFile).toBeNull();
    expect(useAgentStore.getState().isDocumentViewerOpen).toBe(false);

    // Test Document Viewer actions
    setDocumentViewerOpen(true);
    expect(useAgentStore.getState().isDocumentViewerOpen).toBe(true);

    setDocumentViewerWidth(80);
    expect(useAgentStore.getState().documentViewerWidth).toBe(80);

    setDocumentViewerWidth(50);
    expect(useAgentStore.getState().documentViewerWidth).toBe(50);

    setDocumentViewerOpen(false);
    expect(useAgentStore.getState().isDocumentViewerOpen).toBe(false);
  });

  it('manages folder operations like rename and toggleCollapse', () => {
    const { renameFolder, toggleFolderCollapse } = useAgentStore.getState();

    useAgentStore.setState({
      folders: [
        { id: 'f1', name: 'Original', path: '/test', createdAt: 0, isCollapsed: false },
      ],
    });

    renameFolder('f1', 'Renamed Folder');
    expect(useAgentStore.getState().folders[0].name).toBe('Renamed Folder');

    toggleFolderCollapse('f1');
    expect(useAgentStore.getState().folders[0].isCollapsed).toBe(true);
  });

  it('handles rate limit error WebSocket message and sets rateLimitInfo in messages', () => {
    const mockSession = {
      id: 'sess_test_1',
      title: 'Test Session',
      status: 'thinking' as const,
      messages: [],
      messageCount: 0,
      mode: 'code' as const,
      model: 'gemini-3.8-pro',
      provider: 'antigravity' as const,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      folderId: 'folder_default',
    };

    useAgentStore.setState({
      currentSessionId: 'sess_test_1',
      sessions: [mockSession],
      messages: [],
    });

    let messageHandler: any = null;
    const fakeWs = {
      readyState: 1,
      send: () => {},
      set onmessage(fn: any) {
        messageHandler = fn;
      },
      get onmessage() {
        return messageHandler;
      },
    };

    // Trigger connect with fake WebSocket
    const originalWS = globalThis.WebSocket;
    try {
      const MockWS = function () {
        return fakeWs as any;
      } as any;
      MockWS.OPEN = 1;
      globalThis.WebSocket = MockWS;
      useAgentStore.getState().connect();

      // Send error message
      if (typeof messageHandler === 'function') {
        messageHandler({
          data: JSON.stringify({
            type: 'error',
            payload: {
              code: 'RATE_LIMIT_ERROR',
              message:
                '[Google Gemini Rate Limit 429] 模型 gemini-3.8-pro 觸發頻率配額限制：【TPM 超標 (每分鐘 Token 數)】Tokens per minute limit. 建議等待時間：25s',
              sessionId: 'sess_test_1',
            },
          }),
        });
      }

      const state = useAgentStore.getState();
      expect(state.status).toBe('error');
      expect(state.messages.length).toBe(1);
      const errMessage = state.messages[0];
      expect(errMessage.role).toBe('assistant');
      expect(errMessage.rateLimitInfo?.isRateLimit).toBe(true);
      expect(errMessage.rateLimitInfo?.limitType).toBe('TPM');
      expect(errMessage.rateLimitInfo?.retryAfter).toBe('25s');
      expect(errMessage.content).toContain('TPM 超標');
    } finally {
      globalThis.WebSocket = originalWS;
    }
  });

  it('falls back to selectedModel when session model is undefined on rate limit error', () => {
    const mockSession = {
      id: 'sess_fallback_1',
      title: 'Fallback Session',
      status: 'thinking' as const,
      messages: [],
      messageCount: 0,
      mode: 'code' as const,
      provider: 'anthropic' as const,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      folderId: 'folder_default',
    };

    useAgentStore.setState({
      currentSessionId: 'sess_fallback_1',
      selectedModel: 'claude-3-5-sonnet',
      sessions: [mockSession],
      messages: [],
    });

    let messageHandler: any = null;
    const fakeWs = {
      readyState: 1,
      send: () => {},
      set onmessage(fn: any) {
        messageHandler = fn;
      },
      get onmessage() {
        return messageHandler;
      },
    };

    const originalWS = globalThis.WebSocket;
    try {
      const MockWS = function () {
        return fakeWs as any;
      } as any;
      MockWS.OPEN = 1;
      globalThis.WebSocket = MockWS;
      useAgentStore.getState().connect();

      if (typeof messageHandler === 'function') {
        messageHandler({
          data: JSON.stringify({
            type: 'error',
            payload: {
              code: 'RATE_LIMIT_ERROR',
              message: 'Rate limit 429: Too many requests. Please wait 10s.',
              sessionId: 'sess_fallback_1',
            },
          }),
        });
      }

      const state = useAgentStore.getState();
      expect(state.status).toBe('error');
      const errMessage = state.messages[0];
      expect(errMessage.rateLimitInfo?.isRateLimit).toBe(true);
      expect(errMessage.rateLimitInfo?.model).toBe('claude-3-5-sonnet');
      expect(errMessage.content).toContain('claude-3-5-sonnet');
      expect(errMessage.content).not.toContain('Gemini');
    } finally {
      globalThis.WebSocket = originalWS;
    }
  });

  it('batches chat:thinking and chat:token stream chunks to prevent memory thrashing', async () => {
    const mockSession = {
      id: 'sess_stream_test',
      title: 'Stream Session',
      status: 'idle' as const,
      messages: [],
      messageCount: 0,
      mode: 'code' as const,
      model: 'gemini-3.8-pro',
      provider: 'antigravity' as const,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      folderId: 'folder_default',
    };

    useAgentStore.setState({
      currentSessionId: 'sess_stream_test',
      sessions: [mockSession],
      messages: [],
      activeThinking: '',
    });

    let messageHandler: any = null;
    const fakeWs = {
      readyState: 1,
      send: () => {},
      set onmessage(fn: any) {
        messageHandler = fn;
      },
      get onmessage() {
        return messageHandler;
      },
    };

    const originalWS = globalThis.WebSocket;
    try {
      const MockWS = function () {
        return fakeWs as any;
      } as any;
      MockWS.OPEN = 1;
      globalThis.WebSocket = MockWS;
      useAgentStore.getState().connect();

      // Send multiple rapid chat:thinking chunks
      messageHandler({
        data: JSON.stringify({
          type: 'chat:thinking',
          payload: { sessionId: 'sess_stream_test', thought: 'Analyzing context... ' },
        }),
      });
      messageHandler({
        data: JSON.stringify({
          type: 'chat:thinking',
          payload: { sessionId: 'sess_stream_test', thought: 'Formulating step 1. ' },
        }),
      });

      // Wait for the 50ms batch window to flush
      await new Promise((resolve) => setTimeout(resolve, 80));

      let state = useAgentStore.getState();
      expect(state.status).toBe('thinking');
      expect(state.activeThinking).toBe('Analyzing context... Formulating step 1. ');

      // Now send rapid chat:token chunks
      messageHandler({
        data: JSON.stringify({
          type: 'chat:token',
          payload: { sessionId: 'sess_stream_test', text: 'Hello ' },
        }),
      });
      messageHandler({
        data: JSON.stringify({
          type: 'chat:token',
          payload: { sessionId: 'sess_stream_test', text: 'World!' },
        }),
      });

      // Wait for the 50ms token batch window to flush
      await new Promise((resolve) => setTimeout(resolve, 80));

      state = useAgentStore.getState();
      expect(state.status).toBe('streaming');
      expect(state.messages.length).toBe(1);
      expect(state.messages[0].content).toBe('Hello World!');

      // Send task:status completed, which should flush all pending buffers and clear thinking
      messageHandler({
        data: JSON.stringify({
          type: 'task:status',
          payload: { sessionId: 'sess_stream_test', status: 'completed' },
        }),
      });

      state = useAgentStore.getState();
      expect(state.status).toBe('completed');
      expect(state.activeThinking).toBe('');
    } finally {
      globalThis.WebSocket = originalWS;
    }
  });

  it('sendPrompt sends apiKey and baseURL only for custom provider and keeps them undefined for cline', async () => {
    const sentMessages: any[] = [];
    const mockWs = {
      readyState: 1, // WebSocket.OPEN
      send: vi.fn((data: string) => {
        sentMessages.push(JSON.parse(data));
      }),
    };

    useAgentStore.setState({
      ws: mockWs as any,
      currentSessionId: 'sess_provider_check',
      selectedProvider: 'cline',
      selectedModel: 'cline-pass/deepseek-v4-flash',
      customApiKey: 'sk-freetoken-secret-key',
      customBaseUrl: 'https://tibai.tibbuy.net/freetoken/api',
      sessions: [
        {
          id: 'sess_provider_check',
          title: 'Test',
          status: 'idle',
          messages: [],
          messageCount: 0,
          mode: 'code',
          provider: 'cline',
          model: 'cline-pass/deepseek-v4-flash',
          createdAt: Date.now(),
          updatedAt: Date.now(),
          folderId: 'folder_default',
        },
      ],
    });

    const { sendPrompt } = useAgentStore.getState();
    sendPrompt('Test cline prompt');

    const clinePromptMsg = sentMessages.find((m) => m.type === 'user:prompt');
    expect(clinePromptMsg).toBeDefined();
    expect(clinePromptMsg.payload.provider).toBe('cline');
    expect(clinePromptMsg.payload.apiKey).toBeUndefined();

    // Now test with provider 'custom'
    sentMessages.length = 0;
    useAgentStore.setState({
      selectedProvider: 'custom',
    });

    sendPrompt('Test custom prompt');

    const customPromptMsg = sentMessages.find((m) => m.type === 'user:prompt');
    expect(customPromptMsg).toBeDefined();
    expect(customPromptMsg.payload.provider).toBe('custom');
    expect(customPromptMsg.payload.apiKey).toBe('sk-freetoken-secret-key');
    expect(customPromptMsg.payload.baseURL).toBe('https://tibai.tibbuy.net/freetoken/api');
  });

  it('handles subagent:completed with status cancelled and error in createWorkspaceSlice (A4)', () => {
    let messageHandler: any = null;
    const fakeWs = {
      readyState: 1,
      send: () => {},
      set onmessage(fn: any) {
        messageHandler = fn;
      },
      get onmessage() {
        return messageHandler;
      },
    };

    const originalWS = globalThis.WebSocket;
    try {
      const MockWS = function () {
        return fakeWs as any;
      } as any;
      MockWS.OPEN = 1;
      globalThis.WebSocket = MockWS;
      useAgentStore.getState().connect();

      useAgentStore.setState({
        currentSessionId: 'sess_sub_test',
        subagents: {
          sess_sub_test: [
            {
              id: 'sub_test_1',
              parentId: 'parent',
              sessionId: 'sess_sub_test',
              typeName: 'coder',
              role: 'Coder',
              prompt: 'code',
              status: 'running',
              depth: 1,
              createdAt: Date.now(),
              updatedAt: Date.now(),
            },
          ],
        },
      });

      messageHandler({
        data: JSON.stringify({
          type: 'subagent:completed',
          payload: {
            sessionId: 'sess_sub_test',
            subagentId: 'sub_test_1',
            status: 'cancelled',
            result: 'Subagent execution cancelled',
            error: 'User killed subagent',
            durationMs: 123,
          },
        }),
      });

      const updatedSub = useAgentStore.getState().subagents['sess_sub_test'][0];
      expect(updatedSub.status).toBe('cancelled');
      expect(updatedSub.error).toBe('User killed subagent');
      expect(updatedSub.result).toBe('Subagent execution cancelled');
    } finally {
      globalThis.WebSocket = originalWS;
    }
  });

  it('handles subagent:token to stream thinking and text to the target subagent and clears them on completion', async () => {
    let messageHandler: any = null;
    const fakeWs = {
      readyState: 1,
      send: () => {},
      set onmessage(fn: any) {
        messageHandler = fn;
      },
      get onmessage() {
        return messageHandler;
      },
    };

    const originalWS = globalThis.WebSocket;
    try {
      const MockWS = function () {
        return fakeWs as any;
      } as any;
      MockWS.OPEN = 1;
      globalThis.WebSocket = MockWS;
      useAgentStore.getState().connect();

      useAgentStore.setState({
        currentSessionId: 'sess_stream_sub',
        subagents: {
          sess_stream_sub: [
            {
              id: 'sub_stream_1',
              parentId: 'parent',
              sessionId: 'sess_stream_sub',
              typeName: 'coder',
              role: 'Coder',
              prompt: 'stream task',
              status: 'running',
              depth: 1,
              createdAt: Date.now(),
              updatedAt: Date.now(),
            },
          ],
        },
      });

      // Stream thinking token
      messageHandler({
        data: JSON.stringify({
          type: 'subagent:token',
          payload: {
            sessionId: 'sess_stream_sub',
            subagentId: 'sub_stream_1',
            text: 'Thinking part 1... ',
            isThinking: true,
          },
        }),
      });

      // Stream text token
      messageHandler({
        data: JSON.stringify({
          type: 'subagent:token',
          payload: {
            sessionId: 'sess_stream_sub',
            subagentId: 'sub_stream_1',
            text: 'Executing step 1. ',
            isThinking: false,
          },
        }),
      });

      // Tokens are batched in a 50ms window before updating store state
      let sub = useAgentStore.getState().subagents['sess_stream_sub'][0];
      expect(sub.streamingThinking).toBeUndefined();
      expect(sub.streamingText).toBeUndefined();

      await new Promise((resolve) => setTimeout(resolve, 80));

      sub = useAgentStore.getState().subagents['sess_stream_sub'][0];
      expect(sub.streamingThinking).toBe('Thinking part 1... ');
      expect(sub.streamingText).toBe('Executing step 1. ');

      // Stream next text token
      messageHandler({
        data: JSON.stringify({
          type: 'subagent:token',
          payload: {
            sessionId: 'sess_stream_sub',
            subagentId: 'sub_stream_1',
            text: 'Step 2 done.',
            isThinking: false,
          },
        }),
      });

      await new Promise((resolve) => setTimeout(resolve, 80));

      sub = useAgentStore.getState().subagents['sess_stream_sub'][0];
      expect(sub.streamingText).toBe('Executing step 1. Step 2 done.');

      // Complete subagent with structured report
      messageHandler({
        data: JSON.stringify({
          type: 'subagent:completed',
          payload: {
            sessionId: 'sess_stream_sub',
            subagentId: 'sub_stream_1',
            status: 'completed',
            result: 'All done.',
            structuredReport: {
              summary: 'Summary of work done.',
              modifiedFiles: ['package.json'],
              verification: 'Tests pass.',
            },
          },
        }),
      });

      sub = useAgentStore.getState().subagents['sess_stream_sub'][0];
      expect(sub.status).toBe('completed');
      expect(sub.structuredReport?.modifiedFiles).toEqual(['package.json']);
      // Streaming tokens should be cleared on completion
      expect(sub.streamingThinking).toBeUndefined();
      expect(sub.streamingText).toBeUndefined();
    } finally {
      globalThis.WebSocket = originalWS;
    }
  });

  it('handles task:state synchronization with subagents and preserves worktree info (P3-1 & P3-2)', async () => {
    let messageHandler: any;
    const fakeWs = {
      readyState: 1,
      send: () => {},
      set onmessage(fn: any) {
        messageHandler = fn;
      },
      get onmessage() {
        return messageHandler;
      },
    };

    const originalWS = globalThis.WebSocket;
    try {
      globalThis.WebSocket = Object.assign(
        function () {
          return fakeWs as any;
        },
        { OPEN: 1 },
      ) as any;
      useAgentStore.setState({ ws: null });
      useAgentStore.getState().connect();

      // Receive task:state with subagents
      messageHandler({
        data: JSON.stringify({
          type: 'task:state',
          payload: {
            sessionId: 'sess_p3_sync',
            status: 'idle',
            messages: [],
            subagents: [
              {
                id: 'sub_wt_1',
                typeName: 'coder',
                role: 'Worktree Agent',
                status: 'running',
                createdAt: 1000,
                updatedAt: 1050,
                worktreePath: '/isolated/wt',
                worktreeBranch: 'harni/task-sub_wt_1',
              },
            ],
          },
        }),
      });

      let state = useAgentStore.getState();
      expect(state.subagents['sess_p3_sync']).toHaveLength(1);
      expect(state.subagents['sess_p3_sync'][0].worktreeBranch).toBe('harni/task-sub_wt_1');

      // Now complete subagent with worktree info
      messageHandler({
        data: JSON.stringify({
          type: 'subagent:completed',
          payload: {
            sessionId: 'sess_p3_sync',
            subagentId: 'sub_wt_1',
            status: 'completed',
            result: 'Merged worktree',
            worktreePath: '/isolated/wt',
            worktreeBranch: 'harni/task-sub_wt_1',
          },
        }),
      });

      state = useAgentStore.getState();
      expect(state.subagents['sess_p3_sync'][0].status).toBe('completed');
      expect(state.subagents['sess_p3_sync'][0].worktreePath).toBe('/isolated/wt');
      expect(state.subagents['sess_p3_sync'][0].worktreeBranch).toBe('harni/task-sub_wt_1');

      // Test clearMessages clears session subagents
      useAgentStore.setState({ currentSessionId: 'sess_p3_sync' });
      useAgentStore.getState().clearMessages();
      expect(useAgentStore.getState().subagents['sess_p3_sync']).toBeUndefined();
    } finally {
      globalThis.WebSocket = originalWS;
    }
  });

  it('automatically opens document viewer when receiving file:content and file:diff WebSocket messages', () => {
    let messageHandler: any;
    const fakeWs = {
      readyState: 1,
      send: () => {},
      set onmessage(fn: any) {
        messageHandler = fn;
      },
      get onmessage() {
        return messageHandler;
      },
    };

    const originalWS = globalThis.WebSocket;
    try {
      globalThis.WebSocket = Object.assign(
        function () {
          return fakeWs as any;
        },
        { OPEN: 1 },
      ) as any;
      useAgentStore.setState({ ws: null, isDocumentViewerOpen: false, activeFile: null, activeDiff: null });
      useAgentStore.getState().connect();

      // Test file:content
      messageHandler({
        data: JSON.stringify({
          type: 'file:content',
          payload: { path: 'src/main.ts', content: 'console.log("hello");' },
        }),
      });

      expect(useAgentStore.getState().isDocumentViewerOpen).toBe(true);
      expect(useAgentStore.getState().activeFile?.path).toBe('src/main.ts');
      expect(useAgentStore.getState().activeFile?.content).toBe('console.log("hello");');
      expect(useAgentStore.getState().activeDiff).toBeNull();

      // Close it
      useAgentStore.getState().closeActiveFile();
      expect(useAgentStore.getState().isDocumentViewerOpen).toBe(false);

      // Test file:diff
      messageHandler({
        data: JSON.stringify({
          type: 'file:diff',
          payload: {
            path: 'src/main.ts',
            originalContent: 'old',
            newContent: 'new',
            isNewFile: false,
          },
        }),
      });

      expect(useAgentStore.getState().isDocumentViewerOpen).toBe(true);
      expect(useAgentStore.getState().activeDiff?.path).toBe('src/main.ts');
    } finally {
      globalThis.WebSocket = originalWS;
    }
  });

  it('handles fetchBranches and switchBranch actions correctly', async () => {
    const mockBranches = [
      { name: 'main', current: true },
      { name: 'feature/auth', current: false },
    ];

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: any) => {
      const url = String(input);
      if (url.includes('/api/git/branches/switch')) {
        return new Response(
          JSON.stringify({
            success: true,
            currentBranch: 'feature/auth',
            message: '已切換至分支 feature/auth',
            branches: [
              { name: 'feature/auth', current: true },
              { name: 'main', current: false },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/api/git/branches')) {
        return new Response(
          JSON.stringify({
            isGitRepo: true,
            currentBranch: 'main',
            branches: mockBranches,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    useAgentStore.setState({
      workspaceInfo: { rootPath: '/test/workspace', totalFiles: 10, isGitRepo: true, branch: 'main' },
      branches: [],
      currentBranch: '',
    });

    // 1. Fetch branches
    await useAgentStore.getState().fetchBranches('/test/workspace');
    expect(useAgentStore.getState().branches).toEqual(mockBranches);
    expect(useAgentStore.getState().currentBranch).toBe('main');

    // 2. Switch branch
    const switchRes = await useAgentStore.getState().switchBranch('feature/auth');
    expect(switchRes.success).toBe(true);
    expect(useAgentStore.getState().currentBranch).toBe('feature/auth');
    expect(useAgentStore.getState().workspaceInfo?.branch).toBe('feature/auth');

    fetchSpy.mockRestore();
  });

  it('clears workspaceInfo.branch and sets isGitRepo to false when backend reports non-git repo', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: any) => {
      const url = String(input);
      if (url.includes('/api/git/branches')) {
        return new Response(
          JSON.stringify({
            isGitRepo: false,
            currentBranch: '',
            branches: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    useAgentStore.setState({
      workspaceInfo: {
        rootPath: '/test/non-git-dir',
        totalFiles: 5,
        isGitRepo: true,
        branch: 'main',
      },
      branches: [{ name: 'main', current: true }],
      currentBranch: 'main',
    });

    await useAgentStore.getState().fetchBranches('/test/non-git-dir');

    expect(useAgentStore.getState().branches).toEqual([]);
    expect(useAgentStore.getState().currentBranch).toBe('');
    expect(useAgentStore.getState().workspaceInfo?.isGitRepo).toBe(false);
    expect(useAgentStore.getState().workspaceInfo?.branch).toBeUndefined();

    fetchSpy.mockRestore();
  });

  it('isolates background file:diff focus while accumulating sessionChangedFiles and handles orchestrator WS events', () => {
    const sentPayloads: any[] = [];
    let messageHandler: any = null;
    let openHandler: any = null;
    const fakeWs = {
      readyState: 1,
      send: (raw: string) => sentPayloads.push(JSON.parse(raw)),
      set onmessage(fn: any) {
        messageHandler = fn;
      },
      get onmessage() {
        return messageHandler;
      },
      set onopen(fn: any) {
        openHandler = fn;
      },
      get onopen() {
        return openHandler;
      },
    };

    const sessionA = {
      id: 'sess_fg',
      title: 'Foreground Task',
      status: 'thinking' as const,
      messages: [],
      messageCount: 0,
      mode: 'code' as const,
      createdAt: 1,
      updatedAt: 1,
      folderId: 'f_fg',
    };
    const sessionB = {
      id: 'sess_bg',
      title: 'Background Task',
      status: 'thinking' as const,
      messages: [],
      messageCount: 0,
      mode: 'code' as const,
      createdAt: 2,
      updatedAt: 2,
      folderId: 'f_bg',
    };

    useAgentStore.setState({
      ws: null,
      currentSessionId: 'sess_fg',
      sessions: [sessionA, sessionB],
      folders: [
        { id: 'f_fg', name: 'FG', path: '/repo/fg', createdAt: 1 },
        { id: 'f_bg', name: 'BG', path: '/repo/bg', createdAt: 2 },
      ],
      activeDiff: null,
      isDocumentViewerOpen: false,
      sessionChangedFiles: {},
      swarmBoards: {},
      sessionSchedules: {},
      wakeupLogs: {},
    });

    const originalWS = globalThis.WebSocket;
    try {
      const MockWS = function () {
        return fakeWs as any;
      } as any;
      MockWS.OPEN = 1;
      globalThis.WebSocket = MockWS;
      useAgentStore.getState().connect();

      // Trigger onopen -> subscribes to both sessions
      openHandler?.();
      const subscribedIds = sentPayloads
        .filter((m) => m.type === 'session:subscribe')
        .map((m) => m.payload.sessionId);
      expect(subscribedIds).toEqual(expect.arrayContaining(['sess_fg', 'sess_bg']));

      // 1. Background file:diff must NOT steal focus
      messageHandler({
        data: JSON.stringify({
          type: 'file:diff',
          payload: {
            sessionId: 'sess_bg',
            path: 'src/bg.ts',
            originalContent: 'old',
            newContent: 'new',
          },
        }),
      });
      expect(useAgentStore.getState().isDocumentViewerOpen).toBe(false);
      expect(useAgentStore.getState().activeDiff).toBeNull();
      expect(useAgentStore.getState().sessionChangedFiles['sess_bg']?.[0]?.path).toBe('src/bg.ts');

      // 2. Background subagent:completed modifiedFiles merged
      messageHandler({
        data: JSON.stringify({
          type: 'subagent:completed',
          payload: {
            sessionId: 'sess_bg',
            subagentId: 'sub_1',
            status: 'completed',
            result: 'done',
            durationMs: 100,
            role: 'Coder',
            structuredReport: {
              modifiedFiles: ['src/worker.ts'],
            },
          },
        }),
      });
      expect(useAgentStore.getState().sessionChangedFiles['sess_bg']?.map((f) => f.path)).toEqual(
        expect.arrayContaining(['src/bg.ts', 'src/worker.ts']),
      );

      // 3. Schedule, wakeup, and swarm WS events
      messageHandler({
        data: JSON.stringify({
          type: 'schedule:created',
          payload: {
            sessionId: 'sess_bg',
            scheduleId: 'sch_1',
            kind: 'cron',
            prompt: 'check build',
            cronExpression: '*/5 * * * *',
            iterations: 1,
          },
        }),
      });
      messageHandler({
        data: JSON.stringify({
          type: 'schedule:created',
          payload: {
            sessionId: 'sess_bg',
            scheduleId: 'sch_timer_1',
            kind: 'timer',
            prompt: 'one-shot reminder',
            durationSeconds: 30,
          },
        }),
      });
      expect(useAgentStore.getState().sessionSchedules['sess_bg']).toHaveLength(2);
      expect(
        useAgentStore.getState().sessionSchedules['sess_bg']?.find((s) => s.id === 'sch_1')?.iterations,
      ).toBe(1);

      messageHandler({
        data: JSON.stringify({
          type: 'schedule:triggered',
          payload: { sessionId: 'sess_bg', scheduleId: 'sch_timer_1', prompt: 'one-shot reminder', iteration: 1 },
        }),
      });
      expect(
        useAgentStore.getState().sessionSchedules['sess_bg']?.some((s) => s.id === 'sch_timer_1'),
      ).toBe(false);

      messageHandler({
        data: JSON.stringify({
          type: 'schedule:triggered',
          payload: { sessionId: 'sess_bg', scheduleId: 'sch_1', prompt: 'check build', iteration: 2 },
        }),
      });
      expect(
        useAgentStore.getState().sessionSchedules['sess_bg']?.find((s) => s.id === 'sch_1')?.iterations,
      ).toBe(2);

      messageHandler({
        data: JSON.stringify({
          type: 'wakeup:queued',
          payload: {
            sessionId: 'sess_bg',
            source: 'subagent',
            sourceId: 'sub_1',
            summary: 'Subagent Coder completed',
          },
        }),
      });
      expect(useAgentStore.getState().wakeupLogs['sess_bg']?.length).toBe(1);

      messageHandler({
        data: JSON.stringify({
          type: 'swarm:updated',
          payload: {
            sessionId: 'sess_bg',
            title: 'Refactor Swarm',
            headSeq: 0,
            channels: [],
            members: [],
            messages: [],
            updatedAt: Date.now(),
          },
        }),
      });
      messageHandler({
        data: JSON.stringify({
          type: 'swarm:message',
          payload: {
            id: 'msg_sw_1',
            seq: 1,
            sessionId: 'sess_bg',
            channel: 'main',
            sender: 'worker-1',
            content: '@coordinator finished',
            mentions: ['coordinator'],
            timestamp: Date.now(),
          },
        }),
      });
      expect(useAgentStore.getState().swarmBoards['sess_bg']?.messages.length).toBe(1);

      // 4. openChangedFile opens diff directly when diff exists, and requests file:open with bg workspaceRoot otherwise
      sentPayloads.length = 0;
      useAgentStore.getState().openChangedFile('sess_bg', 'src/bg.ts');
      expect(useAgentStore.getState().isDocumentViewerOpen).toBe(true);
      expect(useAgentStore.getState().activeDiff?.path).toBe('src/bg.ts');

      useAgentStore.getState().openChangedFile('sess_bg', 'src/worker.ts');
      const openReq = sentPayloads.find((m) => m.type === 'file:open');
      expect(openReq?.payload).toEqual({ path: 'src/worker.ts', workspaceRoot: '/repo/bg' });

      // 5. Cross-session approval, question answer, cancel, and subagent kill
      useAgentStore.setState({
        sessions: [
          sessionA,
          {
            ...sessionB,
            pendingApproval: { id: 'tc_bg', name: 'run_command', arguments: { command: 'pnpm test' }, requiresApproval: true },
            pendingQuestion: { toolCallId: 'q_bg', question: 'Proceed?', options: ['Yes'] },
          },
        ],
        subagents: {
          sess_bg: [
            {
              id: 'sub_bg_1',
              parentId: 'main',
              sessionId: 'sess_bg',
              typeName: 'coder',
              role: 'Coder',
              prompt: 'fix',
              status: 'running',
              depth: 1,
              createdAt: 1,
              updatedAt: 1,
            },
          ],
        },
      });

      sentPayloads.length = 0;
      useAgentStore.getState().approveToolForSession('sess_bg', 'tc_bg', true);
      expect(sentPayloads.some((m) => m.type === 'tool:approve' && m.payload.sessionId === 'sess_bg')).toBe(true);
      expect(useAgentStore.getState().sessions.find((s) => s.id === 'sess_bg')?.pendingApproval).toBeNull();

      useAgentStore.getState().answerQuestionForSession('sess_bg', 'q_bg', ['Yes']);
      expect(sentPayloads.some((m) => m.type === 'question:answer' && m.payload.sessionId === 'sess_bg')).toBe(true);
      expect(useAgentStore.getState().sessions.find((s) => s.id === 'sess_bg')?.pendingQuestion).toBeNull();

      useAgentStore.getState().killSubagentForSession('sess_bg', 'sub_bg_1');
      expect(sentPayloads.some((m) => m.type === 'subagent:kill' && m.payload.sessionId === 'sess_bg' && m.payload.subagentId === 'sub_bg_1')).toBe(true);
      expect(useAgentStore.getState().subagents['sess_bg']?.[0]?.status).toBe('cancelled');

      useAgentStore.getState().cancelTaskForSession('sess_bg');
      expect(sentPayloads.some((m) => m.type === 'task:cancel' && m.payload.sessionId === 'sess_bg')).toBe(true);
      expect(useAgentStore.getState().sessions.find((s) => s.id === 'sess_bg')?.status).toBe('cancelled');
    } finally {
      globalThis.WebSocket = originalWS;
    }
  });

  it('handles swarm:quota, swarm:stall WS events and emits swarm actions + /swarm sendPrompt', () => {
    const sentPayloads: any[] = [];
    let messageHandler: any = null;
    let openHandler: any = null;
    const fakeWs = {
      readyState: 1,
      send: (raw: string) => sentPayloads.push(JSON.parse(raw)),
      set onmessage(fn: any) {
        messageHandler = fn;
      },
      get onmessage() {
        return messageHandler;
      },
      set onopen(fn: any) {
        openHandler = fn;
      },
      get onopen() {
        return openHandler;
      },
    };

    const originalWS = globalThis.WebSocket;
    try {
      globalThis.WebSocket = Object.assign(
        function () {
          return fakeWs as any;
        },
        { OPEN: 1 },
      ) as any;

      useAgentStore.setState({
        ws: null,
        currentSessionId: 'sess_swarm_ws',
        subagentsEnabled: false,
        swarmAlerts: {},
        sessions: [
          {
            id: 'sess_swarm_ws',
            title: 'Swarm WS',
            status: 'idle',
            messages: [],
            messageCount: 0,
            mode: 'code',
            createdAt: 1,
            updatedAt: 1,
            folderId: 'folder_default',
          },
        ],
      });
      useAgentStore.getState().connect();
      openHandler?.();

      messageHandler({
        data: JSON.stringify({
          type: 'swarm:quota',
          payload: {
            sessionId: 'sess_swarm_ws',
            memberName: 'ui-dev',
            subagentId: 'sub_1',
            model: 'gemini-2.5-flash',
            message: 'Low quota warning',
            timestamp: 1001,
          },
        }),
      });
      messageHandler({
        data: JSON.stringify({
          type: 'swarm:stall',
          payload: {
            sessionId: 'sess_swarm_ws',
            idleMs: 30000,
            headSeq: 12,
            message: 'Swarm idle for 30s',
            timestamp: 1002,
          },
        }),
      });

      const alerts = useAgentStore.getState().swarmAlerts['sess_swarm_ws'];
      expect(alerts).toHaveLength(2);
      expect(alerts[0]).toMatchObject({ type: 'stall', headSeq: 12, idleMs: 30000 });
      expect(alerts[1]).toMatchObject({ type: 'quota', memberName: 'ui-dev', model: 'gemini-2.5-flash' });

      sentPayloads.length = 0;
      useAgentStore.getState().postSwarmMessage('sess_swarm_ws', '@coordinator hello', 'frontend');
      useAgentStore.getState().switchSwarmMemberModel('sess_swarm_ws', 'ui-dev', 'claude-sonnet-4');
      useAgentStore.getState().manageSwarmWorktree('sess_swarm_ws', 'sub_1', 'merge', 'Merge ui-dev');
      useAgentStore.getState().updateSwarmPlan('sess_swarm_ws', {
        goal: { title: 'Goal', line: 'Line' },
        tasks: { T1: 'Task 1' },
        threads: [{ id: 'th1', title: 'Thread 1', goal: 'G', tasks: ['T1'] }],
        updatedAt: 1003,
      });

      expect(sentPayloads).toEqual(
        expect.arrayContaining([
          { type: 'swarm:post', payload: { sessionId: 'sess_swarm_ws', content: '@coordinator hello', channel: 'frontend' } },
          { type: 'swarm:model', payload: { sessionId: 'sess_swarm_ws', name: 'ui-dev', model: 'claude-sonnet-4' } },
          { type: 'swarm:worktree', payload: { sessionId: 'sess_swarm_ws', subagentId: 'sub_1', action: 'merge', commitMessage: 'Merge ui-dev' } },
          {
            type: 'swarm:plan',
            payload: {
              sessionId: 'sess_swarm_ws',
              plan: {
                goal: { title: 'Goal', line: 'Line' },
                tasks: { T1: 'Task 1' },
                threads: [{ id: 'th1', title: 'Thread 1', goal: 'G', tasks: ['T1'] }],
                updatedAt: 1003,
              },
            },
          },
        ]),
      );

      // sendPrompt with /swarm forces subagentsEnabled: true
      sentPayloads.length = 0;
      useAgentStore.getState().sendPrompt('/swarm build dashboard');
      const promptMsg = sentPayloads.find((m) => m.type === 'user:prompt');
      expect(promptMsg?.payload.subagentsEnabled).toBe(true);

      // Dismiss alert
      useAgentStore.getState().dismissSwarmAlert('sess_swarm_ws', alerts[0].id);
      expect(useAgentStore.getState().swarmAlerts['sess_swarm_ws']).toHaveLength(1);
    } finally {
      globalThis.WebSocket = originalWS;
    }
  });

  it('rollbackCheckpoint, mergeWorktree, discardWorktree, and pruneCheckpoints use HTTP POST only without duplicate ws.send', async () => {
    const sentPayloads: any[] = [];
    const fakeWs = {
      readyState: 1,
      send: vi.fn((raw: string) => sentPayloads.push(JSON.parse(raw))),
    };
    const originalWS = globalThis.WebSocket;
    const originalFetch = globalThis.fetch;

    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/checkpoints?')) {
        return new Response(JSON.stringify({ checkpoints: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    try {
      globalThis.WebSocket = Object.assign(
        function () {
          return fakeWs as any;
        },
        { OPEN: 1 },
      ) as any;
      globalThis.fetch = fetchMock as any;

      useAgentStore.setState({
        ws: fakeWs as any,
        currentSessionId: 'sess_git_ops',
        activeWorktrees: {
          sess_git_ops_merge: { worktreePath: '/tmp/wt-merge', branch: 'harni/merge', sessionId: 'sess_git_ops_merge' } as any,
          sess_git_ops_discard: { worktreePath: '/tmp/wt-discard', branch: 'harni/discard', sessionId: 'sess_git_ops_discard' } as any,
        },
        folders: [{ id: 'folder_1', name: 'Repo', path: '/repo/main', createdAt: 1 }],
        activeFolderId: 'folder_1',
      });

      const rbOk = await useAgentStore.getState().rollbackCheckpoint('sess_git_ops', 'cp_1');
      expect(rbOk).toBe(true);

      const mergeOk = await useAgentStore.getState().mergeWorktree('sess_git_ops_merge', 'Merge wt');
      expect(mergeOk).toBe(true);

      const discardOk = await useAgentStore.getState().discardWorktree('sess_git_ops_discard');
      expect(discardOk).toBe(true);

      await useAgentStore.getState().pruneCheckpoints(5);

      // Must NOT send destructive git ops over WebSocket (loadDirectory may still emit workspace:getDir)
      const sentTypes = sentPayloads.map((p) => p.type);
      expect(sentTypes).not.toContain('checkpoint:rollback');
      expect(sentTypes).not.toContain('worktree:merge');
      expect(sentTypes).not.toContain('worktree:discard');
      expect(sentTypes).not.toContain('checkpoint:prune');

      // Must issue one HTTP POST per operation
      const postCalls = fetchMock.mock.calls.filter(
        (call) => (call[1] as RequestInit | undefined)?.method === 'POST',
      );
      expect(postCalls.map((c) => String(c[0]))).toEqual([
        expect.stringContaining('/api/checkpoints/rollback'),
        expect.stringContaining('/api/worktrees/merge'),
        expect.stringContaining('/api/worktrees/discard'),
        expect.stringContaining('/api/checkpoints/prune'),
      ]);
    } finally {
      globalThis.WebSocket = originalWS;
      globalThis.fetch = originalFetch;
    }
  });

  it('WS auto-reconnect via onclose skips initFromDB and bootstrap REST calls while re-subscribing sessions', async () => {
    vi.useFakeTimers();
    const originalWS = globalThis.WebSocket;
    const prevState = useAgentStore.getState();

    const initFromDBSpy = vi.fn(async () => {});
    const fetchGoogleAuthStatusSpy = vi.fn(async () => {});
    const fetchCredentialsSpy = vi.fn(async () => {});
    const fetchModelsSpy = vi.fn(async () => {});
    const fetchSkillsSpy = vi.fn(async () => {});
    const fetchCheckpointsSpy = vi.fn(async () => {});
    const fetchBranchesSpy = vi.fn(async () => {});

    const instances: Array<{
      readyState: number;
      sent: Array<Record<string, unknown>>;
      onopen: (() => void) | null;
      onclose: (() => void) | null;
      onmessage: ((event: { data: string }) => void) | null;
      onerror: ((err: unknown) => void) | null;
      send: (raw: string) => void;
    }> = [];

    try {
      globalThis.WebSocket = Object.assign(
        function () {
          const instance = {
            readyState: 1,
            sent: [] as Array<Record<string, unknown>>,
            onopen: null as (() => void) | null,
            onclose: null as (() => void) | null,
            onmessage: null as ((event: { data: string }) => void) | null,
            onerror: null as ((err: unknown) => void) | null,
            send(raw: string) {
              this.sent.push(JSON.parse(raw));
            },
          };
          instances.push(instance);
          return instance as unknown as WebSocket;
        },
        { OPEN: 1, CONNECTING: 0 },
      ) as unknown as typeof WebSocket;

      useAgentStore.setState({
        ws: null,
        connected: false,
        currentSessionId: 'sess_reconn_1',
        sessions: [
          {
            id: 'sess_reconn_1',
            title: 'Reconnect Session',
            status: 'streaming',
            messages: [{ id: 'm1', role: 'assistant', content: 'Streaming...', timestamp: 1 }],
            messageCount: 1,
            mode: 'code',
            createdAt: 1,
            updatedAt: 1,
            folderId: 'folder_default',
          },
        ],
        initFromDB: initFromDBSpy,
        fetchGoogleAuthStatus: fetchGoogleAuthStatusSpy,
        fetchCredentials: fetchCredentialsSpy,
        fetchModels: fetchModelsSpy,
        fetchSkills: fetchSkillsSpy,
        fetchCheckpoints: fetchCheckpointsSpy,
        fetchBranches: fetchBranchesSpy,
      });

      // 1. Initial manual connect triggers bootstrap calls once
      useAgentStore.getState().connect('ws://localhost:3001/ws');
      expect(instances).toHaveLength(1);
      expect(initFromDBSpy).toHaveBeenCalledTimes(1);
      expect(fetchGoogleAuthStatusSpy).toHaveBeenCalledTimes(1);
      expect(fetchCredentialsSpy).toHaveBeenCalledTimes(1);
      expect(fetchModelsSpy).toHaveBeenCalledTimes(1);
      expect(fetchSkillsSpy).toHaveBeenCalledTimes(1);
      expect(fetchCheckpointsSpy).toHaveBeenCalledTimes(1);
      expect(fetchBranchesSpy).toHaveBeenCalledTimes(1);

      instances[0]!.onopen?.();
      expect(instances[0]!.sent).toContainEqual({
        type: 'session:subscribe',
        payload: { sessionId: 'sess_reconn_1' },
      });

      // 2. Simulate WS drop -> onclose schedules reconnect timer
      instances[0]!.onclose?.();
      expect(useAgentStore.getState().connected).toBe(false);

      // Advance timers past initial 3000ms reconnect backoff
      await vi.advanceTimersByTimeAsync(3100);

      // Reconnect created a new WebSocket WITHOUT re-calling initFromDB or bootstrap REST calls
      expect(instances).toHaveLength(2);
      expect(initFromDBSpy).toHaveBeenCalledTimes(1);
      expect(fetchGoogleAuthStatusSpy).toHaveBeenCalledTimes(1);
      expect(fetchCredentialsSpy).toHaveBeenCalledTimes(1);
      expect(fetchModelsSpy).toHaveBeenCalledTimes(1);
      expect(fetchSkillsSpy).toHaveBeenCalledTimes(1);
      expect(fetchCheckpointsSpy).toHaveBeenCalledTimes(1);
      expect(fetchBranchesSpy).toHaveBeenCalledTimes(1);

      // Reconnected WS sends session:subscribe on open and keeps streaming message intact
      instances[1]!.onopen?.();
      expect(instances[1]!.sent).toContainEqual({
        type: 'session:subscribe',
        payload: { sessionId: 'sess_reconn_1' },
      });
      expect(useAgentStore.getState().sessions[0]?.messages?.[0]?.content).toBe('Streaming...');
    } finally {
      vi.useRealTimers();
      globalThis.WebSocket = originalWS;
      useAgentStore.setState({
        initFromDB: prevState.initFromDB,
        fetchGoogleAuthStatus: prevState.fetchGoogleAuthStatus,
        fetchCredentials: prevState.fetchCredentials,
        fetchModels: prevState.fetchModels,
        fetchSkills: prevState.fetchSkills,
        fetchCheckpoints: prevState.fetchCheckpoints,
        fetchBranches: prevState.fetchBranches,
        ws: null,
        connected: false,
      });
    }
  });

  it('task:state clears zombie pendingApproval, pendingQuestion, and activeThinking according to status', () => {
    let messageHandler: ((event: { data: string }) => void) | null = null;
    const emitWsMessage = (payload: unknown): void => {
      messageHandler?.({ data: JSON.stringify(payload) });
    };
    const fakeWs = {
      readyState: 1,
      send: () => {},
      set onmessage(fn: ((event: { data: string }) => void) | null) {
        messageHandler = fn;
      },
      get onmessage() {
        return messageHandler;
      },
    };
    const originalWS = globalThis.WebSocket;

    try {
      globalThis.WebSocket = Object.assign(
        function () {
          return fakeWs as unknown as WebSocket;
        },
        { OPEN: 1, CONNECTING: 0 },
      ) as unknown as typeof WebSocket;

      const zombieApproval = {
        id: 'tc_zombie',
        name: 'run_command',
        arguments: { command: 'echo hi' },
        requiresApproval: true,
      };
      const zombieQuestion = {
        toolCallId: 'q_zombie',
        question: 'Continue?',
        options: ['Yes', 'No'],
      };

      useAgentStore.setState({
        ws: null,
        currentSessionId: 'sess_active',
        status: 'waiting_approval',
        pendingApproval: zombieApproval,
        pendingQuestion: zombieQuestion,
        activeThinking: 'Still thinking...',
        sessions: [
          {
            id: 'sess_active',
            title: 'Active',
            status: 'waiting_approval',
            messages: [],
            messageCount: 0,
            mode: 'code',
            createdAt: 1,
            updatedAt: 1,
            folderId: 'folder_default',
            pendingApproval: zombieApproval,
            pendingQuestion: zombieQuestion,
            activeThinking: 'Still thinking...',
          },
          {
            id: 'sess_bg',
            title: 'Background',
            status: 'waiting_user_input',
            messages: [],
            messageCount: 0,
            mode: 'code',
            createdAt: 1,
            updatedAt: 1,
            folderId: 'folder_default',
            pendingApproval: zombieApproval,
            pendingQuestion: zombieQuestion,
            activeThinking: 'BG thinking...',
          },
        ],
      });

      useAgentStore.getState().connect();

      // 1. When status is waiting_approval, pendingApproval is kept while pendingQuestion is cleared
      emitWsMessage({
        type: 'task:state',
        payload: {
          sessionId: 'sess_active',
          status: 'waiting_approval',
          messages: [],
        },
      });
      let state = useAgentStore.getState();
      expect(state.pendingApproval).toEqual(zombieApproval);
      expect(state.pendingQuestion).toBeNull();
      expect(state.activeThinking).toBe('Still thinking...');

      // 2. When task:state arrives with 'idle', pendingApproval, pendingQuestion, and activeThinking are all cleared
      emitWsMessage({
        type: 'task:state',
        payload: {
          sessionId: 'sess_active',
          status: 'idle',
          messages: [],
        },
      });
      state = useAgentStore.getState();
      expect(state.status).toBe('idle');
      expect(state.pendingApproval).toBeNull();
      expect(state.pendingQuestion).toBeNull();
      expect(state.activeThinking).toBe('');
      const activeSess = state.sessions.find((s) => s.id === 'sess_active');
      expect(activeSess?.pendingApproval).toBeNull();
      expect(activeSess?.pendingQuestion).toBeNull();
      expect(activeSess?.activeThinking).toBe('');

      // 3. When task:state arrives with 'completed' for background session, its zombie cards and thinking are cleared too
      emitWsMessage({
        type: 'task:state',
        payload: {
          sessionId: 'sess_bg',
          status: 'completed',
          messages: [],
        },
      });
      const bgSess = useAgentStore.getState().sessions.find((s) => s.id === 'sess_bg');
      expect(bgSess?.status).toBe('completed');
      expect(bgSess?.pendingApproval).toBeNull();
      expect(bgSess?.pendingQuestion).toBeNull();
      expect(bgSess?.activeThinking).toBe('');
    } finally {
      globalThis.WebSocket = originalWS;
    }
  });

  it('settings and chat actions do not throw when localStorage.setItem throws QuotaExceededError', () => {
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError');
    });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      const { setTheme, setMode, setModel } = useAgentStore.getState();
      expect(() => setTheme('dark')).not.toThrow();
      expect(() => setMode('ask')).not.toThrow();
      expect(() => setModel('gpt-5.6-sol')).not.toThrow();
      expect(useAgentStore.getState().theme).toBe('dark');
      expect(useAgentStore.getState().selectedMode).toBe('ask');
      expect(useAgentStore.getState().selectedModel).toBe('gpt-5.6-sol');
      expect(setItemSpy).toHaveBeenCalled();
      expect(warnSpy).toHaveBeenCalled();
    } finally {
      setItemSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });

  it('switchSession calls fetchModels when switching to a session with a different provider', () => {
    const prevFetchModels = useAgentStore.getState().fetchModels;
    const prevFetchBranches = useAgentStore.getState().fetchBranches;
    const fetchModelsSpy = vi.fn().mockResolvedValue(undefined);
    const fetchBranchesSpy = vi.fn().mockResolvedValue(undefined);

    try {
      useAgentStore.setState({
        fetchModels: fetchModelsSpy,
        fetchBranches: fetchBranchesSpy,
        selectedProvider: 'anthropic',
        selectedModel: 'claude-3-5-sonnet',
        currentSessionId: 'sess_p1',
        sessions: [
          {
            id: 'sess_p1',
            title: 'Anthropic Session',
            status: 'idle',
            messages: [],
            messageCount: 0,
            mode: 'code',
            provider: 'anthropic',
            model: 'claude-3-5-sonnet',
            folderId: 'folder_default',
            createdAt: 1,
            updatedAt: 1,
          },
          {
            id: 'sess_p2',
            title: 'OpenAI Session',
            status: 'idle',
            messages: [],
            messageCount: 0,
            mode: 'code',
            provider: 'openai',
            model: 'gpt-4o',
            folderId: 'folder_default',
            createdAt: 2,
            updatedAt: 2,
          },
        ],
      });

      useAgentStore.getState().switchSession('sess_p2');
      expect(useAgentStore.getState().selectedProvider).toBe('openai');
      expect(useAgentStore.getState().selectedModel).toBe('gpt-4o');
      expect(fetchModelsSpy).toHaveBeenCalledWith('openai');

      fetchModelsSpy.mockClear();
      // Switching back to same provider should NOT refetch
      useAgentStore.setState({ selectedProvider: 'openai' });
      useAgentStore.getState().switchSession('sess_p2');
      expect(fetchModelsSpy).not.toHaveBeenCalled();
    } finally {
      useAgentStore.setState({
        fetchModels: prevFetchModels,
        fetchBranches: prevFetchBranches,
      });
    }
  });

  it('deleteSession on a background session preserves streaming status of current session, and deleting current session restores next session state', () => {
    useAgentStore.setState({
      currentSessionId: 'sess_streaming',
      status: 'streaming',
      messages: [{ id: 'm1', role: 'user', content: 'hi', timestamp: 1 }],
      activeThinking: 'thinking...',
      pendingQuestion: {
        toolCallId: 'q_curr',
        question: 'Choose?',
        options: ['A', 'B'],
      },
      sessions: [
        {
          id: 'sess_streaming',
          title: 'Active Streaming',
          status: 'streaming',
          messages: [{ id: 'm1', role: 'user', content: 'hi', timestamp: 1 }],
          messageCount: 1,
          mode: 'code',
          provider: 'anthropic',
          model: 'claude-3-5-sonnet',
          folderId: 'folder_default',
          createdAt: 1,
          updatedAt: 1,
        },
        {
          id: 'sess_bg_idle',
          title: 'Background Idle',
          status: 'idle',
          messages: [],
          messageCount: 0,
          mode: 'ask',
          provider: 'openai',
          model: 'gpt-4o',
          folderId: 'folder_default',
          createdAt: 2,
          updatedAt: 2,
        },
      ],
    });

    // Delete background idle session -> current streaming session must remain streaming
    useAgentStore.getState().deleteSession('sess_bg_idle');
    let state = useAgentStore.getState();
    expect(state.currentSessionId).toBe('sess_streaming');
    expect(state.status).toBe('streaming');
    expect(state.messages).toHaveLength(1);
    expect(state.pendingQuestion?.toolCallId).toBe('q_curr');
    expect(state.sessions.map((s) => s.id)).toEqual(['sess_streaming']);

    // Now add another session and delete the current session -> restores nextSession's state
    useAgentStore.setState({
      sessions: [
        ...state.sessions,
        {
          id: 'sess_next',
          title: 'Next Thinking',
          status: 'thinking',
          messages: [{ id: 'm2', role: 'user', content: 'next', timestamp: 2 }],
          messageCount: 1,
          mode: 'ask',
          provider: 'openai',
          model: 'gpt-4o',
          activeThinking: 'next thinking',
          pendingQuestion: null,
          pendingApproval: null,
          folderId: 'folder_default',
          createdAt: 3,
          updatedAt: 3,
        },
      ],
    });

    useAgentStore.getState().deleteSession('sess_streaming');
    state = useAgentStore.getState();
    expect(state.currentSessionId).toBe('sess_next');
    expect(state.status).toBe('thinking');
    expect(state.activeThinking).toBe('next thinking');
    expect(state.pendingQuestion).toBeNull();
    expect(state.selectedMode).toBe('ask');
    expect(state.messages).toHaveLength(1);
  });

  it('clearMessages and WS error clear pendingQuestion alongside pendingApproval', () => {
    const question = {
      toolCallId: 'q_clear_1',
      question: 'Proceed?',
      options: ['Yes', 'No'],
    };
    const approval = {
      id: 'tc_clear_1',
      name: 'run_command',
      arguments: { command: 'ls' },
      requiresApproval: true,
    };

    useAgentStore.setState({
      currentSessionId: 'sess_clear_q',
      status: 'waiting_user_input',
      pendingQuestion: question,
      pendingApproval: approval,
      sessions: [
        {
          id: 'sess_clear_q',
          title: 'Clear Q',
          status: 'waiting_user_input',
          messages: [],
          messageCount: 0,
          mode: 'code',
          folderId: 'folder_default',
          pendingQuestion: question,
          pendingApproval: approval,
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    });

    useAgentStore.getState().clearMessages();
    expect(useAgentStore.getState().pendingQuestion).toBeNull();
    expect(useAgentStore.getState().pendingApproval).toBeNull();
    expect(useAgentStore.getState().sessions[0]?.pendingQuestion).toBeNull();

    // Test WS error clears pendingQuestion
    let messageHandler: ((event: { data: string }) => void) | null = null;
    const fakeWs = {
      readyState: 1,
      send: () => {},
      set onmessage(fn: ((event: { data: string }) => void) | null) {
        messageHandler = fn;
      },
      get onmessage() {
        return messageHandler;
      },
    };
    const originalWS = globalThis.WebSocket;
    try {
      globalThis.WebSocket = Object.assign(
        function () {
          return fakeWs as unknown as WebSocket;
        },
        { OPEN: 1, CONNECTING: 0 },
      ) as unknown as typeof WebSocket;

      useAgentStore.setState({
        ws: null,
        pendingQuestion: question,
        pendingApproval: approval,
        sessions: [
          {
            id: 'sess_clear_q',
            title: 'Clear Q',
            status: 'waiting_user_input',
            messages: [],
            messageCount: 0,
            mode: 'code',
            folderId: 'folder_default',
            pendingQuestion: question,
            pendingApproval: approval,
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      });

      useAgentStore.getState().connect();
      fakeWs.onmessage?.({
        data: JSON.stringify({
          type: 'error',
          payload: { sessionId: 'sess_clear_q', code: 'INTERNAL_ERROR', message: 'boom' },
        }),
      });

      expect(useAgentStore.getState().pendingQuestion).toBeNull();
      expect(useAgentStore.getState().pendingApproval).toBeNull();
      expect(useAgentStore.getState().sessions[0]?.pendingQuestion).toBeNull();
    } finally {
      globalThis.WebSocket = originalWS;
    }
  });

  it('ignores stale fetchCheckpoints and fetchBranches responses when newer requests are issued', async () => {
    let resolveCkpt1!: (val: Response) => void;
    let resolveCkpt2!: (val: Response) => void;
    let resolveBr1!: (val: Response) => void;
    let resolveBr2!: (val: Response) => void;

    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/checkpoints') && url.includes('ws_old')) {
        return new Promise<Response>((r) => {
          resolveCkpt1 = r;
        });
      }
      if (url.includes('/api/checkpoints') && url.includes('ws_new')) {
        return new Promise<Response>((r) => {
          resolveCkpt2 = r;
        });
      }
      if (url.includes('/api/git/branches') && url.includes('ws_old')) {
        return new Promise<Response>((r) => {
          resolveBr1 = r;
        });
      }
      if (url.includes('/api/git/branches') && url.includes('ws_new')) {
        return new Promise<Response>((r) => {
          resolveBr2 = r;
        });
      }
      return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
    });

    const pCkpt1 = useAgentStore.getState().fetchCheckpoints('/ws_old');
    const pCkpt2 = useAgentStore.getState().fetchCheckpoints('/ws_new');
    const pBr1 = useAgentStore.getState().fetchBranches('/ws_old');
    const pBr2 = useAgentStore.getState().fetchBranches('/ws_new');

    // New requests resolve first
    resolveCkpt2(
      new Response(
        JSON.stringify({
          checkpoints: [{ id: 'ckpt_new', sessionId: 's2', commitHash: 'abc', createdAt: 2 }],
        }),
        { status: 200 },
      ),
    );
    resolveBr2(
      new Response(
        JSON.stringify({
          branches: [{ name: 'feature/new', current: true }],
          currentBranch: 'feature/new',
          isGitRepo: true,
        }),
        { status: 200 },
      ),
    );
    await Promise.all([pCkpt2, pBr2]);

    expect(useAgentStore.getState().checkpoints.map((c) => c.id)).toEqual(['ckpt_new']);
    expect(useAgentStore.getState().currentBranch).toBe('feature/new');

    // Stale requests resolve later -> must NOT overwrite new state
    resolveCkpt1(
      new Response(
        JSON.stringify({
          checkpoints: [{ id: 'ckpt_old', sessionId: 's1', commitHash: 'xyz', createdAt: 1 }],
        }),
        { status: 200 },
      ),
    );
    resolveBr1(
      new Response(
        JSON.stringify({
          branches: [{ name: 'old-branch', current: true }],
          currentBranch: 'old-branch',
          isGitRepo: true,
        }),
        { status: 200 },
      ),
    );
    await Promise.all([pCkpt1, pBr1]);

    expect(useAgentStore.getState().checkpoints.map((c) => c.id)).toEqual(['ckpt_new']);
    expect(useAgentStore.getState().currentBranch).toBe('feature/new');
  });

  it('createMemory increments memoryTotal and deleteMemory decrements memoryTotal (clamped at 0)', async () => {
    const createdMemory = {
      id: 'mem_1',
      title: 'Test Memory',
      content: 'Use strict TS',
      category: 'preference',
      scope: 'global',
      pinned: false,
      createdAt: 100,
      updatedAt: 100,
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      if (init?.method === 'POST') {
        return new Response(JSON.stringify({ memory: createdMemory }), { status: 200 });
      }
      if (init?.method === 'DELETE') {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    useAgentStore.setState({
      memories: [],
      memoryTotal: 5,
      memoryStats: { total: 5, globalCount: 5, workspaceCount: 0, pinnedCount: 0 },
    });

    const created = await useAgentStore.getState().createMemory({
      title: 'Test Memory',
      content: 'Use strict TS',
      category: 'preference',
      scope: 'global',
    });

    expect(created?.id).toBe('mem_1');
    expect(useAgentStore.getState().memoryTotal).toBe(6);

    const deleted = await useAgentStore.getState().deleteMemory('mem_1');
    expect(deleted).toBe(true);
    expect(useAgentStore.getState().memoryTotal).toBe(5);

    // Clamp at 0 when deleting from 0
    useAgentStore.setState({ memoryTotal: 0 });
    await useAgentStore.getState().deleteMemory('mem_nonexistent');
    expect(useAgentStore.getState().memoryTotal).toBe(0);
  });

  it('flushes buffered subagent:token chunks immediately on ws.onclose', () => {
    let closeHandler: (() => void) | null = null;
    let messageHandler: ((event: { data: string }) => void) | null = null;
    const fakeWs = {
      readyState: 1,
      send: () => {},
      set onclose(fn: (() => void) | null) {
        closeHandler = fn;
      },
      get onclose() {
        return closeHandler;
      },
      set onmessage(fn: ((event: { data: string }) => void) | null) {
        messageHandler = fn;
      },
      get onmessage() {
        return messageHandler;
      },
    };
    const originalWS = globalThis.WebSocket;
    vi.useFakeTimers();

    try {
      globalThis.WebSocket = Object.assign(
        function () {
          return fakeWs as unknown as WebSocket;
        },
        { OPEN: 1, CONNECTING: 0 },
      ) as unknown as typeof WebSocket;

      useAgentStore.setState({
        ws: null,
        currentSessionId: 'sess_sub_close',
        subagents: {
          sess_sub_close: [
            {
              id: 'sub_c1',
              parentId: 'parent',
              sessionId: 'sess_sub_close',
              typeName: 'coder',
              role: 'Coder',
              prompt: 'task',
              status: 'running',
              depth: 1,
              createdAt: 1,
              updatedAt: 1,
            },
          ],
        },
      });

      useAgentStore.getState().connect();

      fakeWs.onmessage?.({
        data: JSON.stringify({
          type: 'subagent:token',
          payload: {
            sessionId: 'sess_sub_close',
            subagentId: 'sub_c1',
            text: 'Buffered chunk',
            isThinking: false,
          },
        }),
      });

      // Not flushed synchronously before 50ms
      expect(useAgentStore.getState().subagents['sess_sub_close'][0]?.streamingText).toBeUndefined();

      // Trigger ws.onclose -> must flush immediately without waiting 50ms
      fakeWs.onclose?.();
      expect(useAgentStore.getState().subagents['sess_sub_close'][0]?.streamingText).toBe('Buffered chunk');
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
      globalThis.WebSocket = originalWS;
    }
  });

  it('compactSession sends session:compact over WS and session:compacted appends notice message', () => {
    const sentPayloads: Array<{ type: string; payload: unknown }> = [];
    const originalWS = globalThis.WebSocket;
    let fakeWs: any = null;

    class MockWS {
      static OPEN = 1;
      readyState = 1;
      onopen: (() => void) | null = null;
      onmessage: ((event: { data: string }) => void) | null = null;
      onclose: (() => void) | null = null;
      onerror: ((err: unknown) => void) | null = null;
      send = vi.fn((raw: string) => {
        sentPayloads.push(JSON.parse(raw));
      });
      close = vi.fn();
      constructor() {
        fakeWs = this;
      }
    }
    globalThis.WebSocket = MockWS as unknown as typeof WebSocket;

    try {
      useAgentStore.setState({
        ws: null,
        currentSessionId: 'sess_compact_store',
        messages: [
          { id: 'm1', role: 'user', content: 'Hello', timestamp: 1 },
          { id: 'm2', role: 'assistant', content: 'World', timestamp: 2 },
        ],
        sessions: [
          {
            id: 'sess_compact_store',
            title: 'Compact Test',
            status: 'idle',
            messages: [
              { id: 'm1', role: 'user', content: 'Hello', timestamp: 1 },
              { id: 'm2', role: 'assistant', content: 'World', timestamp: 2 },
            ],
            messageCount: 2,
            mode: 'code',
            provider: 'cline',
            model: 'test-model',
            folderId: 'folder_default',
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      });

      useAgentStore.getState().connect();
      fakeWs.onopen?.();
      useAgentStore.getState().compactSession();

      const compactMsg = sentPayloads.find((m) => m.type === 'session:compact');
      expect(compactMsg).toBeDefined();
      expect(compactMsg?.payload).toMatchObject({
        sessionId: 'sess_compact_store',
      });

      fakeWs.onmessage?.({
        data: JSON.stringify({
          type: 'session:compacted',
          payload: {
            sessionId: 'sess_compact_store',
            beforeCount: 10,
            afterCount: 7,
            beforeTokens: 2000,
            afterTokens: 900,
            prunedCount: 3,
          },
        }),
      });

      const msgs = useAgentStore.getState().messages;
      expect(msgs[msgs.length - 1]?.content).toContain('上下文已壓縮：訊息 10 → 7 則，估算 Token 2000 → 900');
    } finally {
      globalThis.WebSocket = originalWS;
    }
  });

  it('dispatches desktop notifications on task completion, tool approval, question ask, and swarm stall', () => {
    const originalWS = globalThis.WebSocket;
    const originalNotification = globalThis.Notification;
    const originalHidden = Object.getOwnPropertyDescriptor(document, 'hidden');
    let fakeWs: any = null;
    const dispatchedNotifications: Array<{ title: string; body?: string; onclick?: (() => void) | null }> = [];

    class MockWS {
      static OPEN = 1;
      readyState = 1;
      onopen: (() => void) | null = null;
      onmessage: ((event: { data: string }) => void) | null = null;
      onclose: (() => void) | null = null;
      onerror: ((err: unknown) => void) | null = null;
      send = vi.fn();
      close = vi.fn();
      constructor() {
        fakeWs = this;
      }
    }
    class MockNotification {
      static permission: NotificationPermission = 'granted';
      static requestPermission = vi.fn().mockResolvedValue('granted');
      onclick: (() => void) | null = null;
      close = vi.fn();
      constructor(public title: string, options?: NotificationOptions) {
        const entry = { title, body: options?.body, onclick: null as (() => void) | null };
        dispatchedNotifications.push(entry);
        Object.defineProperty(this, 'onclick', {
          get: () => entry.onclick,
          set: (fn) => {
            entry.onclick = fn;
          },
        });
      }
    }

    globalThis.WebSocket = MockWS as unknown as typeof WebSocket;
    Object.defineProperty(globalThis, 'Notification', {
      configurable: true,
      writable: true,
      value: MockNotification,
    });
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });

    try {
      useAgentStore.setState({
        ws: null,
        notificationsEnabled: true,
        notificationSoundEnabled: false,
        notifyOnlyWhenHidden: true,
        currentSessionId: 'sess_notif_active',
        activeWorkspaceView: 'chat',
        sessions: [
          {
            id: 'sess_notif_active',
            title: 'Active Session',
            status: 'thinking',
            messages: [],
            messageCount: 0,
            mode: 'code',
            provider: 'cline',
            model: 'test-model',
            folderId: 'folder_default',
            createdAt: 1,
            updatedAt: 1,
          },
          {
            id: 'sess_notif_bg',
            title: 'Background Session',
            status: 'idle',
            messages: [],
            messageCount: 0,
            mode: 'code',
            provider: 'cline',
            model: 'test-model',
            folderId: 'folder_default',
            createdAt: 2,
            updatedAt: 2,
          },
        ],
      });

      useAgentStore.getState().connect();

      // 1. task:status busy -> completed
      fakeWs.onmessage?.({
        data: JSON.stringify({
          type: 'task:status',
          payload: { sessionId: 'sess_notif_active', taskId: 't1', status: 'completed' },
        }),
      });
      expect(dispatchedNotifications).toHaveLength(1);
      expect(dispatchedNotifications[0]?.title).toBe('Harni：任務執行完成');

      // 2. tool:request with requiresApproval
      fakeWs.onmessage?.({
        data: JSON.stringify({
          type: 'tool:request',
          payload: {
            id: 'tc_1',
            name: 'run_command',
            arguments: { command: 'ls' },
            requiresApproval: true,
            sessionId: 'sess_notif_bg',
          },
        }),
      });
      expect(dispatchedNotifications).toHaveLength(2);
      expect(dispatchedNotifications[1]?.title).toBe('Harni：需要工具審批');
      expect(dispatchedNotifications[1]?.body).toContain('run_command');

      // 3. question:ask
      fakeWs.onmessage?.({
        data: JSON.stringify({
          type: 'question:ask',
          payload: {
            toolCallId: 'q_1',
            question: 'Deploy to staging?',
            options: ['Yes', 'No'],
            sessionId: 'sess_notif_active',
          },
        }),
      });
      expect(dispatchedNotifications).toHaveLength(3);
      expect(dispatchedNotifications[2]?.title).toBe('Harni：等待您的決策回覆');

      // 4. swarm:stall -> clicking switches to orchestrator view
      fakeWs.onmessage?.({
        data: JSON.stringify({
          type: 'swarm:stall',
          payload: {
            sessionId: 'sess_notif_bg',
            idleMs: 120000,
            headSeq: 4,
            message: 'Swarm stalled for 2m',
            timestamp: Date.now(),
          },
        }),
      });
      expect(dispatchedNotifications).toHaveLength(4);
      expect(dispatchedNotifications[3]?.title).toBe('Harni：Swarm 協作停滯告警');

      dispatchedNotifications[3]?.onclick?.();
      expect(useAgentStore.getState().currentSessionId).toBe('sess_notif_bg');
      expect(useAgentStore.getState().activeWorkspaceView).toBe('orchestrator');
    } finally {
      globalThis.WebSocket = originalWS;
      Object.defineProperty(globalThis, 'Notification', {
        configurable: true,
        writable: true,
        value: originalNotification,
      });
      if (originalHidden) {
        Object.defineProperty(document, 'hidden', originalHidden);
      }
    }
  });

  it('manages follow-up prompt queue and auto-flushes ONLY on completed status', () => {
    const sentMessages: Array<{ type: string; payload: { prompt?: string; sessionId?: string } }> = [];
    const fakeWs: {
      readyState: number;
      send: (data: string) => void;
      onmessage: ((event: { data: string }) => void) | null;
    } = {
      readyState: 1,
      send: vi.fn((data: string) => {
        sentMessages.push(JSON.parse(data));
      }),
      onmessage: null,
    };

    const originalWS = globalThis.WebSocket;
    try {
      const MockWS = function () {
        return fakeWs as unknown as WebSocket;
      } as unknown as typeof WebSocket;
      (MockWS as unknown as { OPEN: number }).OPEN = 1;
      globalThis.WebSocket = MockWS;

      useAgentStore.setState({
        ws: null,
        currentSessionId: 'sess_queue_store',
        status: 'thinking',
        queuedPrompts: {},
        sessions: [
          {
            id: 'sess_queue_store',
            folderId: 'folder_default',
            title: 'Queue Test',
            status: 'thinking',
            messages: [],
            messageCount: 0,
            mode: 'code',
            provider: 'cline',
            model: 'test-model',
            createdAt: 1000,
            updatedAt: 1000,
          },
        ],
      });

      useAgentStore.getState().connect();
      useAgentStore.setState({ ws: fakeWs as unknown as WebSocket });

      const { enqueuePrompt, updateQueuedPrompt, removeQueuedPrompt, clearQueuedPrompts } =
        useAgentStore.getState();

      enqueuePrompt('sess_queue_store', { prompt: 'First queued' });
      enqueuePrompt('sess_queue_store', { prompt: 'Second queued' });
      enqueuePrompt('sess_queue_store', { prompt: 'Third queued' });

      let queue = useAgentStore.getState().queuedPrompts['sess_queue_store'] || [];
      expect(queue).toHaveLength(3);

      updateQueuedPrompt('sess_queue_store', queue[0]!.id, 'First queued edited');
      removeQueuedPrompt('sess_queue_store', queue[2]!.id);

      queue = useAgentStore.getState().queuedPrompts['sess_queue_store'] || [];
      expect(queue).toHaveLength(2);
      expect(queue[0]?.prompt).toBe('First queued edited');

      // Error status must NOT flush queue
      fakeWs.onmessage?.({
        data: JSON.stringify({
          type: 'task:status',
          payload: { sessionId: 'sess_queue_store', status: 'error' },
        }),
      });
      expect(useAgentStore.getState().queuedPrompts['sess_queue_store']).toHaveLength(2);
      expect(sentMessages.some((m) => m.type === 'user:prompt')).toBe(false);

      // Cancelled status must NOT flush queue
      fakeWs.onmessage?.({
        data: JSON.stringify({
          type: 'task:status',
          payload: { sessionId: 'sess_queue_store', status: 'cancelled' },
        }),
      });
      expect(useAgentStore.getState().queuedPrompts['sess_queue_store']).toHaveLength(2);

      // Completed status MUST flush next item
      fakeWs.onmessage?.({
        data: JSON.stringify({
          type: 'task:status',
          payload: { sessionId: 'sess_queue_store', status: 'completed' },
        }),
      });
      expect(useAgentStore.getState().queuedPrompts['sess_queue_store']).toHaveLength(1);
      const userPromptMsg = sentMessages.find((m) => m.type === 'user:prompt');
      expect(userPromptMsg?.payload.prompt).toBe('First queued edited');

      clearQueuedPrompts('sess_queue_store');
      expect(useAgentStore.getState().queuedPrompts['sess_queue_store']).toBeUndefined();
    } finally {
      globalThis.WebSocket = originalWS;
    }
  });

  it('renames and toggles pin on sessions', () => {
    useAgentStore.setState({
      sessions: [
        {
          id: 'sess_pin_1',
          folderId: 'folder_default',
          title: 'Initial Title',
          status: 'idle',
          messages: [],
          messageCount: 0,
          mode: 'code',
          pinned: false,
          createdAt: 1000,
          updatedAt: 1000,
        },
      ],
    });

    const { renameSession, togglePinSession } = useAgentStore.getState();
    renameSession('sess_pin_1', '  Updated Title  ');
    expect(useAgentStore.getState().sessions[0]?.title).toBe('Updated Title');

    // Empty title is ignored
    renameSession('sess_pin_1', '   ');
    expect(useAgentStore.getState().sessions[0]?.title).toBe('Updated Title');

    togglePinSession('sess_pin_1');
    expect(useAgentStore.getState().sessions[0]?.pinned).toBe(true);
    togglePinSession('sess_pin_1');
    expect(useAgentStore.getState().sessions[0]?.pinned).toBe(false);
  });

  it('editAndResendFromMessage truncates history, optionally rolls back checkpoint, preserves attachments, and resends', async () => {
    const sentMessages: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const fakeWs = {
      readyState: 1,
      send: vi.fn((data: string) => {
        sentMessages.push(JSON.parse(data) as { type: string; payload: Record<string, unknown> });
      }),
    };

    const rollbackSpy = vi.fn().mockResolvedValue(true);
    const originalRollback = useAgentStore.getState().rollbackCheckpoint;

    const attachment = {
      id: 'att_edit_1',
      name: 'spec.md',
      size: 100,
      type: 'text/markdown',
      content: '# Spec',
    };

    const initialMessages = [
      { id: 'u1', role: 'user' as const, content: 'First prompt', timestamp: 1000 },
      { id: 'a1', role: 'assistant' as const, content: 'First reply', timestamp: 1100 },
      {
        id: 'u2',
        role: 'user' as const,
        content: 'Second prompt',
        attachments: [attachment],
        timestamp: 2000,
      },
      { id: 'a2', role: 'assistant' as const, content: 'Second reply', timestamp: 2100 },
    ];

    try {
      useAgentStore.setState({
        ws: fakeWs as unknown as WebSocket,
        currentSessionId: 'sess_edit_1',
        status: 'idle',
        messages: initialMessages,
        rollbackCheckpoint: rollbackSpy,
        sessions: [
          {
            id: 'sess_edit_1',
            folderId: 'folder_default',
            title: 'Edit Session',
            status: 'idle',
            messages: initialMessages,
            messageCount: 4,
            mode: 'code',
            provider: 'cline',
            model: 'test-model',
            createdAt: 1000,
            updatedAt: 2100,
          },
        ],
      });

      const { editAndResendFromMessage } = useAgentStore.getState();

      // Empty/whitespace prompt is ignored
      await editAndResendFromMessage('u2', '   ');
      expect(useAgentStore.getState().messages).toHaveLength(4);
      expect(rollbackSpy).not.toHaveBeenCalled();

      // Unknown messageId is ignored
      await editAndResendFromMessage('unknown_id', 'Updated prompt');
      expect(useAgentStore.getState().messages).toHaveLength(4);

      // Edit u2 with checkpoint rollback
      await editAndResendFromMessage('u2', '  Updated second prompt  ', {
        rollbackCheckpointId: 'ckpt_2',
      });

      expect(rollbackSpy).toHaveBeenCalledWith('sess_edit_1', 'ckpt_2');
      const state = useAgentStore.getState();
      // u1, a1 preserved, u2 replaced by new sent user message
      expect(state.messages).toHaveLength(3);
      expect(state.messages[0]?.id).toBe('u1');
      expect(state.messages[1]?.id).toBe('a1');
      expect(state.messages[2]?.content).toBe('Updated second prompt');
      expect(state.messages[2]?.attachments).toEqual([attachment]);

      const promptFrame = sentMessages.find((m) => m.type === 'user:prompt');
      expect(promptFrame?.payload.prompt).toBe('Updated second prompt');
      expect(promptFrame?.payload.attachments).toEqual([attachment]);
      expect(promptFrame?.payload.history).toHaveLength(2);
    } finally {
      useAgentStore.setState({ rollbackCheckpoint: originalRollback });
    }
  });

  it('editAndResendFromMessage aborts without truncating or sending when rollbackCheckpoint returns false', async () => {
    const rollbackSpy = vi.fn().mockResolvedValue(false);
    const sendPromptSpy = vi.fn();
    const originalRollback = useAgentStore.getState().rollbackCheckpoint;
    const originalSendPrompt = useAgentStore.getState().sendPrompt;

    const initialMessages = [
      { id: 'u1', role: 'user' as const, content: 'First prompt', timestamp: 1000 },
      { id: 'a1', role: 'assistant' as const, content: 'First reply', timestamp: 1100 },
      { id: 'u2', role: 'user' as const, content: 'Second prompt', timestamp: 2000 },
      { id: 'a2', role: 'assistant' as const, content: 'Second reply', timestamp: 2100 },
    ];

    try {
      useAgentStore.setState({
        currentSessionId: 'sess_rb_fail',
        status: 'idle',
        messages: initialMessages,
        rollbackCheckpoint: rollbackSpy,
        sendPrompt: sendPromptSpy,
        sessions: [
          {
            id: 'sess_rb_fail',
            folderId: 'folder_default',
            title: 'Rollback Fail Session',
            status: 'idle',
            messages: initialMessages,
            messageCount: 4,
            mode: 'code',
            provider: 'cline',
            model: 'test-model',
            createdAt: 1000,
            updatedAt: 2100,
          },
        ],
      });

      await useAgentStore.getState().editAndResendFromMessage('u2', 'Updated prompt', {
        rollbackCheckpointId: 'ckpt_fail',
      });

      expect(rollbackSpy).toHaveBeenCalledWith('sess_rb_fail', 'ckpt_fail');
      expect(sendPromptSpy).not.toHaveBeenCalled();
      const state = useAgentStore.getState();
      expect(state.messages).toEqual(initialMessages);
      expect(state.sessions.find((s) => s.id === 'sess_rb_fail')?.messages).toEqual(initialMessages);
    } finally {
      useAgentStore.setState({
        rollbackCheckpoint: originalRollback,
        sendPrompt: originalSendPrompt,
      });
    }
  });

  it('editAndResendFromMessage aborts without mutating new session if currentSessionId changes during rollback', async () => {
    let resolveRollback!: (value: boolean) => void;
    const rollbackSpy = vi.fn().mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          resolveRollback = resolve;
        }),
    );
    const sendPromptSpy = vi.fn();
    const originalRollback = useAgentStore.getState().rollbackCheckpoint;
    const originalSendPrompt = useAgentStore.getState().sendPrompt;

    const sess1Messages = [
      { id: 'u1', role: 'user' as const, content: 'Session 1 first', timestamp: 1000 },
      { id: 'u2', role: 'user' as const, content: 'Session 1 second', timestamp: 2000 },
    ];
    const sess2Messages = [
      { id: 's2_u1', role: 'user' as const, content: 'Session 2 first', timestamp: 3000 },
    ];

    try {
      useAgentStore.setState({
        currentSessionId: 'sess_1',
        status: 'idle',
        messages: sess1Messages,
        rollbackCheckpoint: rollbackSpy,
        sendPrompt: sendPromptSpy,
        sessions: [
          {
            id: 'sess_1',
            folderId: 'folder_default',
            title: 'Session 1',
            status: 'idle',
            messages: sess1Messages,
            messageCount: 2,
            mode: 'code',
            provider: 'cline',
            model: 'test-model',
            createdAt: 1000,
            updatedAt: 2000,
          },
          {
            id: 'sess_2',
            folderId: 'folder_default',
            title: 'Session 2',
            status: 'idle',
            messages: sess2Messages,
            messageCount: 1,
            mode: 'code',
            provider: 'cline',
            model: 'test-model',
            createdAt: 3000,
            updatedAt: 3000,
          },
        ],
      });

      const pendingEdit = useAgentStore.getState().editAndResendFromMessage('u2', 'Updated prompt', {
        rollbackCheckpointId: 'ckpt_1',
      });

      // Switch active session while rollbackCheckpoint is still awaiting
      useAgentStore.setState({
        currentSessionId: 'sess_2',
        messages: sess2Messages,
      });

      resolveRollback(true);
      await pendingEdit;

      expect(rollbackSpy).toHaveBeenCalledWith('sess_1', 'ckpt_1');
      expect(sendPromptSpy).not.toHaveBeenCalled();
      const state = useAgentStore.getState();
      expect(state.currentSessionId).toBe('sess_2');
      expect(state.messages).toEqual(sess2Messages);
      expect(state.sessions.find((s) => s.id === 'sess_2')?.messages).toEqual(sess2Messages);
      expect(state.sessions.find((s) => s.id === 'sess_1')?.messages).toEqual(sess1Messages);
    } finally {
      useAgentStore.setState({
        rollbackCheckpoint: originalRollback,
        sendPrompt: originalSendPrompt,
      });
    }
  });

  it('forkSessionFromMessage creates a new forked session up to target message and switches to it', () => {
    const initialMessages = [
      { id: 'u1', role: 'user' as const, content: 'First prompt', timestamp: 1000 },
      { id: 'a1', role: 'assistant' as const, content: 'First reply', timestamp: 1100 },
      { id: 'u2', role: 'user' as const, content: 'Second prompt', timestamp: 2000 },
      { id: 'a2', role: 'assistant' as const, content: 'Second reply', timestamp: 2100 },
    ];

    useAgentStore.setState({
      ws: null,
      currentSessionId: 'sess_orig',
      activeFolderId: 'folder_custom',
      selectedMode: 'code',
      selectedProvider: 'cline',
      selectedModel: 'test-model',
      status: 'error',
      activeThinking: 'stale thinking',
      messages: initialMessages,
      sessions: [
        {
          id: 'sess_orig',
          folderId: 'folder_custom',
          title: 'Original Task',
          status: 'error',
          messages: initialMessages,
          messageCount: 4,
          mode: 'code',
          provider: 'cline',
          model: 'test-model',
          createdAt: 1000,
          updatedAt: 2100,
        },
      ],
    });

    const { forkSessionFromMessage } = useAgentStore.getState();

    // Unknown messageId is ignored
    forkSessionFromMessage('non_existent');
    expect(useAgentStore.getState().sessions).toHaveLength(1);

    // Fork at u2 (index 2 => 3 messages: u1, a1, u2)
    forkSessionFromMessage('u2');

    const state = useAgentStore.getState();
    expect(state.sessions).toHaveLength(2);
    const forked = state.sessions[0]!;
    expect(forked.id).not.toBe('sess_orig');
    expect(forked.title).toBe('Original Task (Fork)');
    expect(forked.folderId).toBe('folder_custom');
    expect(forked.messageCount).toBe(3);
    expect(forked.messages?.map((m) => m.id)).toEqual(['u1', 'a1', 'u2']);

    expect(state.currentSessionId).toBe(forked.id);
    expect(state.messages.map((m) => m.id)).toEqual(['u1', 'a1', 'u2']);
    expect(state.status).toBe('idle');
    expect(state.activeThinking).toBe('');
    expect(state.pendingApproval).toBeNull();
    expect(state.pendingQuestion).toBeNull();

    // Forking an already "(Fork)" session should not double "(Fork)"
    forkSessionFromMessage('u1');
    const secondFork = useAgentStore.getState().sessions[0]!;
    expect(secondFork.title).toBe('Original Task (Fork)');
    expect(secondFork.messageCount).toBe(1);
  });

  it('flushNextQueuedPrompt preserves queuedPrompts and calls connect when ws is null or closed', () => {
    const originalWS = globalThis.WebSocket;
    const connectSpy = vi.fn();
    const originalConnect = useAgentStore.getState().connect;

    try {
      const MockWS = Object.assign(
        vi.fn(() => ({ readyState: 3 })),
        { OPEN: 1, CLOSED: 3 },
      ) as unknown as typeof WebSocket;
      globalThis.WebSocket = MockWS;

      useAgentStore.setState({
        ws: null,
        currentSessionId: 'sess_q_active',
        connect: connectSpy,
        queuedPrompts: {
          sess_q_active: [
            { id: 'q_1', prompt: 'Queued active prompt', createdAt: 1000 },
          ],
          sess_q_bg: [
            { id: 'q_2', prompt: 'Queued background prompt', createdAt: 1001 },
          ],
        },
        sessions: [
          {
            id: 'sess_q_active',
            folderId: 'folder_default',
            title: 'Active Queue Session',
            status: 'idle',
            messages: [],
            messageCount: 0,
            mode: 'code',
            provider: 'cline',
            model: 'test-model',
            createdAt: 1000,
            updatedAt: 1000,
          },
          {
            id: 'sess_q_bg',
            folderId: 'folder_default',
            title: 'Background Queue Session',
            status: 'idle',
            messages: [],
            messageCount: 0,
            mode: 'code',
            provider: 'cline',
            model: 'test-model',
            createdAt: 1000,
            updatedAt: 1000,
          },
        ],
      });

      // 1. ws is null -> neither active nor background queue item should be dropped
      useAgentStore.getState().flushNextQueuedPrompt('sess_q_active');
      expect(connectSpy).toHaveBeenCalledTimes(1);
      expect(useAgentStore.getState().queuedPrompts['sess_q_active']).toHaveLength(1);
      expect(useAgentStore.getState().queuedPrompts['sess_q_active']?.[0]?.id).toBe('q_1');

      useAgentStore.getState().flushNextQueuedPrompt('sess_q_bg');
      expect(connectSpy).toHaveBeenCalledTimes(2);
      expect(useAgentStore.getState().queuedPrompts['sess_q_bg']).toHaveLength(1);
      expect(useAgentStore.getState().queuedPrompts['sess_q_bg']?.[0]?.id).toBe('q_2');

      // 2. ws is CLOSED (readyState !== WebSocket.OPEN) -> still preserved
      const closedWs = { readyState: 3 } as unknown as WebSocket;
      useAgentStore.setState({ ws: closedWs });

      useAgentStore.getState().flushNextQueuedPrompt('sess_q_active');
      useAgentStore.getState().flushNextQueuedPrompt('sess_q_bg');
      expect(connectSpy).toHaveBeenCalledTimes(4);
      expect(useAgentStore.getState().queuedPrompts['sess_q_active']).toHaveLength(1);
      expect(useAgentStore.getState().queuedPrompts['sess_q_bg']).toHaveLength(1);
    } finally {
      useAgentStore.setState({ connect: originalConnect });
      globalThis.WebSocket = originalWS;
    }
  });

  it('loginWithGoogle ignores untrusted postMessage origins and accepts valid local origin', async () => {
    const fakePopup = { closed: false, close: vi.fn() } as unknown as Window;
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(fakePopup);
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () => new Response(JSON.stringify({ credentials: {}, models: [] }), { status: 200 }),
    );
    useAgentStore.setState({ googleAuthInfo: { authenticated: false } });

    try {
      const loginPromise = useAgentStore.getState().loginWithGoogle();

      // Untrusted origin must be ignored
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: 'https://evil.example',
          data: {
            type: 'GOOGLE_AUTH_SUCCESS',
            data: { email: 'attacker@evil.example', name: 'Evil', authenticatedAt: 1 },
          },
        }),
      );
      await new Promise((r) => setTimeout(r, 20));
      expect(useAgentStore.getState().googleAuthInfo?.authenticated).toBe(false);

      // Trusted origin accepted
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: 'http://localhost:3001',
          data: {
            type: 'GOOGLE_AUTH_SUCCESS',
            data: { email: 'legit@example.com', name: 'Legit', authenticatedAt: 2 },
          },
        }),
      );

      const ok = await loginPromise;
      expect(ok).toBe(true);
      expect(useAgentStore.getState().googleAuthInfo?.email).toBe('legit@example.com');
    } finally {
      openSpy.mockRestore();
      fetchSpy.mockRestore();
    }
  });

  it('oauth:updated WS event syncs googleAuthInfo and Electron loginWithGoogle polls when window.open returns null', async () => {
    const fakeWs = {
      readyState: 1,
      send: vi.fn(),
      close: vi.fn(),
      onopen: null as (() => void) | null,
      onmessage: null as ((event: { data: string }) => void) | null,
      onclose: null as (() => void) | null,
      onerror: null as ((err: unknown) => void) | null,
    };
    const originalWS = globalThis.WebSocket;
    globalThis.WebSocket = Object.assign(
      function () {
        return fakeWs as unknown as WebSocket;
      },
      { OPEN: 1 },
    ) as unknown as typeof WebSocket;

    const customEvents: Array<{ provider?: string; success?: boolean }> = [];
    const onOAuthEvent = (ev: Event) => {
      customEvents.push((ev as CustomEvent<{ provider?: string; success?: boolean }>).detail);
    };
    window.addEventListener('harni:oauth-updated', onOAuthEvent);

    const origUserAgent = navigator.userAgent;
    Object.defineProperty(navigator, 'userAgent', {
      value: 'Mozilla/5.0 Electron/42.0',
      configurable: true,
    });

    const openSpy = vi.spyOn(window, 'open').mockReturnValue(null);
    let statusCalls = 0;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/auth/google/status')) {
        statusCalls += 1;
        return new Response(
          JSON.stringify(
            statusCalls >= 2
              ? {
                  authenticated: true,
                  email: 'desktop@example.com',
                  name: 'Desktop User',
                  authenticatedAt: 5000,
                }
              : { authenticated: false },
          ),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ credentials: {}, models: [] }), { status: 200 });
    });

    try {
      useAgentStore.setState({ ws: null, googleAuthInfo: { authenticated: false } });
      useAgentStore.getState().connect();

      // 1. WS oauth:updated event updates store and emits custom event
      fakeWs.onmessage?.({
        data: JSON.stringify({
          type: 'oauth:updated',
          payload: {
            provider: 'google',
            success: true,
            email: 'ws@example.com',
            name: 'WS User',
            authenticatedAt: 1000,
          },
          timestamp: 1000,
        }),
      });
      expect(useAgentStore.getState().googleAuthInfo?.email).toBe('ws@example.com');
      expect(customEvents.some((e) => e.provider === 'google' && e.success)).toBe(true);

      // 2. Electron loginWithGoogle polls /api/auth/google/status when window.open returns null
      useAgentStore.setState({ googleAuthInfo: { authenticated: false, authenticatedAt: 1000 } });
      const loginOk = await useAgentStore.getState().loginWithGoogle();
      expect(loginOk).toBe(true);
      expect(statusCalls).toBeGreaterThanOrEqual(2);
      expect(useAgentStore.getState().googleAuthInfo?.email).toBe('desktop@example.com');
    } finally {
      window.removeEventListener('harni:oauth-updated', onOAuthEvent);
      Object.defineProperty(navigator, 'userAgent', {
        value: origUserAgent,
        configurable: true,
      });
      globalThis.WebSocket = originalWS;
      openSpy.mockRestore();
      fetchSpy.mockRestore();
    }
  });

  it('fetchModels sends POST /api/models JSON body without leaking apiKey in URL query', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () =>
        new Response(JSON.stringify({ models: [{ id: 'gpt-test', name: 'GPT Test' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    );
    try {
      await useAgentStore
        .getState()
        .fetchModels('custom', 'sk-secret-post-only', 'https://api.example.com/v1');
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const [calledUrl, calledInit] = fetchSpy.mock.calls[0]!;
      expect(String(calledUrl)).toMatch(/\/api\/models$/);
      expect(String(calledUrl)).not.toContain('?');
      expect(String(calledUrl)).not.toContain('sk-secret-post-only');
      expect(calledInit?.method).toBe('POST');
      expect(JSON.parse(String(calledInit?.body))).toEqual({
        provider: 'custom',
        apiKey: 'sk-secret-post-only',
        baseURL: 'https://api.example.com/v1',
      });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('oauth:updated WS event syncs openaiAuthInfo and loginWithOpenAI guards against overlapping status polls', async () => {
    const fakeWs = {
      readyState: 1,
      send: vi.fn(),
      close: vi.fn(),
      onopen: null as (() => void) | null,
      onmessage: null as ((event: { data: string }) => void) | null,
      onclose: null as (() => void) | null,
      onerror: null as ((err: unknown) => void) | null,
    };
    const originalWS = globalThis.WebSocket;
    globalThis.WebSocket = Object.assign(
      function () {
        return fakeWs as unknown as WebSocket;
      },
      { OPEN: 1 },
    ) as unknown as typeof WebSocket;

    const fakePopup = { closed: false, close: vi.fn() } as unknown as Window;
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(fakePopup);
    vi.useFakeTimers();

    let statusInFlight = 0;
    let maxConcurrentStatus = 0;
    let resolveFirstStatus: ((res: Response) => void) | null = null;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/auth/openai/login')) {
        return new Response(JSON.stringify({ url: 'https://auth.openai.com/authorize' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/api/auth/openai/status')) {
        statusInFlight += 1;
        maxConcurrentStatus = Math.max(maxConcurrentStatus, statusInFlight);
        return await new Promise<Response>((resolve) => {
          resolveFirstStatus = (res) => {
            statusInFlight -= 1;
            resolve(res);
          };
        });
      }
      return new Response(JSON.stringify({ credentials: {}, models: [] }), { status: 200 });
    });

    try {
      useAgentStore.setState({ ws: null, openaiAuthInfo: { authenticated: false } });
      useAgentStore.getState().connect();

      // 1. Direct WS oauth:updated for openai updates store immediately
      fakeWs.onmessage?.({
        data: JSON.stringify({
          type: 'oauth:updated',
          payload: {
            provider: 'openai',
            success: true,
            email: 'codex@example.com',
            plan: 'pro',
            authenticatedAt: 100,
          },
          timestamp: 100,
        }),
      });
      expect(useAgentStore.getState().openaiAuthInfo).toMatchObject({
        authenticated: true,
        email: 'codex@example.com',
        plan: 'pro',
        authenticatedAt: 100,
      });

      // 2. loginWithOpenAI does not stack concurrent /status polls
      const loginPromise = useAgentStore.getState().loginWithOpenAI();
      await vi.advanceTimersByTimeAsync(2200);
      expect(maxConcurrentStatus).toBe(1);
      const triggerResolve = resolveFirstStatus as ((res: Response) => void) | null;
      if (triggerResolve) {
        triggerResolve(
          new Response(
            JSON.stringify({
              authenticated: true,
              email: 'codex2@example.com',
              plan: 'plus',
              authenticatedAt: 200,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      const ok = await loginPromise;
      expect(ok).toBe(true);
      expect(fakePopup.close).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      globalThis.WebSocket = originalWS;
      openSpy.mockRestore();
      fetchSpy.mockRestore();
    }
  });

  it('URL-encodes provider name in deleteCredential requests', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ credentials: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    try {
      await useAgentStore.getState().deleteCredential('custom/provider name');
      const callUrl = String(fetchSpy.mock.calls[0]?.[0] ?? '');
      expect(callUrl).toContain('/api/credentials/custom%2Fprovider%20name');
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('caps sessionChangedFiles entries and strips inline diff payloads past memory limits', async () => {
    const {
      upsertChangedFiles,
      MAX_SESSION_CHANGED_FILES,
      MAX_CACHED_DIFF_ENTRIES_PER_SESSION,
    } = await import('./slices/createWorkspaceSlice.js');
    const incoming = Array.from({ length: 120 }, (_, i) => ({
      path: `src/file_${i}.ts`,
      updatedAt: i + 1,
      source: 'main' as const,
      diff: {
        path: `src/file_${i}.ts`,
        originalContent: 'a'.repeat(100),
        newContent: 'b'.repeat(100),
      },
    }));
    const result = upsertChangedFiles([], incoming);
    expect(result).toHaveLength(MAX_SESSION_CHANGED_FILES);
    const withDiffCount = result.filter((item) => item.diff !== undefined).length;
    expect(withDiffCount).toBe(MAX_CACHED_DIFF_ENTRIES_PER_SESSION);
    expect(result[0]?.path).toBe('src/file_119.ts');
    expect(result[0]?.diff).toBeDefined();
    expect(result[MAX_CACHED_DIFF_ENTRIES_PER_SESSION]?.diff).toBeUndefined();
  });
});

