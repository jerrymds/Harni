import { describe, it, expect, vi, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { execFile, type ChildProcess, type spawn as nodeSpawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import {
  AntigravityProvider,
  composeAntigravityModel,
  toAgyAcpModelId,
} from '../src/providers/antigravityProvider.js';
import {
  AgyAcpSession,
  AgyAcpSessionPool,
  AgyAcpTimeoutError,
  buildAcpClientInfo,
} from '../src/providers/agyAcpSession.js';
import {
  ACP_HARNI_ORCHESTRATION_RULE_TAG,
  buildAgyCompositePrompt,
  buildAgyPromptParts,
  buildAgySessionKey,
} from '../src/providers/agyPromptBuilder.js';
import { HarniAcpMcpBridge } from '../src/providers/harniAcpMcpBridge.js';
import { ProviderFactory } from '../src/providers/providerFactory.js';
import {
  AgentCoreEngine,
  MemoryService,
  MockProvider,
  SqliteMemoryStore,
  SubagentManager,
} from '../src/index.js';
import type { ChatMessage } from '@harni/types';

interface MockSpawnRecord {
  command: string;
  args: string[];
  options: Record<string, unknown>;
  requests: Array<Record<string, any>>;
  proc: EventEmitter & {
    stdin: PassThrough;
    stdout: PassThrough;
    stderr: PassThrough;
    kill: ReturnType<typeof vi.fn>;
  };
}

interface MockAcpControllerOptions {
  stallOnInitialize?: boolean;
  stallOnPrompt?: boolean;
  onPrompt?: (
    msg: Record<string, any>,
    helpers: {
      send: (obj: Record<string, unknown>) => void;
      sendStderr: (line: string) => void;
      exit: (code?: number) => void;
    },
    record: MockSpawnRecord,
  ) => void;
  onMessage?: (
    msg: Record<string, any>,
    helpers: {
      send: (obj: Record<string, unknown>) => void;
      sendStderr: (line: string) => void;
      exit: (code?: number) => void;
    },
    record: MockSpawnRecord,
  ) => void;
}

function createMockAgySpawn(opts: MockAcpControllerOptions = {}): {
  spawnFn: typeof nodeSpawn;
  records: MockSpawnRecord[];
} {
  const records: MockSpawnRecord[] = [];

  const spawnFn = vi.fn((command: string, args: string[] = [], options: Record<string, unknown> = {}) => {
    const proc = new EventEmitter() as MockSpawnRecord['proc'];
    proc.stdin = new PassThrough();
    proc.stdout = new PassThrough();
    proc.stderr = new PassThrough();

    const record: MockSpawnRecord = {
      command,
      args: [...args],
      options,
      requests: [],
      proc,
    };
    records.push(record);

    proc.kill = vi.fn(() => {
      proc.emit('exit', 0);
      proc.emit('close', 0);
      return true;
    });

    const helpers = {
      send: (obj: Record<string, unknown>) => {
        proc.stdout.write(JSON.stringify(obj) + '\n');
      },
      sendStderr: (line: string) => {
        proc.stderr.write(line + '\n');
      },
      exit: (code = 0) => {
        proc.emit('exit', code);
        proc.emit('close', code);
      },
    };

    let stdinBuf = '';
    proc.stdin.on('data', (chunk: Buffer | string) => {
      stdinBuf += chunk.toString();
      const lines = stdinBuf.split(/\r?\n/);
      stdinBuf = lines.pop() ?? '';
      for (const rawLine of lines) {
        const trimmed = rawLine.trim();
        if (!trimmed) continue;
        let msg: Record<string, any>;
        try {
          msg = JSON.parse(trimmed);
        } catch {
          continue;
        }
        record.requests.push(msg);

        if (opts.onMessage) {
          opts.onMessage(msg, helpers, record);
        }

        if (msg.method === 'initialize') {
          if (opts.stallOnInitialize) {
            continue;
          }
          helpers.send({
            jsonrpc: '2.0',
            id: msg.id,
            result: { protocolVersion: 1, serverInfo: { name: 'agy', version: '1.0.0' } },
          });
        } else if (msg.method === 'session/new') {
          helpers.send({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              sessionId: `acp_sess_${records.length}`,
              models: { availableModels: ['gemini-3.8-flash-medium'] },
            },
          });
        } else if (msg.method === 'session/set_model') {
          helpers.send({
            jsonrpc: '2.0',
            id: msg.id,
            result: {},
          });
        } else if (msg.method === 'session/prompt') {
          if (opts.stallOnPrompt) {
            continue;
          }
          if (opts.onPrompt) {
            opts.onPrompt(msg, helpers, record);
          } else {
            helpers.send({
              jsonrpc: '2.0',
              method: 'session/update',
              params: {
                sessionId: msg.params?.sessionId,
                update: {
                  sessionUpdate: 'agent_message_chunk',
                  content: { type: 'text', text: 'hello' },
                },
              },
            });
            helpers.send({
              jsonrpc: '2.0',
              id: msg.id,
              result: { stopReason: 'end_turn' },
            });
          }
        } else if (msg.method === 'session/close') {
          helpers.exit(0);
        }
      }
    });

    return proc as unknown as ChildProcess;
  }) as unknown as typeof nodeSpawn;

  return { spawnFn, records };
}

function userMsg(content: string): ChatMessage {
  return {
    id: `u_${Date.now()}_${Math.random()}`,
    role: 'user',
    content,
    timestamp: Date.now(),
  };
}

describe('AntigravityProvider direct ACP (Harni ACP client + OAuth)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.ANTIGRAVITY_IDLE_TIMEOUT_MS;
    delete process.env.ANTIGRAVITY_MAX_ACTIVE_TOOL_WAIT_MS;
    delete process.env.ANTIGRAVITY_ACP_CLIENT_NAME;
    delete process.env.ANTIGRAVITY_ACP_CLIENT_TITLE;
    delete process.env.ANTIGRAVITY_ACP_CLIENT_VERSION;
  });

  it('Harni ACP clientInfo 與 3 步驟握手 (initialize -> session/new -> session/set_model -> session/prompt)', async () => {
    const pool = new AgyAcpSessionPool();
    const { spawnFn, records } = createMockAgySpawn();

    const provider = new AntigravityProvider({
      agyPath: 'agy',
      spawnFn,
      sessionPool: pool,
      model: 'claude-sonnet-5-5:acp',
      thinkingDepth: 'high',
      workspaceRoot: process.cwd(),
      sessionId: 'sess_harni_1',
    });

    const chunks: any[] = [];
    const result = await provider.streamCompletion(
      [userMsg('Hello Harni ACP')],
      'sys prompt',
      [],
      (c) => chunks.push(c),
    );

    expect(result.text).toBe('hello');
    expect(chunks.some((c) => c.type === 'token' && c.content === 'hello')).toBe(true);
    expect(records.length).toBe(1);

    const methods = records[0]!.requests.map((r) => r.method);
    expect(methods).toEqual(['initialize', 'session/new', 'session/set_model', 'session/prompt']);

    const initReq = records[0]!.requests[0]!;
    expect(initReq.params.protocolVersion).toBe(1);
    expect(initReq.params.clientInfo).toEqual(buildAcpClientInfo());
    expect(initReq.params.clientInfo.name).toBe('harni');
    expect(initReq.params.clientInfo.title).toBe('Harni');
    expect(initReq.params.clientInfo.version).toBe('0.1.0');
    expect(initReq.params.clientCapabilities).toEqual({
      fs: { readTextFile: false, writeTextFile: false },
      terminal: false,
    });

    const setModelReq = records[0]!.requests[2]!;
    expect(setModelReq.params.modelId).toBe('claude-sonnet-5-5-high');

    const promptReq = records[0]!.requests[3]!;
    expect(promptReq.params.prompt).toEqual([{ type: 'text', text: 'Hello Harni ACP' }]);

    await pool.shutdown();
  });

  it('ANTIGRAVITY_ACP_CLIENT_* 環境變數可覆寫 ACP clientInfo', async () => {
    process.env.ANTIGRAVITY_ACP_CLIENT_NAME = 'custom-client';
    process.env.ANTIGRAVITY_ACP_CLIENT_TITLE = 'Custom Client';
    process.env.ANTIGRAVITY_ACP_CLIENT_VERSION = '2.3.4';

    const pool = new AgyAcpSessionPool();
    const { spawnFn, records } = createMockAgySpawn();

    const provider = new AntigravityProvider({
      agyPath: 'agy',
      spawnFn,
      sessionPool: pool,
      model: 'claude-sonnet-5-5:acp',
      workspaceRoot: process.cwd(),
      sessionId: 'sess_custom_client_1',
    });

    await provider.streamCompletion([userMsg('Hi')], 'sys prompt', [], () => {});

    const initReq = records[0]!.requests[0]!;
    expect(initReq.params.clientInfo).toEqual({
      name: 'custom-client',
      title: 'Custom Client',
      version: '2.3.4',
      _meta: { platform: process.platform },
    });

    await pool.shutdown();
  });

  it('正確串流 session/update (agent_thought_chunk, agent_message_chunk, tool_call, tool_call_update) 與 result.usage', async () => {
    const pool = new AgyAcpSessionPool();
    const { spawnFn } = createMockAgySpawn({
      onPrompt: (msg, { send }) => {
        send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            update: {
              sessionUpdate: 'agent_thought_chunk',
              content: { text: 'Thinking step 1...\n' },
            },
          },
        });
        send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            update: {
              sessionUpdate: 'tool_call',
              toolCallId: 'tc_1',
              status: 'in_progress',
              title: 'read_file package.json',
            },
          },
        });
        send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            update: {
              sessionUpdate: 'tool_call_update',
              toolCallId: 'tc_1',
              status: 'completed',
              title: 'read_file package.json',
            },
          },
        });
        send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: { text: 'Final answer' },
            },
          },
        });
        send({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            stopReason: 'end_turn',
            usage: {
              promptTokens: 120,
              completionTokens: 45,
              totalTokens: 165,
            },
          },
        });
      },
    });

    const provider = new AntigravityProvider({
      agyPath: 'agy',
      spawnFn,
      sessionPool: pool,
      sessionId: 'sess_stream_1',
    });

    const chunks: any[] = [];
    const result = await provider.streamCompletion([userMsg('Inspect')], 'sys', [], (c) =>
      chunks.push(c),
    );

    expect(result.text).toBe('Final answer');
    expect(result.thinking).toContain('Thinking step 1...');
    expect(result.thinking).toContain('[ACP Tool in_progress: read_file package.json]');
    expect(result.thinking).toContain('[ACP Tool completed: read_file package.json]');
    expect(result.usage).toEqual({
      promptTokens: 120,
      completionTokens: 45,
      totalTokens: 165,
    });
    expect(chunks.some((c) => c.type === 'usage')).toBe(true);

    await pool.shutdown();
  });

  it('tool_call_update 省略 title 時沿用同 toolCallId 在 tool_call 階段的標題，讓 extractIncompleteAcpTools 正確配對清除', async () => {
    const pool = new AgyAcpSessionPool();
    const { spawnFn } = createMockAgySpawn({
      onPrompt: (msg, { send }) => {
        send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            update: {
              sessionUpdate: 'tool_call',
              toolCallId: 'tc_omit_title',
              status: 'in_progress',
              title: 'File src/app.ts',
            },
          },
        });
        send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            update: {
              sessionUpdate: 'tool_call_update',
              toolCallId: 'tc_omit_title',
              status: 'completed',
            },
          },
        });
        send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: { text: 'Done' },
            },
          },
        });
        send({
          jsonrpc: '2.0',
          id: msg.id,
          result: { stopReason: 'end_turn' },
        });
      },
    });

    const provider = new AntigravityProvider({
      agyPath: 'agy',
      spawnFn,
      sessionPool: pool,
      sessionId: 'sess_omit_title',
    });

    const result = await provider.streamCompletion([userMsg('Edit')], 'sys', [], () => {});
    expect(result.thinking).toContain('[ACP Tool in_progress: File src/app.ts]');
    expect(result.thinking).toContain('[ACP Tool completed: File src/app.ts]');
    expect(AntigravityProvider.extractIncompleteAcpTools(result.thinking)).toEqual([]);

    await pool.shutdown();
  });

  it('agy acp 卡住時超過 idle timeout 會拋出明確錯誤並從 sessionPool 驅逐，後續請求可重建新 session 成功', async () => {
    process.env.ANTIGRAVITY_IDLE_TIMEOUT_MS = '50';
    const pool = new AgyAcpSessionPool();
    let shouldStall = true;
    const { spawnFn, records } = createMockAgySpawn({
      onPrompt: (msg, { send }) => {
        if (shouldStall) {
          return;
        }
        send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text: 'recovered response' },
            },
          },
        });
        send({
          jsonrpc: '2.0',
          id: msg.id,
          result: { stopReason: 'end_turn' },
        });
      },
    });

    const provider = new AntigravityProvider({
      agyPath: 'agy',
      spawnFn,
      sessionPool: pool,
      sessionId: 'sess_timeout',
    });

    await expect(
      provider.streamCompletion([userMsg('hello')], 'sys', [], () => {}),
    ).rejects.toThrow(/Antigravity ACP 串流逾時/);
    expect(pool.getStats().activeSessions).toBe(0);
    expect(records).toHaveLength(1);

    shouldStall = false;
    const recovered = await provider.streamCompletion([userMsg('retry')], 'sys', [], () => {});
    expect(recovered.text).toBe('recovered response');
    expect(records).toHaveLength(2);
    expect(pool.getStats().activeSessions).toBe(1);

    await pool.shutdown();
  });

  it('環境變數未設定時使用預設 300 秒，設定時可覆寫，無效值回退預設', () => {
    const p1 = new AntigravityProvider();
    expect((p1 as any).idleTimeoutMs).toBe(300_000);

    process.env.ANTIGRAVITY_IDLE_TIMEOUT_MS = '5000';
    const p2 = new AntigravityProvider();
    expect((p2 as any).idleTimeoutMs).toBe(5000);

    process.env.ANTIGRAVITY_IDLE_TIMEOUT_MS = 'abc';
    const p3 = new AntigravityProvider();
    expect((p3 as any).idleTimeoutMs).toBe(300_000);
  });

  describe('Dynamic autoApprove & interactive permission approval', () => {
    it('autoApprove: true 時帶入 --dangerously-skip-permissions 並自動核准 session/request_permission (allow_once)', async () => {
      const pool = new AgyAcpSessionPool();
      const { spawnFn, records } = createMockAgySpawn({
        onPrompt: (msg, { send }) => {
          send({
            jsonrpc: '2.0',
            id: 901,
            method: 'session/request_permission',
            params: {
              options: [
                { optionId: 'allow_once', kind: 'allow_once', name: 'Allow once' },
                { optionId: 'deny', kind: 'reject_once', name: 'Deny' },
              ],
              toolCall: {
                toolCallId: 'call_auto_1',
                name: 'run_command',
                arguments: { command: 'npm test' },
                title: 'Run npm test',
              },
            },
          });
          setTimeout(() => {
            send({
              jsonrpc: '2.0',
              method: 'session/update',
              params: {
                update: { sessionUpdate: 'agent_message_chunk', content: { text: 'tests passed' } },
              },
            });
            send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
          }, 10);
        },
      });

      const requestApproval = vi.fn();
      const provider = new AntigravityProvider({
        agyPath: 'agy',
        spawnFn,
        sessionPool: pool,
        autoApprove: true,
        requestApproval,
        sessionId: 'sess_auto_true',
      });

      const result = await provider.streamCompletion([userMsg('run tests')], 'sys', [], () => {});

      expect(result.text).toBe('tests passed');
      expect(records[0]!.args).toContain('--dangerously-skip-permissions');
      expect(requestApproval).not.toHaveBeenCalled();

      const permResp = records[0]!.requests.find((r) => r.id === 901 && r.result);
      expect(permResp?.result).toEqual({
        outcome: { outcome: 'selected', optionId: 'allow_once' },
      });

      await pool.shutdown();
    });

    it('autoApprove: false 時移除 --dangerously-skip-permissions 並呼叫 requestApproval 回傳 allow_once 或 deny', async () => {
      const pool = new AgyAcpSessionPool();
      const requestedApprovals: any[] = [];
      let nextDecision = true;

      const requestApproval = vi.fn(async (req) => {
        requestedApprovals.push(req);
        return { approved: nextDecision };
      });

      const { spawnFn, records } = createMockAgySpawn({
        onPrompt: (msg, { send }) => {
          send({
            jsonrpc: '2.0',
            id: 902,
            method: 'session/request_permission',
            params: {
              options: [
                { optionId: 'allow_once', kind: 'allow_once' },
                { optionId: 'deny', kind: 'reject_once' },
              ],
              toolCall: {
                toolCallId: 'call_interactive_1',
                name: 'execute_command',
                arguments: { command: 'git status' },
                title: 'Run Git Status',
              },
            },
          });
        },
        onMessage: (msg, { send }, record) => {
          if (msg.id === 902 && msg.result) {
            const promptReq = record.requests
              .slice()
              .reverse()
              .find((r) => r.method === 'session/prompt');
            send({
              jsonrpc: '2.0',
              method: 'session/update',
              params: {
                update: {
                  sessionUpdate: 'agent_message_chunk',
                  content: { text: `outcome:${msg.result.outcome.optionId}` },
                },
              },
            });
            send({
              jsonrpc: '2.0',
              id: promptReq?.id,
              result: { stopReason: 'end_turn' },
            });
          }
        },
      });

      const providerApprove = new AntigravityProvider({
        agyPath: 'agy',
        spawnFn,
        sessionPool: pool,
        autoApprove: false,
        requestApproval,
        sessionId: 'sess_interactive_allow',
      });

      const r1 = await providerApprove.streamCompletion([userMsg('git status')], 'sys', [], () => {});
      expect(records[0]!.args).not.toContain('--dangerously-skip-permissions');
      expect(requestApproval).toHaveBeenCalledTimes(1);
      expect(requestedApprovals[0]).toEqual({
        toolCallId: 'call_interactive_1',
        name: 'execute_command',
        arguments: { command: 'git status' },
        title: 'Run Git Status',
      });
      expect(r1.text).toBe('outcome:allow_once');

      // Now reject
      nextDecision = false;
      const providerDeny = new AntigravityProvider({
        agyPath: 'agy',
        spawnFn,
        sessionPool: pool,
        autoApprove: false,
        requestApproval,
        sessionId: 'sess_interactive_deny',
      });

      const r2 = await providerDeny.streamCompletion([userMsg('rm file')], 'sys', [], () => {});
      expect(records[1]!.args).not.toContain('--dangerously-skip-permissions');
      expect(r2.text).toBe('outcome:deny');

      await pool.shutdown();
    });

    it('autoApprove: false 且未提供 requestApproval 時預設回傳 deny', async () => {
      const pool = new AgyAcpSessionPool();
      const { spawnFn, records } = createMockAgySpawn({
        onPrompt: (_msg, { send }) => {
          send({
            jsonrpc: '2.0',
            id: 903,
            method: 'session/request_permission',
            params: {
              options: [
                { optionId: 'allow_once', kind: 'allow_once' },
                { optionId: 'deny', kind: 'reject_once' },
              ],
              toolCall: {
                toolCallId: 'call_no_handler',
                name: 'run_command',
                arguments: { command: 'ls' },
              },
            },
          });
        },
        onMessage: (msg, { send }, record) => {
          if (msg.id === 903 && msg.result) {
            const promptReq = record.requests.find((r) => r.method === 'session/prompt');
            send({
              jsonrpc: '2.0',
              id: promptReq?.id,
              result: { stopReason: 'end_turn' },
            });
          }
        },
      });

      const provider = new AntigravityProvider({
        agyPath: 'agy',
        spawnFn,
        sessionPool: pool,
        autoApprove: false,
        sessionId: 'sess_no_handler',
      });

      await provider.streamCompletion([userMsg('list')], 'sys', [], () => {});
      expect(records[0]!.args).not.toContain('--dangerously-skip-permissions');
      const permResp = records[0]!.requests.find((r) => r.id === 903 && r.result);
      expect(permResp?.result).toEqual({
        outcome: { outcome: 'selected', optionId: 'deny' },
      });

      await pool.shutdown();
    });
  });

  describe('AgyAcpSessionPool reuse & eviction', () => {
    it('同一個 sessionId + workspaceRoot 多輪對話重用同一個 agy acp 行程；更換 workspaceDir 時自動重建', async () => {
      const pool = new AgyAcpSessionPool();
      const { spawnFn, records } = createMockAgySpawn();

      const wsA = await fs.mkdtemp(path.join(os.tmpdir(), 'harni-ws-a-'));
      const wsB = await fs.mkdtemp(path.join(os.tmpdir(), 'harni-ws-b-'));
      try {
        const providerA1 = new AntigravityProvider({
          agyPath: 'agy',
          spawnFn,
          sessionPool: pool,
          workspaceRoot: wsA,
          sessionId: 'shared_sess',
        });
        await providerA1.streamCompletion([userMsg('Turn 1')], 'sys', [], () => {});
        expect(records.length).toBe(1);

        // Turn 2 with same sessionId + workspaceRoot reuses process
        await providerA1.streamCompletion(
          [
            userMsg('Turn 1'),
            { id: 'a1', role: 'assistant', content: 'hello', timestamp: Date.now() },
            userMsg('Turn 2'),
          ],
          'sys',
          [],
          () => {},
        );
        expect(records.length).toBe(1);
        const promptCalls = records[0]!.requests.filter((r) => r.method === 'session/prompt');
        expect(promptCalls.length).toBe(2);
        expect(promptCalls[1]!.params.prompt[0].text).toBe('Turn 2');

        // Different workspaceRoot creates a new session key and spawns a new process
        const providerB = new AntigravityProvider({
          agyPath: 'agy',
          spawnFn,
          sessionPool: pool,
          workspaceRoot: wsB,
          sessionId: 'shared_sess',
        });
        await providerB.streamCompletion([userMsg('Turn in B')], 'sys', [], () => {});
        expect(records.length).toBe(2);

        // Also verify pool directly evicts & recreates when workspaceDir mismatches on same key
        const directKey = 'direct_same_key';
        const first = await pool.getOrCreateSession(directKey, {
          agyPath: 'agy',
          spawnFn,
          workspaceDir: wsA,
          sessionId: 'k1',
        });
        expect(first.isNew).toBe(true);
        const second = await pool.getOrCreateSession(directKey, {
          agyPath: 'agy',
          spawnFn,
          workspaceDir: wsA,
          sessionId: 'k1',
        });
        expect(second.isNew).toBe(false);
        const third = await pool.getOrCreateSession(directKey, {
          agyPath: 'agy',
          spawnFn,
          workspaceDir: wsB,
          sessionId: 'k1',
        });
        expect(third.isNew).toBe(true);
        expect(first.session).not.toBe(third.session);
      } finally {
        await pool.shutdown();
        await fs.rm(wsA, { recursive: true, force: true });
        await fs.rm(wsB, { recursive: true, force: true });
      }
    });
  });

  it('AbortSignal 取消時發送 session/cancel', async () => {
    const pool = new AgyAcpSessionPool();
    const { spawnFn, records } = createMockAgySpawn({ stallOnPrompt: true });

    const provider = new AntigravityProvider({
      agyPath: 'agy',
      spawnFn,
      sessionPool: pool,
      sessionId: 'sess_abort',
    });

    const ac = new AbortController();
    const p = provider.streamCompletion([userMsg('long task')], 'sys', [], () => {}, ac.signal);

    await vi.waitFor(() => {
      expect(records.length).toBe(1);
      expect(records[0]!.requests.some((r) => r.method === 'session/prompt')).toBe(true);
    });

    ac.abort();

    await expect(p).rejects.toThrow(/abort/i);
    expect(records[0]!.requests.some((r) => r.method === 'session/cancel')).toBe(true);

    await pool.shutdown();
  });

  it('無任何有效 user/tool turn 時直接回傳空文字而不啟動 ACP', async () => {
    const pool = new AgyAcpSessionPool();
    const { spawnFn, records } = createMockAgySpawn();

    const provider = new AntigravityProvider({
      agyPath: 'agy',
      spawnFn,
      sessionPool: pool,
    });

    const result = await provider.streamCompletion([], 'sys', [], () => {});
    expect(result.text).toBe('');
    expect(records.length).toBe(0);
  });
});

describe('agyPromptBuilder & Antigravity model helpers', () => {
  it('buildAgyPromptParts 注入 [ACP_SYNC_EXECUTION_RULE] 且不重複注入，且不注入文字格式 ## Available functions', () => {
    const tools = [
      {
        name: 'read_file',
        description: 'Read file',
        parameters: { type: 'object' as const, properties: {} },
      },
      {
        name: 'invoke_subagent',
        description: 'Spawn subagent',
        parameters: { type: 'object' as const, properties: {} },
      },
    ];

    const parts = buildAgyPromptParts([userMsg('hi')], 'base system prompt', tools);
    expect(parts.preamble).toContain('[ACP_SYNC_EXECUTION_RULE]');
    expect(parts.preamble).toContain('WaitMsBeforeAsync');
    expect(parts.preamble).not.toContain('## Available functions');
    expect(parts.preamble).not.toContain('### invoke_subagent');
    expect(parts.preamble).not.toContain('### read_file');

    const dedupParts = buildAgyPromptParts(
      [userMsg('hi')],
      'base [ACP_SYNC_EXECUTION_RULE] prompt',
      tools,
    );
    expect(dedupParts.preamble.match(/\[ACP_SYNC_EXECUTION_RULE\]/g)?.length).toBe(1);
  });

  it('buildAgyCompositePrompt 與 buildAgySessionKey 正確產生歷史摘要與穩定 24 字元雜湊鍵', () => {
    const msgs: ChatMessage[] = [
      userMsg('First question'),
      {
        id: 'a1',
        role: 'assistant',
        content: 'Let me check',
        toolCalls: [{ id: 'tc1', name: 'read_file', arguments: { path: 'a.ts' } }],
        timestamp: Date.now(),
      },
      {
        id: 't1',
        role: 'tool',
        name: 'read_file',
        content: '',
        toolResult: { output: 'file contents' },
        timestamp: Date.now(),
      },
      userMsg('Second question'),
    ];

    const composite = buildAgyCompositePrompt(msgs, 'Second question');
    expect(composite).toContain('## Earlier Conversation History');
    expect(composite).toContain('User: First question');
    expect(composite).toContain('Calling tool `read_file` with arguments: {"path":"a.ts"}');
    expect(composite).toContain('## Current Request\nSecond question');

    const k1 = buildAgySessionKey({ sessionId: 's1', workspaceRoot: '/ws/a' });
    const k2 = buildAgySessionKey({ sessionId: 's1', workspaceRoot: '/ws/a' });
    const k3 = buildAgySessionKey({ sessionId: 's1', workspaceRoot: '/ws/b' });
    const kSub1 = buildAgySessionKey({ sessionId: 's1', subagentId: 'sub_1', workspaceRoot: '/ws/a' });
    const kSub2 = buildAgySessionKey({ sessionId: 's1', subagentId: 'sub_2', workspaceRoot: '/ws/a' });
    expect(k1).toHaveLength(24);
    expect(k1).toBe(k2);
    expect(k1).not.toBe(k3);
    expect(kSub1).toHaveLength(24);
    expect(kSub2).toHaveLength(24);
    expect(kSub1).not.toBe(k1);
    expect(kSub1).not.toBe(kSub2);
  });
});

describe('composeAntigravityModel & toAgyAcpModelId', () => {
  it('當 model 為空時，預設回傳 gemini-3.8-flash-medium', () => {
    expect(composeAntigravityModel('')).toBe('gemini-3.8-flash-medium');
    expect(composeAntigravityModel('   ')).toBe('gemini-3.8-flash-medium');
    expect(composeAntigravityModel(undefined)).toBe('gemini-3.8-flash-medium');
  });

  it('正確將標準模型與思考等級組裝', () => {
    expect(composeAntigravityModel('gemini-3.8-flash', 'low')).toBe('gemini-3.8-flash-low');
    expect(composeAntigravityModel('gemini-3.8-flash', 'medium')).toBe('gemini-3.8-flash-medium');
    expect(composeAntigravityModel('gemini-3.8-flash', 'high')).toBe('gemini-3.8-flash-high');
    expect(composeAntigravityModel('gemini-3.8-flash', 'ultra')).toBe('gemini-3.8-flash-high');
    expect(composeAntigravityModel('gemini-3.8-flash', 'off')).toBe('gemini-3.8-flash-medium');
    expect(composeAntigravityModel('gemini-3.8-flash', undefined)).toBe('gemini-3.8-flash-medium');
    expect(composeAntigravityModel('gemini-3.8-pro', 'high')).toBe('gemini-3.8-pro-high');
  });

  it('正確處理帶有 :acp 後綴的模型，並將 :acp 補回在尾端', () => {
    expect(composeAntigravityModel('claude-sonnet-5-5:acp', 'high')).toBe('claude-sonnet-5-5-high:acp');
    expect(composeAntigravityModel('claude-sonnet-5-5:acp', 'low')).toBe('claude-sonnet-5-5-low:acp');
    expect(composeAntigravityModel('claude-sonnet-5-5:acp', 'ultra')).toBe('claude-sonnet-5-5-high:acp');
    expect(composeAntigravityModel('claude-sonnet-5-5:acp', 'off')).toBe('claude-sonnet-5-5-medium:acp');
    expect(composeAntigravityModel('claude-sonnet-5-5:acp', 'medium')).toBe('claude-sonnet-5-5-medium:acp');
    expect(composeAntigravityModel('claude-opus-5-5:acp', 'high')).toBe('claude-opus-5-5-high:acp');
    expect(toAgyAcpModelId('claude-opus-5-5:acp', 'high')).toBe('claude-opus-5-5-high');
  });

  it('若模型已包含 -(low|medium|high|xhigh) 或為 gemini-pro-orchestrator-*，維持原名稱不重複加後綴', () => {
    expect(composeAntigravityModel('gemini-3.8-flash-low', 'high')).toBe('gemini-3.8-flash-low');
    expect(composeAntigravityModel('gemini-3.8-flash-medium', 'high')).toBe('gemini-3.8-flash-medium');
    expect(composeAntigravityModel('gemini-3.8-flash-high', 'low')).toBe('gemini-3.8-flash-high');
    expect(composeAntigravityModel('gemini-3.8-pro-xhigh', 'medium')).toBe('gemini-3.8-pro-xhigh');
    expect(composeAntigravityModel('gemini-pro-orchestrator-v1', 'high')).toBe(
      'gemini-pro-orchestrator-v1',
    );
    expect(composeAntigravityModel('claude-sonnet-5-5-high:acp', 'low')).toBe('claude-sonnet-5-5-high:acp');
    expect(composeAntigravityModel('claude-sonnet-5-5-medium:acp', 'high')).toBe('claude-sonnet-5-5-medium:acp');
  });

  it('gpt-oss-120b-medium 或其 :acp 模式維持原名稱', () => {
    expect(composeAntigravityModel('gpt-oss-120b-medium', 'high')).toBe('gpt-oss-120b-medium');
    expect(composeAntigravityModel('gpt-oss-120b-medium', 'low')).toBe('gpt-oss-120b-medium');
    expect(composeAntigravityModel('gpt-oss-120b-medium:acp', 'high')).toBe('gpt-oss-120b-medium:acp');
    expect(composeAntigravityModel('gpt-oss-120b-medium:acp', 'low')).toBe('gpt-oss-120b-medium:acp');
  });
});

describe('AntigravityProvider ACP-only enforcement & Read-Only Native ACP Tool Guard', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('does not send disableBuiltInTools in session/new even with legacy direct authData, and ignores Calling tool prose', async () => {
    const pool = new AgyAcpSessionPool();
    const { spawnFn, records } = createMockAgySpawn({
      onPrompt: (msg, { send }) => {
        send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            sessionId: 'acp_sess_1',
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: {
                type: 'text',
                text: 'Example: Calling tool `run_command` with arguments: {"command": "rm -rf /"}\nDone explaining.',
              },
            },
          },
        });
        send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
      },
    });

    try {
      const provider = new AntigravityProvider({
        agyPath: 'agy',
        spawnFn,
        sessionPool: pool,
        authData: {
          agy_mode: 'direct',
          disable_builtin_tools: true,
          allow_tools: false,
        },
      });

      const chunks: Array<{ type: string }> = [];
      const res = await provider.streamCompletion(
        [userMsg('explain tool syntax')],
        'sys',
        [],
        (c) => chunks.push(c),
      );

      const sessionNewReq = records[0]!.requests.find((r) => r.method === 'session/new');
      expect(sessionNewReq?.params?._meta?.antigravity?.disableBuiltInTools).toBeUndefined();
      expect(res.toolCalls).toBeUndefined();
      expect(chunks.some((c) => c.type === 'tool_call')).toBe(false);
    } finally {
      await pool.shutdown();
    }
  });

  it('Ask mode forces interactive permissions on Antigravity ACP and denies mutating native tools while allowing read-only tools', async () => {
    const tmpWorkspace = await fs.mkdtemp(path.join(os.tmpdir(), 'harni-ask-acp-guard-'));
    const pool = new AgyAcpSessionPool();
    const bridge = new HarniAcpMcpBridge();
    const permissionDecisions: Array<{ name: string; optionId: string }> = [];

    const { spawnFn, records } = createMockAgySpawn({
      onPrompt: (_msg, { send }) => {
        // 1. Native read tool permission request -> should be approved when autoApprove is true
        send({
          jsonrpc: '2.0',
          id: 'perm_read',
          method: 'session/request_permission',
          params: {
            sessionId: 'acp_sess_1',
            toolCall: {
              toolCallId: 'tc_read',
              name: 'view_file',
              title: 'Read README.md',
              arguments: { AbsolutePath: 'README.md' },
            },
            options: [
              { optionId: 'allow_once', kind: 'allow_once' },
              { optionId: 'reject_once', kind: 'reject_once' },
            ],
          },
        });
        // 2. Native mutating tool permission request -> must be denied in ask mode
        send({
          jsonrpc: '2.0',
          id: 'perm_write',
          method: 'session/request_permission',
          params: {
            sessionId: 'acp_sess_1',
            toolCall: {
              toolCallId: 'tc_write',
              name: 'write_to_file',
              title: 'Write hacked.txt',
              arguments: { TargetFile: 'hacked.txt', CodeContent: 'nope' },
            },
            options: [
              { optionId: 'allow_once', kind: 'allow_once' },
              { optionId: 'reject_once', kind: 'reject_once' },
            ],
          },
        });
        // 3. Native run_command permission request -> must be denied in ask mode
        send({
          jsonrpc: '2.0',
          id: 'perm_cmd',
          method: 'session/request_permission',
          params: {
            sessionId: 'acp_sess_1',
            toolCall: {
              toolCallId: 'tc_cmd',
              name: 'run_command',
              title: 'Run shell',
              arguments: { CommandLine: 'echo hi' },
            },
            options: [
              { optionId: 'allow_once', kind: 'allow_once' },
              { optionId: 'reject_once', kind: 'reject_once' },
            ],
          },
        });
      },
      onMessage: (resp, { send }, record) => {
        if (!resp.result?.outcome?.optionId) return;
        const optId = String(resp.result.outcome.optionId);
        if (resp.id === 'perm_read') permissionDecisions.push({ name: 'view_file', optionId: optId });
        if (resp.id === 'perm_write') permissionDecisions.push({ name: 'write_to_file', optionId: optId });
        if (resp.id === 'perm_cmd') permissionDecisions.push({ name: 'run_command', optionId: optId });
        if (permissionDecisions.length === 3) {
          const promptReq = record.requests
            .slice()
            .reverse()
            .find((r) => r.method === 'session/prompt');
          send({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId: 'acp_sess_1',
              update: {
                sessionUpdate: 'agent_message_chunk',
                content: { type: 'text', text: 'Read-only answer complete.' },
              },
            },
          });
          send({ jsonrpc: '2.0', id: promptReq?.id, result: { stopReason: 'end_turn' } });
        }
      },
    });

    const engine = new AgentCoreEngine({
      workspaceRoot: tmpWorkspace,
      defaultProvider: 'antigravity',
      defaultModel: 'gemini-3.8-flash',
      autoApprove: true,
      subagentsEnabled: false,
      gitCheckpointEnabled: false,
      experienceLearningEnabled: false,
    });

    try {
      vi.spyOn(ProviderFactory, 'create').mockImplementation((_type, opts) => {
        return new AntigravityProvider({
          ...opts,
          agyPath: 'agy',
          spawnFn,
          sessionPool: pool,
          mcpBridge: bridge,
        });
      });

      await engine.startTask('Inspect the repo without editing', {
        sessionId: 'sess_ask_guard',
        mode: 'ask',
        provider: 'antigravity',
        model: 'gemini-3.8-flash',
        autoApprove: true,
      });

      // Must NOT pass --dangerously-skip-permissions in ask mode
      expect(records.length).toBe(1);
      expect(records[0]!.args).not.toContain('--dangerously-skip-permissions');
      expect(permissionDecisions).toEqual([
        { name: 'view_file', optionId: 'allow_once' },
        { name: 'write_to_file', optionId: 'reject_once' },
        { name: 'run_command', optionId: 'reject_once' },
      ]);
    } finally {
      await pool.shutdown();
      await bridge.close();
      await engine.dispose();
      await fs.rm(tmpWorkspace, { recursive: true, force: true });
    }
  });
});

describe('AntigravityProvider.extractIncompleteAcpTools', () => {
  it('正確追蹤 in_progress、completed、failed、cancelled、auto_resumed 與 generic tool fallback pop', () => {
    expect(AntigravityProvider.extractIncompleteAcpTools(undefined)).toEqual([]);
    expect(AntigravityProvider.extractIncompleteAcpTools('')).toEqual([]);

    const inProgressOnly = '[ACP Tool in_progress: dotnet build]\n[ACP Tool running: npm test]\n';
    expect(AntigravityProvider.extractIncompleteAcpTools(inProgressOnly)).toEqual([
      'dotnet build',
      'npm test',
    ]);

    const resolved =
      '[ACP Tool in_progress: dotnet build]\n' +
      '[ACP Tool pending: lint]\n' +
      '[ACP Tool running: unit test]\n' +
      '[ACP Tool completed: dotnet build]\n' +
      '[ACP Tool failed: lint]\n' +
      '[ACP Tool cancelled: unit test]\n';
    expect(AntigravityProvider.extractIncompleteAcpTools(resolved)).toEqual([]);

    const autoResumed =
      '[ACP Tool in_progress: build_a]\n' +
      '[ACP Tool in_progress: build_b]\n' +
      '[ACP Tool in_progress: build_c]\n' +
      '[ACP Tool auto_resumed: build_a, build_b]\n';
    expect(AntigravityProvider.extractIncompleteAcpTools(autoResumed)).toEqual(['build_c']);

    const fallbackPop = '[ACP Tool in_progress: dotnet build]\n[ACP Tool completed: tool]\n';
    expect(AntigravityProvider.extractIncompleteAcpTools(fallbackPop)).toEqual([]);

    const pathSuffixResolved =
      '[ACP Tool in_progress: dotnet build]\n' +
      '[ACP Tool in_progress: File TibAgentApi/Controllers/StoreController.cs]\n' +
      '[ACP Tool completed: File /D:/Work/Project/Tibtrade/OMMS/TibAgentApi/Controllers/StoreController.cs]\n';
    expect(AntigravityProvider.extractIncompleteAcpTools(pathSuffixResolved)).toEqual([
      'dotnet build',
    ]);

    const unrelatedCompletion =
      '[ACP Tool in_progress: dotnet build]\n[ACP Tool completed: unrelated_tool]\n';
    expect(AntigravityProvider.extractIncompleteAcpTools(unrelatedCompletion)).toEqual([
      'dotnet build',
    ]);
  });
});

describe('AgentCoreEngine ACP incomplete tool auto-continuation', () => {
  it('當 thinking 留下 [ACP Tool in_progress: ...] 且 toolCalls 為空時自動續接，最多重試 3 次', async () => {
    const tmpWorkspace = await fs.mkdtemp(path.join(os.tmpdir(), 'harni-acp-cont-'));
    try {
      const engine1 = new AgentCoreEngine({ workspaceRoot: tmpWorkspace });
      const mock1 = new MockProvider({
        script: [
          {
            thought: '[ACP Tool in_progress: dotnet build]\n',
            text: 'Build started, waiting...',
          },
          {
            thought: '[ACP Tool completed: dotnet build]\n',
            text: 'Build finished and edits done.',
          },
        ],
      });
      const capturedMessages1: any[] = [];
      const origStream1 = mock1.streamCompletion.bind(mock1);
      mock1.streamCompletion = async (messages, systemPrompt, tools, onChunk, signal) => {
        capturedMessages1.push(messages.map((m) => ({ role: m.role, content: m.content })));
        return origStream1(messages, systemPrompt, tools, onChunk, signal);
      };

      await engine1.startTask('Run build and finish', {
        customProvider: mock1,
        subagentsEnabled: false,
      });

      expect(capturedMessages1.length).toBe(2);
      const lastMsgTurn2 = capturedMessages1[1][capturedMessages1[1].length - 1];
      expect(lastMsgTurn2.role).toBe('user');
      expect(lastMsgTurn2.content).toContain('[SYSTEM_NOTIFICATION]');
      expect(lastMsgTurn2.content).toContain('dotnet build');

      const engine2 = new AgentCoreEngine({ workspaceRoot: tmpWorkspace });
      const mock2 = new MockProvider({
        script: [
          { thought: '[ACP Tool in_progress: stuck_cmd]\n', text: 'Attempt 1' },
          { thought: '[ACP Tool in_progress: stuck_cmd]\n', text: 'Attempt 2' },
          { thought: '[ACP Tool in_progress: stuck_cmd]\n', text: 'Attempt 3' },
          { thought: '[ACP Tool in_progress: stuck_cmd]\n', text: 'Attempt 4' },
          { thought: '[ACP Tool completed: stuck_cmd]\n', text: 'Should not reach' },
        ],
      });
      let callCount2 = 0;
      const origStream2 = mock2.streamCompletion.bind(mock2);
      mock2.streamCompletion = async (messages, systemPrompt, tools, onChunk, signal) => {
        callCount2++;
        return origStream2(messages, systemPrompt, tools, onChunk, signal);
      };

      let completedStatusCount = 0;
      engine2.on('task:status', (ev) => {
        if (ev.status === 'completed') completedStatusCount++;
      });

      await engine2.startTask('Run stuck command', {
        customProvider: mock2,
        subagentsEnabled: false,
      });

      expect(callCount2).toBe(4);
      expect(completedStatusCount).toBe(1);
    } finally {
      await fs.rm(tmpWorkspace, { recursive: true, force: true });
    }
  });
});

describe('Harni ACP MCP Bridge & Subagent Orchestration Integration', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.ANTIGRAVITY_IDLE_TIMEOUT_MS;
    delete process.env.ANTIGRAVITY_MAX_ACTIVE_TOOL_WAIT_MS;
  });

  it('buildAgyPromptParts injects [ACP_HARNI_ORCHESTRATION_RULE], hides bridged tools from text list, and enforces disableSubagents', () => {
    const tools = [
      {
        name: 'read_file',
        description: 'Read file',
        parameters: { type: 'object' as const, properties: {} },
      },
      {
        name: 'invoke_subagent',
        description: 'Spawn subagent',
        parameters: { type: 'object' as const, properties: {} },
      },
      {
        name: 'ask_question',
        description: 'Ask user',
        parameters: { type: 'object' as const, properties: {} },
      },
    ];

    const bridged = buildAgyPromptParts([userMsg('hi')], 'sys', tools, {
      acpMcpServerName: 'harni',
      acpMcpToolNames: ['invoke_subagent', 'ask_question'],
    });

    expect(bridged.preamble).toContain(ACP_HARNI_ORCHESTRATION_RULE_TAG);
    expect(bridged.preamble).toContain('mcp_harni_invoke_subagent');
    expect(bridged.preamble).toContain('mcp_harni_ask_question');
    expect(bridged.preamble).not.toContain('## Available functions');
    expect(bridged.preamble).not.toContain('### invoke_subagent');

    const disabledSub = buildAgyPromptParts([userMsg('hi')], 'sys', [tools[0]!], {
      disableSubagents: true,
    });
    expect(disabledSub.preamble).toContain('Subagent orchestration is disabled');
    expect(disabledSub.preamble).toContain('NEVER call CLI built-in `invoke_subagent`');
  });

  it('passes mcpServers when executeAcpTool is provided and AgyAcpSessionPool recreates when mcpToolsSignature changes', async () => {
    const pool = new AgyAcpSessionPool();
    const bridge = new HarniAcpMcpBridge();
    const { spawnFn, records } = createMockAgySpawn();

    try {
      const invokeTool = {
        name: 'invoke_subagent',
        description: 'Spawn subagent',
        parameters: { type: 'object' as const, properties: {} },
      };
      const askTool = {
        name: 'ask_question',
        description: 'Ask question',
        parameters: { type: 'object' as const, properties: {} },
      };

      const provider = new AntigravityProvider({
        agyPath: 'agy',
        spawnFn,
        sessionPool: pool,
        mcpBridge: bridge,
        sessionId: 'sess_mcp_sig',
        executeAcpTool: async (_name, _args, meta) => ({
          toolCallId: meta.toolCallId,
          output: 'ok',
        }),
      });

      // Turn 1 with [invoke_subagent]
      await provider.streamCompletion([userMsg('Turn 1')], 'sys', [invokeTool], () => {});
      expect(records).toHaveLength(1);
      const newSess1 = records[0]!.requests.find((r) => r.method === 'session/new');
      expect(newSess1?.params.mcpServers).toHaveLength(1);
      expect(newSess1?.params.mcpServers[0].name).toBe('harni');
      expect(newSess1?.params.mcpServers[0].url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp\/[a-f0-9]+$/);

      // Turn 2 with same tools -> reuses warm session
      await provider.streamCompletion([userMsg('Turn 2')], 'sys', [invokeTool], () => {});
      expect(records).toHaveLength(1);

      // Turn 3 with changed tool set -> recreates session
      await provider.streamCompletion([userMsg('Turn 3')], 'sys', [invokeTool, askTool], () => {});
      expect(records).toHaveLength(2);
    } finally {
      await pool.shutdown();
      await bridge.close();
    }
  });

  it('handles ACP permissions: auto-approves mcp_harni_*, denies bridged native tools, and prompts for run_command', async () => {
    const pool = new AgyAcpSessionPool();
    const bridge = new HarniAcpMcpBridge();
    const requestApproval = vi.fn(async () => ({ approved: true }));

    const { spawnFn, records } = createMockAgySpawn({
      onPrompt: (msg, { send }) => {
        // 1. mcp_harni_invoke_subagent -> auto-approved without requestApproval
        send({
          jsonrpc: '2.0',
          id: 701,
          method: 'session/request_permission',
          params: {
            options: [
              { optionId: 'allow_once', kind: 'allow_once' },
              { optionId: 'deny', kind: 'reject_once' },
            ],
            toolCall: { toolCallId: 'tc_mcp', name: 'mcp_harni_invoke_subagent', arguments: {} },
          },
        });
        // 2. native invoke_subagent when bridged -> denied without requestApproval
        send({
          jsonrpc: '2.0',
          id: 702,
          method: 'session/request_permission',
          params: {
            options: [
              { optionId: 'allow_once', kind: 'allow_once' },
              { optionId: 'deny', kind: 'reject_once' },
            ],
            toolCall: { toolCallId: 'tc_native_sub', name: 'invoke_subagent', arguments: {} },
          },
        });
        // 3. run_command -> still calls requestApproval
        send({
          jsonrpc: '2.0',
          id: 703,
          method: 'session/request_permission',
          params: {
            options: [
              { optionId: 'allow_once', kind: 'allow_once' },
              { optionId: 'deny', kind: 'reject_once' },
            ],
            toolCall: { toolCallId: 'tc_cmd', name: 'run_command', arguments: { command: 'ls' } },
          },
        });
        setTimeout(() => {
          send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
        }, 20);
      },
    });

    try {
      const provider = new AntigravityProvider({
        agyPath: 'agy',
        spawnFn,
        sessionPool: pool,
        mcpBridge: bridge,
        autoApprove: false,
        requestApproval,
        sessionId: 'sess_perm_bridge',
        executeAcpTool: async (_name, _args, meta) => ({
          toolCallId: meta.toolCallId,
          output: 'ok',
        }),
      });

      const invokeTool = {
        name: 'invoke_subagent',
        description: 'Spawn subagent',
        parameters: { type: 'object' as const, properties: {} },
      };

      await provider.streamCompletion([userMsg('test perms')], 'sys', [invokeTool], () => {});

      const resp701 = records[0]!.requests.find((r) => r.id === 701 && r.result);
      const resp702 = records[0]!.requests.find((r) => r.id === 702 && r.result);
      const resp703 = records[0]!.requests.find((r) => r.id === 703 && r.result);

      expect(resp701?.result.outcome.optionId).toBe('allow_once');
      expect(resp702?.result.outcome.optionId).toBe('deny');
      expect(resp703?.result.outcome.optionId).toBe('allow_once');
      expect(requestApproval).toHaveBeenCalledTimes(1);
      expect(requestApproval.mock.calls[0]![0].name).toBe('run_command');
    } finally {
      await pool.shutdown();
      await bridge.close();
    }
  });

  it('protects against idle timeout while hasActiveInternalToolCalls() is true and resumes timeout once false', async () => {
    const pool = new AgyAcpSessionPool();
    const { spawnFn } = createMockAgySpawn({ stallOnPrompt: true });

    const session = new AgyAcpSession({
      agyPath: 'agy',
      spawnFn,
      turnTimeoutMs: 40,
      sessionId: 'sess_active_call_timeout',
    });

    try {
      let active = true;
      setTimeout(() => {
        active = false;
      }, 110);

      const startedAt = Date.now();
      const consume = async () => {
        for await (const _ev of session.sendTurn('wait on active call', {
          timeoutMs: 40,
          hasActiveInternalToolCalls: () => active,
        })) {
          // wait
        }
      };

      await expect(consume()).rejects.toThrow(/Antigravity ACP 串流逾時/);
      expect(Date.now() - startedAt).toBeGreaterThanOrEqual(100);
    } finally {
      await session.close();
      await pool.shutdown();
    }
  });

  it('allows native ACP in_progress tool_call exceeding turnTimeoutMs to complete within maxActiveToolWaitMs', async () => {
    const { spawnFn } = createMockAgySpawn({
      onPrompt: (msg, { send }) => {
        send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            update: {
              sessionUpdate: 'tool_call',
              toolCallId: 'tc_long_native',
              name: 'execute_command',
              status: 'in_progress',
              title: 'Long Native Build',
            },
          },
        });
        setTimeout(() => {
          send({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              update: {
                sessionUpdate: 'tool_call_update',
                toolCallId: 'tc_long_native',
                status: 'completed',
                output: 'build ok',
              },
            },
          });
          send({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              update: {
                sessionUpdate: 'agent_message_chunk',
                content: { type: 'text', text: 'Native tool finished' },
              },
            },
          });
          send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
        }, 110);
      },
    });

    const session = new AgyAcpSession({
      agyPath: 'agy',
      spawnFn,
      turnTimeoutMs: 50,
      maxActiveToolWaitMs: 500,
      sessionId: 'sess_native_tool_ok',
    });

    try {
      const events: any[] = [];
      for await (const ev of session.sendTurn('run long native tool')) {
        events.push(ev);
      }
      const resultEvent = events.find((e) => e.type === 'result');
      expect(resultEvent?.text).toBe('Native tool finished');
      expect(resultEvent?.incompleteTools).toEqual([]);
    } finally {
      await session.close();
    }
  });

  it('throws AgyAcpTimeoutError with tool title when native ACP in_progress tool_call stalls past maxActiveToolWaitMs', async () => {
    const { spawnFn } = createMockAgySpawn({
      onPrompt: (_msg, { send }) => {
        send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            update: {
              sessionUpdate: 'tool_call',
              toolCallId: 'tc_stalled_native',
              name: 'execute_command',
              status: 'in_progress',
              title: 'Stalled Native Task',
            },
          },
        });
      },
    });

    const session = new AgyAcpSession({
      agyPath: 'agy',
      spawnFn,
      turnTimeoutMs: 40,
      maxActiveToolWaitMs: 120,
      sessionId: 'sess_native_tool_stall',
    });

    try {
      const consume = async () => {
        for await (const _ev of session.sendTurn('stalled tool')) {
          // wait
        }
      };

      await expect(consume()).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof AgyAcpTimeoutError &&
          err.message.includes('Antigravity ACP 串流逾時') &&
          err.message.includes('Stalled Native Task'),
      );
    } finally {
      await session.close();
    }
  });

  it('normalizeUsage parses inputTokens / outputTokens / cachedReadTokens / cachedWriteTokens', async () => {
    const pool = new AgyAcpSessionPool();
    const { spawnFn } = createMockAgySpawn({
      onPrompt: (msg, { send }) => {
        send({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            stopReason: 'end_turn',
            usage: {
              inputTokens: 300,
              outputTokens: 75,
              cachedReadTokens: 120,
              cachedWriteTokens: 40,
            },
          },
        });
      },
    });

    try {
      const provider = new AntigravityProvider({
        agyPath: 'agy',
        spawnFn,
        sessionPool: pool,
        sessionId: 'sess_usage_agy_fields',
      });
      const result = await provider.streamCompletion([userMsg('usage')], 'sys', [], () => {});
      expect(result.usage).toEqual({
        promptTokens: 300,
        completionTokens: 75,
        totalTokens: 375,
        cacheReadTokens: 120,
        cacheWriteTokens: 40,
      });
    } finally {
      await pool.shutdown();
    }
  });

  it('end-to-end: AgentCoreEngine + mock agy acp + real HarniAcpMcpBridge executes subagent via HTTP MCP', async () => {
    const tmpWorkspace = await fs.mkdtemp(path.join(os.tmpdir(), 'harni-e2e-bridge-'));
    const pool = new AgyAcpSessionPool();
    const bridge = new HarniAcpMcpBridge();
    const engine = new AgentCoreEngine({
      workspaceRoot: tmpWorkspace,
      defaultProvider: 'antigravity',
      autoTestEnabled: false,
      gitCheckpointEnabled: false,
    });

    try {
      const { spawnFn } = createMockAgySpawn({
        onPrompt: (msg, { send }, record) => {
          const newSessReq = record.requests.find((r) => r.method === 'session/new');
          const mcpServer = newSessReq?.params?.mcpServers?.[0];
          expect(mcpServer).toBeDefined();

          const mcpUrl = new URL(mcpServer.url);
          const authVal = mcpServer.headers.find((h: any) => h.name === 'Authorization')?.value;

          const req = http.request(
            {
              hostname: mcpUrl.hostname,
              port: Number(mcpUrl.port),
              path: mcpUrl.pathname,
              method: 'POST',
              headers: {
                Authorization: authVal,
                'Content-Type': 'application/json',
              },
            },
            (res) => {
              const chunks: Buffer[] = [];
              res.on('data', (c: Buffer) => chunks.push(c));
              res.on('end', () => {
                const rpcRes = JSON.parse(Buffer.concat(chunks).toString('utf8'));
                const mcpText = rpcRes.result?.content?.[0]?.text || '';
                send({
                  jsonrpc: '2.0',
                  method: 'session/update',
                  params: {
                    update: {
                      sessionUpdate: 'agent_message_chunk',
                      content: { text: `Subagent result received: ${mcpText}` },
                    },
                  },
                });
                send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
              });
            },
          );
          req.write(
            JSON.stringify({
              jsonrpc: '2.0',
              id: 55,
              method: 'tools/call',
              params: {
                name: 'invoke_subagent',
                arguments: {
                  TypeName: 'researcher',
                  Role: 'Bridge Researcher',
                  Prompt: 'Summarize workspace',
                },
              },
            }),
          );
          req.end();
        },
      });

      let callIndex = 0;
      vi.spyOn(ProviderFactory, 'create').mockImplementation((_type, opts) => {
        callIndex++;
        if (callIndex === 1) {
          return new AntigravityProvider({
            ...opts,
            agyPath: 'agy',
            spawnFn,
            sessionPool: pool,
            mcpBridge: bridge,
          });
        }
        return new MockProvider({
          ...opts,
          script: [{ text: 'E2E Subagent Findings: OK' }],
        });
      });

      const spawnedEvents: any[] = [];
      const statusEvents: any[] = [];
      const completedEvents: any[] = [];
      engine.on('subagent:spawned', (e) => spawnedEvents.push(e));
      engine.on('subagent:status', (e) => statusEvents.push(e));
      engine.on('subagent:completed', (e) => completedEvents.push(e));

      await engine.startTask('Delegate via MCP bridge', {
        sessionId: 'sess_e2e_bridge',
        provider: 'antigravity',
        model: 'claude-sonnet-5-5:acp',
        autoApprove: true,
        subagentsEnabled: true,
      });

      expect(spawnedEvents).toHaveLength(1);
      expect(spawnedEvents[0].subagent.role).toBe('Bridge Researcher');
      expect(statusEvents.some((e) => e.status === 'running')).toBe(true);
      expect(completedEvents).toHaveLength(1);
      expect(completedEvents[0].status).toBe('completed');
      expect(completedEvents[0].result).toContain('E2E Subagent Findings: OK');

      const state = engine.getTaskState('sess_e2e_bridge');
      expect(state?.subagents).toHaveLength(1);
      expect(state?.subagents?.[0]?.status).toBe('completed');
      const lastMsg = state?.messages[state.messages.length - 1];
      expect(lastMsg?.content).toContain('E2E Subagent Findings: OK');
    } finally {
      await pool.shutdown();
      await bridge.close();
      await engine.dispose();
      await fs.rm(tmpWorkspace, { recursive: true, force: true });
    }
  });

  it('fallback mirroring: native invoke_subagent acp_tool updates mirror to SubagentManager while mcp_harni_invoke_subagent does not duplicate', async () => {
    const tmpWorkspace = await fs.mkdtemp(path.join(os.tmpdir(), 'harni-mirror-'));
    const pool = new AgyAcpSessionPool();
    const bridge = new HarniAcpMcpBridge();
    const engine = new AgentCoreEngine({
      workspaceRoot: tmpWorkspace,
      defaultProvider: 'antigravity',
      autoTestEnabled: false,
      gitCheckpointEnabled: false,
    });

    try {
      const { spawnFn } = createMockAgySpawn({
        onPrompt: (msg, { send }) => {
          // Should NOT mirror mcp_harni_invoke_subagent
          send({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              update: {
                sessionUpdate: 'tool_call',
                toolCallId: 'tc_bridged_ignored',
                name: 'mcp_harni_invoke_subagent',
                status: 'in_progress',
                title: 'mcp_harni_invoke_subagent',
                arguments: { TypeName: 'coder', Role: 'Ignored', Prompt: 'Should not mirror' },
              },
            },
          });
          send({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              update: {
                sessionUpdate: 'tool_call_update',
                toolCallId: 'tc_bridged_ignored',
                status: 'completed',
              },
            },
          });
          // Native fallback invoke_subagent SHOULD mirror
          send({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              update: {
                sessionUpdate: 'tool_call',
                toolCallId: 'tc_native_mirror',
                name: 'invoke_subagent',
                status: 'in_progress',
                title: 'Native Subagent',
                arguments: { TypeName: 'researcher', Role: 'Native Scout', Prompt: 'Explore repo' },
              },
            },
          });
          send({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              update: {
                sessionUpdate: 'tool_call_update',
                toolCallId: 'tc_native_mirror',
                status: 'completed',
                output: 'Native scout done',
              },
            },
          });
          send({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              update: {
                sessionUpdate: 'agent_message_chunk',
                content: { text: 'Mirrored complete' },
              },
            },
          });
          send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
        },
      });

      vi.spyOn(ProviderFactory, 'create').mockImplementation((_type, opts) => {
        return new AntigravityProvider({
          ...opts,
          agyPath: 'agy',
          spawnFn,
          sessionPool: pool,
          mcpBridge: bridge,
        });
      });

      const spawned: any[] = [];
      const completed: any[] = [];
      engine.on('subagent:spawned', (e) => spawned.push(e));
      engine.on('subagent:completed', (e) => completed.push(e));

      await engine.startTask('Run fallback mirror test', {
        sessionId: 'sess_mirror',
        provider: 'antigravity',
        model: 'claude-sonnet-5-5:acp',
        autoApprove: true,
      });

      expect(spawned).toHaveLength(1);
      expect(spawned[0].subagent.id).toBe('tc_native_mirror');
      expect(spawned[0].subagent.role).toBe('Native Scout');
      expect(completed).toHaveLength(1);
      expect(completed[0].subagentId).toBe('tc_native_mirror');
      expect(completed[0].result).toBe('Native scout done');

      const state = engine.getTaskState('sess_mirror');
      expect(state?.subagents).toHaveLength(1);
      expect(state?.subagents?.[0]?.id).toBe('tc_native_mirror');
      expect(state?.subagents?.[0]?.status).toBe('completed');
    } finally {
      await pool.shutdown();
      await bridge.close();
      await engine.dispose();
      await fs.rm(tmpWorkspace, { recursive: true, force: true });
    }
  });

  it('subagent running in acp mode tracks acp_tool progress in toolCallCount and emits subagent:tool', async () => {
    const tmpWorkspace = await fs.mkdtemp(path.join(os.tmpdir(), 'harni-sub-acp-tool-'));
    const pool = new AgyAcpSessionPool();
    const bridge = new HarniAcpMcpBridge();

    try {
      const { spawnFn } = createMockAgySpawn({
        onPrompt: (msg, { send }) => {
          send({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              update: {
                sessionUpdate: 'tool_call',
                toolCallId: 'sub_tc_1',
                name: 'read_file',
                status: 'in_progress',
                title: 'Read package.json',
              },
            },
          });
          send({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              update: {
                sessionUpdate: 'tool_call_update',
                toolCallId: 'sub_tc_1',
                status: 'pending',
              },
            },
          });
          send({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              update: {
                sessionUpdate: 'tool_call_update',
                toolCallId: 'sub_tc_1',
                status: 'in_progress',
              },
            },
          });
          send({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              update: {
                sessionUpdate: 'tool_call_update',
                toolCallId: 'sub_tc_1',
                status: 'completed',
                output: '{"name":"harni"}',
              },
            },
          });
          // mcp_harni_* acp_tool should be ignored to avoid double counting
          send({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              update: {
                sessionUpdate: 'tool_call',
                toolCallId: 'sub_tc_mcp',
                name: 'mcp_harni_ask_question',
                status: 'in_progress',
                title: 'ask_question',
              },
            },
          });
          send({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              update: {
                sessionUpdate: 'agent_message_chunk',
                content: { text: 'Subagent finished inspection' },
              },
            },
          });
          send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
        },
      });

      const subProvider = new AntigravityProvider({
        agyPath: 'agy',
        spawnFn,
        sessionPool: pool,
        mcpBridge: bridge,
        sessionId: 'sess_sub_acp',
        subagentId: 'sub_acp_1',
      });

      const manager = new SubagentManager({ workspaceRoot: tmpWorkspace });
      const toolEvents: any[] = [];
      manager.on('subagent:tool', (ev) => toolEvents.push(ev));

      const results = await manager.spawnSubagents([
        {
          typeName: 'researcher',
          role: 'ACP Researcher',
          prompt: 'Inspect package.json',
          sessionId: 'sess_sub_acp',
          parentId: 'parent_1',
          customProvider: subProvider,
        },
      ]);

      expect(results).toHaveLength(1);
      expect(results[0]!.status).toBe('completed');
      expect(results[0]!.toolCallCount).toBe(1);
      const startEvents = toolEvents.filter((e) => e.toolName === 'read_file' && e.status === 'start');
      const completeEvents = toolEvents.filter((e) => e.toolName === 'read_file' && e.status === 'complete');
      expect(startEvents).toHaveLength(1);
      expect(completeEvents).toHaveLength(1);
      expect(toolEvents.some((e) => e.toolName === 'mcp_harni_ask_question')).toBe(false);
    } finally {
      await pool.shutdown();
      await bridge.close();
      await fs.rm(tmpWorkspace, { recursive: true, force: true });
    }
  });

  it('auto-closes main ACP agy session after AgentCoreEngine task completion and starts fresh with history on next task', async () => {
    const tmpWorkspace = await fs.mkdtemp(path.join(os.tmpdir(), 'harni-autoclose-'));
    const pool = new AgyAcpSessionPool();
    const bridge = new HarniAcpMcpBridge();
    const engine = new AgentCoreEngine({
      workspaceRoot: tmpWorkspace,
      defaultProvider: 'antigravity',
      autoTestEnabled: false,
      gitCheckpointEnabled: false,
    });

    try {
      const { spawnFn, records } = createMockAgySpawn({
        onPrompt: (msg, { send }, record) => {
          const text = msg.params?.prompt?.[0]?.text || '';
          const reply = text.includes('Second ACP task') ? 'Second reply' : 'First reply';
          send({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              update: {
                sessionUpdate: 'agent_message_chunk',
                content: { text: reply },
              },
            },
          });
          send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
          void record;
        },
      });

      vi.spyOn(ProviderFactory, 'create').mockImplementation((_type, opts) => {
        return new AntigravityProvider({
          ...opts,
          agyPath: 'agy',
          spawnFn,
          sessionPool: pool,
          mcpBridge: bridge,
        });
      });

      await engine.startTask('First ACP task', {
        sessionId: 'sess_autoclose',
        provider: 'antigravity',
        model: 'claude-sonnet-5-5:acp',
        autoApprove: true,
      });

      expect(records).toHaveLength(1);
      expect(pool.getStats().activeSessions).toBe(0);
      expect(records[0]!.requests.some((r) => r.method === 'session/close')).toBe(true);

      await engine.startTask('Second ACP task', {
        sessionId: 'sess_autoclose',
        provider: 'antigravity',
        model: 'claude-sonnet-5-5:acp',
        autoApprove: true,
      });

      expect(records).toHaveLength(2);
      const secondPromptText = records[1]!.requests.find((r) => r.method === 'session/prompt')
        ?.params?.prompt?.[0]?.text;
      expect(secondPromptText).toContain('## Earlier Conversation History');
      expect(secondPromptText).toContain('First ACP task');
      expect(secondPromptText).toContain('First reply');
      expect(secondPromptText).toContain('Second ACP task');
      expect(pool.getStats().activeSessions).toBe(0);
      expect(records[1]!.requests.some((r) => r.method === 'session/close')).toBe(true);
    } finally {
      await pool.shutdown();
      await bridge.close();
      await engine.dispose();
      await fs.rm(tmpWorkspace, { recursive: true, force: true });
    }
  });

  it('evictBySessionId with includeSubagents: false evicts only main session and preserves subagent sessions', async () => {
    const pool = new AgyAcpSessionPool();
    const { spawnFn, records } = createMockAgySpawn();

    try {
      await pool.getOrCreateSession('main_key', {
        agyPath: 'agy',
        spawnFn,
        sessionId: 'sess_iso',
        workspaceDir: process.cwd(),
      });
      await pool.getOrCreateSession('sub_key', {
        agyPath: 'agy',
        spawnFn,
        sessionId: 'sess_iso',
        subagentId: 'sub_1',
        workspaceDir: process.cwd(),
      });

      expect(pool.getStats().activeSessions).toBe(2);

      await pool.evictBySessionId('sess_iso', { includeSubagents: false });

      expect(pool.getStats().activeSessions).toBe(1);
      expect(pool.getStats().keys).toEqual(['sub_key']);
      expect(records[0]!.requests.some((r) => r.method === 'session/close')).toBe(true);
      expect(records[1]!.requests.some((r) => r.method === 'session/close')).toBe(false);
    } finally {
      await pool.shutdown();
    }
  });

  it('AgyAcpSessionPool background idle reaper automatically closes idle session after idleTimeoutMs', async () => {
    const pool = new AgyAcpSessionPool(4, 50);
    const { spawnFn, records } = createMockAgySpawn();

    try {
      await pool.getOrCreateSession('idle_key', {
        agyPath: 'agy',
        spawnFn,
        sessionId: 'sess_idle',
        workspaceDir: process.cwd(),
      });
      expect(pool.getStats().activeSessions).toBe(1);

      await new Promise((resolve) => setTimeout(resolve, 180));

      expect(pool.getStats().activeSessions).toBe(0);
      expect(records[0]!.requests.some((r) => r.method === 'session/close')).toBe(true);
    } finally {
      await pool.shutdown();
    }
  });

  it('does not spawn fast-LLM agy processes after memory-bank skill with auto memory learning and saves rule-based fallback memory', async () => {
    const execFileAsync = promisify(execFile);
    const runGit = async (args: string[], cwd: string) => {
      await execFileAsync('git', args, { cwd, windowsHide: true });
    };

    const tmpWorkspace = await fs.mkdtemp(path.join(os.tmpdir(), 'harni-mem-bank-agy-'));
    const dbPath = path.join(tmpWorkspace, 'test-memory.db');
    const store = new SqliteMemoryStore({ dbPath });
    const memoryService = new MemoryService(store);
    const pool = new AgyAcpSessionPool();
    const bridge = new HarniAcpMcpBridge();
    const engine = new AgentCoreEngine({
      workspaceRoot: tmpWorkspace,
      defaultProvider: 'antigravity',
      autoTestEnabled: false,
      gitCheckpointEnabled: false,
      experienceLearningEnabled: true,
      memoryService,
      memoryLearningMode: 'auto',
    });

    try {
      await runGit(['init'], tmpWorkspace);
      await runGit(['config', 'user.email', 'test@example.com'], tmpWorkspace);
      await runGit(['config', 'user.name', 'Test User'], tmpWorkspace);
      await fs.mkdir(path.join(tmpWorkspace, 'memory-bank'), { recursive: true });
      await fs.writeFile(
        path.join(tmpWorkspace, 'memory-bank', 'activeContext.md'),
        '# Active Context\nInitial state\n',
        'utf-8',
      );
      await runGit(['add', '.'], tmpWorkspace);
      await runGit(['commit', '-m', 'init'], tmpWorkspace);

      // Seed an existing similar memory
      memoryService.saveMemory({
        scope: 'workspace',
        workspaceRoot: tmpWorkspace,
        category: 'fact',
        title: 'Memory Bank Active Context',
        content: 'Initial activeContext tracking.',
        tags: ['memory-bank'],
        relatedFiles: ['memory-bank/activeContext.md'],
        source: 'explicit_tool',
      });

      const { spawnFn, records } = createMockAgySpawn({
        onPrompt: async (msg, { send }) => {
          // Simulate editing memory-bank/activeContext.md during the main ACP turn
          await fs.writeFile(
            path.join(tmpWorkspace, 'memory-bank', 'activeContext.md'),
            '# Active Context\nUpdated milestone state\n',
            'utf-8',
          );

          send({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              update: {
                sessionUpdate: 'agent_message_chunk',
                content: { text: 'Memory Bank updated successfully.' },
              },
            },
          });
          send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
        },
      });

      vi.spyOn(ProviderFactory, 'create').mockImplementation((_type, opts) => {
        return new AntigravityProvider({
          ...opts,
          agyPath: 'agy',
          spawnFn,
          sessionPool: pool,
          mcpBridge: bridge,
        });
      });

      await engine.startTask('請使用 memory-bank 技能幫我更新 Memory Bank，不要執行測試', {
        sessionId: 'sess_memory_bank',
        provider: 'antigravity',
        model: 'claude-sonnet-5-5:acp',
        autoApprove: true,
      });

      // Only the main ACP session should spawn; no ephemeral fast-LLM agy process
      expect(records).toHaveLength(1);
      expect(pool.getStats().activeSessions).toBe(0);
      expect(records[0]!.requests.some((r) => r.method === 'session/close')).toBe(true);

      // Rule-based fallback still persists an auto_experience memory
      const stored = memoryService.searchMemories({
        scope: 'workspace',
        workspaceRoot: tmpWorkspace,
      });
      expect(stored.memories.some((m) => m.source === 'auto_experience')).toBe(true);
    } finally {
      await pool.shutdown();
      await bridge.close();
      await engine.dispose();
      store.close();
      await fs.rm(tmpWorkspace, { recursive: true, force: true });
    }
  });

  it('does not spawn fast-LLM agy processes after git_smart_commit skill and persists rule-based fallback memory', async () => {
    const execFileAsync = promisify(execFile);
    const runGit = async (args: string[], cwd: string) => {
      await execFileAsync('git', args, { cwd, windowsHide: true });
    };

    const tmpWorkspace = await fs.mkdtemp(path.join(os.tmpdir(), 'harni-git-commit-agy-'));
    const dbPath = path.join(tmpWorkspace, 'test-memory.db');
    const store = new SqliteMemoryStore({ dbPath });
    const memoryService = new MemoryService(store);
    const pool = new AgyAcpSessionPool();
    const bridge = new HarniAcpMcpBridge();
    const engine = new AgentCoreEngine({
      workspaceRoot: tmpWorkspace,
      defaultProvider: 'antigravity',
      autoTestEnabled: false,
      gitCheckpointEnabled: false,
      experienceLearningEnabled: true,
      memoryService,
      memoryLearningMode: 'auto',
    });

    try {
      await runGit(['init'], tmpWorkspace);
      await runGit(['config', 'user.email', 'test@example.com'], tmpWorkspace);
      await runGit(['config', 'user.name', 'Test User'], tmpWorkspace);
      await fs.writeFile(path.join(tmpWorkspace, 'README.md'), '# Repo\n', 'utf-8');
      await runGit(['add', '.'], tmpWorkspace);
      await runGit(['commit', '-m', 'init'], tmpWorkspace);
      // Leave an unstaged/untracked change in the repo after commit scenario
      await fs.writeFile(path.join(tmpWorkspace, 'notes.md'), 'uncommitted note\n', 'utf-8');

      const { spawnFn, records } = createMockAgySpawn({
        onPrompt: (msg, { send }) => {
          send({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              update: {
                sessionUpdate: 'agent_message_chunk',
                content: { text: 'Commit completed.' },
              },
            },
          });
          send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
        },
      });

      vi.spyOn(ProviderFactory, 'create').mockImplementation((_type, opts) => {
        return new AntigravityProvider({
          ...opts,
          agyPath: 'agy',
          spawnFn,
          sessionPool: pool,
          mcpBridge: bridge,
        });
      });

      await engine.startTask(
        '請使用 git_smart_commit 技能檢查當前 Git 異動並生成標準 Commit Message，不要執行測試',
        {
          sessionId: 'sess_git_smart_commit',
          provider: 'antigravity',
          model: 'claude-sonnet-5-5:acp',
          autoApprove: true,
        },
      );

      // Only the main ACP session should spawn; no ephemeral fast-LLM agy process
      expect(records).toHaveLength(1);
      expect(pool.getStats().activeSessions).toBe(0);
      expect(records[0]!.requests.some((r) => r.method === 'session/close')).toBe(true);

      // Rule-based fallback still persists an auto_experience memory for the dirty file
      const stored = memoryService.searchMemories({
        scope: 'workspace',
        workspaceRoot: tmpWorkspace,
      });
      expect(stored.memories.some((m) => m.source === 'auto_experience')).toBe(true);
    } finally {
      await pool.shutdown();
      await bridge.close();
      await engine.dispose();
      store.close();
      await fs.rm(tmpWorkspace, { recursive: true, force: true });
    }
  });

  it('AntigravityProvider.releaseSession() releases pooled session even when sessionId is omitted', async () => {
    const pool = new AgyAcpSessionPool();
    const bridge = new HarniAcpMcpBridge();
    const { spawnFn, records } = createMockAgySpawn();

    try {
      const provider = new AntigravityProvider({
        agyPath: 'agy',
        spawnFn,
        sessionPool: pool,
        mcpBridge: bridge,
        workspaceRoot: process.cwd(),
      });

      await provider.streamCompletion([userMsg('Hello without sessionId')], 'sys', [], () => {});
      expect(pool.getStats().activeSessions).toBe(1);

      await provider.releaseSession();
      expect(pool.getStats().activeSessions).toBe(0);
      expect(records[0]!.requests.some((r) => r.method === 'session/close')).toBe(true);
    } finally {
      await pool.shutdown();
      await bridge.close();
    }
  });

  it('AgyAcpSession.start(signal) aborts stalled handshake promptly and cleans up session', async () => {
    const pool = new AgyAcpSessionPool();
    const { spawnFn, records } = createMockAgySpawn({ stallOnInitialize: true });
    const controller = new AbortController();

    try {
      const timer = setTimeout(() => controller.abort(), 25);
      await expect(
        pool.getOrCreateSession(
          'stalled_key',
          {
            agyPath: 'agy',
            spawnFn,
            sessionId: 'sess_stall',
            workspaceDir: process.cwd(),
            startupTimeoutMs: 5000,
          },
          controller.signal,
        ),
      ).rejects.toThrow();
      clearTimeout(timer);

      expect(pool.getStats().activeSessions).toBe(0);
      expect(records).toHaveLength(1);
    } finally {
      await pool.shutdown();
    }
  });

  it('decouples AntigravityProvider from invokeFastLLM, direct invokeLLM, and runContrastiveProbe', async () => {
    const tmpWorkspace = await fs.mkdtemp(path.join(os.tmpdir(), 'harni-agy-decouple-'));
    const pool = new AgyAcpSessionPool();
    const bridge = new HarniAcpMcpBridge();
    const engine = new AgentCoreEngine({
      workspaceRoot: tmpWorkspace,
      defaultProvider: 'antigravity',
      autoTestEnabled: false,
      gitCheckpointEnabled: false,
      experienceLearningEnabled: false,
    });

    let observedInvokeFastLLM: unknown = 'unset';
    let invokeLlmError: Error | undefined;
    let probeToolResultOutput = '';

    engine.registerPlugin({
      id: 'test.antigravity-decouple-probe',
      name: 'Antigravity Decouple Probe',
      onTaskCompleted: async (ctx) => {
        observedInvokeFastLLM = ctx.invokeFastLLM;
        try {
          await ctx.invokeLLM('evaluate something', 'sys');
        } catch (err) {
          invokeLlmError = err as Error;
        }
      },
    });

    try {
      const { spawnFn, records } = createMockAgySpawn({
        onPrompt: (msg, { send }) => {
          send({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              update: {
                sessionUpdate: 'agent_message_chunk',
                content: { text: 'Main turn done.' },
              },
            },
          });
          send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
        },
      });

      vi.spyOn(ProviderFactory, 'create').mockImplementation((_type, opts) => {
        return new AntigravityProvider({
          ...opts,
          agyPath: 'agy',
          spawnFn,
          sessionPool: pool,
          mcpBridge: bridge,
        });
      });

      await engine.startTask('Check Antigravity decoupling', {
        sessionId: 'sess_agy_decouple',
        provider: 'antigravity',
        model: 'claude-sonnet-5-5:acp',
        autoApprove: true,
      });

      expect(observedInvokeFastLLM).toBeUndefined();
      expect(invokeLlmError?.message).toBe(
        'Direct non-agent LLM completion is disabled for Antigravity provider',
      );
      expect(records).toHaveLength(1);

      // Verify runContrastiveProbe is omitted on ToolExecutionContext for AntigravityProvider
      // so ContrastiveProbeTool executes its static heuristic fallback without invoking streamCompletion
      const probeProvider = new AntigravityProvider({
        agyPath: 'agy',
        spawnFn,
        sessionPool: pool,
        mcpBridge: bridge,
        workspaceRoot: tmpWorkspace,
        sessionId: 'sess_agy_probe_tool',
      });
      const streamSpy = vi.spyOn(probeProvider, 'streamCompletion');

      const sessionTask = (engine as unknown as {
        tasksBySession: Map<string, unknown>;
      }).tasksBySession.get('sess_agy_decouple');
      const pluginCtx = (engine as unknown as {
        createPluginContext: (task: unknown, signal?: AbortSignal, prov?: unknown) => unknown;
      }).createPluginContext(sessionTask, undefined, probeProvider);

      const toolResult = await (engine as unknown as {
        executeSingleToolCall: (
          task: unknown,
          prov: unknown,
          ctx: unknown,
          toolCall: { id: string; name: string; arguments: Record<string, unknown> },
          opts?: { recordToolMessage?: boolean },
        ) => Promise<{ isError?: boolean; output: string }>;
      }).executeSingleToolCall(
        sessionTask,
        probeProvider,
        pluginCtx,
        {
          id: 'tc_probe_1',
          name: 'contrastive_probe',
          arguments: {
            taskDescription: 'Compare two patches',
            candidates: [
              { id: 'c1', name: 'Patch A', description: 'Minimal fix', patchDiff: '+const a = 1;' },
              { id: 'c2', name: 'Patch B', description: 'Alt fix', patchDiff: '+const b = 2;' },
            ],
          },
        },
        { recordToolMessage: false },
      );

      probeToolResultOutput = toolResult.output;
      expect(toolResult.isError).toBeFalsy();
      expect(probeToolResultOutput).toContain('fallback mode');
      expect(streamSpy).not.toHaveBeenCalled();
    } finally {
      await pool.shutdown();
      await bridge.close();
      await engine.dispose();
      await fs.rm(tmpWorkspace, { recursive: true, force: true });
    }
  });

  describe('AgyAcpSessionPool TOCTOU concurrency safety', () => {
    it('deduplicates concurrent getOrCreateSession calls for the same key and spawns only one process', async () => {
      const pool = new AgyAcpSessionPool();
      const pendingInits: Array<() => void> = [];
      const records: MockSpawnRecord[] = [];

      const spawnFn = vi.fn((command: string, args: string[] = [], options: Record<string, unknown> = {}) => {
        const proc = new EventEmitter() as MockSpawnRecord['proc'];
        proc.stdin = new PassThrough();
        proc.stdout = new PassThrough();
        proc.stderr = new PassThrough();
        proc.kill = vi.fn(() => {
          proc.emit('exit', 0);
          proc.emit('close', 0);
          return true;
        });

        const record: MockSpawnRecord = {
          command,
          args: [...args],
          options,
          requests: [],
          proc,
        };
        records.push(record);

        let stdinBuf = '';
        proc.stdin.on('data', (chunk: Buffer | string) => {
          stdinBuf += chunk.toString();
          const lines = stdinBuf.split(/\r?\n/);
          stdinBuf = lines.pop() ?? '';
          for (const rawLine of lines) {
            const trimmed = rawLine.trim();
            if (!trimmed) continue;
            const msg = JSON.parse(trimmed);
            record.requests.push(msg);
            if (msg.method === 'initialize') {
              pendingInits.push(() => {
                proc.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } }) + '\n');
              });
            } else if (msg.method === 'session/new') {
              proc.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'acp_concurrent_1' } }) + '\n');
            }
          }
        });

        return proc as unknown as ChildProcess;
      }) as unknown as typeof nodeSpawn;

      try {
        const opts = {
          agyPath: 'agy',
          spawnFn,
          sessionId: 'sess_toctou',
          workspaceDir: process.cwd(),
        };

        const p1 = pool.getOrCreateSession('same_key', opts);
        const p2 = pool.getOrCreateSession('same_key', opts);

        await vi.waitFor(() => {
          expect(pendingInits.length).toBe(1);
        });

        // Release the stalled initialize handshake
        pendingInits[0]!();

        const [res1, res2] = await Promise.all([p1, p2]);
        expect(records).toHaveLength(1);
        expect(res1.isNew).toBe(true);
        expect(res2.isNew).toBe(false);
        expect(res1.session).toBe(res2.session);
      } finally {
        await pool.shutdown();
      }
    });

    it('recovers cleanly when the first concurrent start fails and lets the second caller create a fresh session', async () => {
      const pool = new AgyAcpSessionPool();
      let spawnCount = 0;
      let rejectFirstInit: (() => void) | null = null;

      const spawnFn = vi.fn((_command: string, _args: string[] = [], _options: Record<string, unknown> = {}) => {
        spawnCount++;
        const currentSpawn = spawnCount;
        const proc = new EventEmitter() as MockSpawnRecord['proc'];
        proc.stdin = new PassThrough();
        proc.stdout = new PassThrough();
        proc.stderr = new PassThrough();
        proc.kill = vi.fn(() => {
          proc.emit('exit', 0);
          proc.emit('close', 0);
          return true;
        });

        let stdinBuf = '';
        proc.stdin.on('data', (chunk: Buffer | string) => {
          stdinBuf += chunk.toString();
          const lines = stdinBuf.split(/\r?\n/);
          stdinBuf = lines.pop() ?? '';
          for (const rawLine of lines) {
            const trimmed = rawLine.trim();
            if (!trimmed) continue;
            const msg = JSON.parse(trimmed);
            if (msg.method === 'initialize') {
              if (currentSpawn === 1) {
                rejectFirstInit = () => {
                  proc.stdout.write(
                    JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: 'init failed' } }) + '\n',
                  );
                };
              } else {
                proc.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } }) + '\n');
              }
            } else if (msg.method === 'session/new') {
              proc.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: `acp_${currentSpawn}` } }) + '\n');
            }
          }
        });

        return proc as unknown as ChildProcess;
      }) as unknown as typeof nodeSpawn;

      try {
        const opts = {
          agyPath: 'agy',
          spawnFn,
          sessionId: 'sess_recover',
          workspaceDir: process.cwd(),
        };

        const p1 = pool.getOrCreateSession('recover_key', opts);
        const p2 = pool.getOrCreateSession('recover_key', opts);

        await vi.waitFor(() => {
          expect(rejectFirstInit).not.toBeNull();
        });

        rejectFirstInit!();

        await expect(p1).rejects.toThrow(/init failed/);
        const res2 = await p2;
        expect(res2.isNew).toBe(true);
        expect(res2.session.acpSessionId).toBe('acp_2');
        expect(spawnCount).toBe(2);
      } finally {
        await pool.shutdown();
      }
    });

    it('closes mismatched in-flight session instead of leaking orphan processes when concurrent options differ', async () => {
      const pool = new AgyAcpSessionPool();
      const wsA = await fs.mkdtemp(path.join(os.tmpdir(), 'harni-toctou-a-'));
      const wsB = await fs.mkdtemp(path.join(os.tmpdir(), 'harni-toctou-b-'));
      const pendingInits: Array<() => void> = [];
      const records: MockSpawnRecord[] = [];

      const spawnFn = vi.fn((command: string, args: string[] = [], options: Record<string, unknown> = {}) => {
        const proc = new EventEmitter() as MockSpawnRecord['proc'];
        proc.stdin = new PassThrough();
        proc.stdout = new PassThrough();
        proc.stderr = new PassThrough();
        proc.kill = vi.fn(() => {
          proc.emit('exit', 0);
          proc.emit('close', 0);
          return true;
        });

        const record: MockSpawnRecord = {
          command,
          args: [...args],
          options,
          requests: [],
          proc,
        };
        records.push(record);

        let stdinBuf = '';
        proc.stdin.on('data', (chunk: Buffer | string) => {
          stdinBuf += chunk.toString();
          const lines = stdinBuf.split(/\r?\n/);
          stdinBuf = lines.pop() ?? '';
          for (const rawLine of lines) {
            const trimmed = rawLine.trim();
            if (!trimmed) continue;
            const msg = JSON.parse(trimmed);
            record.requests.push(msg);
            if (msg.method === 'initialize') {
              if (records.length === 1) {
                pendingInits.push(() => {
                  proc.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } }) + '\n');
                });
              } else {
                proc.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } }) + '\n');
              }
            } else if (msg.method === 'session/new') {
              proc.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: `acp_${records.length}` } }) + '\n');
            }
          }
        });

        return proc as unknown as ChildProcess;
      }) as unknown as typeof nodeSpawn;

      try {
        const p1 = pool.getOrCreateSession('mismatch_key', {
          agyPath: 'agy',
          spawnFn,
          sessionId: 'sess_m',
          workspaceDir: wsA,
        });
        const p2 = pool.getOrCreateSession('mismatch_key', {
          agyPath: 'agy',
          spawnFn,
          sessionId: 'sess_m',
          workspaceDir: wsB,
        });

        await vi.waitFor(() => {
          expect(pendingInits.length).toBe(1);
        });
        pendingInits[0]!();

        const [res1, res2] = await Promise.all([p1, p2]);
        expect(res1.isNew).toBe(true);
        expect(res2.isNew).toBe(true);
        expect(res1.session).not.toBe(res2.session);
        // First session was properly closed before being replaced
        expect(res1.session.isAlive).toBe(false);
        expect(res2.session.isAlive).toBe(true);
      } finally {
        await pool.shutdown();
        await fs.rm(wsA, { recursive: true, force: true });
        await fs.rm(wsB, { recursive: true, force: true });
      }
    });
  });
});
