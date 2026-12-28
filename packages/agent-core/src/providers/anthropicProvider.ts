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
import type { ChatMessage, LLMProviderType, ToolDefinition } from '@harni/types';

/** First system block Anthropic requires for Claude Code OAuth tokens. */
const CLAUDE_CODE_SYSTEM_IDENTITY =
  "You are Claude Code, Anthropic's official CLI for Claude.";

type AnthropicFormattedMessage = {
  role: 'user' | 'assistant';
  content: string | Array<Record<string, unknown>>;
};

/**
 * Appends content blocks to the trailing `user` message (converting string content
 * to a text block first) so consecutive user / tool_result turns are merged into
 * a single Anthropic `user` message.
 */
function pushUserBlocks(
  formattedMessages: AnthropicFormattedMessage[],
  blocks: Array<Record<string, unknown>>,
): void {
  if (blocks.length === 0) return;
  const prev = formattedMessages[formattedMessages.length - 1];
  if (prev && prev.role === 'user') {
    if (typeof prev.content === 'string') {
      prev.content = prev.content.length > 0 ? [{ type: 'text', text: prev.content }] : [];
    }
    prev.content.push(...blocks);
    return;
  }
  formattedMessages.push({ role: 'user', content: [...blocks] });
}

export class AnthropicProvider extends BaseLLMProvider {
  public readonly providerType: LLMProviderType = 'anthropic';
  public readonly defaultModel = 'claude-3-5-sonnet-20241022';

  private readonly oauth: boolean;

  constructor(options: ProviderOptions = {}) {
    super(options);
    this.model = options.model || this.defaultModel;
    this.baseURL = options.baseURL || 'https://api.anthropic.com/v1';
    this.oauth = Boolean(options.anthropicOAuth);
  }

  public async streamCompletion(
    messages: ChatMessage[],
    systemPrompt: string,
    tools: ToolDefinition[],
    onChunk: (chunk: StreamChunk) => void,
    signal?: AbortSignal,
  ): Promise<ProviderCompletionResult> {
    const apiKey = this.apiKey || process.env.ANTHROPIC_API_KEY;
    if (!apiKey) {
      throw new Error('Anthropic API Key is required. Set ANTHROPIC_API_KEY environment variable or pass apiKey.');
    }
    const isOAuth = this.oauth || apiKey.startsWith('sk-ant-oat');

    // Format tools for Anthropic (attach ephemeral cache_control on the last tool)
    const anthropicTools: Array<Record<string, unknown>> = tools.map((t, idx) => ({
      name: t.name,
      description: t.description,
      input_schema: t.parameters,
      ...(idx === tools.length - 1 ? { cache_control: { type: 'ephemeral' } } : {}),
    }));

    // Format messages for Anthropic (strict user/assistant alternation)
    const formattedMessages: AnthropicFormattedMessage[] = [];

    for (const msg of messages) {
      if (msg.role === 'user') {
        const imageAttachments = msg.attachments?.filter(
          (a) => a.type.startsWith('image/') && a.dataUrl,
        );
        if (imageAttachments && imageAttachments.length > 0) {
          const parts: Array<Record<string, unknown>> = [];
          if (msg.content) {
            parts.push({ type: 'text', text: msg.content });
          }
          for (const img of imageAttachments) {
            const match = img.dataUrl!.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
            if (match) {
              parts.push({
                type: 'image',
                source: {
                  type: 'base64',
                  media_type: match[1],
                  data: match[2],
                },
              });
            }
          }
          if (parts.length === 0) {
            parts.push({ type: 'text', text: msg.content ?? '' });
          }
          pushUserBlocks(formattedMessages, parts);
        } else if (formattedMessages[formattedMessages.length - 1]?.role === 'user') {
          if (msg.content) {
            pushUserBlocks(formattedMessages, [{ type: 'text', text: msg.content }]);
          }
        } else {
          formattedMessages.push({ role: 'user', content: msg.content });
        }
      } else if (msg.role === 'assistant') {
        const contentBlocks: Array<Record<string, unknown>> = [];
        // Note: Anthropic requires an encrypted `signature` when resending `thinking` blocks;
        // ChatMessage does not store thinking signatures yet, so omit thinking blocks to avoid HTTP 400.
        if (msg.content) {
          contentBlocks.push({ type: 'text', text: msg.content });
        }
        if (msg.toolCalls) {
          for (const tc of msg.toolCalls) {
            contentBlocks.push({
              type: 'tool_use',
              id: tc.id,
              name: tc.name,
              input: tc.arguments,
            });
          }
        }
        formattedMessages.push({ role: 'assistant', content: contentBlocks.length > 0 ? contentBlocks : msg.content });
      } else if (msg.role === 'tool') {
        pushUserBlocks(formattedMessages, [
          {
            type: 'tool_result',
            tool_use_id: msg.toolCallId,
            is_error: msg.toolResult?.isError ?? false,
            content: typeof msg.toolResult?.output === 'string'
              ? msg.toolResult.output
              : JSON.stringify(msg.toolResult?.output ?? ''),
          },
        ]);
      }
    }

    // Claude Code OAuth tokens require the Claude Code identity as the first
    // system block; a plain string system prompt is rejected.
    const system = isOAuth
      ? [
          { type: 'text', text: CLAUDE_CODE_SYSTEM_IDENTITY },
          { type: 'text', text: systemPrompt, cache_control: { type: 'ephemeral' } },
        ]
      : systemPrompt
        ? [{ type: 'text', text: systemPrompt, cache_control: { type: 'ephemeral' } }]
        : undefined;

    const payload = {
      model: this.model,
      max_tokens: this.maxTokens,
      system,
      messages: formattedMessages,
      tools: anthropicTools.length > 0 ? anthropicTools : undefined,
      stream: true,
    };

    const headers: Record<string, string> = {
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json',
    };
    if (isOAuth) {
      headers.authorization = `Bearer ${apiKey}`;
      headers['anthropic-beta'] = 'oauth-2025-04-20';
    } else {
      headers['x-api-key'] = apiKey;
    }

    const endpoint = `${this.baseURL}/messages`;
    assertSafeProviderRequestUrl(endpoint, {
      localOnlyMode: this.localOnlyMode,
      provider: this.providerType,
      purpose: 'LLM completion',
    });

    const response = await fetchWithSafeRedirects(
      endpoint,
      {
        method: 'POST',
        headers,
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
      if (isOAuth && (response.status === 401 || response.status === 403)) {
        throw new Error(
          `Claude 訂閱登入失效或無權限 (${response.status})。請於「設定 → 模型」重新登入 Claude。訊息：${errorText.slice(0, 300)}`,
        );
      }
      throw new Error(`Anthropic API Error (${response.status}): ${errorText}`);
    }

    if (!response.body) {
      throw new Error('Response body is null');
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();

    let fullText = '';
    let fullThinking = '';
    let promptTokens = 0;
    let completionTokens = 0;
    const toolCallsMap = new Map<number, { id: string; name: string; argsString: string }>();
    let currentBlockType: string | null = null;
    let currentBlockIndex = 0;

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

          let parsed: unknown;
          try {
            parsed = JSON.parse(dataStr);
          } catch {
            // ignore parse errors in SSE line
            continue;
          }
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            continue;
          }
          const event = parsed as {
            type?: unknown;
            index?: unknown;
            message?: {
              usage?: {
                input_tokens?: unknown;
                cache_creation_input_tokens?: unknown;
                cache_read_input_tokens?: unknown;
                output_tokens?: unknown;
              };
              content?: unknown;
            };
            usage?: { output_tokens?: unknown };
            error?: { message?: unknown } | unknown;
            content_block?: { type?: unknown; id?: unknown; name?: unknown };
            delta?: { type?: unknown; text?: unknown; thinking?: unknown; partial_json?: unknown };
          };

          if (event.type === 'message_start') {
            const msgUsage = event.message?.usage;
            if (msgUsage) {
              const inputTokens = typeof msgUsage.input_tokens === 'number' ? msgUsage.input_tokens : 0;
              const cacheCreation =
                typeof msgUsage.cache_creation_input_tokens === 'number'
                  ? msgUsage.cache_creation_input_tokens
                  : 0;
              const cacheRead =
                typeof msgUsage.cache_read_input_tokens === 'number'
                  ? msgUsage.cache_read_input_tokens
                  : 0;
              promptTokens = inputTokens + cacheCreation + cacheRead;
              if (typeof msgUsage.output_tokens === 'number') {
                completionTokens = msgUsage.output_tokens;
              }
            }
          } else if (event.type === 'message_delta') {
            if (typeof event.usage?.output_tokens === 'number') {
              completionTokens = event.usage.output_tokens;
            }
          } else if (event.type === 'error') {
            const errObj =
              event.error && typeof event.error === 'object'
                ? (event.error as { message?: unknown })
                : undefined;
            const errMsg =
              (typeof errObj?.message === 'string' && errObj.message) ||
              (typeof event.message === 'string' && event.message) ||
              JSON.stringify(event.error ?? event);
            throw new Error(`Anthropic API Stream Error: ${errMsg}`);
          } else if (event.type === 'content_block_start') {
            if (typeof event.index === 'number') {
              currentBlockIndex = event.index;
            }
            currentBlockType =
              typeof event.content_block?.type === 'string' ? event.content_block.type : null;
            if (
              currentBlockType === 'tool_use' &&
              typeof event.content_block?.id === 'string' &&
              typeof event.content_block?.name === 'string'
            ) {
              toolCallsMap.set(currentBlockIndex, {
                id: event.content_block.id,
                name: event.content_block.name,
                argsString: '',
              });
            }
          } else if (event.type === 'content_block_delta') {
            if (event.delta?.type === 'text_delta' && typeof event.delta.text === 'string') {
              const text = event.delta.text;
              fullText += text;
              onChunk({ type: 'token', content: text });
            } else if (
              event.delta?.type === 'thinking_delta' &&
              typeof event.delta.thinking === 'string'
            ) {
              const thought = event.delta.thinking;
              fullThinking += thought;
              onChunk({ type: 'thinking', thought });
            } else if (
              event.delta?.type === 'input_json_delta' &&
              typeof event.delta.partial_json === 'string'
            ) {
              const existing = toolCallsMap.get(currentBlockIndex);
              if (existing) {
                existing.argsString += event.delta.partial_json;
              }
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

    const usage =
      promptTokens > 0 || completionTokens > 0
        ? {
            promptTokens,
            completionTokens,
            totalTokens: promptTokens + completionTokens,
          }
        : undefined;
    if (usage) {
      onChunk({ type: 'usage', usage });
    }

    return {
      text: fullText,
      thinking: fullThinking || undefined,
      toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
      ...(usage ? { usage } : {}),
    };
  }
}
