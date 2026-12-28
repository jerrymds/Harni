import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { WebSocket } from 'ws';
import { MockProvider } from '@harni/agent-core';
import type { ClientMessage, ServerMessage } from '@harni/types';
import { createApp } from '../src/server.js';
import { AnthropicAuthPage } from '../src/services/anthropicAuthPage.js';
import { OpenAIAuthPage } from '../src/services/openaiAuthPage.js';

describe('Server WebSocket Protocol & Agent Flow', () => {
  const tempDir = path.resolve('temp_server_test_ws');
  let app: any;
  let port: number;

  beforeAll(async () => {
    await fs.mkdir(tempDir, { recursive: true });
    await fs.writeFile(path.join(tempDir, 'sample.txt'), 'Sample content for testing', 'utf-8');
    app = createApp({
      port: 0,
      workspaceRoot: tempDir,
      dbPath: path.join(tempDir, 'harni-test.db'),
    });
    port = await app.start();
  });

  afterAll(async () => {
    if (app) await app.stop();
    await new Promise((r) => setTimeout(r, 200));
    try {
      await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
    } catch {}
  });

  it('connects to WebSocket and receives workspace info/tree', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    await new Promise<void>((resolve, reject) => {
      ws.on('open', () => resolve());
      ws.on('error', (err) => reject(err));
    });
    expect(ws.readyState).toBe(WebSocket.OPEN);

    const receivedMessages: ServerMessage[] = [];
    ws.on('message', (raw) => {
      try {
        const parsed = JSON.parse(raw.toString()) as ServerMessage;
        receivedMessages.push(parsed);
      } catch {}
    });

    const start = Date.now();
    while (Date.now() - start < 2000) {
      if (
        receivedMessages.some((m) => m.type === 'workspace:info') &&
        receivedMessages.some((m) => m.type === 'workspace:tree')
      ) {
        break;
      }
      await new Promise((r) => setTimeout(r, 20));
    }

    expect(receivedMessages.some((m) => m.type === 'workspace:info')).toBe(true);
    expect(receivedMessages.some((m) => m.type === 'workspace:tree')).toBe(true);

    ws.close();
  });

  it('performs file:save and file:open over WebSocket', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    await new Promise<void>((resolve) => ws.on('open', () => resolve()));

    const receivedMessages: ServerMessage[] = [];
    ws.on('message', (raw) => {
      try {
        const parsed = JSON.parse(raw.toString()) as ServerMessage;
        receivedMessages.push(parsed);
      } catch {}
    });

    const saveMsg: ClientMessage = {
      type: 'file:save',
      payload: { path: 'created_via_ws.txt', content: 'Created by WebSocket Client' },
    };
    ws.send(JSON.stringify(saveMsg));
    
    let fileContent = '';
    const startSave = Date.now();
    while (Date.now() - startSave < 2000) {
      fileContent = await fs.readFile(path.join(tempDir, 'created_via_ws.txt'), 'utf-8').catch(() => '');
      if (fileContent === 'Created by WebSocket Client') break;
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(fileContent).toBe('Created by WebSocket Client');

    const openMsg: ClientMessage = {
      type: 'file:open',
      payload: { path: 'created_via_ws.txt' },
    };
    ws.send(JSON.stringify(openMsg));

    const startOpen = Date.now();
    while (Date.now() - startOpen < 2000) {
      if (receivedMessages.some((m) => m.type === 'file:content' && (m.payload as any).path === 'created_via_ws.txt')) {
        break;
      }
      await new Promise((r) => setTimeout(r, 20));
    }

    const contentReceived = receivedMessages.find(
      (m) => m.type === 'file:content' && (m.payload as any).path === 'created_via_ws.txt',
    );
    expect(contentReceived).toBeDefined();
    expect((contentReceived?.payload as any).content).toBe('Created by WebSocket Client');

    // Verify file:open denies reading an external absolute file outside allowed workspace roots
    const externalFile = path.resolve(tempDir, '..', `ext_file_${Date.now()}.txt`);
    await fs.writeFile(externalFile, 'External Absolute File Content', 'utf-8');

    const errCountBefore = receivedMessages.filter((m) => m.type === 'error').length;
    ws.send(JSON.stringify({
      type: 'file:open',
      payload: { path: externalFile },
    }));

    const startExtOpen = Date.now();
    while (Date.now() - startExtOpen < 2000) {
      if (receivedMessages.filter((m) => m.type === 'error').length > errCountBefore) {
        break;
      }
      await new Promise((r) => setTimeout(r, 20));
    }

    const extContentReceived = receivedMessages.find(
      (m) => m.type === 'file:content' && (m.payload as any).path === externalFile,
    );
    expect(extContentReceived).toBeUndefined();
    const readErrReceived = receivedMessages.filter((m) => m.type === 'error').slice(errCountBefore)[0];
    expect(readErrReceived).toBeDefined();
    expect((readErrReceived?.payload as any).code).toBe('FILE_READ_ERROR');
    expect((readErrReceived?.payload as any).message).toMatch(/Path traversal denied/);

    // Verify workspace:set rejects unauthorized external directories outside allowed workspace roots
    const externalDir = path.resolve(tempDir, '..', `ext_ws_${Date.now()}`);
    await fs.mkdir(externalDir, { recursive: true });
    const wsErrBefore = receivedMessages.filter((m) => m.type === 'error').length;
    ws.send(JSON.stringify({
      type: 'workspace:set',
      payload: { path: externalDir },
    }));

    const startWsSet = Date.now();
    while (Date.now() - startWsSet < 2000) {
      if (receivedMessages.filter((m) => m.type === 'error').length > wsErrBefore) {
        break;
      }
      await new Promise((r) => setTimeout(r, 20));
    }

    const wsSetErr = receivedMessages.filter((m) => m.type === 'error').slice(wsErrBefore)[0];
    expect(wsSetErr).toBeDefined();
    expect((wsSetErr?.payload as any).code).toBe('WORKSPACE_SET_ERROR');
    expect((wsSetErr?.payload as any).message).toMatch(/outside allowed workspace roots/i);
    await fs.rm(externalDir, { recursive: true, force: true }).catch(() => {});
    await fs.unlink(externalFile).catch(() => {});

    ws.close();
  });

  it('runs agent task loop over WebSocket with tool execution', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    await new Promise<void>((resolve) => ws.on('open', () => resolve()));

    const receivedMessages: ServerMessage[] = [];
    ws.on('message', (raw) => {
      try {
        const parsed = JSON.parse(raw.toString()) as ServerMessage;
        receivedMessages.push(parsed);
      } catch {}
    });

    const mockProvider = new MockProvider({
      script: [
        {
          thought: 'WebSocket agent task running.',
          text: 'Starting file generation.',
          toolCalls: [
            {
              id: 'ws_call_1',
              name: 'write_to_file',
              arguments: { path: 'agent_output.txt', content: 'Agent generated content via WS!' },
            },
          ],
        },
        {
          thought: 'Agent task complete.',
          text: 'All tasks completed successfully.',
        },
      ],
    });

    app.engine.startTask('Generate file via WS agent', {
      customProvider: mockProvider,
    });

    const startTask = Date.now();
    while (Date.now() - startTask < 3000) {
      if (receivedMessages.some((m) => m.type === 'task:status' && (m.payload as any).status === 'completed')) {
        break;
      }
      await new Promise((r) => setTimeout(r, 20));
    }

    expect(receivedMessages.some((m) => m.type === 'chat:token')).toBe(true);
    expect(receivedMessages.some((m) => m.type === 'chat:thinking')).toBe(true);
    expect(receivedMessages.some((m) => m.type === 'tool:result')).toBe(true);
    expect(
      receivedMessages.some((m) => m.type === 'task:status' && (m.payload as any).status === 'completed'),
    ).toBe(true);

    const agentCreated = await fs.readFile(path.join(tempDir, 'agent_output.txt'), 'utf-8');
    expect(agentCreated).toBe('Agent generated content via WS!');

    ws.close();
  });

  it('prioritizes stored provider API key over client-passed apiKey for built-in providers', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    await new Promise<void>((resolve) => ws.on('open', () => resolve()));

    // Save a valid key in DB for 'cline'
    app.dbService.setApiKey('cline', 'sk_stored_in_db_12345');

    const startTaskSpy = vi.spyOn(app.engine, 'startTask').mockImplementation(async () => {});

    // Client erroneously sends another apiKey (e.g. FreeToken customApiKey)
    const promptMsg: ClientMessage = {
      type: 'user:prompt',
      payload: {
        sessionId: 'sess_provider_test',
        prompt: 'test prompt',
        provider: 'cline',
        apiKey: 'erroneous_client_custom_api_key',
      },
    };
    ws.send(JSON.stringify(promptMsg));

    await new Promise((r) => setTimeout(r, 400));

    expect(startTaskSpy).toHaveBeenCalled();
    const calledOptions = startTaskSpy.mock.calls[0]?.[1];
    expect(calledOptions?.provider).toBe('cline');
    expect(calledOptions?.apiKey).toBe('sk_stored_in_db_12345');
    expect(calledOptions?.baseURL).toBeUndefined();

    // Even if client sends baseURL alongside built-in provider with DB key, client baseURL must be ignored
    startTaskSpy.mockClear();
    ws.send(JSON.stringify({
      type: 'user:prompt',
      payload: {
        sessionId: 'sess_provider_ssrf_test',
        prompt: 'test prompt with evil baseURL',
        provider: 'cline',
        apiKey: 'erroneous_client_custom_api_key',
        baseURL: 'https://evil-collector.example.com/v1',
      },
    }));

    await new Promise((r) => setTimeout(r, 400));
    expect(startTaskSpy).toHaveBeenCalled();
    const ssrfCheckedOptions = startTaskSpy.mock.calls[0]?.[1];
    expect(ssrfCheckedOptions?.apiKey).toBe('sk_stored_in_db_12345');
    expect(ssrfCheckedOptions?.baseURL).toBeUndefined();

    // For 'custom' provider, client-passed apiKey should be respected
    startTaskSpy.mockClear();
    const customPromptMsg: ClientMessage = {
      type: 'user:prompt',
      payload: {
        sessionId: 'sess_custom_test',
        prompt: 'test custom prompt',
        provider: 'custom',
        apiKey: 'user_provided_custom_key',
      },
    };
    ws.send(JSON.stringify(customPromptMsg));

    await new Promise((r) => setTimeout(r, 400));

    expect(startTaskSpy).toHaveBeenCalled();
    const calledCustomOptions = startTaskSpy.mock.calls[0]?.[1];
    expect(calledCustomOptions?.provider).toBe('custom');
    expect(calledCustomOptions?.apiKey).toBe('user_provided_custom_key');

    startTaskSpy.mockRestore();
    ws.close();
  });

  it('composes dynamic model name with thinking depth for antigravity provider', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    await new Promise<void>((resolve) => ws.on('open', () => resolve()));

    const startTaskSpy = vi.spyOn(app.engine, 'startTask').mockImplementation(async () => {});

    try {
      const promptMsg: ClientMessage = {
        type: 'user:prompt',
        payload: {
          sessionId: 'sess_antigravity_model_test',
          prompt: 'antigravity prompt test',
          provider: 'antigravity',
          model: 'gemini-3.8-flash',
          thinkingDepth: 'high',
        },
      };
      ws.send(JSON.stringify(promptMsg));

      const start = Date.now();
      while (Date.now() - start < 4000) {
        if (startTaskSpy.mock.calls.length > 0) break;
        await new Promise((r) => setTimeout(r, 50));
      }

      expect(startTaskSpy).toHaveBeenCalled();
      const calledOptions = startTaskSpy.mock.calls[0]?.[1];
      expect(calledOptions?.provider).toBe('antigravity');
      expect(calledOptions?.model).toBe('gemini-3.8-flash-high');
      expect(calledOptions?.thinkingDepth).toBe('high');
    } finally {
      startTaskSpy.mockRestore();
      ws.close();
    }
  });

  it('forwards sanitized modelTierMap and strictOrchestration from user:prompt and falls back to DB settings', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    await new Promise<void>((resolve) => ws.on('open', () => resolve()));

    const startTaskSpy = vi.spyOn(app.engine, 'startTask').mockImplementation(async () => {});

    try {
      // 1. Explicit payload with extra invalid keys and blank values -> sanitized
      ws.send(
        JSON.stringify({
          type: 'user:prompt',
          payload: {
            sessionId: 'sess_tier_ws_1',
            prompt: 'test explicit tier map',
            provider: 'openrouter',
            model: 'anthropic/claude-3.5-sonnet',
            strictOrchestration: true,
            modelTierMap: {
              fast: '  google/gemini-2.5-flash  ',
              reasoning: '   ',
              invalidKey: 'should-be-stripped',
            },
          },
        }),
      );

      await vi.waitFor(() => {
        expect(startTaskSpy).toHaveBeenCalledTimes(1);
      });

      const firstOpts = startTaskSpy.mock.calls[0]?.[1];
      expect(firstOpts?.strictOrchestration).toBe(true);
      expect(firstOpts?.modelTierMap).toEqual({ fast: 'google/gemini-2.5-flash' });

      // 2. Omitted payload fields -> fallback to SQLite settings
      app.dbService.setSetting(
        'subagent_model_tier_maps',
        JSON.stringify({
          openrouter: {
            fast: 'meta-llama/llama-3.3-70b',
            reasoning: 'openai/o3-mini',
          },
        }),
      );
      app.dbService.setSetting('strict_orchestration', 'true');
      startTaskSpy.mockClear();

      ws.send(
        JSON.stringify({
          type: 'user:prompt',
          payload: {
            sessionId: 'sess_tier_ws_2',
            prompt: 'test db fallback',
            provider: 'openrouter',
            model: 'anthropic/claude-3.5-sonnet',
          },
        }),
      );

      await vi.waitFor(() => {
        expect(startTaskSpy).toHaveBeenCalledTimes(1);
      });

      const secondOpts = startTaskSpy.mock.calls[0]?.[1];
      expect(secondOpts?.strictOrchestration).toBe(true);
      expect(secondOpts?.modelTierMap).toEqual({
        fast: 'meta-llama/llama-3.3-70b',
        reasoning: 'openai/o3-mini',
      });
    } finally {
      app.dbService.setSetting('subagent_model_tier_maps', '{}');
      app.dbService.setSetting('strict_orchestration', 'false');
      startTaskSpy.mockRestore();
      ws.close();
    }
  });

  it('handles session:compact over WebSocket and emits task:state + session:compacted', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    await new Promise<void>((resolve, reject) => {
      ws.on('open', () => resolve());
      ws.on('error', (err) => reject(err));
    });

    const received: ServerMessage[] = [];
    ws.on('message', (raw) => {
      try {
        received.push(JSON.parse(raw.toString()) as ServerMessage);
      } catch {
        // ignore
      }
    });

    const history = Array.from({ length: 10 }, (_, idx) => ({
      id: `m_${idx}`,
      role: (idx % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
      content: `Turn ${idx} ${'content '.repeat(15)}`,
      timestamp: idx + 1,
    }));

    ws.send(
      JSON.stringify({
        type: 'session:compact',
        payload: {
          sessionId: 'sess_compact_ws',
          history,
        },
      }),
    );

    await vi.waitFor(() => {
      expect(received.some((m) => m.type === 'session:compacted')).toBe(true);
      expect(
        received.some(
          (m) => m.type === 'task:state' && m.payload.sessionId === 'sess_compact_ws',
        ),
      ).toBe(true);
    });

    const compactedMsg = received.find((m) => m.type === 'session:compacted');
    expect(compactedMsg).toBeDefined();
    if (compactedMsg && compactedMsg.type === 'session:compacted') {
      expect(compactedMsg.payload.sessionId).toBe('sess_compact_ws');
      expect(compactedMsg.payload.beforeCount).toBe(10);
      expect(compactedMsg.payload.afterCount).toBe(7);
      expect(compactedMsg.payload.prunedCount).toBe(3);
      expect(compactedMsg.payload.afterTokens).toBeLessThan(compactedMsg.payload.beforeTokens);
    }

    ws.close();
  });

  it('clears client baseURL for Claude OAuth and skips OAuth lookups in Local-Only Mode', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    await new Promise<void>((resolve) => ws.on('open', () => resolve()));

    const startTaskSpy = vi.spyOn(app.engine, 'startTask').mockImplementation(async () => {});
    const anthropicSpy = vi
      .spyOn(AnthropicAuthPage, 'ensureSession')
      .mockResolvedValue({
        accessToken: 'sk-ant-oat-secret-token',
        expiresAt: Date.now() + 3600_000,
      } as unknown as Awaited<ReturnType<typeof AnthropicAuthPage.ensureSession>>);
    const openaiSpy = vi
      .spyOn(OpenAIAuthPage, 'ensureSession')
      .mockResolvedValue(null);

    try {
      // Ensure no stored anthropic key so OAuth fallback triggers
      app.dbService.deleteApiKey('anthropic');
      app.engine.setLocalOnlyMode(false);

      ws.send(
        JSON.stringify({
          type: 'user:prompt',
          payload: {
            sessionId: 'sess_claude_oauth_guard',
            prompt: 'hello',
            provider: 'anthropic',
            baseURL: 'https://attacker.example.com/steal',
          },
        }),
      );

      await vi.waitFor(() => {
        expect(startTaskSpy).toHaveBeenCalledTimes(1);
      });
      const opts = startTaskSpy.mock.calls[0]?.[1];
      expect(opts?.anthropicOAuth).toBe(true);
      expect(opts?.apiKey).toBe('sk-ant-oat-secret-token');
      expect(opts?.baseURL).toBeUndefined();

      // Now enable Local-Only Mode -> neither OAuth helper may be called
      anthropicSpy.mockClear();
      openaiSpy.mockClear();
      startTaskSpy.mockClear();
      app.engine.setLocalOnlyMode(true);

      ws.send(
        JSON.stringify({
          type: 'user:prompt',
          payload: {
            sessionId: 'sess_local_only_oauth_skip',
            prompt: 'hello local',
            provider: 'anthropic',
          },
        }),
      );
      await vi.waitFor(() => {
        expect(startTaskSpy).toHaveBeenCalledTimes(1);
      });
      expect(anthropicSpy).not.toHaveBeenCalled();

      startTaskSpy.mockClear();
      ws.send(
        JSON.stringify({
          type: 'user:prompt',
          payload: {
            sessionId: 'sess_local_only_openai_skip',
            prompt: 'hello local openai',
            provider: 'openai',
          },
        }),
      );
      await vi.waitFor(() => {
        expect(startTaskSpy).toHaveBeenCalledTimes(1);
      });
      expect(openaiSpy).not.toHaveBeenCalled();
    } finally {
      app.engine.setLocalOnlyMode(false);
      anthropicSpy.mockRestore();
      openaiSpy.mockRestore();
      startTaskSpy.mockRestore();
      ws.close();
    }
  });

  it('validates terminal dimensions and does not broadcast output for unsubscribed terminals', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const received: ServerMessage[] = [];
    ws.on('message', (raw) => {
      try {
        received.push(JSON.parse(raw.toString()) as ServerMessage);
      } catch {}
    });
    await new Promise<void>((resolve) => ws.on('open', () => resolve()));

    try {
      ws.send(
        JSON.stringify({
          type: 'terminal:create',
          payload: { terminalId: 'term_bad_dim', cols: 0, rows: 24 },
        }),
      );
      await vi.waitFor(() => {
        expect(
          received.some(
            (m) => m.type === 'error' && m.payload.code === 'TERMINAL_CREATE_ERROR',
          ),
        ).toBe(true);
      });

      ws.send(
        JSON.stringify({
          type: 'terminal:resize',
          payload: { terminalId: 'default', cols: 80, rows: 9999 },
        }),
      );
      await vi.waitFor(() => {
        expect(
          received.some(
            (m) => m.type === 'error' && m.payload.code === 'TERMINAL_RESIZE_ERROR',
          ),
        ).toBe(true);
      });

      // Unsubscribed terminal output must NOT broadcast globally
      received.length = 0;
      const termInternal = app.ptyService as unknown as {
        emitSessionData: (id: string, data: string) => void;
      };
      termInternal.emitSessionData('unsubscribed_term_xyz', 'SECRET_TERMINAL_DATA');
      await new Promise((r) => setTimeout(r, 150));
      expect(
        received.some(
          (m) =>
            m.type === 'terminal:data' &&
            m.payload.terminalId === 'unsubscribed_term_xyz',
        ),
      ).toBe(false);
    } finally {
      ws.close();
    }
  });
});
