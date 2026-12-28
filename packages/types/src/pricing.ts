import { isLocalUrl } from './localOnly.js';

export interface ModelTokenPricing {
  inputPerMillion: number;
  outputPerMillion: number;
  cacheReadPerMillion?: number;
  cacheWritePerMillion?: number;
}

export type CostPricingSource =
  | 'provider_reported'
  | 'catalog'
  | 'local_free'
  | 'unknown';

export interface TokenCostEstimate {
  costUsd: number;
  source: CostPricingSource;
  priced: boolean;
  pricing?: ModelTokenPricing;
}

const LOCAL_FREE_PROVIDERS: ReadonlySet<string> = new Set([
  'ollama',
  'lmstudio',
  'vllm',
]);

const LOCAL_FREE_PRICING: ModelTokenPricing = {
  inputPerMillion: 0,
  outputPerMillion: 0,
};

export function roundUsd(value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    return 0;
  }
  return Math.round(value * 1e8) / 1e8;
}

export function roundShare(value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    return 0;
  }
  if (value >= 1) {
    return 1;
  }
  return Math.round(value * 1e4) / 1e4;
}

interface PricingPatternEntry {
  match: (normalizedModel: string) => boolean;
  pricing: ModelTokenPricing;
}

const DECISION_PRICING_CATALOG: readonly PricingPatternEntry[] = [
  {
    match: (m) => m.includes('gemini-decision'),
    pricing: { inputPerMillion: 0.1, outputPerMillion: 0.4 },
  },
  {
    match: (m) => m.startsWith('jev') || m.includes('/jev'),
    pricing: { inputPerMillion: 0.1, outputPerMillion: 0.1 },
  },
  {
    match: (m) => m === 'd1' || m.startsWith('d1-') || m.includes('liquid'),
    pricing: { inputPerMillion: 0.1, outputPerMillion: 0.1 },
  },
  {
    match: (m) => m.includes('microsoft-decision'),
    pricing: { inputPerMillion: 0.15, outputPerMillion: 0.15 },
  },
  {
    match: (m) => m.includes('sage'),
    pricing: { inputPerMillion: 0.12, outputPerMillion: 0.12 },
  },
];

const PRODUCTION_PRICING_CATALOG: readonly PricingPatternEntry[] = [
  // Anthropic Claude
  {
    match: (m) =>
      m.startsWith('claude-opus-4') ||
      m.startsWith('claude-opus-5') ||
      m.startsWith('claude-3-opus'),
    pricing: {
      inputPerMillion: 15,
      outputPerMillion: 75,
      cacheReadPerMillion: 1.5,
      cacheWritePerMillion: 18.75,
    },
  },
  {
    match: (m) =>
      m.startsWith('claude-sonnet-') ||
      m.startsWith('claude-3-7-sonnet') ||
      m.startsWith('claude-3-5-sonnet') ||
      m.startsWith('claude-3.5-sonnet') ||
      m.startsWith('claude-fable'),
    pricing: {
      inputPerMillion: 3,
      outputPerMillion: 15,
      cacheReadPerMillion: 0.3,
      cacheWritePerMillion: 3.75,
    },
  },
  {
    match: (m) =>
      m.startsWith('claude-3-5-haiku') ||
      m.startsWith('claude-3.5-haiku') ||
      m.startsWith('claude-haiku-4'),
    pricing: {
      inputPerMillion: 0.8,
      outputPerMillion: 4,
      cacheReadPerMillion: 0.08,
      cacheWritePerMillion: 1,
    },
  },
  // Google Gemini
  {
    match: (m) =>
      (m.startsWith('gemini-') && m.includes('-pro')) ||
      m.startsWith('gemini-pro-orchestrator'),
    pricing: {
      inputPerMillion: 1.25,
      outputPerMillion: 10,
      cacheReadPerMillion: 0.3125,
    },
  },
  {
    match: (m) =>
      m.startsWith('gemini-3') && m.includes('flash') ||
      m.startsWith('gemini-2.5-flash') ||
      m.startsWith('gemini-2.0-flash'),
    pricing: {
      inputPerMillion: 0.15,
      outputPerMillion: 0.6,
      cacheReadPerMillion: 0.0375,
    },
  },
  {
    match: (m) => m.startsWith('gemini-1.5-flash'),
    pricing: {
      inputPerMillion: 0.075,
      outputPerMillion: 0.3,
    },
  },
  // OpenAI
  {
    match: (m) => m.startsWith('gpt-4.5'),
    pricing: {
      inputPerMillion: 75,
      outputPerMillion: 150,
    },
  },
  {
    match: (m) => m.startsWith('gpt-5'),
    pricing: {
      inputPerMillion: 2.5,
      outputPerMillion: 10,
      cacheReadPerMillion: 0.625,
    },
  },
  {
    match: (m) => m.startsWith('gpt-4o-mini'),
    pricing: {
      inputPerMillion: 0.15,
      outputPerMillion: 0.6,
      cacheReadPerMillion: 0.075,
    },
  },
  {
    match: (m) => m.startsWith('gpt-4o') || m.startsWith('gpt-4-turbo'),
    pricing: {
      inputPerMillion: 2.5,
      outputPerMillion: 10,
      cacheReadPerMillion: 1.25,
    },
  },
  {
    match: (m) => m.startsWith('o3-mini') || m.startsWith('o1-mini'),
    pricing: {
      inputPerMillion: 1.1,
      outputPerMillion: 4.4,
      cacheReadPerMillion: 0.55,
    },
  },
  {
    match: (m) => m.startsWith('o1') || m.startsWith('o3'),
    pricing: {
      inputPerMillion: 15,
      outputPerMillion: 60,
    },
  },
  {
    match: (m) => m.startsWith('gpt-oss-120b'),
    pricing: {
      inputPerMillion: 0.15,
      outputPerMillion: 0.6,
    },
  },
  // DeepSeek
  {
    match: (m) => m === 'deepseek-reasoner' || m.startsWith('deepseek-r1'),
    pricing: {
      inputPerMillion: 0.55,
      outputPerMillion: 2.19,
      cacheReadPerMillion: 0.14,
    },
  },
  {
    match: (m) =>
      m === 'deepseek-chat' ||
      m.startsWith('deepseek-v3') ||
      m.startsWith('deepseek-v4'),
    pricing: {
      inputPerMillion: 0.27,
      outputPerMillion: 1.1,
      cacheReadPerMillion: 0.07,
    },
  },
  // Other popular models
  {
    match: (m) => m.startsWith('grok-3'),
    pricing: {
      inputPerMillion: 3,
      outputPerMillion: 15,
    },
  },
  {
    match: (m) => m.startsWith('llama-3.3-70b'),
    pricing: {
      inputPerMillion: 0.59,
      outputPerMillion: 0.79,
    },
  },
  {
    match: (m) => m.startsWith('codestral'),
    pricing: {
      inputPerMillion: 0.3,
      outputPerMillion: 0.9,
    },
  },
  {
    match: (m) => m.includes('qwen'),
    pricing: {
      inputPerMillion: 0.4,
      outputPerMillion: 1.2,
    },
  },
  {
    match: (m) => m.includes('kimi'),
    pricing: {
      inputPerMillion: 0.6,
      outputPerMillion: 2.5,
    },
  },
  {
    match: (m) => m.includes('glm'),
    pricing: {
      inputPerMillion: 0.5,
      outputPerMillion: 2,
    },
  },
  {
    match: (m) => m.includes('minimax'),
    pricing: {
      inputPerMillion: 0.4,
      outputPerMillion: 1.6,
    },
  },
];

function normalizeModelForPricing(rawModel: string): string {
  let normalized = (rawModel ?? '').trim().toLowerCase();
  if (!normalized) {
    return '';
  }
  normalized = normalized.replace(/:acp$/i, '');
  if (
    normalized !== 'gpt-oss-120b-medium' &&
    !/^gemini-pro-orchestrator-/i.test(normalized)
  ) {
    normalized = normalized.replace(/-(low|medium|high|xhigh)$/i, '');
  }
  return normalized;
}

function findCatalogPricing(
  normalizedModel: string,
  layer?: 'decision' | 'production',
): ModelTokenPricing | undefined {
  if (!normalizedModel) {
    return undefined;
  }
  const candidates = [normalizedModel];
  const slashIdx = normalizedModel.lastIndexOf('/');
  if (slashIdx >= 0 && slashIdx < normalizedModel.length - 1) {
    candidates.push(normalizedModel.slice(slashIdx + 1));
  }

  const orderedCatalogs =
    layer === 'decision'
      ? [DECISION_PRICING_CATALOG, PRODUCTION_PRICING_CATALOG]
      : layer === 'production'
        ? [PRODUCTION_PRICING_CATALOG, DECISION_PRICING_CATALOG]
        : [DECISION_PRICING_CATALOG, PRODUCTION_PRICING_CATALOG];

  for (const catalog of orderedCatalogs) {
    for (const candidate of candidates) {
      for (const entry of catalog) {
        if (entry.match(candidate)) {
          return entry.pricing;
        }
      }
    }
  }
  return undefined;
}

export function resolveModelTokenPricing(
  provider: string,
  model: string,
  options?: { baseURL?: string; layer?: 'decision' | 'production' },
): { pricing?: ModelTokenPricing; source: CostPricingSource } {
  const normalizedProvider = (provider ?? '').trim().toLowerCase();
  const baseURL = options?.baseURL?.trim();

  if (
    LOCAL_FREE_PROVIDERS.has(normalizedProvider) ||
    (normalizedProvider === 'custom' && Boolean(baseURL && isLocalUrl(baseURL)))
  ) {
    return {
      source: 'local_free',
      pricing: { ...LOCAL_FREE_PRICING },
    };
  }

  const normalizedModel = normalizeModelForPricing(model);
  const catalogPricing = findCatalogPricing(normalizedModel, options?.layer);
  if (catalogPricing) {
    return {
      source: 'catalog',
      pricing: { ...catalogPricing },
    };
  }

  return { source: 'unknown' };
}

export function estimateTokenCostUsd(params: {
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  reportedCostUsd?: number;
  baseURL?: string;
  layer?: 'decision' | 'production';
}): TokenCostEstimate {
  if (
    typeof params.reportedCostUsd === 'number' &&
    Number.isFinite(params.reportedCostUsd) &&
    params.reportedCostUsd >= 0
  ) {
    return {
      costUsd: roundUsd(params.reportedCostUsd),
      source: 'provider_reported',
      priced: true,
    };
  }

  const resolved = resolveModelTokenPricing(params.provider, params.model, {
    baseURL: params.baseURL,
    layer: params.layer,
  });

  if (resolved.source === 'local_free') {
    return {
      costUsd: 0,
      source: 'local_free',
      priced: true,
      pricing: resolved.pricing,
    };
  }

  if (resolved.source === 'catalog' && resolved.pricing) {
    const pricing = resolved.pricing;
    const safeInput =
      Number.isFinite(params.inputTokens) && params.inputTokens > 0
        ? params.inputTokens
        : 0;
    const safeOutput =
      Number.isFinite(params.outputTokens) && params.outputTokens > 0
        ? params.outputTokens
        : 0;
    const safeCacheRead =
      typeof params.cacheReadTokens === 'number' &&
      Number.isFinite(params.cacheReadTokens) &&
      params.cacheReadTokens > 0
        ? params.cacheReadTokens
        : 0;
    const safeCacheWrite =
      typeof params.cacheWriteTokens === 'number' &&
      Number.isFinite(params.cacheWriteTokens) &&
      params.cacheWriteTokens > 0
        ? params.cacheWriteTokens
        : 0;

    let inputCost: number;
    if (
      (safeCacheRead > 0 || safeCacheWrite > 0) &&
      safeCacheRead + safeCacheWrite <= safeInput
    ) {
      const uncachedInput = safeInput - safeCacheRead - safeCacheWrite;
      inputCost =
        uncachedInput * pricing.inputPerMillion +
        safeCacheRead * (pricing.cacheReadPerMillion ?? pricing.inputPerMillion) +
        safeCacheWrite * (pricing.cacheWritePerMillion ?? pricing.inputPerMillion);
    } else {
      inputCost = safeInput * pricing.inputPerMillion;
    }

    const outputCost = safeOutput * pricing.outputPerMillion;
    return {
      costUsd: roundUsd((inputCost + outputCost) / 1_000_000),
      source: 'catalog',
      priced: true,
      pricing,
    };
  }

  return {
    costUsd: 0,
    source: 'unknown',
    priced: false,
  };
}

export function formatCostUsd(
  costUsd: number,
  options?: { priced?: boolean; compact?: boolean },
): string {
  if (!Number.isFinite(costUsd)) {
    return '—';
  }
  if (options?.priced === false && costUsd === 0) {
    return '—';
  }
  if (costUsd <= 0) {
    return '$0.00';
  }
  if (costUsd < 0.0001) {
    return '<$0.0001';
  }
  if (costUsd < 1) {
    return `$${costUsd.toFixed(4)}`;
  }
  return `$${costUsd.toFixed(2)}`;
}
