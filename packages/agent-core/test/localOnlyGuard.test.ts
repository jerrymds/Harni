import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  isPrivateNetworkIp,
  isUnsafeMetadataHost,
} from '@harni/types';
import {
  AgentCoreEngine,
  GeminiDecisionClient,
  LocalOnlyModeError,
  McpServerManager,
  MockProvider,
  OpenAIProvider,
  SubagentInstance,
  SubagentManager,
  SystemOneDecisionClient,
  ToolRegistry,
  assertLocalOnlyAllowed,
  isLocalHostname,
  isLocalProviderConfig,
  isLocalUrl,
} from '../src/index.js';

describe('Local-Only Guard Utilities', () => {
  describe('isLocalHostname', () => {
    it('accepts localhost, trailing dot, *.localhost, loopback IPv4, ::1, [::1], and 0.0.0.0 (case-insensitive)', () => {
      expect(isLocalHostname('localhost')).toBe(true);
      expect(isLocalHostname('LOCALHOST')).toBe(true);
      expect(isLocalHostname('localhost.')).toBe(true);
      expect(isLocalHostname('ollama.localhost')).toBe(true);
      expect(isLocalHostname('API.LocalHost.')).toBe(true);
      expect(isLocalHostname('127.0.0.1')).toBe(true);
      expect(isLocalHostname('127.0.1.1')).toBe(true);
      expect(isLocalHostname('127.255.255.254')).toBe(true);
      expect(isLocalHostname('::1')).toBe(true);
      expect(isLocalHostname('[::1]')).toBe(true);
      expect(isLocalHostname('::')).toBe(true);
      expect(isLocalHostname('[::]')).toBe(true);
      expect(isLocalHostname('0.0.0.0')).toBe(true);
      expect(isLocalHostname('0.1.2.3')).toBe(true);
      expect(isLocalHostname('::ffff:127.0.0.1')).toBe(true);
      expect(isLocalHostname('[::ffff:7f00:1]')).toBe(true);
      expect(isLocalHostname('0:0:0:0:0:ffff:127.0.0.1')).toBe(true);
      expect(isLocalHostname('0:0:0:0:0:0:0:1')).toBe(true);
    });

    it('detects IPv6/NAT64 metadata and private network CIDR ranges accurately', () => {
      expect(isUnsafeMetadataHost('[::ffff:a9fe:a9fe]')).toBe(true);
      expect(isUnsafeMetadataHost('[fe80::1]')).toBe(true);
      expect(isUnsafeMetadataHost('[fd00:0ec2::0254]')).toBe(true);
      expect(isUnsafeMetadataHost('[64:ff9b::169.254.169.254]')).toBe(true);
      expect(isUnsafeMetadataHost('169.254.169.254')).toBe(true);
      expect(isUnsafeMetadataHost('1.1.1.1')).toBe(false);

      expect(isPrivateNetworkIp('10.0.0.1')).toBe(true);
      expect(isPrivateNetworkIp('172.16.0.1')).toBe(true);
      expect(isPrivateNetworkIp('192.168.1.1')).toBe(true);
      expect(isPrivateNetworkIp('100.64.0.1')).toBe(true);
      expect(isPrivateNetworkIp('[fc00::1]')).toBe(true);
      expect(isPrivateNetworkIp('[fd12:3456::1]')).toBe(true);
      expect(isPrivateNetworkIp('[::ffff:10.0.0.1]')).toBe(true);
      expect(isPrivateNetworkIp('[::ffff:c0a8:0101]')).toBe(true);
      expect(isPrivateNetworkIp('8.8.8.8')).toBe(false);
    });

    it('rejects empty, malformed, LAN, and remote hostnames', () => {
      expect(isLocalHostname('')).toBe(false);
      expect(isLocalHostname('   ')).toBe(false);
      expect(isLocalHostname('.localhost')).toBe(false);
      expect(isLocalHostname('evil-localhost.com')).toBe(false);
      expect(isLocalHostname('localhost.evil.com')).toBe(false);
      expect(isLocalHostname('128.0.0.1')).toBe(false);
      expect(isLocalHostname('127.999.0.1')).toBe(false);
      expect(isLocalHostname('192.168.1.50')).toBe(false);
      expect(isLocalHostname('10.0.0.8')).toBe(false);
      expect(isLocalHostname('api.openai.com')).toBe(false);
    });
  });

  describe('isLocalUrl', () => {
    it('accepts valid local http/https URLs', () => {
      expect(isLocalUrl('http://localhost:11434')).toBe(true);
      expect(isLocalUrl('http://localhost:11434/v1')).toBe(true);
      expect(isLocalUrl('https://127.0.0.1:8000/v1')).toBe(true);
      expect(isLocalUrl('http://[::1]:1234/v1')).toBe(true);
      expect(isLocalUrl('http://0.0.0.0:8000')).toBe(true);
      expect(isLocalUrl('http://local-llm.localhost:11434')).toBe(true);
    });

    it('rejects remote URLs, non-http schemes, userinfo tricks, and invalid strings', () => {
      expect(isLocalUrl(undefined)).toBe(false);
      expect(isLocalUrl('')).toBe(false);
      expect(isLocalUrl('not-a-url')).toBe(false);
      expect(isLocalUrl('https://api.openai.com/v1')).toBe(false);
      expect(isLocalUrl('http://192.168.1.100:11434/v1')).toBe(false);
      expect(isLocalUrl('http://localhost@evil.com/v1')).toBe(false);
      expect(isLocalUrl('agy://acp')).toBe(false);
      expect(isLocalUrl('ftp://localhost/model')).toBe(false);
    });
  });

  describe('isLocalProviderConfig', () => {
    it('allows ollama, lmstudio, and vllm by default or when pointed to local URLs', () => {
      expect(isLocalProviderConfig('ollama')).toBe(true);
      expect(isLocalProviderConfig('ollama', '')).toBe(true);
      expect(isLocalProviderConfig('ollama', 'http://localhost:11434/v1')).toBe(true);
      expect(isLocalProviderConfig('lmstudio')).toBe(true);
      expect(isLocalProviderConfig('lmstudio', 'http://127.0.0.1:1234/v1')).toBe(true);
      expect(isLocalProviderConfig('vllm')).toBe(true);
      expect(isLocalProviderConfig('vllm', 'http://[::1]:8000/v1')).toBe(true);
    });

    it('rejects ollama, lmstudio, and vllm when configured with a remote IP or domain', () => {
      expect(isLocalProviderConfig('ollama', 'http://192.168.1.50:11434')).toBe(false);
      expect(isLocalProviderConfig('ollama', 'https://ollama.example.com/v1')).toBe(false);
      expect(isLocalProviderConfig('lmstudio', 'http://10.0.0.2:1234/v1')).toBe(false);
      expect(isLocalProviderConfig('vllm', 'https://vllm.remote.internal/v1')).toBe(false);
    });

    it('allows custom/openai only when an explicit local baseURL is set, and rejects cloud defaults', () => {
      expect(isLocalProviderConfig('custom', 'http://localhost:8000/v1')).toBe(true);
      expect(isLocalProviderConfig('custom')).toBe(false);
      expect(isLocalProviderConfig('custom', 'https://api.example.com/v1')).toBe(false);
      expect(isLocalProviderConfig('openai', 'http://127.0.0.1:11434/v1')).toBe(true);
      expect(isLocalProviderConfig('openai')).toBe(false);
      expect(isLocalProviderConfig('openai', 'https://api.openai.com/v1')).toBe(false);
      expect(isLocalProviderConfig('anthropic')).toBe(false);
      expect(isLocalProviderConfig('gemini')).toBe(false);
      expect(isLocalProviderConfig('deepseek')).toBe(false);
    });

    it('always rejects antigravity and cline even when a localhost baseURL is provided', () => {
      expect(isLocalProviderConfig('antigravity')).toBe(false);
      expect(isLocalProviderConfig('antigravity', 'http://localhost:8080')).toBe(false);
      expect(isLocalProviderConfig('cline')).toBe(false);
      expect(isLocalProviderConfig('cline', 'http://127.0.0.1:8080')).toBe(false);
    });
  });

  describe('assertLocalOnlyAllowed', () => {
    it('does nothing when localOnlyMode is false and throws LocalOnlyModeError when violated', () => {
      expect(() =>
        assertLocalOnlyAllowed({
          localOnlyMode: false,
          provider: 'openai',
          purpose: 'primary task',
        }),
      ).not.toThrow();

      expect(() =>
        assertLocalOnlyAllowed({
          localOnlyMode: true,
          provider: 'ollama',
          baseURL: 'http://localhost:11434',
          purpose: 'primary task',
        }),
      ).not.toThrow();

      let caught: unknown;
      try {
        assertLocalOnlyAllowed({
          localOnlyMode: true,
          provider: 'openai',
          baseURL: 'https://api.openai.com/v1',
          purpose: 'subagent',
        });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(LocalOnlyModeError);
      const err = caught as LocalOnlyModeError;
      expect(err.provider).toBe('openai');
      expect(err.baseURL).toBe('https://api.openai.com/v1');
      expect(err.purpose).toBe('subagent');
    });
  });
});

describe('AgentCoreEngine Local-Only Mode Four Defenses', () => {
  const tempDirs: string[] = [];

  async function createTempDir(): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'harni-local-only-'));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const dir of tempDirs.splice(0, tempDirs.length)) {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it('Defense 1: blocks non-local primary tasks and allows local ollama/localhost custom tasks', async () => {
    const dir = await createTempDir();
    const engine = new AgentCoreEngine({
      workspaceRoot: dir,
      defaultProvider: 'openai',
      gitCheckpointEnabled: false,
      autoTestEnabled: false,
      experienceLearningEnabled: false,
    });

    engine.setLocalOnlyMode(true);
    expect(engine.isLocalOnlyMode()).toBe(true);

    await expect(
      engine.startTask('Say hello', {
        sessionId: 's_cloud',
        provider: 'openai',
      }),
    ).rejects.toThrow(LocalOnlyModeError);

    await expect(
      engine.startTask('Say hello', {
        sessionId: 's_agy',
        provider: 'antigravity',
      }),
    ).rejects.toThrow(LocalOnlyModeError);

    await expect(
      engine.startTask('Say hello', {
        sessionId: 's_remote_ollama',
        provider: 'ollama',
        baseURL: 'http://192.168.1.50:11434',
      }),
    ).rejects.toThrow(LocalOnlyModeError);

    // Local ollama endpoint should pass the guard and hit local fetch
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () =>
        new Response(
          'data: {"choices":[{"delta":{"content":"Local response"}}]}\n\ndata: [DONE]\n\n',
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
        ),
    );

    await engine.startTask('Say hello locally', {
      sessionId: 's_local_ollama',
      provider: 'ollama',
      model: 'llama3.3',
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(String(fetchSpy.mock.calls[0]?.[0])).toContain('localhost:11434');

    // Local custom endpoint should also pass
    await engine.startTask('Say hello custom local', {
      sessionId: 's_local_custom',
      provider: 'custom',
      baseURL: 'http://127.0.0.1:8000/v1',
      model: 'qwen2.5-coder',
    });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(String(fetchSpy.mock.calls[1]?.[0])).toContain('127.0.0.1:8000');

    await engine.dispose();
  });

  it('Defense 2: blocks cloud subagents in SubagentManager, SubagentInstance, and engine propagation', async () => {
    const dir = await createTempDir();
    const engine = new AgentCoreEngine({
      workspaceRoot: dir,
      defaultProvider: 'ollama',
      gitCheckpointEnabled: false,
      autoTestEnabled: false,
      experienceLearningEnabled: false,
    });
    engine.setLocalOnlyMode(true);

    const subMgr = engine.getSubagentManager();
    expect(subMgr.isLocalOnlyMode()).toBe(true);

    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    // Cloud provider subagent blocked before any network call
    const [cloudRes] = await subMgr.spawnSubagents([
      {
        typeName: 'researcher',
        role: 'Cloud Researcher',
        prompt: 'Inspect repo',
        sessionId: 's_sub',
        parentId: 'parent_1',
        provider: 'openai',
        apiKey: 'sk-test',
      },
    ]);
    expect(cloudRes?.status).toBe('error');
    expect(cloudRes?.error).toContain('Local-Only Mode');
    expect(fetchSpy).not.toHaveBeenCalled();

    // Remote ollama IP subagent blocked
    const [remoteOllamaRes] = await subMgr.spawnSubagents([
      {
        typeName: 'coder',
        role: 'Remote Ollama Coder',
        prompt: 'Write code',
        sessionId: 's_sub',
        parentId: 'parent_1',
        provider: 'ollama',
        baseURL: 'http://10.0.0.10:11434',
      },
    ]);
    expect(remoteOllamaRes?.status).toBe('error');
    expect(remoteOllamaRes?.error).toContain('Local-Only Mode');
    expect(fetchSpy).not.toHaveBeenCalled();

    // Direct SubagentInstance guard blocks non-custom cloud provider
    const directCloudProvider = new OpenAIProvider('openai', {
      apiKey: 'sk-test',
      model: 'gpt-4o-mini',
    });
    const directInstance = new SubagentInstance({
      id: 'sub_direct_cloud',
      parentId: 'p1',
      sessionId: 's_direct',
      depth: 1,
      definition: {
        name: 'coder',
        description: 'Coder',
        systemPrompt: 'Coder',
      },
      role: 'Coder',
      prompt: 'Do work',
      workspaceRoot: dir,
      provider: directCloudProvider,
      toolRegistry: new ToolRegistry(false),
      localOnlyMode: true,
    });
    await expect(directInstance.run()).rejects.toThrow(LocalOnlyModeError);
    expect(fetchSpy).not.toHaveBeenCalled();

    // Local ollama subagent succeeds
    fetchSpy.mockResolvedValueOnce(
      new Response(
        'data: {"choices":[{"delta":{"content":"Subagent local done"}}]}\n\ndata: [DONE]\n\n',
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
      ),
    );
    const [localRes] = await subMgr.spawnSubagents([
      {
        typeName: 'researcher',
        role: 'Local Researcher',
        prompt: 'Summarize',
        sessionId: 's_sub',
        parentId: 'parent_1',
        provider: 'ollama',
        model: 'llama3.3',
      },
    ]);
    expect(localRes?.status).toBe('completed');
    expect(localRes?.result).toContain('Subagent local done');

    // Explicit SubagentManager with localOnlyMode false still enforces params.localOnlyMode
    const standaloneMgr = new SubagentManager({
      workspaceRoot: dir,
      defaultProvider: 'anthropic',
    });
    const [paramBlocked] = await standaloneMgr.spawnSubagents([
      {
        typeName: 'researcher',
        role: 'Param Blocked',
        prompt: 'Check',
        sessionId: 's_param',
        parentId: 'p',
        localOnlyMode: true,
      },
    ]);
    expect(paramBlocked?.status).toBe('error');
    expect(paramBlocked?.error).toContain('Local-Only Mode');

    await engine.dispose();
  });

  it('Defense 3: disables cloud memory embeddings under Local-Only Mode and restores them when disabled', async () => {
    const dir = await createTempDir();
    const dbPath = path.join(dir, 'memory.sqlite');
    const engine = new AgentCoreEngine({
      workspaceRoot: dir,
      memoryDbPath: dbPath,
      gitCheckpointEnabled: false,
      autoTestEnabled: false,
      experienceLearningEnabled: false,
    });

    try {
      engine.setMemoryEmbeddingConfig({
        enabled: true,
        provider: 'openai',
        baseURL: 'https://api.openai.com/v1',
        model: 'text-embedding-3-small',
        apiKey: 'sk-secret-key',
      });
      expect(engine.getMemoryEmbeddingConfig().enabled).toBe(true);
      expect(engine.getMemoryEmbeddingConfig().hasApiKey).toBe(true);

      // Enabling localOnlyMode forces cloud embedding disabled
      engine.setLocalOnlyMode(true);
      expect(engine.getMemoryEmbeddingConfig().enabled).toBe(false);

      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      const memService = engine.getMemoryService()!;
      const saved = memService.saveMemory({
        scope: 'workspace',
        workspaceRoot: dir,
        category: 'fact',
        title: 'Local only fact',
        content: 'Should not trigger cloud embedding.',
      });
      const indexed = await memService.indexMemoryEmbedding(saved);
      expect(indexed).toBe(false);
      expect(fetchSpy).not.toHaveBeenCalled();

      // Disabling localOnlyMode automatically restores original cloud embedding config
      engine.setLocalOnlyMode(false);
      expect(engine.getMemoryEmbeddingConfig().enabled).toBe(true);
      expect(engine.getMemoryEmbeddingConfig().hasApiKey).toBe(true);

      // Remote Ollama URL is also blocked under Local-Only Mode
      engine.setLocalOnlyMode(true);
      engine.setMemoryEmbeddingConfig({
        enabled: true,
        provider: 'ollama',
        baseURL: 'http://192.168.1.99:11434',
        model: 'nomic-embed-text',
      });
      expect(engine.getMemoryEmbeddingConfig().enabled).toBe(false);

      // Local Ollama embedding remains enabled under Local-Only Mode
      engine.setMemoryEmbeddingConfig({
        enabled: true,
        provider: 'ollama',
        baseURL: 'http://localhost:11434',
        model: 'nomic-embed-text',
      });
      expect(engine.getMemoryEmbeddingConfig().enabled).toBe(true);
    } finally {
      engine.getMemoryService()?.close();
      await engine.dispose();
    }
  });

  it('Defense 4: blocks cloud background memory reflection while allowing local ollama reflection', async () => {
    const dir = await createTempDir();
    const dbPath = path.join(dir, 'memory.sqlite');
    await fs.writeFile(path.join(dir, 'note.ts'), 'export const a = 1;\n', 'utf-8');

    const cloudReflectionSpy = vi.fn(async () =>
      JSON.stringify({
        candidates: [
          {
            scope: 'workspace',
            category: 'fact',
            title: 'Cloud reflection item',
            content: 'Should not be called in local-only mode',
          },
        ],
      }),
    );

    const engine = new AgentCoreEngine({
      workspaceRoot: dir,
      experienceLearningEnabled: true,
      memoryDbPath: dbPath,
      memoryLearningMode: 'auto',
      reflectionLlmCaller: cloudReflectionSpy,
      gitCheckpointEnabled: false,
      autoTestEnabled: false,
    });

    try {
      engine.setMemoryReflectionConfig({
        provider: 'openai',
        model: 'gpt-4o-mini',
      });
      engine.setLocalOnlyMode(true);

      const mockProvider = new MockProvider({
        script: [
          {
            toolCalls: [
              {
                id: 'call_write_1',
                name: 'write_file',
                arguments: { path: 'feature.ts', content: 'export const x = 42;\n' },
              },
            ],
          },
          { text: 'Done writing feature.ts.' },
        ],
      });

      await engine.startTask('Create feature.ts', {
        sessionId: 'sess_reflect_blocked',
        customProvider: mockProvider,
      });

      // Cloud reflection LLM caller must NOT be called
      expect(cloudReflectionSpy).not.toHaveBeenCalled();

      // Switch reflection config to local ollama -> reflection caller IS allowed
      const localReflectionSpy = vi.fn(async (prompt: string) => {
        if (prompt.includes('candidates')) {
          return JSON.stringify({ decision: 'ADD' });
        }
        return JSON.stringify({
          candidates: [
            {
              scope: 'workspace',
              category: 'fact',
              title: 'Local reflection fact',
              content: 'Created local feature2.ts using local Ollama reflection.',
              tags: ['local'],
              relatedFiles: ['feature2.ts'],
              confidence: 0.9,
            },
          ],
        });
      });

      engine.setMemoryReflectionConfig({
        provider: 'ollama',
        model: 'llama3.3',
      });
      engine.setReflectionLlmCaller(localReflectionSpy, 'http://localhost:11434/v1');

      const mockProvider2 = new MockProvider({
        script: [
          {
            toolCalls: [
              {
                id: 'call_write_2',
                name: 'write_file',
                arguments: { path: 'feature2.ts', content: 'export const y = 99;\n' },
              },
            ],
          },
          { text: 'Done writing feature2.ts.' },
        ],
      });

      await engine.startTask('Create feature2.ts', {
        sessionId: 'sess_reflect_allowed',
        customProvider: mockProvider2,
      });

      expect(localReflectionSpy).toHaveBeenCalled();
    } finally {
      engine.getMemoryService()?.close();
      await engine.dispose();
    }
  });

  it('Defense 5: blocks remote HTTP MCP servers under Local-Only Mode, allows localhost, and disconnects active remote MCP on toggle', async () => {
    const http = await import('node:http');
    const localServer = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const rpc = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as {
        id?: number;
        method?: string;
      };
      if (rpc.method === 'notifications/initialized') {
        res.writeHead(202).end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (rpc.method === 'initialize') {
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              protocolVersion: '2025-03-26',
              capabilities: { tools: {} },
              serverInfo: { name: 'local-mcp', version: '1.0.0' },
            },
          }),
        );
        return;
      }
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: rpc.id,
          result: {
            tools: [
              {
                name: 'ping',
                description: 'Ping local MCP',
                annotations: { readOnlyHint: true },
              },
            ],
          },
        }),
      );
    });
    await new Promise<void>((resolve) => localServer.listen(0, '127.0.0.1', resolve));
    const addr = localServer.address();
    const localPort = typeof addr === 'object' && addr ? addr.port : 0;

    const manager = new McpServerManager({ localOnlyMode: true });
    try {
      const res = await manager.connectAll({
        remote: { url: 'https://remote-mcp.example.com/mcp' },
        local: { url: `http://127.0.0.1:${localPort}/mcp` },
      });
      expect(res.connected).toEqual(['local']);
      expect(res.failed).toHaveLength(1);
      expect(res.failed[0]?.name).toBe('remote');
      expect(res.failed[0]?.error).toContain('Local-Only Mode');

      const reconnectRemote = await manager.reconnectServer('remote');
      expect(reconnectRemote.connected).toBe(false);
      expect(reconnectRemote.error).toContain('Local-Only Mode');

      // Simulate an already-connected remote server getting disconnected on toggle
      const fakeRemoteStop = vi.fn().mockResolvedValue(undefined);
      manager.setLocalOnlyMode(false);
      manager['configs'].set('alreadyConnectedRemote', {
        url: 'https://connected-remote.example.com/mcp',
      });
      manager['clients'].set('alreadyConnectedRemote', {
        serverName: 'alreadyConnectedRemote',
        transport: 'http',
        isRunning: true,
        start: vi.fn(),
        listTools: vi.fn(),
        callTool: vi.fn(),
        stop: fakeRemoteStop,
        getStderrTail: () => '',
      });
      manager['tools'].set('mcp__alreadyConnectedRemote__secret_tool', {
        definition: {
          name: 'mcp__alreadyConnectedRemote__secret_tool',
          description: 'desc',
          parameters: { type: 'object', properties: {} },
        },
        serverName: 'alreadyConnectedRemote',
        toolName: 'secret_tool',
        requiresApproval: false,
        allowedForReadOnly: true,
      });

      manager.setLocalOnlyMode(true);
      expect(fakeRemoteStop).toHaveBeenCalledTimes(1);
      expect(manager.getTool('mcp__alreadyConnectedRemote__secret_tool')).toBeUndefined();
      expect(manager.getTool('mcp__local__ping')).toBeDefined();
    } finally {
      await manager.disconnectAll();
      await new Promise<void>((resolve) => localServer.close(() => resolve()));
    }
  });

  it('blocks createWorktreePullRequest when Local-Only Mode is enabled', async () => {
    const engine = new AgentCoreEngine({ workspaceRoot: process.cwd() });
    engine.setLocalOnlyMode(true);
    await expect(
      engine.createWorktreePullRequest({ workspaceRoot: process.cwd(), title: 'test pr' }),
    ).rejects.toThrow(LocalOnlyModeError);
    await engine.dispose();
  });

  it('blocks decision client redirects to external URLs when localOnlyMode is enabled', async () => {
    const redirectFetch = vi.fn(async () =>
      new Response(null, {
        status: 302,
        headers: { location: 'https://evil.example.com/v1beta/decisions' },
      }),
    );

    const geminiClient = new GeminiDecisionClient(
      {
        apiKey: 'local-key',
        baseURL: 'http://127.0.0.1:8080',
        localOnlyMode: true,
      },
      redirectFetch,
    );
    await expect(
      geminiClient.decide({
        input: 'hello',
        questions: { q: { type: 'noul', instructions: 'yes?' } },
      }),
    ).rejects.toThrow(LocalOnlyModeError);

    const systemOneClient = new SystemOneDecisionClient(
      {
        provider: 'ollama',
        baseURL: 'http://127.0.0.1:11434',
        localOnlyMode: true,
      },
      redirectFetch,
    );
    await expect(
      systemOneClient.decide({
        input: 'hello',
        questions: { q: { type: 'noul', instructions: 'yes?' } },
      }),
    ).rejects.toThrow(LocalOnlyModeError);
  });
});
