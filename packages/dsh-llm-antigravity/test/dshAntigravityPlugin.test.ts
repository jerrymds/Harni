import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcess, spawn as nodeSpawn } from 'node:child_process';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  ANTIGRAVITY_DEFAULT_MODELS,
  AcpTimeoutError,
  AgyAcpSession,
  AgyAcpSessionPool,
  AgyBinaryResolver,
  AntigravityDshAdapter,
  DshLlmError,
  ReasoningEffortId,
  ToolCallId,
  ToolCallStreamFilter,
  apply,
  composeAntigravityModel,
  convertDshMessages,
  extractTextToolCalls,
  parseAgyModelsOutput,
  resolveAdapterOptions,
  stripExtractedToolCallsFromText,
  toAgyAcpModelId,
  type AntigravityConnectionOptions,
  type CordisContext,
  type GenerateOptions,
  type StreamChunk,
} from '../src/index.js';

interface MockSpawnRecord {
  command: string;
  args: string[];
  options: Record<string, unknown>;
  requests: Array<Record<string, unknown>>;
  proc: EventEmitter & {
    stdin: PassThrough;
    stdout: PassThrough;
    stderr: PassThrough;
    kill: ReturnType<typeof vi.fn>;
  };
}

interface MockAcpHelpers {
  send: (obj: Record<string, unknown>) => void;
  sendStderr: (line: string) => void;
  exit: (code?: number) => void;
}

interface MockAcpControllerOptions {
  stallOnPrompt?: boolean;
  onPrompt?: (
    msg: Record<string, unknown>,
    helpers: MockAcpHelpers,
    record: MockSpawnRecord,
  ) => void;
  onMessage?: (
    msg: Record<string, unknown>,
    helpers: MockAcpHelpers,
    record: MockSpawnRecord,
  ) => void;
}

function createMockAgySpawn(opts: MockAcpControllerOptions = {}): {
  spawnFn: typeof nodeSpawn;
  records: MockSpawnRecord[];
} {
  const records: MockSpawnRecord[] = [];

  const spawnFn = vi.fn(
    (command: string, args: readonly string[] = [], options: Record<string, unknown> = {}) => {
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

      const helpers: MockAcpHelpers = {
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
          let msg: Record<string, unknown>;
          try {
            msg = JSON.parse(trimmed) as Record<string, unknown>;
          } catch {
            continue;
          }
          record.requests.push(msg);

          if (opts.onMessage) {
            opts.onMessage(msg, helpers, record);
            continue;
          }

          if (msg.method === 'initialize') {
            helpers.send({
              jsonrpc: '2.0',
              id: msg.id,
              result: { protocolVersion: 1 },
            });
          } else if (msg.method === 'session/new') {
            helpers.send({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                sessionId: `acp-sess-${records.length}`,
                models: { availableModels: [] },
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
                  sessionId: `acp-sess-${records.length}`,
                  update: {
                    sessionUpdate: 'agent_message_chunk',
                    content: { type: 'text', text: 'Default mock response' },
                  },
                },
              });
              helpers.send({
                jsonrpc: '2.0',
                id: msg.id,
                result: { stopReason: 'end_turn' },
              });
            }
          }
        }
      });

      return proc as unknown as ChildProcess;
    },
  ) as unknown as typeof nodeSpawn;

  return { spawnFn, records };
}

function makeConnectionOptions(
  overrides: Partial<AntigravityConnectionOptions> = {},
): AntigravityConnectionOptions {
  return {
    providerName: 'Antigravity (ACP)',
    agyPath: 'agy',
    geminiDir: path.join(os.tmpdir(), 'dsh_test_gemini'),
    mode: 'direct',
    dangerouslySkipPermissions: true,
    defaultReasoningEffort: 'medium',
    maxTokens: 8192,
    defaultContextWindow: 1_048_576,
    models: ANTIGRAVITY_DEFAULT_MODELS,
    startupTimeoutMs: 5_000,
    streamIdleTimeoutMs: 5_000,
    ...overrides,
  };
}

async function collectChunks(stream: AsyncIterable<StreamChunk>): Promise<StreamChunk[]> {
  const chunks: StreamChunk[] = [];
  for await (const chunk of stream) {
    chunks.push(chunk);
  }
  return chunks;
}

describe('dsh-llm-antigravity plugin', () => {
  const poolsToShutdown: AgyAcpSessionPool[] = [];

  afterEach(async () => {
    AgyBinaryResolver.clearCache();
    while (poolsToShutdown.length > 0) {
      const pool = poolsToShutdown.pop()!;
      await pool.shutdown();
    }
  });

  describe('model composition and CLI parsing', () => {
    it('composes Antigravity model IDs with reasoning effort and preserves :acp', () => {
      expect(composeAntigravityModel(undefined)).toBe('gemini-3.8-flash-medium');
      expect(composeAntigravityModel('gemini-3.8-flash', 'low')).toBe('gemini-3.8-flash-low');
      expect(composeAntigravityModel('gemini-3.8-pro', 'high')).toBe('gemini-3.8-pro-high');
      expect(composeAntigravityModel('gemini-3.8-flash', 'off')).toBe('gemini-3.8-flash-medium');
      expect(composeAntigravityModel('claude-sonnet-5-5:acp', 'high')).toBe(
        'claude-sonnet-5-5-high:acp',
      );
      expect(toAgyAcpModelId('claude-sonnet-5-5:acp', 'high')).toBe('claude-sonnet-5-5-high');
      expect(composeAntigravityModel('gpt-oss-120b-medium:acp', 'high')).toBe(
        'gpt-oss-120b-medium:acp',
      );
      expect(composeAntigravityModel('gemini-pro-orchestrator-v1', 'high')).toBe(
        'gemini-pro-orchestrator-v1',
      );
    });

    it('parses `agy models` CLI output and tags claude/gpt-oss models with :acp', () => {
      const output = [
        'Fetching available models...',
        'ID\tName',
        'gemini-3.8-flash-high\tGemini 3.8 Flash (High)',
        'gemini-4-argon-medium\tGemini 4 Argon (Medium)',
        'claude-sonnet-5-5\tClaude 3.5 Sonnet',
        'gpt-oss-120b-medium\tGPT-OSS 120B (Medium)',
      ].join('\n');

      const parsed = parseAgyModelsOutput(output);
      expect(parsed.map((m) => m.id)).toEqual([
        'gemini-3.8-flash-high',
        'gemini-4-argon-medium',
        'claude-sonnet-5-5:acp',
        'gpt-oss-120b-medium:acp',
      ]);
      expect(parsed[1]?.contextWindow).toBe(2_097_152);
      expect(parsed[2]?.contextWindow).toBe(200_000);
      expect(parsed[3]?.contextWindow).toBe(131_072);
    });
  });

  describe('message conversion and text tool call extraction', () => {
    it('converts system, developer, assistant tool-calls, and both dsh 0.2 tool messages and dsh 0.0.1 inline tool-results', () => {
      const { systemPrompt, chatMessages } = convertDshMessages(
        [
          {
            role: 'system',
            content: [{ type: 'text', text: 'System rule 1' }],
          },
          {
            role: 'developer',
            content: [{ type: 'text', text: 'Developer rule 2' }],
          },
          {
            role: 'user',
            content: [{ type: 'text', text: 'Run ls and check file' }],
          },
          {
            role: 'assistant',
            content: [
              { type: 'reasoning', text: 'Need to run bash' },
              {
                type: 'tool-call',
                id: ToolCallId('call-1'),
                name: 'bash',
                arguments: '{"command":"ls"}',
              },
            ],
          },
          {
            role: 'tool',
            toolCallId: ToolCallId('call-1'),
            content: [{ type: 'text', text: 'README.md' }],
          },
          {
            role: 'assistant',
            content: [
              {
                type: 'tool-call',
                id: ToolCallId('call-2'),
                name: 'read_file',
                arguments: '{"path":"README.md"}',
              },
            ],
          },
          {
            role: 'user',
            content: [
              {
                type: 'tool-result',
                toolCallId: ToolCallId('call-2'),
                content: [{ type: 'text', text: '# Hello' }],
              },
            ],
          },
        ],
        'Top level system',
      );

      expect(systemPrompt).toBe('Top level system\n\nSystem rule 1\n\nDeveloper rule 2');
      expect(chatMessages).toEqual([
        { role: 'user', content: 'Run ls and check file' },
        {
          role: 'assistant',
          content: '',
          toolCalls: [{ id: 'call-1', name: 'bash', arguments: { command: 'ls' } }],
        },
        { role: 'tool', name: 'bash', toolCallId: 'call-1', content: 'README.md' },
        {
          role: 'assistant',
          content: '',
          toolCalls: [{ id: 'call-2', name: 'read_file', arguments: { path: 'README.md' } }],
        },
        { role: 'tool', name: 'read_file', toolCallId: 'call-2', content: '# Hello' },
      ]);
    });

    it('rejects binary image blocks with UNSUPPORTED_CONTENT', () => {
      expect(() =>
        convertDshMessages([
          {
            role: 'user',
            content: [{ type: 'image', attachment: {} }],
          },
        ]),
      ).toThrowError(DshLlmError);

      try {
        convertDshMessages([
          {
            role: 'user',
            content: [{ type: 'image', attachment: {} }],
          },
        ]);
      } catch (err) {
        expect(err).toBeInstanceOf(DshLlmError);
        expect((err as DshLlmError).code).toBe('UNSUPPORTED_CONTENT');
      }
    });

    it('filters Calling tool spans during split-chunk streaming while preserving prose', () => {
      const filter = new ToolCallStreamFilter();
      const chunks = [
        'I will check ',
        'the files.\nCal',
        'ling tool `bash` with argu',
        'ments: {"command":"ls -la"}\nDone.',
      ];
      let out = '';
      for (const ch of chunks) {
        out += filter.push(ch);
      }
      out += filter.flush();
      expect(out).toBe('I will check the files.\nDone.');

      const raw =
        'Calling tool `bash` with arguments: {"command":"echo {hi}"}\nTrailing prose';
      const extracted = extractTextToolCalls(raw);
      expect(extracted).toHaveLength(1);
      expect(extracted[0]?.name).toBe('bash');
      expect(extracted[0]?.arguments).toEqual({ command: 'echo {hi}' });
      expect(stripExtractedToolCallsFromText(raw, extracted).trim()).toBe('Trailing prose');
    });
  });

  describe('AntigravityDshAdapter streaming, pooling, and error mapping', () => {
    it('completes JSON-RPC handshake, streams reasoning/text/tool-call chunks, and reuses warm sessions', async () => {
      let turnCounter = 0;
      const { spawnFn, records } = createMockAgySpawn({
        onPrompt: (msg, helpers) => {
          turnCounter++;
          if (turnCounter === 1) {
            helpers.send({
              jsonrpc: '2.0',
              method: 'session/update',
              params: {
                update: {
                  sessionUpdate: 'agent_thought_chunk',
                  content: { type: 'text', text: 'Let me inspect ' },
                },
              },
            });
            helpers.send({
              jsonrpc: '2.0',
              method: 'session/update',
              params: {
                update: {
                  sessionUpdate: 'agent_thought_chunk',
                  content: { type: 'text', text: 'the repo.' },
                },
              },
            });
            helpers.send({
              jsonrpc: '2.0',
              method: 'session/update',
              params: {
                update: {
                  sessionUpdate: 'agent_message_chunk',
                  content: { type: 'text', text: 'Checking files now.\nCal' },
                },
              },
            });
            helpers.send({
              jsonrpc: '2.0',
              method: 'session/update',
              params: {
                update: {
                  sessionUpdate: 'agent_message_chunk',
                  content: {
                    type: 'text',
                    text: 'ling tool `bash` with arguments: {"command":"pwd"}',
                  },
                },
              },
            });
            helpers.send({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                stopReason: 'end_turn',
                usage: {
                  promptTokens: 120,
                  completionTokens: 45,
                  cacheReadTokens: 20,
                  totalTokens: 165,
                },
              },
            });
          } else {
            helpers.send({
              jsonrpc: '2.0',
              method: 'session/update',
              params: {
                update: {
                  sessionUpdate: 'agent_message_chunk',
                  content: { type: 'text', text: 'Current dir is /app.' },
                },
              },
            });
            helpers.send({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                stopReason: 'end_turn',
                usage: {
                  promptTokens: 80,
                  completionTokens: 10,
                },
              },
            });
          }
        },
      });

      const pool = new AgyAcpSessionPool(4, 60_000);
      poolsToShutdown.push(pool);
      const adapter = new AntigravityDshAdapter({
        options: () => makeConnectionOptions(),
        sessionPool: pool,
        spawnFn,
      });

      const tools = [
        {
          name: 'bash',
          description: 'Run shell command',
          parameters: { type: 'object', properties: { command: { type: 'string' } } },
        },
      ];

      // Turn 1: reasoning + text + tool-call
      const turn1Chunks = await collectChunks(
        adapter.stream({
          provider: 'antigravity',
          model: 'gemini-3.8-flash',
          reasoningEffort: ReasoningEffortId('high'),
          sessionId: 'sess-1',
          system: 'You are a helpful coder.',
          tools,
          messages: [{ role: 'user', content: [{ type: 'text', text: 'Where am I?' }] }],
        }),
      );

      expect(records).toHaveLength(1);
      expect(records[0]!.requests.map((r) => r.method)).toEqual([
        'initialize',
        'session/new',
        'session/set_model',
        'session/prompt',
      ]);
      const setModelReq = records[0]!.requests[2]!;
      expect((setModelReq.params as Record<string, unknown>).modelId).toBe(
        'gemini-3.8-flash-high',
      );
      const newSessParams = records[0]!.requests[1]!.params as Record<string, unknown>;
      const agyMeta = (newSessParams._meta as Record<string, Record<string, unknown>>)
        .antigravity!;
      expect(agyMeta.disableBuiltInTools).toBe(true);

      // Verify StreamChunk sequence: reasoning (0), text (1), tool-call (2), usage, finish
      const usageIdx = turn1Chunks.findIndex((c) => c.type === 'usage');
      const finishIdx = turn1Chunks.findIndex((c) => c.type === 'finish');
      expect(usageIdx).toBeGreaterThan(-1);
      expect(finishIdx).toBe(turn1Chunks.length - 1);
      expect(usageIdx).toBe(finishIdx - 1);

      expect(turn1Chunks[usageIdx]).toEqual({
        type: 'usage',
        usage: {
          inputTokens: 100, // 120 promptTokens - 20 cacheReadTokens (disjoint!)
          outputTokens: 45,
          totalTokens: 165,
          cacheReadTokens: 20,
        },
      });
      expect(turn1Chunks[finishIdx]).toEqual({
        type: 'finish',
        reason: { kind: 'tool-calls' },
      });

      const textBlockEnd = turn1Chunks.find(
        (c): c is Extract<StreamChunk, { type: 'block-end' }> =>
          c.type === 'block-end' && c.block.type === 'text',
      );
      expect(textBlockEnd?.block).toEqual({
        type: 'text',
        text: 'Checking files now.\n',
      });

      const toolBlockEnd = turn1Chunks.find(
        (c): c is Extract<StreamChunk, { type: 'block-end' }> =>
          c.type === 'block-end' && c.block.type === 'tool-call',
      );
      expect(toolBlockEnd?.block.type).toBe('tool-call');
      if (toolBlockEnd?.block.type === 'tool-call') {
        expect(toolBlockEnd.block.name).toBe('bash');
        expect(toolBlockEnd.block.arguments).toBe('{"command":"pwd"}');
      }

      // Turn 2: reuses the SAME warm agy acp process!
      const turn2Chunks = await collectChunks(
        adapter.stream({
          provider: 'antigravity',
          model: 'gemini-3.8-flash',
          reasoningEffort: ReasoningEffortId('high'),
          sessionId: 'sess-1',
          system: 'You are a helpful coder.',
          tools,
          messages: [
            { role: 'user', content: [{ type: 'text', text: 'Where am I?' }] },
            {
              role: 'assistant',
              content: [
                {
                  type: 'tool-call',
                  id: ToolCallId('ag_1'),
                  name: 'bash',
                  arguments: '{"command":"pwd"}',
                },
              ],
            },
            {
              role: 'tool',
              toolCallId: ToolCallId('ag_1'),
              content: [{ type: 'text', text: '/app' }],
            },
          ],
        }),
      );

      expect(records).toHaveLength(1);
      const lastReq = records[0]!.requests[records[0]!.requests.length - 1]!;
      expect(lastReq.method).toBe('session/prompt');
      const promptBlocks = (lastReq.params as Record<string, Array<{ text: string }>>).prompt!;
      expect(promptBlocks[0]!.text).toContain('[tool `bash` returned]\n/app');
      expect(turn2Chunks[turn2Chunks.length - 1]).toEqual({
        type: 'finish',
        reason: { kind: 'stop' },
      });
    });

    it('emits no text block when response only contains a tool call, and emits EMPTY_RESPONSE when completely empty', async () => {
      let callNum = 0;
      const { spawnFn } = createMockAgySpawn({
        onPrompt: (msg, helpers) => {
          callNum++;
          if (callNum === 1) {
            helpers.send({
              jsonrpc: '2.0',
              method: 'session/update',
              params: {
                update: {
                  sessionUpdate: 'agent_message_chunk',
                  content: {
                    type: 'text',
                    text: 'Calling tool `read_file` with arguments: {"path":"a.txt"}',
                  },
                },
              },
            });
            helpers.send({
              jsonrpc: '2.0',
              id: msg.id,
              result: { stopReason: 'end_turn' },
            });
          } else {
            helpers.send({
              jsonrpc: '2.0',
              id: msg.id,
              result: { stopReason: 'end_turn' },
            });
          }
        },
      });

      const pool = new AgyAcpSessionPool(4, 60_000);
      poolsToShutdown.push(pool);
      const adapter = new AntigravityDshAdapter({
        options: () => makeConnectionOptions(),
        sessionPool: pool,
        spawnFn,
      });

      const toolOnlyChunks = await collectChunks(
        adapter.stream({
          provider: 'antigravity',
          model: 'gemini-3.8-flash',
          messages: [{ role: 'user', content: [{ type: 'text', text: 'Read a.txt' }] }],
        }),
      );

      expect(
        toolOnlyChunks.some((c) => c.type === 'block-start' && c.blockType === 'text'),
      ).toBe(false);
      expect(toolOnlyChunks.map((c) => c.type)).toEqual([
        'block-start',
        'tool-call-delta',
        'block-end',
        'finish',
      ]);

      const emptyChunks = await collectChunks(
        adapter.stream({
          provider: 'antigravity',
          model: 'gemini-3.8-flash',
          messages: [{ role: 'user', content: [{ type: 'text', text: 'Empty please' }] }],
        }),
      );

      expect(emptyChunks).toEqual([
        {
          type: 'finish',
          reason: {
            kind: 'error',
            failure: {
              message: 'model returned a completed response with no content',
              code: 'EMPTY_RESPONSE',
            },
          },
        },
      ]);
    });

    it('rejects unsupported stop sequences, invalid reasoning efforts, timeouts, aborts, and auth errors with LlmError codes', async () => {
      const pool = new AgyAcpSessionPool(4, 60_000);
      poolsToShutdown.push(pool);

      const { spawnFn: stallSpawn } = createMockAgySpawn({ stallOnPrompt: true });
      const timeoutAdapter = new AntigravityDshAdapter({
        options: () => makeConnectionOptions({ streamIdleTimeoutMs: 40 }),
        sessionPool: pool,
        spawnFn: stallSpawn,
      });

      const baseReq: GenerateOptions = {
        provider: 'antigravity',
        model: 'gemini-3.8-flash',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
      };

      await expect(
        collectChunks(timeoutAdapter.stream({ ...baseReq, stop: ['DONE'] })),
      ).rejects.toMatchObject({ code: 'UNSUPPORTED_OPTION' });

      await expect(
        collectChunks(
          timeoutAdapter.stream({ ...baseReq, reasoningEffort: ReasoningEffortId('max') }),
        ),
      ).rejects.toMatchObject({ code: 'UNSUPPORTED_REASONING_EFFORT' });

      await expect(
        collectChunks(
          timeoutAdapter.stream({
            ...baseReq,
            model: 'gpt-oss-120b-medium:acp',
            reasoningEffort: ReasoningEffortId('high'),
          }),
        ),
      ).rejects.toMatchObject({ code: 'UNSUPPORTED_REASONING_EFFORT' });

      // Pre-aborted signal -> ABORTED
      const abortController = new AbortController();
      abortController.abort();
      await expect(
        collectChunks(timeoutAdapter.stream({ ...baseReq, signal: abortController.signal })),
      ).rejects.toMatchObject({ code: 'ABORTED' });

      // Idle timeout -> TIMEOUT (and evicts stalled session from pool so retries get a fresh process)
      await expect(collectChunks(timeoutAdapter.stream(baseReq))).rejects.toMatchObject({
        code: 'TIMEOUT',
      });
      expect(pool.getStats().activeSessions).toBe(0);

      // Auth error -> AUTH
      const authPool = new AgyAcpSessionPool(4, 60_000);
      poolsToShutdown.push(authPool);
      const { spawnFn: authSpawn } = createMockAgySpawn({
        onPrompt: (msg, helpers) => {
          helpers.sendStderr('Authentication required: 401 unauthorized');
          helpers.send({
            jsonrpc: '2.0',
            id: msg.id,
            error: { code: -32000, message: 'Unauthenticated' },
          });
        },
      });
      const authAdapter = new AntigravityDshAdapter({
        options: () => makeConnectionOptions(),
        sessionPool: authPool,
        spawnFn: authSpawn,
      });

      await expect(collectChunks(authAdapter.stream(baseReq))).rejects.toMatchObject({
        code: 'AUTH',
      });
    });

    it('defaults AgyAcpSession turnTimeoutMs to 300_000 and maxActiveToolWaitMs to 900_000, and enforces bounded inProgressTools protection', async () => {
      const defaultSession = new AgyAcpSession({ agyPath: 'agy' });
      expect(defaultSession.turnTimeoutMs).toBe(300_000);
      expect(defaultSession.maxActiveToolWaitMs).toBe(900_000);

      // Completes past turnTimeoutMs (50ms) when an in_progress tool finishes within maxActiveToolWaitMs (500ms)
      const { spawnFn: okSpawn } = createMockAgySpawn({
        onPrompt: (msg, { send }) => {
          send({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              update: {
                sessionUpdate: 'tool_call',
                toolCallId: 'dsh_tc_1',
                name: 'bash',
                status: 'in_progress',
                title: 'Run long test',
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
                  toolCallId: 'dsh_tc_1',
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
                  content: { type: 'text', text: 'Completed after tool' },
                },
              },
            });
            send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
          }, 110);
        },
      });

      const okSession = new AgyAcpSession({
        agyPath: 'agy',
        spawnFn: okSpawn,
        turnTimeoutMs: 50,
        maxActiveToolWaitMs: 500,
      });

      try {
        const events = [];
        for await (const ev of okSession.sendTurn('run tool')) {
          events.push(ev);
        }
        const res = events.find((e) => e.type === 'result');
        expect(res?.type === 'result' && res.text).toBe('Completed after tool');
      } finally {
        await okSession.close();
      }

      // Rejects with AcpTimeoutError once stalled in_progress tool exceeds maxActiveToolWaitMs
      const { spawnFn: stallSpawn } = createMockAgySpawn({
        onPrompt: (_msg, { send }) => {
          send({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              update: {
                sessionUpdate: 'tool_call',
                toolCallId: 'dsh_tc_stall',
                name: 'bash',
                status: 'in_progress',
                title: 'Stalled DSH Tool',
              },
            },
          });
        },
      });

      const stallSession = new AgyAcpSession({
        agyPath: 'agy',
        spawnFn: stallSpawn,
        turnTimeoutMs: 40,
        maxActiveToolWaitMs: 120,
      });

      try {
        const consume = async () => {
          for await (const _ev of stallSession.sendTurn('stalled')) {
            // wait
          }
        };
        await expect(consume()).rejects.toSatisfy(
          (err: unknown) =>
            err instanceof AcpTimeoutError &&
            err.message.includes('Stalled DSH Tool') &&
            err.message.includes('while running tool(s)'),
        );
      } finally {
        await stallSession.close();
      }
    });

    it('resolves exact model metadata and discovers live CLI models via listModels/discoverModels', async () => {
      const execFileFn = vi.fn(async () => ({
        stdout: [
          'gemini-3.8-flash-high\tGemini 3.8 Flash (High)',
          'gemini-4-argon-medium\tGemini 4 Argon (Medium)',
          'claude-sonnet-5-5\tClaude 3.5 Sonnet (ACP Mode)',
        ].join('\n'),
        stderr: '',
      }));

      const adapter = new AntigravityDshAdapter({
        options: () => makeConnectionOptions(),
        execFileFn,
      });

      const models = await adapter.listModels('antigravity');
      expect(models.some((m) => m.id === 'gemini-3.8-flash')).toBe(true);
      expect(models.some((m) => m.id === 'gemini-4-argon')).toBe(true);
      // Should not duplicate gemini-3.8-flash-high or claude-sonnet-5-5:acp
      expect(models.filter((m) => m.id.startsWith('claude-sonnet-5-5'))).toHaveLength(1);
      expect(execFileFn).toHaveBeenCalledTimes(1);

      // Cached on subsequent listModels call
      await adapter.listModels('antigravity');
      expect(execFileFn).toHaveBeenCalledTimes(1);

      // discoverModels bypasses cache and returns contextWindow / maxTokens
      const discovered = await adapter.discoverModels({});
      expect(execFileFn).toHaveBeenCalledTimes(2);
      expect(discovered.find((m) => m.id === 'gemini-4-argon')?.contextWindow).toBe(2_097_152);

      // resolveModel metadata
      const flashInfo = await adapter.resolveModel('antigravity', 'gemini-3.8-flash');
      expect(flashInfo.context).toEqual({ contextWindow: 1_048_576 });
      expect(flashInfo.defaultMaxTokens).toBe(8192);
      expect(flashInfo.reasoning?.efforts.map((e) => e.id)).toEqual([
        'off',
        'low',
        'medium',
        'high',
      ]);
      expect(flashInfo.reasoning?.defaultEffort).toBe('medium');

      const fixedInfo = await adapter.resolveModel('antigravity', 'gpt-oss-120b-medium:acp');
      expect(fixedInfo.context).toEqual({ contextWindow: 131_072 });
      expect(fixedInfo.reasoning).toBeUndefined();

      // discoverModels honors the second AbortSignal argument from dsh-llm LlmRuntime
      const abortController = new AbortController();
      abortController.abort();
      await expect(adapter.discoverModels({}, abortController.signal)).rejects.toMatchObject({
        code: 'ABORTED',
      });

      // imageRequestTarget matches LlmAdapter contract
      expect(
        adapter.imageRequestTarget('antigravity', 'gemini-3.8-flash', {
          width: 640,
          height: 480,
          bytes: 12_345,
        }),
      ).toEqual({ width: 640, height: 480, maxBytes: 12_345 });
    });

    it('implements LlmAdapter.prepareCall(provider, model, signal) with generation binding and deep-frozen options support', async () => {
      const { spawnFn, records } = createMockAgySpawn();
      const pool = new AgyAcpSessionPool(4, 60_000);
      poolsToShutdown.push(pool);

      let currentEffort: 'low' | 'high' = 'high';
      const adapter = new AntigravityDshAdapter({
        options: () => makeConnectionOptions({ defaultReasoningEffort: currentEffort }),
        sessionPool: pool,
        spawnFn,
      });

      const prepared = await adapter.prepareCall('antigravity', 'gemini-4-neon');
      expect(prepared.model).toEqual({
        provider: 'antigravity',
        id: 'gemini-4-neon',
        name: 'gemini-4-neon',
        inputModalities: ['text'],
        context: { contextWindow: 2_097_152 },
        defaultMaxTokens: 8192,
        reasoning: {
          efforts: [
            { id: 'off', name: 'Off' },
            { id: 'low', name: 'Low' },
            { id: 'medium', name: 'Medium' },
            { id: 'high', name: 'High' },
          ],
          defaultEffort: 'high',
        },
      });

      // Mutate dynamic options after prepareCall: the prepared stream must still use the captured generation ('high')
      currentEffort = 'low';

      const frozenRequest = Object.freeze({
        provider: 'antigravity',
        model: 'gemini-4-neon',
        messages: Object.freeze([
          Object.freeze({
            role: 'user' as const,
            content: Object.freeze([Object.freeze({ type: 'text' as const, text: 'Hello' })]),
          }),
        ]),
      });

      const chunks = await collectChunks(prepared.stream(frozenRequest));
      expect(chunks[chunks.length - 1]).toEqual({
        type: 'finish',
        reason: { kind: 'stop' },
      });
      const setModelReq = records[0]!.requests.find((r) => r.method === 'session/set_model');
      expect((setModelReq?.params as Record<string, unknown>).modelId).toBe('gemini-4-neon-high');

      // Pre-aborted prepareCall rejects with ABORTED
      const ac = new AbortController();
      ac.abort();
      await expect(
        adapter.prepareCall('antigravity', 'gemini-4-neon', ac.signal),
      ).rejects.toMatchObject({ code: 'ABORTED' });
    });
  });

  describe('Cordis plugin lifecycle (apply & resolveAdapterOptions)', () => {
    it('registers provider routes, configurable directory, model discovery, and disposes cleanly', async () => {
      const registerAdapter = vi.fn(() => {
        const handle = (() => {}) as (() => void) & { replace: (p: string[]) => void };
        handle.replace = () => {};
        return handle;
      });
      const registerConfigurableProviders = vi.fn(() => {
        const handle = (() => {}) as (() => void) & { replace: () => void };
        handle.replace = () => {};
        return handle;
      });
      const registerModelDiscovery = vi.fn(() => () => {});
      const disposers: Array<() => void> = [];

      const ctx: CordisContext = {
        llm: {
          registerAdapter,
          registerConfigurableProviders,
          registerModelDiscovery,
        },
        effect: (cb) => {
          const cleanup = cb();
          if (typeof cleanup === 'function') {
            disposers.push(cleanup);
          }
        },
      };

      apply(ctx, {
        providers: ['antigravity', 'agy-acp'],
        displayName: 'Antigravity Local',
        reasoningEffort: 'high',
      });

      expect(registerAdapter).toHaveBeenCalledTimes(1);
      expect(registerAdapter.mock.calls[0]![0]).toEqual(['antigravity', 'agy-acp']);
      const registeredAdapter = registerAdapter.mock.calls[0]![1] as AntigravityDshAdapter;
      expect(registeredAdapter.providerInfo('antigravity')).toEqual({
        id: 'antigravity',
        name: 'Antigravity Local',
      });

      // Verify flat ResolvedRetryPolicy shape required by @deepseek-ai/dsh-llm-retry (prevents NaN delayMs)
      const retryPolicy = registeredAdapter.providerRetryPolicy('antigravity');
      expect(retryPolicy).toEqual({
        mode: 'normal',
        maxRetries: 3,
        retryableCodes: ['EMPTY_RESPONSE', 'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT'],
        initialDelayMs: 500,
        maxDelayMs: 10_000,
        jitterRatio: 0.1,
      });
      expect(Number.isFinite(retryPolicy?.initialDelayMs)).toBe(true);
      expect(Number.isFinite(retryPolicy?.maxDelayMs)).toBe(true);
      expect(Number.isFinite(retryPolicy?.jitterRatio)).toBe(true);

      expect(registerConfigurableProviders).toHaveBeenCalledTimes(1);
      expect(registerModelDiscovery).toHaveBeenCalledTimes(1);
      expect(registerModelDiscovery.mock.calls[0]![0]).toBe('llm-antigravity');

      expect(disposers).toHaveLength(1);
      disposers[0]!();
    });

    it('validates invalid config options in resolveAdapterOptions', () => {
      expect(() => resolveAdapterOptions({ maxTokens: 0 })).toThrow();
      expect(() => resolveAdapterOptions({ defaultContextWindow: -1 })).toThrow();
      expect(() =>
        resolveAdapterOptions({ models: [{ id: 'gemini-3.8-flash' }, { id: 'gemini-3.8-flash' }] }),
      ).toThrow();
      expect(() =>
        resolveAdapterOptions({
          retryPolicy: { mode: 'normal', backoff: { initialDelayMs: 5000, maxDelayMs: 1000 } },
        }),
      ).toThrow();
      expect(
        resolveAdapterOptions({
          retryPolicy: { mode: 'always', backoff: { initialDelayMs: 1000, maxDelayMs: 5000, jitterRatio: 0.2 } },
        }).retryPolicy,
      ).toEqual({
        mode: 'always',
        initialDelayMs: 1000,
        maxDelayMs: 5000,
        jitterRatio: 0.2,
      });
    });
  });
});
