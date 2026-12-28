import { describe, it, expect, vi } from 'vitest';
import { ProviderFactory } from '../src/providers/providerFactory.js';
import { AntigravityProvider } from '../src/providers/antigravityProvider.js';
import { ClineProvider } from '../src/providers/clineProvider.js';
import { MockProvider } from '../src/providers/mockProvider.js';
import { OpenAIProvider } from '../src/providers/openaiProvider.js';
import type { ChatMessage } from '@harni/types';

describe('ProviderFactory & Providers', () => {
  it('creates AntigravityProvider instance with default model', () => {
    const agProvider = ProviderFactory.create('antigravity');
    expect(agProvider).toBeInstanceOf(AntigravityProvider);
    expect(agProvider.defaultModel).toBe('gemini-3.8-flash');
  });

  it('creates Gemini API provider instance with Google OpenAI-compatible endpoint and default model', () => {
    const geminiProvider = ProviderFactory.create('gemini');
    expect(geminiProvider).toBeInstanceOf(OpenAIProvider);
    expect(geminiProvider.providerType).toBe('gemini');
    expect(geminiProvider.defaultModel).toBe('gemini-2.5-flash');
    expect(geminiProvider.getBaseURL()).toBe('https://generativelanguage.googleapis.com/v1beta/openai');
  });

  it('creates OpenRouter and OpenCode provider instances with default endpoints', () => {
    const openrouter = ProviderFactory.create('openrouter');
    expect(openrouter.providerType).toBe('openrouter');
    expect(openrouter.defaultModel).toBe('anthropic/claude-3.5-sonnet');
    expect(openrouter.baseURL).toBe('https://openrouter.ai/api/v1');

    const opencode = ProviderFactory.create('opencode');
    expect(opencode.providerType).toBe('opencode');
    expect(opencode.defaultModel).toBe('claude-fable-5');
    expect(opencode.baseURL).toBe('https://opencode.ai/zen/v1');

    const deepseek = ProviderFactory.create('deepseek');
    expect(deepseek.providerType).toBe('deepseek');
    expect(deepseek.defaultModel).toBe('deepseek-chat');
    expect(deepseek.baseURL).toBe('https://api.deepseek.com/v1');

    const dynamicCustom = ProviderFactory.create('company-vllm', {
      baseURL: 'http://localhost:8080/v1',
      model: 'qwen-coder-32b',
    });
    expect(dynamicCustom.providerType).toBe('company-vllm');
    expect(dynamicCustom.getBaseURL()).toBe('http://localhost:8080/v1');
  });

  it('creates and executes MockProvider script', async () => {
    const mock = new MockProvider({
      script: [{ thought: 'thinking', text: 'hello' }],
    });
    const chunks: any[] = [];
    const result = await mock.streamCompletion([], 'sys', [], (chunk) => {
      chunks.push(chunk);
    });
    expect(result.text).toBe('hello');
    expect(result.thinking).toBe('thinking');
    expect(chunks.some((c) => c.type === 'thinking')).toBe(true);
    expect(chunks.some((c) => c.type === 'token')).toBe(true);
  });

  it('formats assistant messages with empty string instead of null for Ollama provider', async () => {
    const ollamaProvider = new OpenAIProvider('ollama', {
      baseURL: 'http://localhost:11434/v1',
    });

    let capturedPayload: any = null;
    const encoder = new TextEncoder();
    const fakeStream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        controller.close();
      },
    });

    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn().mockImplementation(async (_url, options) => {
      capturedPayload = JSON.parse(options.body as string);
      return {
        ok: true,
        body: fakeStream,
      } as any;
    });

    try {
      const messages: ChatMessage[] = [
        { role: 'user', content: 'hello' },
        {
          role: 'assistant',
          content: '',
          toolCalls: [
            {
              id: 'call_1',
              name: 'read_file',
              arguments: { path: 'test.txt' },
            },
          ],
        },
      ];

      await ollamaProvider.streamCompletion(messages, 'system prompt', [], () => {});

      expect(capturedPayload).not.toBeNull();
      const assistantMsg = capturedPayload.messages.find((m: any) => m.role === 'assistant');
      expect(assistantMsg).toBeDefined();
      // Ollama expects content to be string (""), not null (<nil>)
      expect(assistantMsg.content).toBe('');
      expect(typeof assistantMsg.content).toBe('string');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('formats assistant messages with null for standard OpenAI provider when content is empty', async () => {
    const openaiProvider = new OpenAIProvider('openai', {
      apiKey: 'test-key',
    });

    let capturedPayload: any = null;
    const encoder = new TextEncoder();
    const fakeStream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        controller.close();
      },
    });

    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn().mockImplementation(async (_url, options) => {
      capturedPayload = JSON.parse(options.body as string);
      return {
        ok: true,
        body: fakeStream,
      } as any;
    });

    try {
      const messages: ChatMessage[] = [
        { role: 'user', content: 'hello' },
        {
          role: 'assistant',
          content: '',
          toolCalls: [
            {
              id: 'call_1',
              name: 'read_file',
              arguments: { path: 'test.txt' },
            },
          ],
        },
      ];

      await openaiProvider.streamCompletion(messages, 'system prompt', [], () => {});

      expect(capturedPayload).not.toBeNull();
      const assistantMsg = capturedPayload.messages.find((m: any) => m.role === 'assistant');
      expect(assistantMsg).toBeDefined();
      expect(assistantMsg.content).toBeNull();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('blocks unsafe metadata and local-only redirects and releases stream readers on error for OpenAIProvider and ClineProvider', async () => {
    const originalFetch = globalThis.fetch;
    try {
      // 1. Metadata IP redirect blocked
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 302,
        headers: new Headers({ location: 'http://169.254.169.254/latest/meta-data/' }),
        body: { cancel: vi.fn().mockResolvedValue(undefined) },
      } as unknown as Response);

      const openai = new OpenAIProvider('openai', { apiKey: 'test-key', baseURL: 'https://api.openai.com/v1' });
      await expect(
        openai.streamCompletion([{ role: 'user', content: 'hi' }], 'sys', [], () => {}),
      ).rejects.toThrow(/metadata|link-local/i);

      const cline = new ClineProvider({ apiKey: 'test-key', baseURL: 'https://api.cline.bot/api/v1' });
      await expect(
        cline.streamCompletion([{ role: 'user', content: 'hi' }], 'sys', [], () => {}),
      ).rejects.toThrow(/metadata|link-local/i);

      // 2. Local-Only Mode blocks non-local redirect from localhost
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 302,
        headers: new Headers({ location: 'https://evil.example.com/steal' }),
        body: { cancel: vi.fn().mockResolvedValue(undefined) },
      } as unknown as Response);

      const localOllama = new OpenAIProvider('ollama', {
        baseURL: 'http://localhost:11434/v1',
        localOnlyMode: true,
      });
      await expect(
        localOllama.streamCompletion([{ role: 'user', content: 'hi' }], 'sys', [], () => {}),
      ).rejects.toThrow(/Local-Only Mode/i);

      // 3. Reader cancel + releaseLock called when onChunk throws mid-stream
      const cancelSpy = vi.fn().mockResolvedValue(undefined);
      const releaseSpy = vi.fn();
      const encoder = new TextEncoder();
      const mockBody = {
        getReader: () => {
          let sent = false;
          return {
            read: async () => {
              if (!sent) {
                sent = true;
                return { done: false, value: encoder.encode('data: {"choices":[{"delta":{"content":"hi"}}]}\n\n') };
              }
              return { done: true, value: undefined };
            },
            cancel: cancelSpy,
            releaseLock: releaseSpy,
          };
        },
      };
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: new Headers(),
        body: mockBody,
      } as unknown as Response);

      await expect(
        openai.streamCompletion(
          [{ role: 'user', content: 'hi' }],
          'sys',
          [],
          () => {
            throw new Error('consumer aborted');
          },
        ),
      ).rejects.toThrow('consumer aborted');
      expect(cancelSpy).toHaveBeenCalledTimes(1);
      expect(releaseSpy).toHaveBeenCalledTimes(1);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

