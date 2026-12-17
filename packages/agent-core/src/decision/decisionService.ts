import {
  DEFAULT_DECISION_BASE_URL,
  DEFAULT_DECISION_MIN_CONFIDENCE,
  DEFAULT_DECISION_MODEL,
  DEFAULT_DECISION_TIMEOUT_MS,
  type DecisionFeatureFlags,
  type DecisionModelConfig,
  type DecisionModelPublicConfig,
  type DecisionQuestion,
  type DecisionTestResult,
  type MemoryItem,
  type SubagentTaskIntent,
} from '@harni/types';
import {
  GeminiDecisionClient,
  type IDecisionClient,
} from './geminiDecisionClient.js';

export interface SubagentIntentDecision {
  intent: SubagentTaskIntent;
  confidence: number;
  latencyMs: number;
}

export interface MemoryRerankOptions {
  topK?: number;
  minRelevance?: number;
}

export type DecisionClientFactory = (config: {
  apiKey: string;
  baseURL?: string;
  model?: string;
  timeoutMs?: number;
}) => IDecisionClient;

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

export function createDefaultDecisionModelConfig(): DecisionModelConfig {
  return {
    enabled: false,
    provider: 'gemini',
    baseURL: DEFAULT_DECISION_BASE_URL,
    model: DEFAULT_DECISION_MODEL,
    useSharedGeminiKey: true,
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
  const defaults = createDefaultDecisionModelConfig();
  const baseURL = input?.baseURL?.trim() || defaults.baseURL;
  const model = input?.model?.trim() || defaults.model;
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

  return {
    enabled: Boolean(input?.enabled),
    provider: 'gemini',
    baseURL,
    model,
    useSharedGeminiKey: input?.useSharedGeminiKey ?? defaults.useSharedGeminiKey,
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
  private readonly clientFactory: DecisionClientFactory;

  constructor(
    config?: Partial<DecisionModelConfig>,
    clientFactory?: DecisionClientFactory,
    blockedByLocalOnly = false,
  ) {
    this.config = normalizeDecisionModelConfig(config);
    this.blockedByLocalOnly = Boolean(blockedByLocalOnly);
    this.clientFactory =
      clientFactory ?? ((clientCfg) => new GeminiDecisionClient(clientCfg));
  }

  public updateConfig(
    config: DecisionModelConfig,
    blockedByLocalOnly = false,
  ): void {
    this.config = normalizeDecisionModelConfig(config);
    this.blockedByLocalOnly = Boolean(blockedByLocalOnly);
  }

  public isAvailable(): boolean {
    return (
      this.config.enabled &&
      !this.blockedByLocalOnly &&
      Boolean(this.config.apiKey?.trim()) &&
      Boolean(this.config.model.trim()) &&
      Boolean(this.config.baseURL.trim())
    );
  }

  public isFeatureEnabled(feature: keyof DecisionFeatureFlags): boolean {
    return this.isAvailable() && Boolean(this.config.features[feature]);
  }

  public getPublicConfig(meta: {
    hasOwnApiKey: boolean;
    hasSharedGeminiKey: boolean;
  }): DecisionModelPublicConfig {
    return {
      enabled: this.config.enabled,
      provider: this.config.provider,
      baseURL: this.config.baseURL,
      model: this.config.model,
      useSharedGeminiKey: this.config.useSharedGeminiKey,
      hasOwnApiKey: meta.hasOwnApiKey,
      hasSharedGeminiKey: meta.hasSharedGeminiKey,
      effectiveAvailable: this.isAvailable(),
      blockedByLocalOnly: this.blockedByLocalOnly,
      timeoutMs: this.config.timeoutMs,
      minConfidence: this.config.minConfidence,
      features: { ...this.config.features },
    };
  }

  private createClient(override?: {
    apiKey?: string;
    baseURL?: string;
    model?: string;
    timeoutMs?: number;
  }): IDecisionClient {
    return this.clientFactory({
      apiKey: (override?.apiKey ?? this.config.apiKey ?? '').trim(),
      baseURL: (override?.baseURL ?? this.config.baseURL).trim(),
      model: (override?.model ?? this.config.model).trim(),
      timeoutMs: override?.timeoutMs ?? this.config.timeoutMs,
    });
  }

  public async classifySubagentIntent(
    taskPrompt: string,
    role?: string,
    signal?: AbortSignal,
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

      const answer = response.answers.intent;
      if (!answer || answer.type !== 'choice') {
        return null;
      }
      if (!isSubagentTaskIntent(answer.choice)) {
        return null;
      }
      if (answer.confidence < this.config.minConfidence) {
        return null;
      }

      return {
        intent: answer.choice,
        confidence: answer.confidence,
        latencyMs: response.latencyMs,
      };
    } catch {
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

    try {
      const client = this.createClient();
      const response = await client.decide({ input, questions }, signal);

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
        return null;
      }

      scored.sort((a, b) => {
        if (b.prob !== a.prob) {
          return b.prob - a.prob;
        }
        return a.index - b.index;
      });

      return scored.slice(0, topK).map((entry) => entry.item);
    } catch {
      return null;
    }
  }

  public async testConnection(
    override?: {
      apiKey?: string;
      baseURL?: string;
      model?: string;
      timeoutMs?: number;
    },
    signal?: AbortSignal,
  ): Promise<DecisionTestResult> {
    const apiKey = (override?.apiKey ?? this.config.apiKey ?? '').trim();
    const baseURL = (override?.baseURL ?? this.config.baseURL).trim();
    const model = (override?.model ?? this.config.model).trim();
    const timeoutMs =
      typeof override?.timeoutMs === 'number' &&
      Number.isFinite(override.timeoutMs) &&
      override.timeoutMs > 0
        ? Math.round(override.timeoutMs)
        : this.config.timeoutMs;

    if (!apiKey) {
      return {
        ok: false,
        model,
        latencyMs: 0,
        error: 'Decision model API key is missing.',
      };
    }
    if (!baseURL) {
      return {
        ok: false,
        model,
        latencyMs: 0,
        error: 'Decision model base URL is missing.',
      };
    }
    if (!model) {
      return {
        ok: false,
        model,
        latencyMs: 0,
        error: 'Decision model name is missing.',
      };
    }

    const startTime = Date.now();
    try {
      const client = this.createClient({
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

      if (response.answers.probe?.type !== 'noul') {
        return {
          ok: false,
          model,
          latencyMs: response.latencyMs,
          error: 'Decision model returned an unexpected probe answer.',
        };
      }

      return {
        ok: true,
        model,
        latencyMs: response.latencyMs,
      };
    } catch (err: unknown) {
      return {
        ok: false,
        model,
        latencyMs: Math.max(0, Date.now() - startTime),
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }
}
