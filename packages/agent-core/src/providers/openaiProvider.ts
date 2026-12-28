import * as crypto from 'node:crypto';
import {
  BaseLLMProvider,
  type ProviderCompletionResult,
  type ProviderOptions,
  type StreamChunk,
} from './baseProvider.js';
import {
  assertSafeProviderRequestUrl,
  fetchWithSafeRedirects,
} from '../utils/safeFetch.js';
import {
  hasLocalHostnameWithoutScheme,
  isLocalUrl,
  stripTrailingChars,
  type ChatMessage,
  type LLMProviderType,
  type ToolCall,
  type ToolDefinition,
} from '@harni/types';

const STREAM_INCLUDE_USAGE_PROVIDERS: ReadonlySet<string> = new Set([
  'openai',
  'gemini',
  'openrouter',
  'deepseek',
  'groq',
  'xai',
  'together',
  'mistral',
  'fireworks',
  'cerebras',
  'siliconflow',
]);

const OPENAI_COMPATIBLE_DEFAULTS: Record<
  string,
  { defaultModel: string; baseURL: string; envKey?: string; keyless?: boolean }
> = {
  gemini: {
    defaultModel: 'gemini-2.5-flash',
    baseURL: process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta/openai',
    envKey: 'GEMINI_API_KEY',
  },
  openai: {
    defaultModel: 'gpt-4o',
    baseURL: 'https://api.openai.com/v1',
    envKey: 'OPENAI_API_KEY',
  },
  ollama: {
    defaultModel: 'llama3.3',
    baseURL: 'http://localhost:11434/v1',
    keyless: true,
  },
  openrouter: {
    defaultModel: 'anthropic/claude-3.5-sonnet',
    baseURL: process.env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1',
    envKey: 'OPENROUTER_API_KEY',
  },
  opencode: {
    defaultModel: 'claude-fable-5',
    baseURL: process.env.OPENCODE_BASE_URL || 'https://opencode.ai/zen/v1',
    envKey: 'OPENCODE_API_KEY',
  },
  deepseek: {
    defaultModel: 'deepseek-chat',
    baseURL: process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com/v1',
    envKey: 'DEEPSEEK_API_KEY',
  },
  groq: {
    defaultModel: 'llama-3.3-70b-versatile',
    baseURL: process.env.GROQ_BASE_URL || 'https://api.groq.com/openai/v1',
    envKey: 'GROQ_API_KEY',
  },
  xai: {
    defaultModel: 'grok-3-beta',
    baseURL: process.env.XAI_BASE_URL || 'https://api.x.ai/v1',
    envKey: 'XAI_API_KEY',
  },
  siliconflow: {
    defaultModel: 'deepseek-ai/DeepSeek-V3',
    baseURL: process.env.SILICONFLOW_BASE_URL || 'https://api.siliconflow.cn/v1',
    envKey: 'SILICONFLOW_API_KEY',
  },
  together: {
    defaultModel: 'meta-llama/Llama-3.3-70B-Instruct-Turbo',
    baseURL: process.env.TOGETHER_BASE_URL || 'https://api.together.xyz/v1',
    envKey: 'TOGETHER_API_KEY',
  },
  mistral: {
    defaultModel: 'codestral-latest',
    baseURL: process.env.MISTRAL_BASE_URL || 'https://api.mistral.ai/v1',
    envKey: 'MISTRAL_API_KEY',
  },
  fireworks: {
    defaultModel: 'accounts/fireworks/models/deepseek-v3',
    baseURL: process.env.FIREWORKS_BASE_URL || 'https://api.fireworks.ai/inference/v1',
    envKey: 'FIREWORKS_API_KEY',
  },
  cerebras: {
    defaultModel: 'llama-3.3-70b',
    baseURL: process.env.CEREBRAS_BASE_URL || 'https://api.cerebras.ai/v1',
    envKey: 'CEREBRAS_API_KEY',
  },
  lmstudio: {
    defaultModel: 'local-model',
    baseURL: 'http://localhost:1234/v1',
    keyless: true,
  },
  vllm: {
    defaultModel: 'default-model',
    baseURL: 'http://localhost:8000/v1',
    keyless: true,
  },
  custom: {
    defaultModel: 'default-model',
    baseURL: process.env.CUSTOM_BASE_URL || 'http://localhost:8000/v1',
    envKey: 'CUSTOM_API_KEY',
    keyless: true,
  },
};

export class OpenAIProvider extends BaseLLMProvider {
  public readonly providerType: LLMProviderType;
  public readonly defaultModel: string;
  private readonly oauth: boolean;
  private readonly accountId?: string;

  constructor(
    providerType: LLMProviderType = 'openai',
    options: ProviderOptions = {},
  ) {
    super(options);
    this.oauth = Boolean(options.openaiOAuth);
    this.accountId = options.openaiAccountId;
    this.providerType = providerType;

    const preset = OPENAI_COMPATIBLE_DEFAULTS[providerType];
    if (preset) {
      this.defaultModel =
        providerType === 'custom' ? options.model || preset.defaultModel : preset.defaultModel;
      this.baseURL = options.baseURL || preset.baseURL;
    } else {
      this.defaultModel = options.model || 'default-model';
      this.baseURL = options.baseURL || process.env.CUSTOM_BASE_URL || 'http://localhost:8000/v1';
    }

    if (this.baseURL && !this.baseURL.startsWith('http://') && !this.baseURL.startsWith('https://')) {
      this.baseURL = hasLocalHostnameWithoutScheme(this.baseURL)
        ? `http://${this.baseURL}`
        : `https://${this.baseURL}`;
    }
    this.baseURL = stripTrailingChars(this.baseURL, '/');

    this.model = options.model || this.defaultModel;
  }

  public async streamCompletion(
    messages: ChatMessage[],
    systemPrompt: string,
    tools: ToolDefinition[],
    onChunk: (chunk: StreamChunk) => void,
    signal?: AbortSignal,
  ): Promise<ProviderCompletionResult> {
    const preset = OPENAI_COMPATIBLE_DEFAULTS[this.providerType];
    const dynamicEnvKeyName =
      preset?.envKey || `${this.providerType.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_API_KEY`;
    const isLocalEndpoint =
      typeof this.baseURL === 'string' && isLocalUrl(this.baseURL);
    const isKeylessAllowed =
      Boolean(preset?.keyless) ||
      this.providerType === 'ollama' ||
      this.providerType === 'custom' ||
      this.providerType.startsWith('custom-') ||
      isLocalEndpoint;

    const apiKey =
      this.apiKey ||
      process.env[dynamicEnvKeyName] ||
      (isKeylessAllowed ? this.providerType : '');

    if (!apiKey && !isKeylessAllowed) {
      throw new Error(`${this.providerType} API Key is required.`);
    }

    if (this.providerType === 'openai' && this.oauth) {
      return this.streamCodexSubscription(messages, systemPrompt, tools, apiKey, onChunk, signal);
    }

    // Format OpenAI tools
    const formattedTools = tools.map((t) => ({
      type: 'function',
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      },
    }));

    // Format OpenAI messages
    const isOllama =
      this.providerType === 'ollama' ||
      (typeof this.baseURL === 'string' &&
        (this.baseURL.includes(':11434') || this.baseURL.toLowerCase().includes('ollama')));

    const formattedMessages: Array<Record<string, unknown>> = [
      { role: 'system', content: systemPrompt ?? '' },
    ];

    for (const msg of messages) {
      if (msg.role === 'user') {
        const imageAttachments = msg.attachments?.filter(
          (a) => a.type.startsWith('image/') && a.dataUrl,
        );
        if (imageAttachments && imageAttachments.length > 0) {
          const parts: Array<Record<string, unknown>> = [
            { type: 'text', text: msg.content ?? '' },
          ];
          for (const img of imageAttachments) {
            parts.push({
              type: 'image_url',
              image_url: { url: img.dataUrl },
            });
          }
          formattedMessages.push({ role: 'user', content: parts });
        } else {
          formattedMessages.push({ role: 'user', content: msg.content ?? '' });
        }
      } else if (msg.role === 'assistant') {
        const assistantMsg: Record<string, unknown> = {
          role: 'assistant',
          // Ollama requires content to be a string and throws 400 'invalid message content type: <nil>' if null is provided
          content: msg.content || (isOllama ? '' : null),
        };
        if (msg.toolCalls && msg.toolCalls.length > 0) {
          assistantMsg.tool_calls = msg.toolCalls.map((tc: ToolCall) => ({
            id: tc.id,
            type: 'function',
            function: {
              name: tc.name,
              arguments: JSON.stringify(tc.arguments),
            },
          }));
        }
        formattedMessages.push(assistantMsg);
      } else if (msg.role === 'tool') {
        formattedMessages.push({
          role: 'tool',
          tool_call_id: msg.toolCallId,
          content:
            typeof msg.toolResult?.output === 'string'
              ? msg.toolResult.output
              : JSON.stringify(msg.toolResult?.output ?? ''),
        });
      }
    }

    const payload = {
      model: this.model,
      messages: formattedMessages,
      tools: formattedTools.length > 0 ? formattedTools : undefined,
      stream: true,
      temperature: this.temperature,
      ...(STREAM_INCLUDE_USAGE_PROVIDERS.has(this.providerType)
        ? { stream_options: { include_usage: true } }
        : {}),
    };

    const endpoint = `${this.baseURL}/chat/completions`;
    assertSafeProviderRequestUrl(endpoint, {
      localOnlyMode: this.localOnlyMode,
      provider: this.providerType,
      purpose: 'LLM completion',
    });

    const response = await fetchWithSafeRedirects(
      endpoint,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${apiKey}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal,
      },
      {
        validateUrl: (targetUrl) =>
          assertSafeProviderRequestUrl(targetUrl, {
            localOnlyMode: this.localOnlyMode,
            provider: this.providerType,
            purpose: 'LLM completion redirect',
          }),
      },
    );

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(
        `${this.providerType} API Error (${response.status}): ${errorText}`,
      );
    }

    if (!response.body) {
      throw new Error('Response body is null');
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();

    let fullText = '';
    let fullThinking = '';
    let lastUsage: Partial<import('@harni/types').TokenUsage> | undefined;
    const toolCallsMap = new Map<
      number,
      { id: string; name: string; argsString: string }
    >();
    let buffer = '';
    let streamDone = false;

    try {
      while (!streamDone) {
        const { done, value } = await reader.read();
        if (done) {
          streamDone = true;
          break;
        }

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data: ')) continue;
          const dataStr = trimmed.slice(6);
          if (dataStr === '[DONE]') {
            streamDone = true;
            break;
          }

          let chunk;
          try {
            chunk = JSON.parse(dataStr);
          } catch {
            // ignore parsing error in chunk line
            continue;
          }

          if (chunk.usage && typeof chunk.usage === 'object') {
            const promptTokens =
              typeof chunk.usage.prompt_tokens === 'number'
                ? chunk.usage.prompt_tokens
                : typeof chunk.usage.input_tokens === 'number'
                  ? chunk.usage.input_tokens
                  : 0;
            const completionTokens =
              typeof chunk.usage.completion_tokens === 'number'
                ? chunk.usage.completion_tokens
                : typeof chunk.usage.output_tokens === 'number'
                  ? chunk.usage.output_tokens
                  : 0;
            const totalTokens =
              typeof chunk.usage.total_tokens === 'number'
                ? chunk.usage.total_tokens
                : promptTokens + completionTokens;
            const cacheReadTokens =
              typeof chunk.usage.prompt_tokens_details?.cached_tokens === 'number'
                ? chunk.usage.prompt_tokens_details.cached_tokens
                : undefined;
            if (promptTokens > 0 || completionTokens > 0 || totalTokens > 0) {
              lastUsage = {
                promptTokens,
                completionTokens,
                totalTokens,
                ...(cacheReadTokens !== undefined && cacheReadTokens > 0
                  ? { cacheReadTokens }
                  : {}),
              };
            }
          }
          const delta = chunk.choices?.[0]?.delta;
          if (!delta) continue;

          // Standard text
          if (delta.content) {
            fullText += delta.content;
            onChunk({ type: 'token', content: delta.content });
          }

          // Reasoning content (DeepSeek-R1 / OpenAI reasoning / OpenRouter delta.reasoning)
          const reasoning = delta.reasoning_content || delta.reasoning;
          if (reasoning) {
            fullThinking += reasoning;
            onChunk({ type: 'thinking', thought: reasoning });
          }

          // Tool calls
          if (delta.tool_calls) {
            for (const tc of delta.tool_calls) {
              const idx = tc.index ?? 0;
              const existing = toolCallsMap.get(idx) || {
                id: tc.id || `call_${Date.now()}_${idx}`,
                name: tc.function?.name || '',
                argsString: '',
              };
              if (tc.id) existing.id = tc.id;
              if (tc.function?.name) existing.name = tc.function.name;
              if (tc.function?.arguments) existing.argsString += tc.function.arguments;
              toolCallsMap.set(idx, existing);
            }
          }
        }
      }
    } finally {
      if (!streamDone) {
        await reader.cancel().catch(() => {});
      }
      try {
        reader.releaseLock();
      } catch {
        // ignore release error
      }
    }

    const toolCalls: Array<{ id: string; name: string; arguments: Record<string, unknown> }> = [];
    for (const tc of toolCallsMap.values()) {
      let parsedArgs = {};
      try {
        parsedArgs = JSON.parse(tc.argsString || '{}');
      } catch {
        parsedArgs = { raw: tc.argsString };
      }
      const toolCallObj = { id: tc.id, name: tc.name, arguments: parsedArgs };
      toolCalls.push(toolCallObj);
      onChunk({ type: 'tool_call', ...toolCallObj });
    }

    if (lastUsage) {
      onChunk({ type: 'usage', usage: lastUsage });
    }

    return {
      text: fullText,
      thinking: fullThinking || undefined,
      toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
      ...(lastUsage ? { usage: lastUsage } : {}),
    };
  }

  private async streamCodexSubscription(
    messages: ChatMessage[],
    systemPrompt: string,
    tools: ToolDefinition[],
    accessToken: string,
    onChunk: (chunk: StreamChunk) => void,
    signal?: AbortSignal,
  ): Promise<ProviderCompletionResult> {
    const input: Array<Record<string, unknown>> = [];
    for (const msg of messages) {
      if (msg.role === 'tool') {
        input.push({
          type: 'function_call_output',
          call_id: msg.toolCallId,
          output: typeof msg.toolResult?.output === 'string'
            ? msg.toolResult.output : JSON.stringify(msg.toolResult?.output ?? ''),
        });
        continue;
      }
      if (msg.role === 'assistant' && msg.toolCalls?.length) {
        if (msg.content) input.push({ role: 'assistant', content: msg.content });
        for (const tc of msg.toolCalls) {
          input.push({ type: 'function_call', call_id: tc.id, name: tc.name, arguments: JSON.stringify(tc.arguments) });
        }
        continue;
      }
      input.push({ role: msg.role === 'system' ? 'developer' : msg.role, content: msg.content });
    }

    const formattedTools = tools.map((tool) => ({
      type: 'function', name: tool.name, description: tool.description,
      parameters: tool.parameters, strict: false,
    }));
    const headers: Record<string, string> = {
      authorization: `Bearer ${accessToken}`,
      'content-type': 'application/json',
      accept: 'text/event-stream',
      originator: 'codex_cli_rs',
      'user-agent': 'codex-cli',
      'x-client-request-id': crypto.randomUUID(),
    };
    if (this.accountId) headers['ChatGPT-Account-ID'] = this.accountId;

    const codexEndpoint = 'https://chatgpt.com/backend-api/codex/responses';
    assertSafeProviderRequestUrl(codexEndpoint, {
      localOnlyMode: this.localOnlyMode,
      provider: 'openai',
      purpose: 'OpenAI subscription completion',
    });

    const response = await fetchWithSafeRedirects(
      codexEndpoint,
      {
        method: 'POST',
        headers,
        signal,
        body: JSON.stringify({
          model: this.model || 'gpt-5.3-codex', instructions: systemPrompt, input,
          tools: formattedTools.length ? formattedTools : undefined,
          tool_choice: formattedTools.length ? 'auto' : undefined,
          parallel_tool_calls: true, stream: true, store: false,
          reasoning: this.thinkingDepth === 'off' ? undefined : { effort: this.thinkingDepth === 'ultra' ? 'high' : this.thinkingDepth, summary: 'auto' },
        }),
      },
      {
        validateUrl: (targetUrl) =>
          assertSafeProviderRequestUrl(targetUrl, {
            localOnlyMode: this.localOnlyMode,
            provider: 'openai',
            purpose: 'OpenAI subscription redirect',
          }),
      },
    );
    if (!response.ok) {
      const errorText = await response.text();
      let detail = errorText;
      try {
        const parsed = JSON.parse(errorText);
        detail = parsed.detail || parsed.error?.message || parsed.message || errorText;
      } catch {}
      throw new Error(`OpenAI 訂閱 API Error (${response.status}): ${String(detail).slice(0, 500)}`);
    }
    if (!response.body) throw new Error('OpenAI 訂閱回應內容為空');

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let fullText = '';
    let fullThinking = '';
    let completed = false;
    let lastUsage: Partial<import('@harni/types').TokenUsage> | undefined;
    const toolCalls: Array<{ id: string; name: string; arguments: Record<string, unknown> }> = [];
    let streamDone = false;
    try {
      while (!streamDone) {
        const { done, value } = await reader.read();
        if (done) {
          streamDone = true;
          break;
        }
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';
        for (const line of lines) {
          if (!line.startsWith('data:')) continue;
          const raw = line.slice(5).trim();
          if (!raw || raw === '[DONE]') {
            if (raw === '[DONE]') {
              streamDone = true;
              break;
            }
            continue;
          }
          try {
            const event = JSON.parse(raw);
            if (event.type === 'response.output_text.delta' && event.delta) {
              fullText += event.delta;
              onChunk({ type: 'token', content: event.delta });
            } else if ((event.type === 'response.reasoning_summary_text.delta' || event.type === 'response.reasoning_text.delta') && event.delta) {
              fullThinking += event.delta;
              onChunk({ type: 'thinking', thought: event.delta });
            } else if (event.type === 'response.output_item.done' && event.item?.type === 'function_call') {
              let args: Record<string, unknown> = {};
              try { args = JSON.parse(event.item.arguments || '{}'); } catch { args = { raw: event.item.arguments || '' }; }
              const call = { id: event.item.call_id || event.item.id, name: event.item.name, arguments: args };
              toolCalls.push(call);
              onChunk({ type: 'tool_call', ...call });
            } else if (event.type === 'response.completed' && event.response?.usage) {
              completed = true;
              const usage = event.response.usage;
              lastUsage = {
                promptTokens: usage.input_tokens || 0,
                completionTokens: usage.output_tokens || 0,
                totalTokens: usage.total_tokens || 0,
              };
              onChunk({ type: 'usage', usage: lastUsage });
            } else if (event.type === 'response.completed') {
              completed = true;
            } else if (event.type === 'error') {
              throw new Error(event.message || event.error?.message || 'OpenAI 串流發生錯誤');
            } else if (event.type === 'response.failed') {
              throw new Error(event.response?.error?.message || 'OpenAI 無法產生回應');
            } else if (event.type === 'response.incomplete') {
              throw new Error(event.response?.incomplete_details?.reason || 'OpenAI 回應未完成');
            }
          } catch (err) {
            if (err instanceof SyntaxError) continue;
            throw err;
          }
        }
      }
    } finally {
      if (!streamDone) {
        await reader.cancel().catch(() => {});
      }
      try {
        reader.releaseLock();
      } catch {
        // ignore release error
      }
    }
    if (!completed && !fullText && !toolCalls.length) {
      throw new Error('OpenAI 訂閱串流在沒有完成事件的情況下中斷。');
    }
    return {
      text: fullText,
      thinking: fullThinking || undefined,
      toolCalls: toolCalls.length ? toolCalls : undefined,
      ...(lastUsage ? { usage: lastUsage } : {}),
    };
  }
}
