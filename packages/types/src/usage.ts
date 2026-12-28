import type { DecisionProviderType } from './decision.js';
import {
  roundShare,
  roundUsd,
  type CostPricingSource,
} from './pricing.js';

export interface LayerTokenCostStats {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  estimatedCostUsd: number;
  estimatedTokens?: boolean;
  pricingSource?: CostPricingSource;
}

export interface ProductionLayerUsage extends LayerTokenCostStats {
  provider?: string;
  model?: string;
  main: LayerTokenCostStats;
  subagents: LayerTokenCostStats;
  turns: number;
}

export interface DecisionFeatureUsageCounters {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
}

export interface DecisionLayerUsage extends LayerTokenCostStats {
  provider?: DecisionProviderType;
  model?: string;
  totalCalls: number;
  successCount: number;
  fallbackCount: number;
  failureCount: number;
  usageReportedCalls: number;
  byFeature: {
    subagentIntent: DecisionFeatureUsageCounters;
    memoryRerank: DecisionFeatureUsageCounters;
  };
}

export interface TaskUsageBreakdown {
  sessionId: string;
  taskId?: string;
  title?: string;
  production: ProductionLayerUsage;
  decision: DecisionLayerUsage;
  combinedTokens: number;
  combinedEstimatedCostUsd: number;
  decisionTokenShare: number;
  decisionCostShare: number;
  updatedAt: number;
}

export interface UsageLayerSummary {
  production: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    mainTokens: number;
    subagentTokens: number;
    estimatedCostUsd: number;
    taskCount: number;
  };
  decision: {
    calls: number;
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    estimatedCostUsd: number;
    usageReportedCalls: number;
  };
  combinedTokens: number;
  combinedEstimatedCostUsd: number;
  decisionTokenShare: number;
  decisionCostShare: number;
  bySession: TaskUsageBreakdown[];
  updatedAt: number;
}

export interface ProductionUsageAggregate {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  mainTokens: number;
  subagentTokens: number;
  estimatedCostUsd: number;
  taskCount: number;
}

export interface SessionUsagePersistenceAdapter {
  upsertSessionUsage(usage: TaskUsageBreakdown): void;
  getSessionUsage(sessionId: string): TaskUsageBreakdown | null;
  listSessionUsage(options?: { limit?: number }): TaskUsageBreakdown[];
  getProductionUsageTotals?(): ProductionUsageAggregate;
  deleteSessionUsage(sessionId: string): void;
  resetDecisionUsageInSessions(): void;
  clearAllSessionUsage(): void;
}

export function createEmptyLayerTokenCostStats(): LayerTokenCostStats {
  return {
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    estimatedCostUsd: 0,
  };
}

export function createEmptyDecisionFeatureUsageCounters(): DecisionFeatureUsageCounters {
  return {
    calls: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    estimatedCostUsd: 0,
  };
}

export function createEmptyDecisionLayerUsage(): DecisionLayerUsage {
  return {
    ...createEmptyLayerTokenCostStats(),
    totalCalls: 0,
    successCount: 0,
    fallbackCount: 0,
    failureCount: 0,
    usageReportedCalls: 0,
    byFeature: {
      subagentIntent: createEmptyDecisionFeatureUsageCounters(),
      memoryRerank: createEmptyDecisionFeatureUsageCounters(),
    },
  };
}

export function createEmptyTaskUsageBreakdown(
  sessionId: string,
  meta?: {
    taskId?: string;
    title?: string;
    provider?: string;
    model?: string;
  },
): TaskUsageBreakdown {
  return {
    sessionId,
    ...(meta?.taskId ? { taskId: meta.taskId } : {}),
    ...(meta?.title ? { title: meta.title } : {}),
    production: {
      ...createEmptyLayerTokenCostStats(),
      ...(meta?.provider ? { provider: meta.provider } : {}),
      ...(meta?.model ? { model: meta.model } : {}),
      main: createEmptyLayerTokenCostStats(),
      subagents: createEmptyLayerTokenCostStats(),
      turns: 0,
    },
    decision: createEmptyDecisionLayerUsage(),
    combinedTokens: 0,
    combinedEstimatedCostUsd: 0,
    decisionTokenShare: 0,
    decisionCostShare: 0,
    updatedAt: Date.now(),
  };
}

export function finalizeTaskUsageBreakdown(
  breakdown: TaskUsageBreakdown,
): TaskUsageBreakdown {
  const prodTokens = Math.max(0, breakdown.production.totalTokens || 0);
  const decTokens = Math.max(0, breakdown.decision.totalTokens || 0);
  const combinedTokens = prodTokens + decTokens;

  const prodCost = roundUsd(breakdown.production.estimatedCostUsd || 0);
  const decCost = roundUsd(breakdown.decision.estimatedCostUsd || 0);
  const combinedEstimatedCostUsd = roundUsd(prodCost + decCost);

  const decisionTokenShare =
    combinedTokens > 0 ? roundShare(decTokens / combinedTokens) : 0;
  const decisionCostShare =
    combinedEstimatedCostUsd > 0
      ? roundShare(decCost / combinedEstimatedCostUsd)
      : 0;

  return {
    ...breakdown,
    production: {
      ...breakdown.production,
      estimatedCostUsd: prodCost,
      main: {
        ...breakdown.production.main,
        estimatedCostUsd: roundUsd(breakdown.production.main.estimatedCostUsd || 0),
      },
      subagents: {
        ...breakdown.production.subagents,
        estimatedCostUsd: roundUsd(breakdown.production.subagents.estimatedCostUsd || 0),
      },
    },
    decision: {
      ...breakdown.decision,
      estimatedCostUsd: decCost,
      byFeature: {
        subagentIntent: {
          ...breakdown.decision.byFeature.subagentIntent,
          estimatedCostUsd: roundUsd(
            breakdown.decision.byFeature.subagentIntent.estimatedCostUsd || 0,
          ),
        },
        memoryRerank: {
          ...breakdown.decision.byFeature.memoryRerank,
          estimatedCostUsd: roundUsd(
            breakdown.decision.byFeature.memoryRerank.estimatedCostUsd || 0,
          ),
        },
      },
    },
    combinedTokens,
    combinedEstimatedCostUsd,
    decisionTokenShare,
    decisionCostShare,
  };
}
