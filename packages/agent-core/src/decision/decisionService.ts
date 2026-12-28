import {
  DEFAULT_DECISION_MIN_CONFIDENCE,
  DEFAULT_DECISION_RECENT_EVENTS_LIMIT,
  DEFAULT_DECISION_TIMEOUT_MS,
  MAX_DECISION_RECENT_EVENTS_LIMIT,
  buildDecisionStatsSnapshot,
  createEmptyDecisionStatsAggregate,
  doesDecisionProviderRequireApiKey,
  estimateTokenCostUsd,
  getDecisionProviderPreset,
  isDecisionAuthMode,
  isDecisionProviderType,
  resolveDefaultDecisionAuthMode,
  roundUsd,
  type DecisionAuthMode,
  type DecisionCallEvent,
  type DecisionCallEventInput,
  type DecisionErrorType,
  type DecisionFeatureFlags,
  type DecisionModelConfig,
  type DecisionModelPublicConfig,
  type DecisionModelStatsBucket,
  type DecisionProviderType,
  type DecisionQuestion,
  type DecisionStatsPersistenceAdapter,
  type DecisionStatsSnapshot,
  type DecisionTestResult,
  type DecisionUsage,
  type MemoryItem,
  type SubagentTaskIntent,
} from '@harni/types';
import {
  classifyDecisionError,
  sanitizeDecisionErrorSummary,
  sanitizeDecisionText,
} from './decisionClientHelpers.js';
import {
  GeminiDecisionClient,
  type IDecisionClient,
} from './geminiDecisionClient.js';
import { SystemOneDecisionClient } from './systemOneDecisionClient.js';

export interface DecisionClientFactoryConfig {
  provider: DecisionProviderType;
  apiKey?: string;
  baseURL?: string;
  model?: string;
  timeoutMs?: number;
  authMode?: DecisionAuthMode;
  localOnlyMode?: boolean;
}

export interface DecisionCallContext {
  sessionId?: string;
  taskId?: string;
}

export interface SubagentIntentDecision {
  intent: SubagentTaskIntent;
  confidence: number;
  latencyMs: number;
  usage?: DecisionUsage;
}

export interface MemoryRerankOptions {
  topK?: number;
  minRelevance?: number;
  sessionId?: string;
  taskId?: string;
}

export type DecisionClientFactory = (
  config: DecisionClientFactoryConfig,
) => IDecisionClient;

const MAX_INTENT_INPUT_CHARS = 8000;
const MAX_RERANK_CANDIDATES = 30;
const MAX_MEMORY_CONTENT_CHARS = 300;
const DEFAULT_RERANK_TOP_K = 5;
const DEFAULT_RERANK_MIN_RELEVANCE = 0.35;

const VALID_SUBAGENT_INTENTS: ReadonlySet<string> = new Set<SubagentTaskIntent>([
  'investigation',
  'surgical_edit',
  'implementation',
  'review_testing',
  'general',
]);

const SUBAGENT_INTENT_CRITERIA: Record<SubagentTaskIntent, string> = {
  investigation:
    'Read-only codebase exploration, architecture analysis, tracing execution paths, searching files, or answering questions without modifying files.',
  surgical_edit:
    'Small, localized, or single-line edits such as fixing a typo, renaming a symbol, updating a config value, or tweaking a few lines in a known file.',
  implementation:
    'Building new features, writing new modules, implementing bug fixes, or refactoring multiple components.',
  review_testing:
    'Code review, security or quality audits, writing or running test suites, checking coverage, or verifying behavior.',
  general:
    'Ambiguous, multi-purpose, orchestration, or general tasks that do not clearly fit a single specialized category.',
};

function isSubagentTaskIntent(value: string): value is SubagentTaskIntent {
  return VALID_SUBAGENT_INTENTS.has(value);
}

function confidenceValue(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(0, Math.min(1, value))
    : undefined;
}

function createDefaultDecisionClient(
  config: DecisionClientFactoryConfig,
): IDecisionClient {
  if (config.provider === 'gemini') {
    return new GeminiDecisionClient({
      apiKey: config.apiKey ?? '',
      baseURL: config.baseURL,
      model: config.model,
      timeoutMs: config.timeoutMs,
      localOnlyMode: config.localOnlyMode,
    });
  }
  return new SystemOneDecisionClient({
    provider: config.provider,
    apiKey: config.apiKey,
    baseURL: config.baseURL,
    model: config.model,
    timeoutMs: config.timeoutMs,
    authMode: config.authMode,
    localOnlyMode: config.localOnlyMode,
  });
}

export function createDefaultDecisionModelConfig(
  provider: DecisionProviderType = 'gemini',
): DecisionModelConfig {
  const preset = getDecisionProviderPreset(provider);
  const supportsSharedKey = preset.sharedKeyProvider !== null;
  return {
    enabled: false,
    provider,
    baseURL: preset.defaultBaseURL,
    model: preset.defaultModel,
    authMode: preset.defaultAuthMode,
    useSharedProviderKey: supportsSharedKey,
    useSharedGeminiKey: provider === 'gemini',
    timeoutMs: DEFAULT_DECISION_TIMEOUT_MS,
    minConfidence: DEFAULT_DECISION_MIN_CONFIDENCE,
    features: {
      subagentIntent: true,
      memoryRerank: true,
    },
  };
}

function normalizeDecisionModelConfig(
  input?: Partial<DecisionModelConfig>,
): DecisionModelConfig {
  const provider: DecisionProviderType = isDecisionProviderType(input?.provider)
    ? input.provider
    : 'gemini';
  const preset = getDecisionProviderPreset(provider);
  const defaults = createDefaultDecisionModelConfig(provider);

  const baseURL =
    input?.baseURL !== undefined
      ? input.baseURL.trim() || preset.defaultBaseURL
      : preset.defaultBaseURL;
  const model = input?.model?.trim() || preset.defaultModel;
  const authMode: DecisionAuthMode = isDecisionAuthMode(input?.authMode)
    ? input.authMode
    : resolveDefaultDecisionAuthMode(provider, baseURL);
  const apiKey = input?.apiKey?.trim() || undefined;
  const timeoutMs =
    typeof input?.timeoutMs === 'number' &&
    Number.isFinite(input.timeoutMs) &&
    input.timeoutMs > 0
      ? Math.round(input.timeoutMs)
      : defaults.timeoutMs;
  const minConfidence =
    typeof input?.minConfidence === 'number' &&
    Number.isFinite(input.minConfidence)
      ? Math.max(0, Math.min(1, input.minConfidence))
      : defaults.minConfidence;

  const rawShared =
    input?.useSharedProviderKey !== undefined
      ? Boolean(input.useSharedProviderKey)
      : input?.useSharedGeminiKey !== undefined
        ? Boolean(input.useSharedGeminiKey)
        : preset.sharedKeyProvider !== null;
  const useSharedProviderKey = preset.sharedKeyProvider ? rawShared : false;
  const useSharedGeminiKey = provider === 'gemini' ? useSharedProviderKey : false;

  return {
    enabled: Boolean(input?.enabled),
    provider,
    baseURL,
    model,
    authMode,
    useSharedProviderKey,
    useSharedGeminiKey,
    ...(apiKey ? { apiKey } : {}),
    timeoutMs,
    minConfidence,
    features: {
      subagentIntent:
        input?.features?.subagentIntent ?? defaults.features.subagentIntent,
      memoryRerank:
        input?.features?.memoryRerank ?? defaults.features.memoryRerank,
    },
  };
}

export class DecisionService {
  private config: DecisionModelConfig;
  private blockedByLocalOnly: boolean;
  private localOnlyMode: boolean;
  private readonly clientFactory: DecisionClientFactory;
  private statsPersistenceAdapter?: DecisionStatsPersistenceAdapter;
  private onCallRecorded?: (event: DecisionCallEventInput) => void;
  private readonly maxRecentEvents = DEFAULT_DECISION_RECENT_EVENTS_LIMIT;
  private inMemoryBuckets = new Map<string, DecisionModelStatsBucket>();
  private inMemoryEvents: DecisionCallEvent[] = [];
  private inMemoryNextEventId = 1;

  constructor(
    config?: Partial<DecisionModelConfig>,
    clientFactory?: DecisionClientFactory,
    blockedByLocalOnly = false,
  ) {
    this.config = normalizeDecisionModelConfig(config);
    this.blockedByLocalOnly = Boolean(blockedByLocalOnly);
    this.localOnlyMode = Boolean(blockedByLocalOnly);
    this.clientFactory = clientFactory ?? createDefaultDecisionClient;
  }

  public setLocalOnlyMode(enabled: boolean): void {
    this.localOnlyMode = Boolean(enabled);
  }

  public setStatsPersistenceAdapter(adapter?: DecisionStatsPersistenceAdapter): void {
    this.statsPersistenceAdapter = adapter;
  }

  public setOnCallRecorded(
    listener?: (event: DecisionCallEventInput) => void,
  ): void {
    this.onCallRecorded = listener;
  }

  private extractUsageTelemetry(
    provider: DecisionProviderType,
    model: string,
    baseURL: string | undefined,
    usage?: DecisionUsage,
  ): {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    estimatedCostUsd: number;
    usageReported: boolean;
  } {
    const inputTokens =
      usage && Number.isFinite(usage.totalInputTokens) && usage.totalInputTokens > 0
        ? Math.round(usage.totalInputTokens)
        : 0;
    const outputTokens =
      usage && Number.isFinite(usage.totalOutputTokens) && usage.totalOutputTokens > 0
        ? Math.round(usage.totalOutputTokens)
        : 0;
    const rawTotal =
      usage && Number.isFinite(usage.totalTokens) && usage.totalTokens > 0
        ? Math.round(usage.totalTokens)
        : 0;
    const totalTokens = rawTotal > 0 ? rawTotal : inputTokens + outputTokens;
    const usageReported = Boolean(
      usage &&
        (inputTokens > 0 ||
          outputTokens > 0 ||
          totalTokens > 0 ||
          (typeof usage.costUsd === 'number' && Number.isFinite(usage.costUsd))),
    );
    const estimate = estimateTokenCostUsd({
      provider,
      model,
      baseURL,
      inputTokens,
      outputTokens,
      reportedCostUsd: usage?.costUsd,
      layer: 'decision',
    });

    return {
      inputTokens,
      outputTokens,
      totalTokens,
      estimatedCostUsd: estimate.costUsd,
      usageReported,
    };
  }

  private recordInMemory(event: DecisionCallEventInput): void {
    const timestamp = event.timestamp ?? Date.now();
    const latencyMs = Math.max(0, Math.round(event.latencyMs));
    const inputTokens = Math.max(0, Math.round(event.inputTokens ?? 0));
    const outputTokens = Math.max(0, Math.round(event.outputTokens ?? 0));
    const totalTokens = Math.max(0, Math.round(event.totalTokens ?? inputTokens + outputTokens));
    const estimatedCostUsd = roundUsd(event.estimatedCostUsd ?? 0);
    const usageReported = Boolean(event.usageReported);
    const bucketKey = `${event.feature}:${event.provider}:${event.model}`;
    let bucket = this.inMemoryBuckets.get(bucketKey);
    if (!bucket) {
      bucket = {
        ...createEmptyDecisionStatsAggregate(),
        feature: event.feature,
        provider: event.provider,
        model: event.model,
      };
      this.inMemoryBuckets.set(bucketKey, bucket);
    }

    if (event.outcome === 'success') {
      bucket.successCount += 1;
      if (bucket.lastSuccessAt === undefined || timestamp > bucket.lastSuccessAt) {
        bucket.lastSuccessAt = timestamp;
      }
    } else if (event.outcome === 'fallback') {
      bucket.fallbackCount += 1;
      if (bucket.lastFallbackAt === undefined || timestamp > bucket.lastFallbackAt) {
        bucket.lastFallbackAt = timestamp;
      }
    } else {
      bucket.failureCount += 1;
      if (bucket.lastFailureAt === undefined || timestamp >= bucket.lastFailureAt) {
        bucket.lastFailureAt = timestamp;
        bucket.lastErrorType = event.errorType;
        bucket.lastErrorMessage = event.errorMessage;
      }
    }
    bucket.totalLatencyMs += latencyMs;
    bucket.totalInputTokens = (bucket.totalInputTokens ?? 0) + inputTokens;
    bucket.totalOutputTokens = (bucket.totalOutputTokens ?? 0) + outputTokens;
    bucket.totalTokens = (bucket.totalTokens ?? 0) + totalTokens;
    bucket.estimatedCostUsd = roundUsd((bucket.estimatedCostUsd ?? 0) + estimatedCostUsd);
    if (usageReported) {
      bucket.usageReportedCalls = (bucket.usageReportedCalls ?? 0) + 1;
    }
    if (bucket.lastEventAt === undefined || timestamp > bucket.lastEventAt) {
      bucket.lastEventAt = timestamp;
    }

    const recorded: DecisionCallEvent = {
      id: this.inMemoryNextEventId++,
      feature: event.feature,
      provider: event.provider,
      model: event.model,
      outcome: event.outcome,
      latencyMs,
      ...(confidenceValue(event.confidence) !== undefined
        ? { confidence: confidenceValue(event.confidence) }
        : {}),
      ...(event.errorType !== undefined ? { errorType: event.errorType } : {}),
      ...(event.errorMessage !== undefined ? { errorMessage: event.errorMessage } : {}),
      ...(event.detail !== undefined ? { detail: event.detail } : {}),
      ...(event.sessionId !== undefined ? { sessionId: event.sessionId } : {}),
      ...(event.taskId !== undefined ? { taskId: event.taskId } : {}),
      ...(inputTokens > 0 || usageReported ? { inputTokens } : {}),
      ...(outputTokens > 0 || usageReported ? { outputTokens } : {}),
      ...(totalTokens > 0 || usageReported ? { totalTokens } : {}),
      ...(estimatedCostUsd > 0 || usageReported ? { estimatedCostUsd } : {}),
      ...(usageReported ? { usageReported: true } : {}),
      timestamp,
    };

    this.inMemoryEvents.unshift(recorded);
    if (this.inMemoryEvents.length > this.maxRecentEvents) {
      this.inMemoryEvents.length = this.maxRecentEvents;
    }
  }

  public recordCallEvent(event: DecisionCallEventInput): void {
    const timestamp =
      typeof event.timestamp === 'number' && Number.isFinite(event.timestamp)
        ? Math.round(event.timestamp)
        : Date.now();
    const latencyMs =
      typeof event.latencyMs === 'number' && Number.isFinite(event.latencyMs)
        ? Math.max(0, Math.round(event.latencyMs))
        : 0;
    const confidence = confidenceValue(event.confidence);
    const model = event.model?.trim() || 'unknown';
    const errorMessage =
      typeof event.errorMessage === 'string' && event.errorMessage.trim()
        ? sanitizeDecisionText(event.errorMessage)
        : undefined;
    const detail =
      typeof event.detail === 'string' && event.detail.trim()
        ? sanitizeDecisionText(event.detail)
        : undefined;
    const sessionId =
      typeof event.sessionId === 'string' && event.sessionId.trim()
        ? event.sessionId.trim()
        : undefined;
    const taskId =
      typeof event.taskId === 'string' && event.taskId.trim()
        ? event.taskId.trim()
        : undefined;
    const inputTokens =
      typeof event.inputTokens === 'number' &&
      Number.isFinite(event.inputTokens) &&
      event.inputTokens > 0
        ? Math.round(event.inputTokens)
        : 0;
    const outputTokens =
      typeof event.outputTokens === 'number' &&
      Number.isFinite(event.outputTokens) &&
      event.outputTokens > 0
        ? Math.round(event.outputTokens)
        : 0;
    const rawTotal =
      typeof event.totalTokens === 'number' &&
      Number.isFinite(event.totalTokens) &&
      event.totalTokens > 0
        ? Math.round(event.totalTokens)
        : 0;
    const totalTokens = rawTotal > 0 ? rawTotal : inputTokens + outputTokens;
    const usageReported = Boolean(event.usageReported);
    const estimatedCostUsd =
      typeof event.estimatedCostUsd === 'number' &&
      Number.isFinite(event.estimatedCostUsd) &&
      event.estimatedCostUsd >= 0
        ? roundUsd(event.estimatedCostUsd)
        : inputTokens > 0 || outputTokens > 0 || totalTokens > 0
          ? estimateTokenCostUsd({
              provider: event.provider,
              model,
              baseURL:
                event.provider === this.config.provider
                  ? this.config.baseURL
                  : undefined,
              inputTokens,
              outputTokens,
              layer: 'decision',
            }).costUsd
          : 0;

    const sanitized: DecisionCallEventInput = {
      feature: event.feature,
      provider: event.provider,
      model,
      outcome: event.outcome,
      latencyMs,
      ...(confidence !== undefined ? { confidence } : {}),
      ...(event.errorType !== undefined ? { errorType: event.errorType } : {}),
      ...(errorMessage !== undefined ? { errorMessage } : {}),
      ...(detail !== undefined ? { detail } : {}),
      ...(sessionId !== undefined ? { sessionId } : {}),
      ...(taskId !== undefined ? { taskId } : {}),
      inputTokens,
      outputTokens,
      totalTokens,
      estimatedCostUsd,
      usageReported,
      timestamp,
    };

    if (this.statsPersistenceAdapter) {
      try {
        this.statsPersistenceAdapter.recordDecisionCall(sanitized, this.maxRecentEvents);
      } catch (err) {
        console.warn('[DecisionService] Failed to persist decision call stats:', err);
        this.recordInMemory(sanitized);
      }
    } else {
      this.recordInMemory(sanitized);
    }

    if (this.onCallRecorded) {
      try {
        this.onCallRecorded(sanitized);
      } catch (err) {
        console.warn('[DecisionService] onCallRecorded listener threw:', err);
      }
    }
  }

  public getStats(options?: { recentLimit?: number }): DecisionStatsSnapshot {
    const rawLimit = options?.recentLimit;
    const limit =
      typeof rawLimit === 'number' && Number.isFinite(rawLimit)
        ? Math.max(1, Math.min(MAX_DECISION_RECENT_EVENTS_LIMIT, Math.floor(rawLimit)))
        : this.maxRecentEvents;

    if (this.statsPersistenceAdapter) {
      try {
        return this.statsPersistenceAdapter.getDecisionStats({ recentLimit: limit });
      } catch (err) {
        console.warn('[DecisionService] Failed to read persisted decision call stats:', err);
      }
    }

    return buildDecisionStatsSnapshot(
      Array.from(this.inMemoryBuckets.values()).map((b) => ({ ...b })),
      this.inMemoryEvents.slice(0, limit),
      limit,
    );
  }

  public resetStats(): void {
    this.inMemoryBuckets.clear();
    this.inMemoryEvents = [];
    this.inMemoryNextEventId = 1;

    if (this.statsPersistenceAdapter) {
      try {
        this.statsPersistenceAdapter.resetDecisionStats();
      } catch (err) {
        console.warn('[DecisionService] Failed to reset persisted decision call stats:', err);
      }
    }
  }

  public updateConfig(
    config: DecisionModelConfig,
    blockedByLocalOnly = false,
    localOnlyMode?: boolean,
  ): void {
    this.config = normalizeDecisionModelConfig(config);
    this.blockedByLocalOnly = Boolean(blockedByLocalOnly);
    if (localOnlyMode !== undefined) {
      this.localOnlyMode = Boolean(localOnlyMode);
    } else if (blockedByLocalOnly) {
      this.localOnlyMode = true;
    }
  }

  public isAvailable(): boolean {
    if (!this.config.enabled || this.blockedByLocalOnly) {
      return false;
    }
    if (!this.config.model.trim() || !this.config.baseURL.trim()) {
      return false;
    }
    const requiresApiKey = doesDecisionProviderRequireApiKey(
      this.config.provider,
      this.config.baseURL,
      this.config.authMode,
    );
    if (requiresApiKey && !this.config.apiKey?.trim()) {
      return false;
    }
    return true;
  }

  public isFeatureEnabled(feature: keyof DecisionFeatureFlags): boolean {
    return this.isAvailable() && Boolean(this.config.features[feature]);
  }

  public getPublicConfig(meta: {
    hasOwnApiKey: boolean;
    hasSharedGeminiKey?: boolean;
    hasSharedProviderKey?: boolean;
  }): DecisionModelPublicConfig {
    const preset = getDecisionProviderPreset(this.config.provider);
    const authMode =
      this.config.authMode ??
      resolveDefaultDecisionAuthMode(this.config.provider, this.config.baseURL);
    const requiresApiKey = doesDecisionProviderRequireApiKey(
      this.config.provider,
      this.config.baseURL,
      authMode,
    );
    const sharedKeyProvider = preset.sharedKeyProvider;
    const useSharedProviderKey = sharedKeyProvider
      ? Boolean(this.config.useSharedProviderKey ?? this.config.useSharedGeminiKey)
      : false;
    const useSharedGeminiKey =
      this.config.provider === 'gemini' ? useSharedProviderKey : false;
    const hasSharedProviderKey = sharedKeyProvider
      ? Boolean(
          meta.hasSharedProviderKey ??
            (this.config.provider === 'gemini' ? meta.hasSharedGeminiKey : false),
        )
      : false;
    const hasSharedGeminiKey =
      this.config.provider === 'gemini'
        ? Boolean(meta.hasSharedGeminiKey ?? hasSharedProviderKey)
        : Boolean(meta.hasSharedGeminiKey ?? false);

    return {
      enabled: this.config.enabled,
      provider: this.config.provider,
      baseURL: this.config.baseURL,
      model: this.config.model,
      authMode,
      useSharedProviderKey,
      useSharedGeminiKey,
      sharedKeyProvider,
      hasOwnApiKey: meta.hasOwnApiKey,
      hasSharedProviderKey,
      hasSharedGeminiKey,
      requiresApiKey,
      effectiveAvailable: this.isAvailable(),
      blockedByLocalOnly: this.blockedByLocalOnly,
      timeoutMs: this.config.timeoutMs,
      minConfidence: this.config.minConfidence,
      features: { ...this.config.features },
    };
  }

  private createClient(override?: {
    provider?: DecisionProviderType;
    authMode?: DecisionAuthMode;
    apiKey?: string;
    baseURL?: string;
    model?: string;
    timeoutMs?: number;
  }): IDecisionClient {
    const provider = override?.provider ?? this.config.provider;
    const preset = getDecisionProviderPreset(provider);
    const isSameProvider = provider === this.config.provider;
    const baseURL = (
      override?.baseURL ?? (isSameProvider ? this.config.baseURL : preset.defaultBaseURL)
    ).trim();
    const model = (
      override?.model ?? (isSameProvider ? this.config.model : preset.defaultModel)
    ).trim();
    const authMode =
      override?.authMode ??
      (isSameProvider
        ? this.config.authMode ?? resolveDefaultDecisionAuthMode(provider, baseURL)
        : resolveDefaultDecisionAuthMode(provider, baseURL));
    const apiKey = (
      override?.apiKey !== undefined
        ? override.apiKey
        : isSameProvider
          ? this.config.apiKey ?? ''
          : ''
    ).trim();

    return this.clientFactory({
      provider,
      ...(apiKey ? { apiKey } : {}),
      baseURL,
      model,
      timeoutMs: override?.timeoutMs ?? this.config.timeoutMs,
      authMode,
      localOnlyMode: this.localOnlyMode,
    });
  }

  public async classifySubagentIntent(
    taskPrompt: string,
    role?: string,
    signal?: AbortSignal,
    context?: DecisionCallContext,
  ): Promise<SubagentIntentDecision | null> {
    if (!this.isFeatureEnabled('subagentIntent')) {
      return null;
    }

    const trimmedPrompt = (taskPrompt ?? '').trim();
    const trimmedRole = (role ?? '').trim();
    if (!trimmedPrompt && !trimmedRole) {
      return null;
    }

    const rawInput = [
      trimmedRole ? `Role: ${trimmedRole}` : '',
      trimmedPrompt ? `Task Prompt:\n${trimmedPrompt}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');

    const input =
      rawInput.length > MAX_INTENT_INPUT_CHARS
        ? rawInput.slice(0, MAX_INTENT_INPUT_CHARS)
        : rawInput;

    const provider = this.config.provider;
    const model = this.config.model;
    const baseURL = this.config.baseURL;
    const contextMeta = {
      ...(context?.sessionId ? { sessionId: context.sessionId } : {}),
      ...(context?.taskId ? { taskId: context.taskId } : {}),
    };
    const startTime = Date.now();
    try {
      const client = this.createClient();
      const response = await client.decide(
        {
          input,
          questions: {
            intent: {
              type: 'choice',
              instructions:
                'Classify the primary operational intent of this subagent task based on the role and task prompt.',
              criteria: SUBAGENT_INTENT_CRITERIA,
            },
          },
        },
        signal,
      );
      const usageMeta = this.extractUsageTelemetry(
        provider,
        model,
        baseURL,
        response.usage,
      );

      const answer = response.answers.intent;
      if (!answer || answer.type !== 'choice') {
        this.recordCallEvent({
          feature: 'subagentIntent',
          provider,
          model,
          outcome: 'failure',
          latencyMs: response.latencyMs,
          errorType: 'invalid_response',
          errorMessage: 'Missing or invalid choice answer for intent.',
          ...contextMeta,
          ...usageMeta,
        });
        return null;
      }
      if (!isSubagentTaskIntent(answer.choice)) {
        this.recordCallEvent({
          feature: 'subagentIntent',
          provider,
          model,
          outcome: 'failure',
          latencyMs: response.latencyMs,
          errorType: 'invalid_response',
          errorMessage: `Unrecognized subagent intent "${answer.choice}".`,
          ...contextMeta,
          ...usageMeta,
        });
        return null;
      }
      if (answer.confidence < this.config.minConfidence) {
        this.recordCallEvent({
          feature: 'subagentIntent',
          provider,
          model,
          outcome: 'fallback',
          latencyMs: response.latencyMs,
          confidence: answer.confidence,
          detail: `intent=${answer.choice} (${answer.confidence.toFixed(2)} < ${this.config.minConfidence.toFixed(2)})`,
          ...contextMeta,
          ...usageMeta,
        });
        return null;
      }

      this.recordCallEvent({
        feature: 'subagentIntent',
        provider,
        model,
        outcome: 'success',
        latencyMs: response.latencyMs,
        confidence: answer.confidence,
        detail: `intent=${answer.choice}`,
        ...contextMeta,
        ...usageMeta,
      });

      return {
        intent: answer.choice,
        confidence: answer.confidence,
        latencyMs: response.latencyMs,
        ...(response.usage ? { usage: response.usage } : {}),
      };
    } catch (err: unknown) {
      this.recordCallEvent({
        feature: 'subagentIntent',
        provider,
        model,
        outcome: 'failure',
        latencyMs: Math.max(0, Date.now() - startTime),
        errorType: classifyDecisionError(err, signal),
        errorMessage: sanitizeDecisionErrorSummary(err),
        ...contextMeta,
      });
      return null;
    }
  }

  public async rerankMemories(
    query: string,
    candidates: MemoryItem[],
    options?: MemoryRerankOptions,
    signal?: AbortSignal,
  ): Promise<MemoryItem[] | null> {
    if (!this.isFeatureEnabled('memoryRerank')) {
      return null;
    }

    const trimmedQuery = (query ?? '').trim();
    if (!trimmedQuery || candidates.length < 2) {
      return null;
    }

    const cappedCandidates = candidates.slice(0, MAX_RERANK_CANDIDATES);
    const minRelevance =
      typeof options?.minRelevance === 'number' &&
      Number.isFinite(options.minRelevance)
        ? Math.max(0, Math.min(1, options.minRelevance))
        : DEFAULT_RERANK_MIN_RELEVANCE;
    const topK =
      typeof options?.topK === 'number' && Number.isFinite(options.topK)
        ? Math.max(0, Math.floor(options.topK))
        : DEFAULT_RERANK_TOP_K;

    const candidateLines: string[] = [];
    const questions: Record<string, DecisionQuestion> = {};

    for (let i = 0; i < cappedCandidates.length; i++) {
      const item = cappedCandidates[i]!;
      const title = item.title.replace(/\s+/g, ' ').trim();
      const rawContent = item.content.replace(/\s+/g, ' ').trim();
      const content =
        rawContent.length > MAX_MEMORY_CONTENT_CHARS
          ? `${rawContent.slice(0, MAX_MEMORY_CONTENT_CHARS - 3)}...`
          : rawContent;

      const entryLines = [
        `[m_${i}] (${item.category}) ${title}`,
        `Content: ${content}`,
      ];
      if (item.tags.length > 0) {
        entryLines.push(`Tags: ${item.tags.join(', ')}`);
      }
      if (item.relatedFiles.length > 0) {
        entryLines.push(`Files: ${item.relatedFiles.join(', ')}`);
      }
      candidateLines.push(entryLines.join('\n'));

      questions[`m_${i}`] = {
        type: 'noul',
        instructions: `Is memory [m_${i}] directly relevant and useful for handling the user's current request?`,
      };
    }

    const input = [
      `User Request:\n${trimmedQuery}`,
      `Candidate Memories:\n${candidateLines.join('\n\n')}`,
    ].join('\n\n');

    const provider = this.config.provider;
    const model = this.config.model;
    const baseURL = this.config.baseURL;
    const contextMeta = {
      ...(options?.sessionId ? { sessionId: options.sessionId } : {}),
      ...(options?.taskId ? { taskId: options.taskId } : {}),
    };
    const startTime = Date.now();
    try {
      const client = this.createClient();
      const response = await client.decide({ input, questions }, signal);
      const usageMeta = this.extractUsageTelemetry(
        provider,
        model,
        baseURL,
        response.usage,
      );

      let validAnswerCount = 0;
      const scored: Array<{ item: MemoryItem; index: number; prob: number }> =
        [];

      for (let i = 0; i < cappedCandidates.length; i++) {
        const answer = response.answers[`m_${i}`];
        if (!answer || answer.type !== 'noul' || !Number.isFinite(answer.noul)) {
          continue;
        }
        validAnswerCount += 1;
        const prob = Math.max(0, Math.min(1, answer.noul));
        if (prob >= minRelevance) {
          scored.push({
            item: cappedCandidates[i]!,
            index: i,
            prob,
          });
        }
      }

      if (validAnswerCount === 0) {
        this.recordCallEvent({
          feature: 'memoryRerank',
          provider,
          model,
          outcome: 'failure',
          latencyMs: response.latencyMs,
          errorType: 'invalid_response',
          errorMessage: 'No valid noul relevance answers returned for memory reranking.',
          ...contextMeta,
          ...usageMeta,
        });
        return null;
      }

      scored.sort((a, b) => {
        if (b.prob !== a.prob) {
          return b.prob - a.prob;
        }
        return a.index - b.index;
      });

      const result = scored.slice(0, topK).map((entry) => entry.item);
      this.recordCallEvent({
        feature: 'memoryRerank',
        provider,
        model,
        outcome: 'success',
        latencyMs: response.latencyMs,
        detail: `kept ${result.length}/${cappedCandidates.length} candidates`,
        ...contextMeta,
        ...usageMeta,
      });
      return result;
    } catch (err: unknown) {
      this.recordCallEvent({
        feature: 'memoryRerank',
        provider,
        model,
        outcome: 'failure',
        latencyMs: Math.max(0, Date.now() - startTime),
        errorType: classifyDecisionError(err, signal),
        errorMessage: sanitizeDecisionErrorSummary(err),
        ...contextMeta,
      });
      return null;
    }
  }

  public async testConnection(
    override?: {
      provider?: DecisionProviderType;
      authMode?: DecisionAuthMode;
      apiKey?: string;
      baseURL?: string;
      model?: string;
      timeoutMs?: number;
    },
    signal?: AbortSignal,
  ): Promise<DecisionTestResult> {
    const provider = override?.provider ?? this.config.provider;
    const preset = getDecisionProviderPreset(provider);
    const isSameProvider = provider === this.config.provider;
    const apiKey = (
      override?.apiKey !== undefined
        ? override.apiKey
        : isSameProvider
          ? this.config.apiKey ?? ''
          : ''
    ).trim();
    const baseURL = (
      override?.baseURL !== undefined
        ? override.baseURL
        : isSameProvider
          ? this.config.baseURL
          : preset.defaultBaseURL
    ).trim();
    const model = (
      override?.model !== undefined
        ? override.model
        : isSameProvider
          ? this.config.model
          : preset.defaultModel
    ).trim();
    const authMode =
      override?.authMode ??
      (isSameProvider && override?.baseURL === undefined
        ? this.config.authMode ?? resolveDefaultDecisionAuthMode(provider, baseURL)
        : resolveDefaultDecisionAuthMode(provider, baseURL));
    const timeoutMs =
      typeof override?.timeoutMs === 'number' &&
      Number.isFinite(override.timeoutMs) &&
      override.timeoutMs > 0
        ? Math.round(override.timeoutMs)
        : this.config.timeoutMs;
    const requiresApiKey = doesDecisionProviderRequireApiKey(
      provider,
      baseURL,
      authMode,
    );

    if (requiresApiKey && !apiKey) {
      const errorMessage = 'Decision model API key is missing.';
      this.recordCallEvent({
        feature: 'connectionTest',
        provider,
        model: model || preset.defaultModel || 'unknown',
        outcome: 'failure',
        latencyMs: 0,
        errorType: 'config_error',
        errorMessage,
      });
      return {
        ok: false,
        model,
        latencyMs: 0,
        error: errorMessage,
      };
    }
    if (!baseURL) {
      const errorMessage = 'Decision model base URL is missing.';
      this.recordCallEvent({
        feature: 'connectionTest',
        provider,
        model: model || preset.defaultModel || 'unknown',
        outcome: 'failure',
        latencyMs: 0,
        errorType: 'config_error',
        errorMessage,
      });
      return {
        ok: false,
        model,
        latencyMs: 0,
        error: errorMessage,
      };
    }
    if (!model) {
      const errorMessage = 'Decision model name is missing.';
      this.recordCallEvent({
        feature: 'connectionTest',
        provider,
        model: preset.defaultModel || 'unknown',
        outcome: 'failure',
        latencyMs: 0,
        errorType: 'config_error',
        errorMessage,
      });
      return {
        ok: false,
        model,
        latencyMs: 0,
        error: errorMessage,
      };
    }

    const startTime = Date.now();
    try {
      const client = this.createClient({
        provider,
        authMode,
        apiKey,
        baseURL,
        model,
        timeoutMs,
      });
      const response = await client.decide(
        {
          input: 'Health check: 2 + 2 equals 4.',
          questions: {
            probe: {
              type: 'noul',
              instructions: 'Is the statement mathematically correct?',
            },
          },
          model,
        },
        signal,
      );
      const usageMeta = this.extractUsageTelemetry(
        provider,
        model,
        baseURL,
        response.usage,
      );

      if (response.answers.probe?.type !== 'noul') {
        const errorMessage = 'Decision model returned an unexpected probe answer.';
        this.recordCallEvent({
          feature: 'connectionTest',
          provider,
          model,
          outcome: 'failure',
          latencyMs: response.latencyMs,
          errorType: 'invalid_response',
          errorMessage,
          ...usageMeta,
        });
        return {
          ok: false,
          model,
          latencyMs: response.latencyMs,
          error: errorMessage,
        };
      }

      this.recordCallEvent({
        feature: 'connectionTest',
        provider,
        model,
        outcome: 'success',
        latencyMs: response.latencyMs,
        confidence: response.answers.probe.confidence,
        detail: 'probe ok',
        ...usageMeta,
      });

      return {
        ok: true,
        model,
        latencyMs: response.latencyMs,
      };
    } catch (err: unknown) {
      const errorType = classifyDecisionError(err, signal);
      const errorMessage = sanitizeDecisionErrorSummary(err);
      this.recordCallEvent({
        feature: 'connectionTest',
        provider,
        model,
        outcome: 'failure',
        latencyMs: Math.max(0, Date.now() - startTime),
        errorType,
        errorMessage,
      });
      const safeErrorByType: Record<DecisionErrorType, string> = {
        timeout: 'Decision model request timed out',
        aborted: 'Decision model request aborted',
        http_401: 'Decision model authentication failed (HTTP 401 Unauthorized)',
        http_403: 'Decision model access denied (HTTP 403 Forbidden)',
        http_429: 'Decision model rate limit exceeded (HTTP 429 Too Many Requests)',
        http_4xx: 'Decision model client error (HTTP 4xx)',
        http_5xx: 'Decision model server error (HTTP 5xx)',
        unsafe_endpoint: 'Unsafe or invalid decision model endpoint',
        invalid_response: 'Invalid decision model API response',
        config_error: 'Decision model configuration error',
        network: 'Decision model network error',
        local_only_blocked: 'Blocked by Local-Only Mode',
        unknown: 'Decision model connection test failed',
      };
      return {
        ok: false,
        model,
        latencyMs: Math.max(0, Date.now() - startTime),
        error: safeErrorByType[errorType] ?? 'Decision model connection test failed',
      };
    }
  }
}
