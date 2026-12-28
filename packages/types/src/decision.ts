import { isLocalUrl } from './localOnly.js';
import { roundUsd } from './pricing.js';

export const DECISION_PROVIDERS = [
  'gemini',
  'typesafe',
  'liquid',
  'microsoft',
  'levanto',
  'openrouter',
  'ollama',
  'custom',
] as const;

export type DecisionProviderType = (typeof DECISION_PROVIDERS)[number];

export function isDecisionProviderType(value: unknown): value is DecisionProviderType {
  return (
    typeof value === 'string' &&
    (DECISION_PROVIDERS as readonly string[]).includes(value)
  );
}

export type DecisionWireProtocol = 'gemini' | 'systemone';

export const DECISION_AUTH_MODES = [
  'x-goog-api-key',
  'bearer',
  'api-key',
  'none',
] as const;

export type DecisionAuthMode = (typeof DECISION_AUTH_MODES)[number];

export function isDecisionAuthMode(value: unknown): value is DecisionAuthMode {
  return (
    typeof value === 'string' &&
    (DECISION_AUTH_MODES as readonly string[]).includes(value)
  );
}

export type DecisionSharedKeyProvider = 'gemini' | 'openrouter';

export interface DecisionProviderPreset {
  provider: DecisionProviderType;
  protocol: DecisionWireProtocol;
  defaultBaseURL: string;
  defaultModel: string;
  defaultAuthMode: DecisionAuthMode;
  defaultPath: string;
  sharedKeyProvider: DecisionSharedKeyProvider | null;
  requiresApiKey: boolean;
  requiresBaseURLInput?: boolean;
}

export const DECISION_PROVIDER_PRESETS: Record<
  DecisionProviderType,
  DecisionProviderPreset
> = {
  gemini: {
    provider: 'gemini',
    protocol: 'gemini',
    defaultBaseURL: 'https://generativelanguage.googleapis.com',
    defaultModel: 'gemini-decision-2',
    defaultAuthMode: 'x-goog-api-key',
    defaultPath: '/v1beta/decisions',
    sharedKeyProvider: 'gemini',
    requiresApiKey: true,
  },
  typesafe: {
    provider: 'typesafe',
    protocol: 'systemone',
    defaultBaseURL: 'https://api.typesafe.ai',
    defaultModel: 'jev-latest',
    defaultAuthMode: 'bearer',
    defaultPath: '/v1/systemone',
    sharedKeyProvider: null,
    requiresApiKey: true,
  },
  liquid: {
    provider: 'liquid',
    protocol: 'systemone',
    defaultBaseURL: 'https://api.liquid.ai/decisions',
    defaultModel: 'd1',
    defaultAuthMode: 'bearer',
    defaultPath: '/v1/systemone',
    sharedKeyProvider: null,
    requiresApiKey: true,
  },
  microsoft: {
    provider: 'microsoft',
    protocol: 'systemone',
    defaultBaseURL: '',
    defaultModel: 'Microsoft-Decision-1.1',
    defaultAuthMode: 'api-key',
    defaultPath: '/providers/microsoft/v1/systemone',
    sharedKeyProvider: null,
    requiresApiKey: true,
    requiresBaseURLInput: true,
  },
  levanto: {
    provider: 'levanto',
    protocol: 'systemone',
    defaultBaseURL: 'https://sage.levanto.ai',
    defaultModel: 'sage2',
    defaultAuthMode: 'bearer',
    defaultPath: '/v1/decisions',
    sharedKeyProvider: null,
    requiresApiKey: true,
  },
  openrouter: {
    provider: 'openrouter',
    protocol: 'systemone',
    defaultBaseURL: 'https://openrouter.ai/api',
    defaultModel: 'levanto/sage2',
    defaultAuthMode: 'bearer',
    defaultPath: '/v1/decisions',
    sharedKeyProvider: 'openrouter',
    requiresApiKey: true,
  },
  ollama: {
    provider: 'ollama',
    protocol: 'systemone',
    defaultBaseURL: 'http://127.0.0.1:11434',
    defaultModel: 'd1',
    defaultAuthMode: 'none',
    defaultPath: '/v1/systemone',
    sharedKeyProvider: null,
    requiresApiKey: false,
  },
  custom: {
    provider: 'custom',
    protocol: 'systemone',
    defaultBaseURL: 'http://127.0.0.1:8000',
    defaultModel: 'd1',
    defaultAuthMode: 'none',
    defaultPath: '/v1/systemone',
    sharedKeyProvider: null,
    requiresApiKey: false,
    requiresBaseURLInput: true,
  },
};

export function getDecisionProviderPreset(
  provider: DecisionProviderType,
): DecisionProviderPreset {
  return DECISION_PROVIDER_PRESETS[provider];
}

export function resolveDefaultDecisionAuthMode(
  provider: DecisionProviderType,
  baseURL?: string,
): DecisionAuthMode {
  if (provider === 'custom') {
    const trimmed = typeof baseURL === 'string' ? baseURL.trim() : '';
    if (trimmed && !isLocalUrl(trimmed)) {
      return 'bearer';
    }
  }
  return DECISION_PROVIDER_PRESETS[provider].defaultAuthMode;
}

export function doesDecisionProviderRequireApiKey(
  provider: DecisionProviderType,
  baseURL?: string,
  authMode?: DecisionAuthMode,
): boolean {
  const effectiveAuthMode =
    authMode ?? resolveDefaultDecisionAuthMode(provider, baseURL);
  return effectiveAuthMode !== 'none';
}

export interface NoulDecisionQuestion {
  type: 'noul';
  instructions: string;
}

export interface ChoiceDecisionQuestion {
  type: 'choice';
  instructions: string;
  criteria: Record<string, string>;
}

export interface ScoreDecisionQuestion {
  type: 'score';
  instructions: string;
  rubric: string[];
}

export type DecisionQuestion =
  | NoulDecisionQuestion
  | ChoiceDecisionQuestion
  | ScoreDecisionQuestion;

export interface NoulDecisionAnswer {
  type: 'noul';
  noul: number;
  confidence: number;
}

export interface ChoiceDecisionAnswer {
  type: 'choice';
  choice: string;
  probabilities: Record<string, number>;
  confidence: number;
}

export interface ScoreDecisionAnswer {
  type: 'score';
  score: number;
  level?: string;
  probabilities?: Record<string, number> | number[];
  confidence: number;
}

export type DecisionAnswer =
  | NoulDecisionAnswer
  | ChoiceDecisionAnswer
  | ScoreDecisionAnswer;

export interface DecisionRequest {
  input: string;
  questions: Record<string, DecisionQuestion>;
  model?: string;
}

export interface DecisionUsage {
  totalInputTokens: number;
  totalOutputTokens: number;
  totalTokens: number;
  costUsd?: number;
}

export interface DecisionResponse {
  answers: Record<string, DecisionAnswer>;
  usage?: DecisionUsage;
  latencyMs: number;
}

export interface DecisionFeatureFlags {
  subagentIntent: boolean;
  memoryRerank: boolean;
}

export interface DecisionModelConfig {
  enabled: boolean;
  provider: DecisionProviderType;
  baseURL: string;
  model: string;
  authMode?: DecisionAuthMode;
  useSharedProviderKey?: boolean;
  useSharedGeminiKey: boolean;
  apiKey?: string;
  timeoutMs: number;
  minConfidence: number;
  features: DecisionFeatureFlags;
}

export interface DecisionModelPublicConfig {
  enabled: boolean;
  provider: DecisionProviderType;
  baseURL: string;
  model: string;
  authMode: DecisionAuthMode;
  useSharedProviderKey: boolean;
  useSharedGeminiKey: boolean;
  sharedKeyProvider: DecisionSharedKeyProvider | null;
  hasOwnApiKey: boolean;
  hasSharedProviderKey: boolean;
  hasSharedGeminiKey: boolean;
  requiresApiKey: boolean;
  effectiveAvailable: boolean;
  blockedByLocalOnly: boolean;
  timeoutMs: number;
  minConfidence: number;
  features: DecisionFeatureFlags;
}

export interface DecisionTestResult {
  ok: boolean;
  model: string;
  latencyMs: number;
  error?: string;
}

export const DEFAULT_DECISION_BASE_URL = 'https://generativelanguage.googleapis.com';
export const DEFAULT_DECISION_MODEL = 'gemini-decision-2';
export const DEFAULT_DECISION_TIMEOUT_MS = 2500;
export const DEFAULT_DECISION_MIN_CONFIDENCE = 0.75;

export const DECISION_STAT_FEATURES = [
  'subagentIntent',
  'memoryRerank',
  'connectionTest',
] as const;

export type DecisionStatFeature = (typeof DECISION_STAT_FEATURES)[number];

export function isDecisionStatFeature(value: unknown): value is DecisionStatFeature {
  return (
    typeof value === 'string' &&
    (DECISION_STAT_FEATURES as readonly string[]).includes(value)
  );
}

export const DECISION_CALL_OUTCOMES = [
  'success',
  'fallback',
  'failure',
] as const;

export type DecisionCallOutcome = (typeof DECISION_CALL_OUTCOMES)[number];

export function isDecisionCallOutcome(value: unknown): value is DecisionCallOutcome {
  return (
    typeof value === 'string' &&
    (DECISION_CALL_OUTCOMES as readonly string[]).includes(value)
  );
}

export const DECISION_ERROR_TYPES = [
  'timeout',
  'http_401',
  'http_403',
  'http_429',
  'http_4xx',
  'http_5xx',
  'network',
  'invalid_response',
  'unsafe_endpoint',
  'local_only_blocked',
  'config_error',
  'aborted',
  'unknown',
] as const;

export type DecisionErrorType = (typeof DECISION_ERROR_TYPES)[number];

export function isDecisionErrorType(value: unknown): value is DecisionErrorType {
  return (
    typeof value === 'string' &&
    (DECISION_ERROR_TYPES as readonly string[]).includes(value)
  );
}

export const DEFAULT_DECISION_RECENT_EVENTS_LIMIT = 50;
export const MAX_DECISION_RECENT_EVENTS_LIMIT = 200;
export const DEFAULT_USAGE_SESSIONS_LIMIT = 30;
export const MAX_USAGE_SESSIONS_LIMIT = 100;

export interface DecisionCallEventInput {
  feature: DecisionStatFeature;
  provider: DecisionProviderType;
  model: string;
  outcome: DecisionCallOutcome;
  latencyMs: number;
  confidence?: number;
  errorType?: DecisionErrorType;
  errorMessage?: string;
  detail?: string;
  sessionId?: string;
  taskId?: string;
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  estimatedCostUsd?: number;
  usageReported?: boolean;
  timestamp?: number;
}

export interface DecisionCallEvent {
  id: number;
  feature: DecisionStatFeature;
  provider: DecisionProviderType;
  model: string;
  outcome: DecisionCallOutcome;
  latencyMs: number;
  confidence?: number;
  errorType?: DecisionErrorType;
  errorMessage?: string;
  detail?: string;
  sessionId?: string;
  taskId?: string;
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  estimatedCostUsd?: number;
  usageReported?: boolean;
  timestamp: number;
}

export interface DecisionStatsAggregate {
  totalCalls: number;
  successCount: number;
  fallbackCount: number;
  failureCount: number;
  successRate: number;
  totalLatencyMs: number;
  avgLatencyMs: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  usageReportedCalls: number;
  lastSuccessAt?: number;
  lastFallbackAt?: number;
  lastFailureAt?: number;
  lastErrorType?: DecisionErrorType;
  lastErrorMessage?: string;
  lastEventAt?: number;
}

export interface DecisionModelStatsBucket extends DecisionStatsAggregate {
  feature: DecisionStatFeature;
  provider: DecisionProviderType;
  model: string;
}

export interface DecisionStatsSnapshot {
  totals: DecisionStatsAggregate;
  byFeature: Record<DecisionStatFeature, DecisionStatsAggregate>;
  byModel: DecisionModelStatsBucket[];
  recentEvents: DecisionCallEvent[];
  recentEventsLimit: number;
  updatedAt: number;
}

export interface DecisionStatsPersistenceAdapter {
  recordDecisionCall(event: DecisionCallEventInput, maxRecentEvents?: number): void;
  getDecisionStats(options?: { recentLimit?: number }): DecisionStatsSnapshot;
  resetDecisionStats(): void;
}

export function createEmptyDecisionStatsAggregate(): DecisionStatsAggregate {
  return {
    totalCalls: 0,
    successCount: 0,
    fallbackCount: 0,
    failureCount: 0,
    successRate: 0,
    totalLatencyMs: 0,
    avgLatencyMs: 0,
    totalInputTokens: 0,
    totalOutputTokens: 0,
    totalTokens: 0,
    estimatedCostUsd: 0,
    usageReportedCalls: 0,
  };
}

export function finalizeDecisionStatsAggregate(
  agg: DecisionStatsAggregate,
): DecisionStatsAggregate {
  const totalCalls = agg.successCount + agg.fallbackCount + agg.failureCount;
  return {
    ...agg,
    totalCalls,
    successRate: totalCalls > 0 ? Number((agg.successCount / totalCalls).toFixed(4)) : 0,
    avgLatencyMs: totalCalls > 0 ? Math.round(agg.totalLatencyMs / totalCalls) : 0,
    totalInputTokens: agg.totalInputTokens ?? 0,
    totalOutputTokens: agg.totalOutputTokens ?? 0,
    totalTokens: agg.totalTokens ?? 0,
    estimatedCostUsd: roundUsd(agg.estimatedCostUsd ?? 0),
    usageReportedCalls: agg.usageReportedCalls ?? 0,
  };
}

export function mergeDecisionStatsAggregate(
  target: DecisionStatsAggregate,
  source: DecisionStatsAggregate,
): void {
  target.successCount += source.successCount;
  target.fallbackCount += source.fallbackCount;
  target.failureCount += source.failureCount;
  target.totalLatencyMs += source.totalLatencyMs;
  target.totalInputTokens = (target.totalInputTokens ?? 0) + (source.totalInputTokens ?? 0);
  target.totalOutputTokens = (target.totalOutputTokens ?? 0) + (source.totalOutputTokens ?? 0);
  target.totalTokens = (target.totalTokens ?? 0) + (source.totalTokens ?? 0);
  target.estimatedCostUsd = roundUsd(
    (target.estimatedCostUsd ?? 0) + (source.estimatedCostUsd ?? 0),
  );
  target.usageReportedCalls =
    (target.usageReportedCalls ?? 0) + (source.usageReportedCalls ?? 0);

  if (
    source.lastSuccessAt !== undefined &&
    (target.lastSuccessAt === undefined || source.lastSuccessAt > target.lastSuccessAt)
  ) {
    target.lastSuccessAt = source.lastSuccessAt;
  }

  if (
    source.lastFallbackAt !== undefined &&
    (target.lastFallbackAt === undefined || source.lastFallbackAt > target.lastFallbackAt)
  ) {
    target.lastFallbackAt = source.lastFallbackAt;
  }

  if (
    source.lastEventAt !== undefined &&
    (target.lastEventAt === undefined || source.lastEventAt > target.lastEventAt)
  ) {
    target.lastEventAt = source.lastEventAt;
  }

  if (
    source.lastFailureAt !== undefined &&
    (target.lastFailureAt === undefined || source.lastFailureAt >= target.lastFailureAt)
  ) {
    target.lastFailureAt = source.lastFailureAt;
    target.lastErrorType = source.lastErrorType;
    target.lastErrorMessage = source.lastErrorMessage;
  }
}

export function buildDecisionStatsSnapshot(
  buckets: DecisionModelStatsBucket[],
  recentEvents: DecisionCallEvent[],
  recentEventsLimit = DEFAULT_DECISION_RECENT_EVENTS_LIMIT,
): DecisionStatsSnapshot {
  const byFeature: Record<DecisionStatFeature, DecisionStatsAggregate> = {
    subagentIntent: createEmptyDecisionStatsAggregate(),
    memoryRerank: createEmptyDecisionStatsAggregate(),
    connectionTest: createEmptyDecisionStatsAggregate(),
  };

  const finalizedBuckets = buckets.map((bucket) => {
    const finalized = finalizeDecisionStatsAggregate(bucket);
    const mergedBucket: DecisionModelStatsBucket = {
      ...finalized,
      feature: bucket.feature,
      provider: bucket.provider,
      model: bucket.model,
    };
    mergeDecisionStatsAggregate(byFeature[bucket.feature], mergedBucket);
    return mergedBucket;
  });

  finalizedBuckets.sort((a, b) => {
    const timeDiff = (b.lastEventAt ?? 0) - (a.lastEventAt ?? 0);
    if (timeDiff !== 0) {
      return timeDiff;
    }
    return b.totalCalls - a.totalCalls;
  });

  const totals = createEmptyDecisionStatsAggregate();
  mergeDecisionStatsAggregate(totals, byFeature.subagentIntent);
  mergeDecisionStatsAggregate(totals, byFeature.memoryRerank);

  return {
    totals: finalizeDecisionStatsAggregate(totals),
    byFeature: {
      subagentIntent: finalizeDecisionStatsAggregate(byFeature.subagentIntent),
      memoryRerank: finalizeDecisionStatsAggregate(byFeature.memoryRerank),
      connectionTest: finalizeDecisionStatsAggregate(byFeature.connectionTest),
    },
    byModel: finalizedBuckets,
    recentEvents,
    recentEventsLimit,
    updatedAt: Date.now(),
  };
}
