import { describe, it, expect, vi, afterEach } from 'vitest';
import { AnthropicProvider } from '../src/providers/anthropicProvider.js';
import type { StreamChunk } from '../src/providers/baseProvider.js';
import type { ChatMessage, ToolDefinition } from '@harni/types';

function createSseStream(events: unknown[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const ev of events) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(ev)}\n\n`));
      }
      controller.enqueue(encoder.encode('data: [DONE]\n\n'));
      controller.close();
    },
  });
}

describe('AnthropicProvider', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('merges consecutive user messages and parallel tool_result messages into alternating user/assistant turns', async () => {
    let capturedPayload: any = null;
    globalThis.fetch = vi.fn().mockImplementation(async (_url, init) => {
      capturedPayload = JSON.parse(init?.body as string);
      return {
        ok: true,
        body: createSseStream([
          { type: 'message_start', message: { usage: { input_tokens: 10 } } },
          { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
          { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } },
          { type: 'message_delta', usage: { output_tokens: 2 } },
        ]),
      } as any;
    });

    const provider = new AnthropicProvider({ apiKey: 'sk-ant-test' });
    const messages: ChatMessage[] = [
      { id: '1', role: 'user', content: 'First part', timestamp: 1 },
      { id: '2', role: 'user', content: 'Second part', timestamp: 2 },
      {
        id: '3',
        role: 'assistant',
        content: 'Calling two tools',
        thinking: 'secret internal reasoning without signature',
        toolCalls: [
          { id: 'tc_1', name: 'read_file', arguments: { path: 'a.ts' } },
          { id: 'tc_2', name: 'read_file', arguments: { path: 'b.ts' } },
        ],
        timestamp: 3,
      },
      {
        id: '4',
        role: 'tool',
        content: 'content a',
        toolCallId: 'tc_1',
        toolResult: { toolCallId: 'tc_1', isError: false, output: 'content a' },
        timestamp: 4,
      },
      {
        id: '5',
        role: 'tool',
        content: 'content b',
        toolCallId: 'tc_2',
        toolResult: { toolCallId: 'tc_2', isError: true, output: 'error b' },
        timestamp: 5,
      },
      {
        id: '6',
        role: 'user',
        content: 'Follow-up after tools',
        timestamp: 6,
      },
    ];

    await provider.streamCompletion(messages, 'System instructions', [], () => {});

    expect(capturedPayload).not.toBeNull();
    expect(capturedPayload.messages).toHaveLength(3);

    // 1. Merged user messages
    expect(capturedPayload.messages[0]).toEqual({
      role: 'user',
      content: [
        { type: 'text', text: 'First part' },
        { type: 'text', text: 'Second part' },
      ],
    });

    // 2. Assistant message omits thinking without signature
    expect(capturedPayload.messages[1].role).toBe('assistant');
    expect(capturedPayload.messages[1].content).toEqual([
      { type: 'text', text: 'Calling two tools' },
      { type: 'tool_use', id: 'tc_1', name: 'read_file', input: { path: 'a.ts' } },
      { type: 'tool_use', id: 'tc_2', name: 'read_file', input: { path: 'b.ts' } },
    ]);
    expect(
      capturedPayload.messages[1].content.some((b: Record<string, unknown>) => b.type === 'thinking'),
    ).toBe(false);

    // 3. Parallel tool_results + trailing user text merged into single user message
    expect(capturedPayload.messages[2]).toEqual({
      role: 'user',
      content: [
        { type: 'tool_result', tool_use_id: 'tc_1', is_error: false, content: 'content a' },
        { type: 'tool_result', tool_use_id: 'tc_2', is_error: true, content: 'error b' },
        { type: 'text', text: 'Follow-up after tools' },
      ],
    });
  });

  it('applies cache_control on system prompt and last tool for both standard and OAuth modes', async () => {
    const payloads: any[] = [];
    globalThis.fetch = vi.fn().mockImplementation(async (_url, init) => {
      payloads.push(JSON.parse(init?.body as string));
      return {
        ok: true,
        body: createSseStream([
          { type: 'message_start', message: { usage: { input_tokens: 5 } } },
          { type: 'message_delta', usage: { output_tokens: 1 } },
        ]),
      } as any;
    });

    const tools: ToolDefinition[] = [
      {
        name: 'tool_a',
        description: 'First tool',
        parameters: { type: 'object', properties: {} },
      },
      {
        name: 'tool_b',
        description: 'Last tool',
        parameters: { type: 'object', properties: {} },
      },
    ];
    const messages: ChatMessage[] = [{ id: '1', role: 'user', content: 'hi', timestamp: 1 }];

    const standardProvider = new AnthropicProvider({ apiKey: 'sk-ant-api03-test' });
    await standardProvider.streamCompletion(messages, 'Be helpful', tools, () => {});

    expect(payloads[0].system).toEqual([
      { type: 'text', text: 'Be helpful', cache_control: { type: 'ephemeral' } },
    ]);
    expect(payloads[0].tools[0].cache_control).toBeUndefined();
    expect(payloads[0].tools[1].cache_control).toEqual({ type: 'ephemeral' });

    const oauthProvider = new AnthropicProvider({ apiKey: 'sk-ant-oat01-test' });
    await oauthProvider.streamCompletion(messages, 'Be helpful', tools, () => {});

    expect(payloads[1].system).toEqual([
      { type: 'text', text: "You are Claude Code, Anthropic's official CLI for Claude." },
      { type: 'text', text: 'Be helpful', cache_control: { type: 'ephemeral' } },
    ]);
    expect(payloads[1].tools[1].cache_control).toEqual({ type: 'ephemeral' });
  });

  it('tracks message_start + message_delta usage (including cache tokens) and emits usage chunk + result.usage', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      body: createSseStream([
        {
          type: 'message_start',
          message: {
            usage: {
              input_tokens: 100,
              cache_creation_input_tokens: 50,
              cache_read_input_tokens: 25,
            },
          },
        },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hello!' } },
        { type: 'message_delta', usage: { output_tokens: 42 } },
      ]),
    } as any);

    const provider = new AnthropicProvider({ apiKey: 'sk-ant-test' });
    const chunks: StreamChunk[] = [];
    const result = await provider.streamCompletion(
      [{ id: '1', role: 'user', content: 'hi', timestamp: 1 }],
      'sys',
      [],
      (chunk) => chunks.push(chunk),
    );

    const expectedUsage = {
      promptTokens: 175,
      completionTokens: 42,
      totalTokens: 217,
    };

    expect(result.text).toBe('Hello!');
    expect(result.usage).toEqual(expectedUsage);
    expect(chunks).toContainEqual({ type: 'usage', usage: expectedUsage });
  });

  it('throws an explicit Error when SSE stream emits an error event instead of swallowing it', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      body: createSseStream([
        { type: 'message_start', message: { usage: { input_tokens: 10 } } },
        {
          type: 'error',
          error: { type: 'overloaded_error', message: 'Overloaded: please retry later' },
        },
      ]),
    } as any);

    const provider = new AnthropicProvider({ apiKey: 'sk-ant-test' });

    await expect(
      provider.streamCompletion(
        [{ id: '1', role: 'user', content: 'hi', timestamp: 1 }],
        'sys',
        [],
        () => {},
      ),
    ).rejects.toThrow('Overloaded: please retry later');
  });

  it('blocks unsafe metadata redirects and releases stream reader on mid-stream error', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 307,
      headers: new Headers({ location: 'http://169.254.169.254/latest/meta-data/' }),
      body: { cancel: vi.fn().mockResolvedValue(undefined) },
    } as unknown as Response);

    const provider = new AnthropicProvider({ apiKey: 'sk-ant-test' });
    await expect(
      provider.streamCompletion([{ id: '1', role: 'user', content: 'hi', timestamp: 1 }], 'sys', [], () => {}),
    ).rejects.toThrow(/metadata|link-local/i);

    const cancelSpy = vi.fn().mockResolvedValue(undefined);
    const releaseSpy = vi.fn();
    const encoder = new TextEncoder();
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers(),
      body: {
        getReader: () => {
          let sent = false;
          return {
            read: async () => {
              if (!sent) {
                sent = true;
                return {
                  done: false,
                  value: encoder.encode(
                    'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"hi"}}\n\n',
                  ),
                };
              }
              return { done: true, value: undefined };
            },
            cancel: cancelSpy,
            releaseLock: releaseSpy,
          };
        },
      },
    } as unknown as Response);

    await expect(
      provider.streamCompletion(
        [{ id: '1', role: 'user', content: 'hi', timestamp: 1 }],
        'sys',
        [],
        () => {
          throw new Error('boom');
        },
      ),
    ).rejects.toThrow('boom');
    expect(cancelSpy).toHaveBeenCalledTimes(1);
    expect(releaseSpy).toHaveBeenCalledTimes(1);
  });
});
