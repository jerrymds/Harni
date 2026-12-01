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

      let sub = useAgentStore.getState().subagents['sess_stream_sub'][0];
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
});

