import {
  DECISION_PROVIDER_PRESETS,
  DEFAULT_DECISION_TIMEOUT_MS,
  doesDecisionProviderRequireApiKey,
  resolveDefaultDecisionAuthMode,
  stripTrailingChars,
  type DecisionAuthMode,
  type DecisionProviderType,
  type DecisionQuestion,
  type DecisionRequest,
  type DecisionResponse,
} from '@harni/types';
import { fetchWithSafeRedirects } from '../utils/safeFetch.js';
import { redactSecrets } from '../utils/secretGuard.js';
import {
  MAX_QUESTIONS_PER_REQUEST,
  MAX_RESPONSE_BYTES,
  assertSafeDecisionEndpoint,
  isPlainRecord,
  normalizeDecisionAnswers,
  parseDecisionUsage,
  readResponseTextWithLimit,
  sanitizeDecisionHttpError,
} from './decisionClientHelpers.js';
import type { DecisionFetchFn, IDecisionClient } from './geminiDecisionClient.js';

export type SystemOneProviderType = Exclude<DecisionProviderType, 'gemini'>;

/**
 * Normalizes a SystemOne-compatible provider base URL into its native decision endpoint.
 */
export function normalizeSystemOneUrl(
  provider: SystemOneProviderType,
  baseURL?: string,
): string {
  const preset = DECISION_PROVIDER_PRESETS[provider];
  const raw = (baseURL ?? '').trim() || preset.defaultBaseURL;
  const trimmed = stripTrailingChars(raw.trim(), '/');

  if (!trimmed) {
    throw new Error(`Decision API base URL is required for provider '${provider}'.`);
  }

  if (
    /\/providers\/microsoft\/v1\/systemone$/i.test(trimmed) ||
    /\/v1\/systemone$/i.test(trimmed) ||
    /\/v1\/decisions$/i.test(trimmed) ||
    /\/v1beta\/decisions$/i.test(trimmed)
  ) {
    return trimmed;
  }

  switch (provider) {
    case 'typesafe': {
      const base = stripTrailingChars(trimmed.replace(/\/v1$/i, ''), '/');
      return `${base}/v1/systemone`;
    }
    case 'liquid': {
      if (/\/v1$/i.test(trimmed)) {
        return `${trimmed}/systemone`;
      }
      return `${trimmed}/v1/systemone`;
    }
    case 'microsoft': {
      if (/\/providers\/microsoft\/v1$/i.test(trimmed)) {
        return `${trimmed}/systemone`;
      }
      if (/\/providers\/microsoft$/i.test(trimmed)) {
        return `${trimmed}/v1/systemone`;
      }
      if (/\/v1$/i.test(trimmed)) {
        return `${trimmed}/systemone`;
      }
      return `${trimmed}/providers/microsoft/v1/systemone`;
    }
    case 'levanto': {
      if (/\/v1$/i.test(trimmed)) {
        return `${trimmed}/decisions`;
      }
      return `${trimmed}/v1/decisions`;
    }
    case 'openrouter': {
      if (/\/api\/v1$/i.test(trimmed) || /\/v1$/i.test(trimmed)) {
        return `${trimmed}/decisions`;
      }
      if (/\/api$/i.test(trimmed)) {
        return `${trimmed}/v1/decisions`;
      }
      let isOpenRouterHost = false;
      try {
        const parsed = new URL(trimmed);
        isOpenRouterHost = parsed.hostname.toLowerCase() === 'openrouter.ai';
      } catch {
        isOpenRouterHost = false;
      }
      return isOpenRouterHost
        ? `${trimmed}/api/v1/decisions`
        : `${trimmed}/v1/decisions`;
    }
    case 'ollama': {
      const base = stripTrailingChars(trimmed.replace(/\/v1$/i, ''), '/');
      return `${base}/v1/systemone`;
    }
    case 'custom': {
      if (/\/v1$/i.test(trimmed)) {
        return `${trimmed}/systemone`;
      }
      return `${trimmed}/v1/systemone`;
    }
  }
}

function mapQuestionForSystemOne(
  question: DecisionQuestion,
): Record<string, unknown> {
  if (question.type === 'score') {
    return {
      type: 'score',
      instructions: question.instructions,
      criteria: [...question.rubric],
    };
  }
  if (question.type === 'choice') {
    return {
      type: 'choice',
      instructions: question.instructions,
      criteria: { ...question.criteria },
    };
  }
  return {
    type: 'noul',
    instructions: question.instructions,
  };
}

export class SystemOneDecisionClient implements IDecisionClient {
  private readonly provider: SystemOneProviderType;
  private readonly apiKey: string;
  private readonly baseURL: string;
  private readonly endpoint: string;
  private readonly model: string;
  private readonly timeoutMs: number;
  private readonly authMode: DecisionAuthMode;
  private readonly localOnlyMode: boolean;
  private readonly fetchFn: DecisionFetchFn;

  constructor(
    config: {
      provider: SystemOneProviderType;
      apiKey?: string;
      baseURL?: string;
      model?: string;
      timeoutMs?: number;
      authMode?: DecisionAuthMode;
      localOnlyMode?: boolean;
    },
    fetchFn: DecisionFetchFn = fetch,
  ) {
    const preset = DECISION_PROVIDER_PRESETS[config.provider];
    this.provider = config.provider;
    this.apiKey = (config.apiKey ?? '').trim();
    this.baseURL = (config.baseURL ?? '').trim() || preset.defaultBaseURL;
    this.endpoint = normalizeSystemOneUrl(config.provider, this.baseURL);
    this.model = config.model?.trim() || preset.defaultModel;
    this.authMode =
      config.authMode ?? resolveDefaultDecisionAuthMode(config.provider, this.baseURL);
    this.timeoutMs =
      typeof config.timeoutMs === 'number' &&
      Number.isFinite(config.timeoutMs) &&
      config.timeoutMs > 0
        ? config.timeoutMs
        : DEFAULT_DECISION_TIMEOUT_MS;
    this.localOnlyMode = Boolean(config.localOnlyMode);
    this.fetchFn = fetchFn;
  }

  public async decide(
    request: DecisionRequest,
    externalSignal?: AbortSignal,
  ): Promise<DecisionResponse> {
    const label = `${this.provider} Decision`;
    const requiresApiKey = doesDecisionProviderRequireApiKey(
      this.provider,
      this.baseURL,
      this.authMode,
    );
    if (requiresApiKey && !this.apiKey) {
      throw new Error(`Decision API key is missing for provider '${this.provider}'.`);
    }

    const questionEntries = Object.entries(request.questions ?? {});
    if (questionEntries.length === 0) {
      throw new Error('Decision request must contain at least 1 question.');
    }

    const limitedEntries: Array<[string, DecisionQuestion]> =
      questionEntries.length > MAX_QUESTIONS_PER_REQUEST
        ? questionEntries.slice(0, MAX_QUESTIONS_PER_REQUEST)
        : questionEntries;
    const questions: Record<string, DecisionQuestion> =
      Object.fromEntries(limitedEntries);

    const mappedQuestions: Record<string, Record<string, unknown>> = {};
    for (const [key, q] of limitedEntries) {
      mappedQuestions[key] = mapQuestionForSystemOne(q);
    }

    const redactedState = redactSecrets(request.input ?? '').text;
    const payload = {
      model: request.model?.trim() || this.model,
      state: redactedState,
      questions: mappedQuestions,
    };

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (this.authMode === 'bearer') {
      headers.Authorization = `Bearer ${this.apiKey}`;
    } else if (this.authMode === 'api-key') {
      headers['api-key'] = this.apiKey;
    } else if (this.authMode === 'x-goog-api-key') {
      headers['x-goog-api-key'] = this.apiKey;
    } else if (this.authMode === 'none' && this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort(
        new Error(`${label} request timed out after ${this.timeoutMs}ms`),
      );
    }, this.timeoutMs);

    const onExternalAbort = () => {
      controller.abort(externalSignal?.reason);
    };

    if (externalSignal?.aborted) {
      controller.abort(externalSignal.reason);
    } else if (externalSignal) {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }

    const startTime = Date.now();
    try {
      assertSafeDecisionEndpoint(this.endpoint, label, {
        localOnlyMode: this.localOnlyMode,
        provider: this.provider,
      });
      const res = await fetchWithSafeRedirects(
        this.endpoint,
        {
          method: 'POST',
          headers,
          body: JSON.stringify(payload),
          signal: controller.signal,
        },
        {
          fetchFn: this.fetchFn,
          validateUrl: (targetUrl) =>
            assertSafeDecisionEndpoint(targetUrl, label, {
              localOnlyMode: this.localOnlyMode,
              provider: this.provider,
            }),
        },
      );

      if (!res.ok) {
        let rawErrorBody = '';
        try {
          rawErrorBody = await readResponseTextWithLimit(
            res,
            MAX_RESPONSE_BYTES,
            label,
          );
        } catch {
          rawErrorBody = '';
        }
        throw sanitizeDecisionHttpError(res.status, rawErrorBody, label);
      }

      const rawText = await readResponseTextWithLimit(
        res,
        MAX_RESPONSE_BYTES,
        label,
      );
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(rawText);
      } catch (err: unknown) {
        throw new Error(
          `Failed to parse ${label} API JSON response: ${err instanceof Error ? err.message : String(err)}`,
        );
      }

      if (!isPlainRecord(parsedJson)) {
        throw new Error(`Invalid ${label} API response: missing answers object.`);
      }

      const parsedAnswers = normalizeDecisionAnswers(
        parsedJson.answers,
        questions,
        { label, strict: false },
      );

      const usage = parseDecisionUsage(parsedJson.usage);
      const latencyMs = Math.max(0, Date.now() - startTime);

      return {
        answers: parsedAnswers,
        ...(usage ? { usage } : {}),
        latencyMs,
      };
    } catch (err: unknown) {
      if (timedOut) {
        throw new Error(`${label} request timed out after ${this.timeoutMs}ms`);
      }
      throw err;
    } finally {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    }
  }
}
