import {
  DEFAULT_DECISION_BASE_URL,
  DEFAULT_DECISION_MODEL,
  DEFAULT_DECISION_TIMEOUT_MS,
  stripTrailingChars,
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

export type DecisionFetchFn = typeof fetch;

export interface IDecisionClient {
  decide(request: DecisionRequest, signal?: AbortSignal): Promise<DecisionResponse>;
}

const CLIENT_LABEL = 'Gemini Decision';

/**
 * Normalizes a Gemini API base URL into the `/v1beta/decisions` endpoint.
 */
export function normalizeGeminiDecisionsUrl(baseURL?: string): string {
  const trimmed = (baseURL ?? '').trim() || DEFAULT_DECISION_BASE_URL;
  const withoutSuffix = stripTrailingChars(trimmed, '/')
    .replace(/\/v1beta\/(?:openai|decisions)$/i, '')
    .replace(/\/v1beta$/i, '');
  const stripped = stripTrailingChars(withoutSuffix, '/');
  return `${stripped || DEFAULT_DECISION_BASE_URL}/v1beta/decisions`;
}

export class GeminiDecisionClient implements IDecisionClient {
  private readonly apiKey: string;
  private readonly endpoint: string;
  private readonly model: string;
  private readonly timeoutMs: number;
  private readonly localOnlyMode: boolean;
  private readonly fetchFn: DecisionFetchFn;

  constructor(
    config: {
      apiKey: string;
      baseURL?: string;
      model?: string;
      timeoutMs?: number;
      localOnlyMode?: boolean;
    },
    fetchFn: DecisionFetchFn = fetch,
  ) {
    this.apiKey = config.apiKey.trim();
    this.endpoint = normalizeGeminiDecisionsUrl(config.baseURL);
    this.model = config.model?.trim() || DEFAULT_DECISION_MODEL;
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
    if (!this.apiKey) {
      throw new Error('Gemini Decision API key is missing.');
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

    const redactedInput = redactSecrets(request.input ?? '').text;
    const payload = {
      model: request.model?.trim() || this.model,
      input: redactedInput,
      questions,
    };

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort(
        new Error(`${CLIENT_LABEL} request timed out after ${this.timeoutMs}ms`),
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
      assertSafeDecisionEndpoint(this.endpoint, CLIENT_LABEL, {
        localOnlyMode: this.localOnlyMode,
        provider: 'gemini',
      });
      const res = await fetchWithSafeRedirects(
        this.endpoint,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': this.apiKey,
          },
          body: JSON.stringify(payload),
          signal: controller.signal,
        },
        {
          fetchFn: this.fetchFn,
          validateUrl: (targetUrl) =>
            assertSafeDecisionEndpoint(targetUrl, CLIENT_LABEL, {
              localOnlyMode: this.localOnlyMode,
              provider: 'gemini',
            }),
        },
      );

      if (!res.ok) {
        let rawErrorBody = '';
        try {
          rawErrorBody = await readResponseTextWithLimit(
            res,
            MAX_RESPONSE_BYTES,
            CLIENT_LABEL,
          );
        } catch {
          rawErrorBody = '';
        }
        throw sanitizeDecisionHttpError(res.status, rawErrorBody, CLIENT_LABEL);
      }

      const rawText = await readResponseTextWithLimit(
        res,
        MAX_RESPONSE_BYTES,
        CLIENT_LABEL,
      );
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(rawText);
      } catch (err: unknown) {
        throw new Error(
          `Failed to parse ${CLIENT_LABEL} API JSON response: ${err instanceof Error ? err.message : String(err)}`,
        );
      }

      if (!isPlainRecord(parsedJson)) {
        throw new Error(
          `Invalid ${CLIENT_LABEL} API response: missing answers object.`,
        );
      }

      const parsedAnswers = normalizeDecisionAnswers(
        parsedJson.answers,
        questions,
        { label: CLIENT_LABEL, strict: true },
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
        throw new Error(
          `${CLIENT_LABEL} request timed out after ${this.timeoutMs}ms`,
        );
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
