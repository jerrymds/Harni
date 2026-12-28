import {
  isLocalUrl,
  isUnsafeMetadataHost,
  type DecisionAnswer,
  type DecisionErrorType,
  type DecisionQuestion,
  type DecisionUsage,
} from '@harni/types';
import { LocalOnlyModeError } from '../utils/localOnlyGuard.js';
import { redactSecrets } from '../utils/secretGuard.js';

export const MAX_QUESTIONS_PER_REQUEST = 1000;
export const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
export const MAX_ERROR_BODY_CHARS = 512;
export const MAX_DECISION_ERROR_SUMMARY_CHARS = 300;

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function isNumberRecord(value: unknown): value is Record<string, number> {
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

export function isNumberArray(value: unknown): value is number[] {
  return Array.isArray(value) && value.every((item) => isFiniteNumber(item));
}

export function assertSafeDecisionEndpoint(
  rawUrl: string,
  label = 'Decision',
  options?: { localOnlyMode?: boolean; provider?: string },
): void {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid ${label} API endpoint URL.`);
  }
  if (
    (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
    isUnsafeMetadataHost(parsed.hostname)
  ) {
    throw new Error(`Unsafe ${label} API endpoint host '${parsed.hostname}'.`);
  }
  if (options?.localOnlyMode && !isLocalUrl(rawUrl)) {
    throw new LocalOnlyModeError({
      provider: options.provider ?? label,
      baseURL: rawUrl,
      purpose: `${label} request`,
    });
  }
}

export async function readResponseTextWithLimit(
  res: Response,
  maxBytes: number,
  label = 'Decision',
): Promise<string> {
  const contentLengthHeader = res.headers?.get('content-length');
  if (contentLengthHeader !== null && contentLengthHeader !== undefined) {
    const parsedLength = Number(contentLengthHeader);
    if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
      throw new Error(
        `${label} API response exceeded max size limit (${parsedLength} > ${maxBytes} bytes).`,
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
              `${label} API response exceeded max size limit (${maxBytes} bytes).`,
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
      `${label} API response exceeded max size limit (${byteLength} > ${maxBytes} bytes).`,
    );
  }
  return text;
}

export function sanitizeDecisionHttpError(
  status: number,
  rawBody: string,
  label: string,
): Error {
  const sanitizedError = redactSecrets(rawBody)
    .text.replace(/\s+/g, ' ')
    .trim();
  const truncatedError =
    sanitizedError.length > MAX_ERROR_BODY_CHARS
      ? `${sanitizedError.slice(0, MAX_ERROR_BODY_CHARS)}...`
      : sanitizedError;
  return new Error(
    truncatedError
      ? `${label} API error (HTTP ${status}): ${truncatedError}`
      : `${label} API error (HTTP ${status}).`,
  );
}

function pickFirstFiniteNumber(
  raw: Record<string, unknown>,
  keys: readonly string[],
): number | undefined {
  for (const key of keys) {
    const value = raw[key];
    if (isFiniteNumber(value)) {
      return value;
    }
  }
  return undefined;
}

export function parseDecisionUsage(raw: unknown): DecisionUsage | undefined {
  if (!isPlainRecord(raw)) {
    return undefined;
  }

  const inputTokens = pickFirstFiniteNumber(raw, [
    'total_input_tokens',
    'totalInputTokens',
    'input_tokens',
    'inputTokens',
    'prompt_tokens',
    'promptTokens',
  ]);
  const outputTokens = pickFirstFiniteNumber(raw, [
    'total_output_tokens',
    'totalOutputTokens',
    'output_tokens',
    'outputTokens',
    'completion_tokens',
    'completionTokens',
  ]);
  const totalTokens = pickFirstFiniteNumber(raw, [
    'total_tokens',
    'totalTokens',
  ]);
  const costUsd = pickFirstFiniteNumber(raw, [
    'cost_usd',
    'costUsd',
    'cost',
    'total_cost',
    'totalCost',
  ]);

  if (
    inputTokens === undefined &&
    outputTokens === undefined &&
    totalTokens === undefined &&
    costUsd === undefined
  ) {
    return undefined;
  }

  return {
    totalInputTokens: inputTokens ?? 0,
    totalOutputTokens: outputTokens ?? 0,
    totalTokens: totalTokens ?? (inputTokens ?? 0) + (outputTokens ?? 0),
    ...(costUsd !== undefined && costUsd >= 0 ? { costUsd } : {}),
  };
}

function parseStrictAnswer(raw: unknown): DecisionAnswer | null {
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

function extractMaxProbability(
  probabilities?: Record<string, number> | number[],
): number | undefined {
  if (!probabilities) {
    return undefined;
  }
  const values = Array.isArray(probabilities)
    ? probabilities
    : Object.values(probabilities);
  if (values.length === 0) {
    return undefined;
  }
  let max = values[0]!;
  for (let i = 1; i < values.length; i += 1) {
    if (values[i]! > max) {
      max = values[i]!;
    }
  }
  return max;
}

function extractPositiveProbability(
  probabilities: Record<string, number>,
): number | undefined {
  for (const [key, value] of Object.entries(probabilities)) {
    const normalized = key.trim().toLowerCase();
    if (normalized === 'yes' || normalized === 'true' || normalized === '1') {
      return value;
    }
  }
  return undefined;
}

function parseFlexibleAnswer(
  raw: unknown,
  question?: DecisionQuestion,
): DecisionAnswer | null {
  if (!isPlainRecord(raw)) {
    return null;
  }

  const inferredType =
    typeof raw.type === 'string'
      ? raw.type
      : question?.type;

  if (inferredType === 'noul') {
    let noul: number | undefined;
    if (isFiniteNumber(raw.noul)) {
      noul = raw.noul;
    } else if (isFiniteNumber(raw.probability)) {
      noul = raw.probability;
    } else if (isFiniteNumber(raw.value)) {
      noul = raw.value;
    } else if (typeof raw.value === 'boolean') {
      if (isFiniteNumber(raw.confidence)) {
        const clampedConf = Math.max(0, Math.min(1, raw.confidence));
        noul = raw.value ? clampedConf : 1 - clampedConf;
      } else {
        noul = raw.value ? 1 : 0;
      }
    } else if (isNumberRecord(raw.probabilities)) {
      noul = extractPositiveProbability(raw.probabilities);
    }

    if (noul === undefined) {
      return null;
    }

    const confidence = isFiniteNumber(raw.confidence)
      ? raw.confidence
      : Math.max(noul, 1 - noul);

    return {
      type: 'noul',
      noul,
      confidence,
    };
  }

  if (inferredType === 'choice') {
    const choice =
      typeof raw.choice === 'string'
        ? raw.choice
        : typeof raw.value === 'string'
          ? raw.value
          : undefined;
    if (choice === undefined) {
      return null;
    }

    const selectedProb = pickFirstFiniteNumber(raw, [
      'selected_probability',
      'probability',
      'confidence',
    ]);
    const probabilities: Record<string, number> = isNumberRecord(raw.probabilities)
      ? { ...raw.probabilities }
      : selectedProb !== undefined
        ? { [choice]: selectedProb }
        : {};

    const confidence = isFiniteNumber(raw.confidence)
      ? raw.confidence
      : isFiniteNumber(raw.selected_probability)
        ? raw.selected_probability
        : isFiniteNumber(raw.probability)
          ? raw.probability
          : isFiniteNumber(probabilities[choice])
            ? probabilities[choice]!
            : extractMaxProbability(probabilities) ?? 1;

    return {
      type: 'choice',
      choice,
      probabilities,
      confidence,
    };
  }

  if (inferredType === 'score') {
    const score = isFiniteNumber(raw.score)
      ? raw.score
      : isFiniteNumber(raw.value)
        ? raw.value
        : undefined;
    if (score === undefined) {
      return null;
    }

    let probabilities: Record<string, number> | number[] | undefined;
    if (isNumberRecord(raw.probabilities)) {
      probabilities = { ...raw.probabilities };
    } else if (isNumberArray(raw.probabilities)) {
      probabilities = [...raw.probabilities];
    } else if (raw.probabilities !== undefined) {
      return null;
    }

    const level =
      typeof raw.level === 'string' && raw.level.trim()
        ? raw.level.trim()
        : undefined;

    const confidence = isFiniteNumber(raw.confidence)
      ? raw.confidence
      : isFiniteNumber(raw.probability)
        ? raw.probability
        : extractMaxProbability(probabilities) ?? 1;

    return {
      type: 'score',
      score,
      ...(level ? { level } : {}),
      ...(probabilities !== undefined ? { probabilities } : {}),
      confidence,
    };
  }

  return null;
}

export function normalizeDecisionAnswers(
  rawAnswers: unknown,
  requestedQuestions: Record<string, DecisionQuestion>,
  options: { label: string; strict?: boolean },
): Record<string, DecisionAnswer> {
  const { label, strict = false } = options;
  const parsedAnswers: Record<string, DecisionAnswer> = {};

  if (strict) {
    if (!isPlainRecord(rawAnswers)) {
      throw new Error(`Invalid ${label} API response: missing answers object.`);
    }
    for (const [key, rawAnswer] of Object.entries(rawAnswers)) {
      const answer = parseStrictAnswer(rawAnswer);
      if (!answer) {
        throw new Error(
          `Invalid ${label} API answer payload for question "${key}".`,
        );
      }
      parsedAnswers[key] = answer;
    }
  } else if (isPlainRecord(rawAnswers)) {
    for (const [key, rawAnswer] of Object.entries(rawAnswers)) {
      const answer = parseFlexibleAnswer(rawAnswer, requestedQuestions[key]);
      if (!answer) {
        throw new Error(
          `Invalid ${label} API answer payload for question "${key}".`,
        );
      }
      parsedAnswers[key] = answer;
    }
  } else if (Array.isArray(rawAnswers)) {
    const questionKeys = Object.keys(requestedQuestions);
    for (let i = 0; i < rawAnswers.length; i += 1) {
      const item = rawAnswers[i];
      if (!isPlainRecord(item)) {
        throw new Error(
          `Invalid ${label} API answer payload at index ${i}.`,
        );
      }
      const keyCandidate =
        typeof item.id === 'string' && item.id.trim()
          ? item.id.trim()
          : typeof item.key === 'string' && item.key.trim()
            ? item.key.trim()
            : typeof item.question_id === 'string' && item.question_id.trim()
              ? item.question_id.trim()
              : typeof item.name === 'string' && item.name.trim()
                ? item.name.trim()
                : questionKeys[i];
      if (!keyCandidate) {
        throw new Error(
          `Invalid ${label} API answer payload at index ${i}: unable to resolve question id.`,
        );
      }
      const answer = parseFlexibleAnswer(item, requestedQuestions[keyCandidate]);
      if (!answer) {
        throw new Error(
          `Invalid ${label} API answer payload for question "${keyCandidate}".`,
        );
      }
      parsedAnswers[keyCandidate] = answer;
    }
  } else {
    throw new Error(`Invalid ${label} API response: missing answers object.`);
  }

  if (Object.keys(parsedAnswers).length === 0) {
    throw new Error(`${label} API response contained no answers.`);
  }

  return parsedAnswers;
}

export function sanitizeDecisionText(
  raw: string,
  maxChars = MAX_DECISION_ERROR_SUMMARY_CHARS,
): string {
  const cleaned = redactSecrets(raw).text.replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxChars) {
    return cleaned;
  }
  return `${cleaned.slice(0, maxChars)}...`;
}

export function sanitizeDecisionErrorSummary(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return sanitizeDecisionText(raw, MAX_DECISION_ERROR_SUMMARY_CHARS);
}

export function classifyDecisionError(
  err: unknown,
  externalSignal?: AbortSignal,
): DecisionErrorType {
  const msg = err instanceof Error ? err.message : String(err);

  if (
    (err instanceof Error && err.name === 'LocalOnlyModeError') ||
    /Local-Only Mode/i.test(msg)
  ) {
    return 'local_only_blocked';
  }

  if (/timed out/i.test(msg)) {
    return 'timeout';
  }

  if (
    externalSignal?.aborted ||
    (err instanceof Error && err.name === 'AbortError') ||
    (typeof DOMException !== 'undefined' &&
      err instanceof DOMException &&
      err.name === 'AbortError')
  ) {
    return 'aborted';
  }

  const httpMatch = msg.match(/\(HTTP (\d{3})\)|\bHTTP (\d{3})\b/i);
  if (httpMatch) {
    const status = Number(httpMatch[1] ?? httpMatch[2]);
    if (status === 401) return 'http_401';
    if (status === 403) return 'http_403';
    if (status === 429) return 'http_429';
    if (status >= 400 && status <= 499) return 'http_4xx';
    if (status >= 500 && status <= 599) return 'http_5xx';
  }

  const lowerMsg = msg.toLowerCase();
  if (
    (lowerMsg.includes('unsafe ') && lowerMsg.includes(' endpoint')) ||
    (lowerMsg.includes('invalid ') && lowerMsg.includes(' endpoint url')) ||
    lowerMsg.includes('redirect')
  ) {
    return 'unsafe_endpoint';
  }

  if (
    lowerMsg.includes('failed to parse') ||
    (lowerMsg.includes('invalid ') && lowerMsg.includes(' api response')) ||
    (lowerMsg.includes('invalid ') && lowerMsg.includes(' api answer')) ||
    lowerMsg.includes('contained no answers') ||
    lowerMsg.includes('max size limit') ||
    lowerMsg.includes('unexpected probe answer')
  ) {
    return 'invalid_response';
  }

  if (
    /API key is missing|base URL is required|base URL is missing|model name is missing|at least 1 question/i.test(
      msg,
    )
  ) {
    return 'config_error';
  }

  if (
    err instanceof TypeError ||
    /ECONNREFUSED|ENOTFOUND|ECONNRESET|ETIMEDOUT|EAI_AGAIN|fetch failed|network|socket/i.test(
      msg,
    )
  ) {
    return 'network';
  }

  return 'unknown';
}
