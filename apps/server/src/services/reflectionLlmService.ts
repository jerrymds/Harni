import * as crypto from 'node:crypto';
import { ProviderFactory, type ReflectionLlmCaller } from '@harni/agent-core';
import type { MemoryReflectionModelConfig } from '@harni/types';
import type { DBService } from './dbService.js';
import { AnthropicAuthPage } from './anthropicAuthPage.js';
import { OpenAIAuthPage } from './openaiAuthPage.js';
import { assertSafeProviderBaseUrl } from './modelService.js';

const REFLECTION_TIMEOUT_MS = 45_000;

/**
 * Normalizes a configured provider base URL for direct OpenAI-compatible reflection calls.
 */
export function normalizeReflectionBaseUrl(provider: string, baseURL?: string): string | undefined {
  const trimmed = baseURL?.trim();
  if (!trimmed) {
    return undefined;
  }

  if (provider === 'ollama') {
    const stripped = trimmed.replace(/\/+$/, '');
    if (!stripped) {
      return undefined;
    }
    return stripped.endsWith('/v1') ? stripped : `${stripped}/v1`;
  }

  return trimmed;
}

export function resolveReflectionBaseUrl(provider: string, dbService: DBService): string | undefined {
  let rawBaseUrl = dbService.getSetting(`base_url_${provider}`)?.trim() || undefined;

  if (!rawBaseUrl && provider === 'custom') {
    rawBaseUrl = dbService.getSetting('custom_base_url')?.trim() || undefined;
  }

  if (!rawBaseUrl) {
    const customProvidersRaw = dbService.getSetting('custom_providers');
    if (customProvidersRaw) {
      try {
        const parsed = JSON.parse(customProvidersRaw) as unknown;
        if (Array.isArray(parsed)) {
          const match = parsed.find((item): item is { id?: unknown; defaultBaseUrl?: unknown } => {
            if (!item || typeof item !== 'object') return false;
            const rec = item as Record<string, unknown>;
            return rec.id === provider && typeof rec.defaultBaseUrl === 'string' && rec.defaultBaseUrl.trim().length > 0;
          });
          if (match && typeof match.defaultBaseUrl === 'string') {
            rawBaseUrl = match.defaultBaseUrl;
          }
        }
      } catch {
        // Ignore malformed custom_providers setting
      }
    }
  }

  const normalized = normalizeReflectionBaseUrl(provider, rawBaseUrl);
  if (normalized) {
    assertSafeProviderBaseUrl(normalized, provider);
  }
  return normalized;
}

/**
 * Builds an independent LLM caller for memory reflection and compaction flush using user-configured provider credentials.
 */
export function createReflectionLlmCallerFromConfig(
  config: MemoryReflectionModelConfig,
  dbService: DBService,
  workspaceRoot: string,
  isLocalOnlyMode?: () => boolean,
): ReflectionLlmCaller | undefined {
  const provider = config.provider?.trim();
  const model = config.model?.trim();

  if (!provider || !model || provider === 'antigravity') {
    return undefined;
  }

  return async (prompt: string, systemPrompt: string): Promise<string> => {
    const localOnly = Boolean(isLocalOnlyMode?.());
    let apiKey = dbService.getApiKey(provider, { oauthFallback: false }) || undefined;
    let baseURL = resolveReflectionBaseUrl(provider, dbService);

    let anthropicOAuth = false;
    let openaiOAuth = false;
    let openaiAccountId: string | undefined;

    if (!localOnly && provider === 'anthropic' && !apiKey) {
      try {
        const session = await AnthropicAuthPage.ensureSession(dbService);
        if (session) {
          apiKey = session.accessToken;
          anthropicOAuth = true;
          baseURL = undefined;
        }
      } catch (err) {
        console.warn('[ReflectionLLM] Failed to resolve Claude OAuth session:', err);
      }
    }

    if (!localOnly && provider === 'openai' && !apiKey) {
      try {
        const session = await OpenAIAuthPage.ensureSession(dbService);
        if (session) {
          apiKey = session.accessToken;
          openaiAccountId = session.accountId;
          openaiOAuth = true;
          baseURL = undefined;
        }
      } catch (err) {
        console.warn('[ReflectionLLM] Failed to resolve OpenAI OAuth session:', err);
      }
    }

    const reflectionProvider = ProviderFactory.create(provider, {
      apiKey,
      baseURL,
      model,
      thinkingDepth: 'off',
      maxTokens: 2048,
      anthropicOAuth,
      openaiOAuth,
      openaiAccountId,
      localOnlyMode: localOnly,
      workspaceRoot,
      sessionId: `__reflection_llm_${crypto.randomUUID()}`,
    });

    const timeoutController = new AbortController();
    const timer = setTimeout(() => timeoutController.abort(), REFLECTION_TIMEOUT_MS);

    try {
      const comp = await reflectionProvider.streamCompletion(
        [
          {
            id: `msg_reflect_${Date.now()}`,
            role: 'user',
            content: prompt,
            timestamp: Date.now(),
          },
        ],
        systemPrompt,
        [],
        () => {},
        timeoutController.signal,
      );
      return comp.text;
    } finally {
      clearTimeout(timer);
    }
  };
}
