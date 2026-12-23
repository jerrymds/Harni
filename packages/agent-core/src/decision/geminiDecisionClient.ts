import {
  DEFAULT_DECISION_BASE_URL,
  DEFAULT_DECISION_MODEL,
  DEFAULT_DECISION_TIMEOUT_MS,
  isUnsafeMetadataHost,
  stripTrailingChars,
  type DecisionAnswer,
  type DecisionQuestion,
  type DecisionRequest,
  type DecisionResponse,
  type DecisionUsage,
} from '@harni/types';
import { fetchWithSafeRedirects } from '../utils/safeFetch.js';
import { redactSecrets } from '../utils/secretGuard.js';

export type DecisionFetchFn = typeof fetch;

export interface IDecisionClient {
  decide(request: DecisionRequest, signal?: AbortSignal): Promise<DecisionResponse>;
}

const MAX_QUESTIONS_PER_REQUEST = 1000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_ERROR_BODY_CHARS = 512;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isNumberRecord(value: unknown): value is Record<string, number> {
  if (!isPlainRecord(value)) {
    return false;
  }
  for (const val of Object.values(value)) {
    if (!isFiniteNumber(val)) {
      return false;
    }
  }
  return true;
}

function isNumberArray(value: unknown): value is number[] {
  return Array.isArray(value) && value.every((item) => isFiniteNumber(item));
}

function parseDecisionAnswer(raw: unknown): DecisionAnswer | null {
  if (!isPlainRecord(raw) || typeof raw.type !== 'string') {
    return null;
  }

  if (raw.type === 'noul') {
    if (!isFiniteNumber(raw.noul) || !isFiniteNumber(raw.confidence)) {
      return null;
    }
    return {
      type: 'noul',
      noul: raw.noul,
      confidence: raw.confidence,
    };
  }

  if (raw.type === 'choice') {
    if (
      typeof raw.choice !== 'string' ||
      !isNumberRecord(raw.probabilities) ||
      !isFiniteNumber(raw.confidence)
    ) {
      return null;
    }
    return {
      type: 'choice',
      choice: raw.choice,
      probabilities: { ...raw.probabilities },
      confidence: raw.confidence,
    };
  }

  if (raw.type === 'score') {
    if (!isFiniteNumber(raw.score) || !isFiniteNumber(raw.confidence)) {
      return null;
    }
    if (raw.probabilities === undefined) {
      return {
        type: 'score',
        score: raw.score,
        confidence: raw.confidence,
      };
    }
    if (isNumberRecord(raw.probabilities)) {
      return {
        type: 'score',
        score: raw.score,
        probabilities: { ...raw.probabilities },
        confidence: raw.confidence,
      };
    }
    if (isNumberArray(raw.probabilities)) {
      return {
        type: 'score',
        score: raw.score,
        probabilities: [...raw.probabilities],
        confidence: raw.confidence,
      };
    }
    return null;
  }

  return null;
}

function parseDecisionUsage(raw: unknown): DecisionUsage | undefined {
  if (!isPlainRecord(raw)) {
    return undefined;
  }

  const inputTokens = isFiniteNumber(raw.total_input_tokens)
    ? raw.total_input_tokens
    : isFiniteNumber(raw.totalInputTokens)
      ? raw.totalInputTokens
      : undefined;
  const outputTokens = isFiniteNumber(raw.total_output_tokens)
    ? raw.total_output_tokens
    : isFiniteNumber(raw.totalOutputTokens)
      ? raw.totalOutputTokens
      : undefined;
  const totalTokens = isFiniteNumber(raw.total_tokens)
    ? raw.total_tokens
    : isFiniteNumber(raw.totalTokens)
      ? raw.totalTokens
      : undefined;

  if (
    inputTokens === undefined &&
    outputTokens === undefined &&
    totalTokens === undefined
  ) {
    return undefined;
  }

  return {
    totalInputTokens: inputTokens ?? 0,
    totalOutputTokens: outputTokens ?? 0,
    totalTokens: totalTokens ?? (inputTokens ?? 0) + (outputTokens ?? 0),
  };
}

async function readResponseTextWithLimit(
  res: Response,
  maxBytes: number,
): Promise<string> {
  const contentLengthHeader = res.headers?.get('content-length');
  if (contentLengthHeader !== null && contentLengthHeader !== undefined) {
    const parsedLength = Number(contentLengthHeader);
    if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
      throw new Error(
        `Gemini Decision API response exceeded max size limit (${parsedLength} > ${maxBytes} bytes).`,
      );
    }
  }

  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    const chunks: string[] = [];
    let totalBytes = 0;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          totalBytes += value.byteLength;
          if (totalBytes > maxBytes) {
            await reader.cancel().catch(() => {});
            throw new Error(
              `Gemini Decision API response exceeded max size limit (${maxBytes} bytes).`,
            );
          }
          chunks.push(decoder.decode(value, { stream: true }));
        }
      }
      chunks.push(decoder.decode());
      return chunks.join('');
    } finally {
      reader.releaseLock();
    }
  }

  const text = await res.text();
  const byteLength = Buffer.byteLength(text, 'utf8');
  if (byteLength > maxBytes) {
    throw new Error(
      `Gemini Decision API response exceeded max size limit (${byteLength} > ${maxBytes} bytes).`,
    );
  }
  return text;
}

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

function assertSafeDecisionEndpoint(rawUrl: string): void {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Invalid Gemini Decision API endpoint URL.');
  }
  if (
    (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
    isUnsafeMetadataHost(parsed.hostname)
  ) {
    throw new Error(`Unsafe Gemini Decision API endpoint host '${parsed.hostname}'.`);
  }
}

export class GeminiDecisionClient implements IDecisionClient {
  private readonly apiKey: string;
  private readonly endpoint: string;
  private readonly model: string;
  private readonly timeoutMs: number;
  private readonly fetchFn: DecisionFetchFn;

  constructor(
    config: {
      apiKey: string;
      baseURL?: string;
      model?: string;
      timeoutMs?: number;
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
        new Error(`Gemini Decision request timed out after ${this.timeoutMs}ms`),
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
      assertSafeDecisionEndpoint(this.endpoint);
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
          validateUrl: assertSafeDecisionEndpoint,
        },
      );

      if (!res.ok) {
        let rawErrorBody = '';
        try {
          rawErrorBody = await readResponseTextWithLimit(res, MAX_RESPONSE_BYTES);
        } catch {
          rawErrorBody = '';
        }
        const sanitizedError = redactSecrets(rawErrorBody)
          .text.replace(/\s+/g, ' ')
          .trim();
        const truncatedError =
          sanitizedError.length > MAX_ERROR_BODY_CHARS
            ? `${sanitizedError.slice(0, MAX_ERROR_BODY_CHARS)}...`
            : sanitizedError;
        throw new Error(
          truncatedError
            ? `Gemini Decision API error (HTTP ${res.status}): ${truncatedError}`
            : `Gemini Decision API error (HTTP ${res.status}).`,
        );
      }

      const rawText = await readResponseTextWithLimit(res, MAX_RESPONSE_BYTES);
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(rawText);
      } catch (err: unknown) {
        throw new Error(
          `Failed to parse Gemini Decision API JSON response: ${err instanceof Error ? err.message : String(err)}`,
        );
      }

      if (!isPlainRecord(parsedJson) || !isPlainRecord(parsedJson.answers)) {
        throw new Error(
          'Invalid Gemini Decision API response: missing answers object.',
        );
      }

      const parsedAnswers: Record<string, DecisionAnswer> = {};
      for (const [key, rawAnswer] of Object.entries(parsedJson.answers)) {
        const answer = parseDecisionAnswer(rawAnswer);
        if (!answer) {
          throw new Error(
            `Invalid Gemini Decision API answer payload for question "${key}".`,
          );
        }
        parsedAnswers[key] = answer;
      }

      if (Object.keys(parsedAnswers).length === 0) {
        throw new Error('Gemini Decision API response contained no answers.');
      }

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
          `Gemini Decision request timed out after ${this.timeoutMs}ms`,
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
