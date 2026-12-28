import {
  DEFAULT_USAGE_SESSIONS_LIMIT,
  MAX_USAGE_SESSIONS_LIMIT,
  createEmptyDecisionLayerUsage,
  createEmptyLayerTokenCostStats,
  createEmptyTaskUsageBreakdown,
  estimateTokenCostUsd,
  finalizeTaskUsageBreakdown,
  resolveModelTokenPricing,
  roundShare,
  roundUsd,
  type CostPricingSource,
  type DecisionCallEventInput,
  type DecisionLayerUsage,
  type DecisionStatsAggregate,
  type LLMProviderType,
  type SessionUsagePersistenceAdapter,
  type TaskUsageBreakdown,
  type TokenUsage,
  type UsageLayerSummary,
} from '@harni/types';

export interface SessionUsageCounters {
  subagentTokenUsage: TokenUsage;
  mainReportedUsage?: TokenUsage;
  mainUsageReported?: boolean;
  mainTurnsCompleted?: number;
  mainEstimatedCostUsd?: number;
  mainPricingSource?: CostPricingSource;
  subagentEstimatedCostUsd?: number;
  subagentPricingSource?: CostPricingSource;
  decisionUsage?: DecisionLayerUsage;
  lastProviderBaseUrl?: string;
}

export interface BuildSessionUsageBreakdownParams {
  sessionId: string;
  taskId?: string;
  prompt?: string;
  provider: LLMProviderType;
  model: string;
  defaultBaseURL?: string;
  contextTokenUsage: TokenUsage;
  counters: SessionUsageCounters;
}

export interface LiveSessionUsageSnapshot {
  sessionId: string;
  hasTaskState: boolean;
  existingBreakdown?: TaskUsageBreakdown;
  buildBreakdown: () => TaskUsageBreakdown;
}

/**
 * Encapsulates dual-layer (production vs decision) token/cost accounting,
 * session persistence hydration, and cross-session usage aggregation.
 */
export class UsageTrackingService {
  private persistenceAdapter?: SessionUsagePersistenceAdapter;

  public setPersistenceAdapter(adapter?: SessionUsagePersistenceAdapter): void {
    this.persistenceAdapter = adapter;
  }

  public getPersistenceAdapter(): SessionUsagePersistenceAdapter | undefined {
    return this.persistenceAdapter;
  }

  public createEmptyCounters(): SessionUsageCounters {
    return {
      subagentTokenUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      mainReportedUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      mainUsageReported: false,
      mainTurnsCompleted: 0,
      mainEstimatedCostUsd: 0,
      mainPricingSource: undefined,
      subagentEstimatedCostUsd: 0,
      subagentPricingSource: undefined,
      decisionUsage: createEmptyDecisionLayerUsage(),
    };
  }

  public resetSessionCounters(counters: SessionUsageCounters): void {
    counters.subagentTokenUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
    counters.mainReportedUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
    counters.mainUsageReported = false;
    counters.mainTurnsCompleted = 0;
    counters.mainEstimatedCostUsd = 0;
    counters.mainPricingSource = undefined;
    counters.subagentEstimatedCostUsd = 0;
    counters.subagentPricingSource = undefined;
    counters.decisionUsage = createEmptyDecisionLayerUsage();
  }

  public hydrateSessionCounters(counters: SessionUsageCounters, sessionId: string): void {
    this.resetSessionCounters(counters);
    if (!this.persistenceAdapter) {
      return;
    }
    try {
      const persisted = this.persistenceAdapter.getSessionUsage(sessionId);
      if (!persisted) {
        return;
      }
      counters.mainReportedUsage = {
        promptTokens: persisted.production.main.inputTokens || 0,
        completionTokens: persisted.production.main.outputTokens || 0,
        totalTokens: persisted.production.main.totalTokens || 0,
        ...(persisted.production.main.cacheReadTokens
          ? { cacheReadTokens: persisted.production.main.cacheReadTokens }
          : {}),
        ...(persisted.production.main.cacheWriteTokens
          ? { cacheWriteTokens: persisted.production.main.cacheWriteTokens }
          : {}),
      };
      counters.mainUsageReported =
        !persisted.production.main.estimatedTokens &&
        persisted.production.main.totalTokens > 0;
      counters.mainTurnsCompleted = persisted.production.turns || 0;
      counters.mainEstimatedCostUsd = persisted.production.main.estimatedCostUsd || 0;
      counters.mainPricingSource = persisted.production.main.pricingSource;
      counters.subagentTokenUsage = {
        promptTokens: persisted.production.subagents.inputTokens || 0,
        completionTokens: persisted.production.subagents.outputTokens || 0,
        totalTokens: persisted.production.subagents.totalTokens || 0,
        ...(persisted.production.subagents.cacheReadTokens
          ? { cacheReadTokens: persisted.production.subagents.cacheReadTokens }
          : {}),
        ...(persisted.production.subagents.cacheWriteTokens
          ? { cacheWriteTokens: persisted.production.subagents.cacheWriteTokens }
          : {}),
      };
      counters.subagentEstimatedCostUsd = persisted.production.subagents.estimatedCostUsd || 0;
      counters.subagentPricingSource = persisted.production.subagents.pricingSource;
      counters.decisionUsage = {
        ...createEmptyDecisionLayerUsage(),
        ...persisted.decision,
        byFeature: {
          subagentIntent: { ...persisted.decision.byFeature.subagentIntent },
          memoryRerank: { ...persisted.decision.byFeature.memoryRerank },
        },
      };
    } catch (err) {
      console.warn('[UsageTrackingService] Failed to hydrate persisted session usage:', err);
    }
  }

  public recordDecisionCall(
    counters: SessionUsageCounters,
    event: DecisionCallEventInput,
    configuredDecisionProvider: string,
    configuredDecisionBaseURL?: string,
  ): void {
    if (event.feature === 'connectionTest') {
      return;
    }
    if (!counters.decisionUsage) {
      counters.decisionUsage = createEmptyDecisionLayerUsage();
    }
    const dec = counters.decisionUsage;
    const inputTokens = Math.max(0, Math.round(event.inputTokens ?? 0));
    const outputTokens = Math.max(0, Math.round(event.outputTokens ?? 0));
    const totalTokens = Math.max(
      0,
      Math.round(event.totalTokens ?? inputTokens + outputTokens),
    );
    const estimatedCostUsd = roundUsd(event.estimatedCostUsd ?? 0);

    dec.provider = event.provider;
    dec.model = event.model;
    dec.totalCalls += 1;
    if (event.outcome === 'success') {
      dec.successCount += 1;
    } else if (event.outcome === 'fallback') {
      dec.fallbackCount += 1;
    } else {
      dec.failureCount += 1;
    }
    dec.inputTokens += inputTokens;
    dec.outputTokens += outputTokens;
    dec.totalTokens += totalTokens;
    dec.estimatedCostUsd = roundUsd(dec.estimatedCostUsd + estimatedCostUsd);
    if (event.usageReported) {
      dec.usageReportedCalls += 1;
    }
    const featureBucket = dec.byFeature[event.feature];
    featureBucket.calls += 1;
    featureBucket.inputTokens += inputTokens;
    featureBucket.outputTokens += outputTokens;
    featureBucket.totalTokens += totalTokens;
    featureBucket.estimatedCostUsd = roundUsd(
      featureBucket.estimatedCostUsd + estimatedCostUsd,
    );
    dec.pricingSource = resolveModelTokenPricing(event.provider, event.model, {
      baseURL:
        event.provider === configuredDecisionProvider
          ? configuredDecisionBaseURL
          : undefined,
      layer: 'decision',
    }).source;
  }

  public buildSessionUsageBreakdown(
    params: BuildSessionUsageBreakdownParams,
  ): TaskUsageBreakdown {
    const {
      sessionId,
      taskId,
      prompt,
      provider,
      model,
      defaultBaseURL,
      contextTokenUsage,
      counters,
    } = params;
    const baseURL = counters.lastProviderBaseUrl ?? defaultBaseURL;
    const subUsage = counters.subagentTokenUsage || {
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
    };

    const mainReported = Boolean(counters.mainUsageReported);
    const mainSource = mainReported
      ? counters.mainReportedUsage ?? { promptTokens: 0, completionTokens: 0, totalTokens: 0 }
      : contextTokenUsage;
    const mainInput = Math.max(0, mainSource.promptTokens || 0);
    const mainOutput = Math.max(0, mainSource.completionTokens || 0);
    const mainTotal = Math.max(0, mainSource.totalTokens || mainInput + mainOutput);
    const mainCostEstimate = mainReported
      ? {
          costUsd: roundUsd(counters.mainEstimatedCostUsd ?? 0),
          source:
            counters.mainPricingSource ??
            resolveModelTokenPricing(provider, model, {
              baseURL,
              layer: 'production',
            }).source,
        }
      : estimateTokenCostUsd({
          provider,
          model,
          baseURL,
          inputTokens: mainInput,
          outputTokens: mainOutput,
          cacheReadTokens: mainSource.cacheReadTokens,
          cacheWriteTokens: mainSource.cacheWriteTokens,
          layer: 'production',
        });

    const subInput = Math.max(0, subUsage.promptTokens || 0);
    const subOutput = Math.max(0, subUsage.completionTokens || 0);
    const subTotal = Math.max(0, subUsage.totalTokens || subInput + subOutput);
    const subPricingSource =
      counters.subagentPricingSource ??
      (subTotal > 0
        ? resolveModelTokenPricing(provider, model, {
            baseURL,
            layer: 'production',
          }).source
        : undefined);
    const subCostUsd = roundUsd(counters.subagentEstimatedCostUsd ?? 0);

    const decRaw = counters.decisionUsage ?? createEmptyDecisionLayerUsage();
    const decClone: DecisionLayerUsage = {
      ...createEmptyLayerTokenCostStats(),
      ...decRaw,
      byFeature: {
        subagentIntent: { ...decRaw.byFeature.subagentIntent },
        memoryRerank: { ...decRaw.byFeature.memoryRerank },
      },
    };

    const prodPricingSource =
      counters.mainPricingSource ??
      mainCostEstimate.source ??
      subPricingSource;

    const rawTitle = prompt?.trim();
    const title =
      rawTitle && rawTitle.length > 0
        ? rawTitle.length > 48
          ? `${rawTitle.slice(0, 48)}…`
          : rawTitle
        : undefined;

    const breakdown: TaskUsageBreakdown = {
      ...createEmptyTaskUsageBreakdown(sessionId, {
        taskId,
        title,
        provider,
        model,
      }),
      production: {
        provider,
        model,
        inputTokens: mainInput + subInput,
        outputTokens: mainOutput + subOutput,
        totalTokens: mainTotal + subTotal,
        ...(mainSource.cacheReadTokens || subUsage.cacheReadTokens
          ? {
              cacheReadTokens:
                (mainSource.cacheReadTokens || 0) + (subUsage.cacheReadTokens || 0),
            }
          : {}),
        ...(mainSource.cacheWriteTokens || subUsage.cacheWriteTokens
          ? {
              cacheWriteTokens:
                (mainSource.cacheWriteTokens || 0) + (subUsage.cacheWriteTokens || 0),
            }
          : {}),
        estimatedCostUsd: roundUsd(mainCostEstimate.costUsd + subCostUsd),
        estimatedTokens: !mainReported && mainTotal > 0,
        ...(prodPricingSource ? { pricingSource: prodPricingSource } : {}),
        main: {
          inputTokens: mainInput,
          outputTokens: mainOutput,
          totalTokens: mainTotal,
          ...(mainSource.cacheReadTokens ? { cacheReadTokens: mainSource.cacheReadTokens } : {}),
          ...(mainSource.cacheWriteTokens ? { cacheWriteTokens: mainSource.cacheWriteTokens } : {}),
          estimatedCostUsd: mainCostEstimate.costUsd,
          estimatedTokens: !mainReported && mainTotal > 0,
          pricingSource: mainCostEstimate.source,
        },
        subagents: {
          inputTokens: subInput,
          outputTokens: subOutput,
          totalTokens: subTotal,
          ...(subUsage.cacheReadTokens ? { cacheReadTokens: subUsage.cacheReadTokens } : {}),
          ...(subUsage.cacheWriteTokens ? { cacheWriteTokens: subUsage.cacheWriteTokens } : {}),
          estimatedCostUsd: subCostUsd,
          ...(subPricingSource ? { pricingSource: subPricingSource } : {}),
        },
        turns: counters.mainTurnsCompleted ?? 0,
      },
      decision: decClone,
      updatedAt: Date.now(),
    };

    return finalizeTaskUsageBreakdown(breakdown);
  }

  public persistBreakdownIfActive(breakdown: TaskUsageBreakdown): void {
    if (
      !this.persistenceAdapter ||
      !(
        breakdown.combinedTokens > 0 ||
        breakdown.decision.totalCalls > 0 ||
        breakdown.production.turns > 0
      )
    ) {
      return;
    }
    try {
      this.persistenceAdapter.upsertSessionUsage(breakdown);
    } catch (err) {
      console.warn('[UsageTrackingService] Failed to persist session usage breakdown:', err);
    }
  }

  public resetDecisionUsageInSessions(): void {
    try {
      this.persistenceAdapter?.resetDecisionUsageInSessions();
    } catch (err) {
      console.warn('[UsageTrackingService] Failed to reset persisted decision usage in sessions:', err);
    }
  }

  public deleteSessionUsage(sessionId: string): void {
    try {
      this.persistenceAdapter?.deleteSessionUsage(sessionId);
    } catch (err) {
      console.warn('[UsageTrackingService] Failed to delete session usage:', err);
    }
  }

  public clearAllPersistedUsage(): void {
    try {
      this.persistenceAdapter?.clearAllSessionUsage();
    } catch (err) {
      console.warn('[UsageTrackingService] Failed to clear persisted session usage:', err);
    }
  }

  public getUsageLayerSummary(
    liveSessions: Iterable<LiveSessionUsageSnapshot>,
    decisionTotals: DecisionStatsAggregate,
    options?: { limit?: number },
  ): UsageLayerSummary {
    const rawLimit = options?.limit;
    const limit =
      typeof rawLimit === 'number' && Number.isFinite(rawLimit)
        ? Math.max(1, Math.min(MAX_USAGE_SESSIONS_LIMIT, Math.floor(rawLimit)))
        : DEFAULT_USAGE_SESSIONS_LIMIT;

    const mergedBySession = new Map<string, TaskUsageBreakdown>();

    let prodInputTokens = 0;
    let prodOutputTokens = 0;
    let prodTotalTokens = 0;
    let prodMainTokens = 0;
    let prodSubagentTokens = 0;
    let prodEstimatedCostUsd = 0;
    let prodTaskCount = 0;
    let sortedSessions: TaskUsageBreakdown[];

    let useSqlTotals = false;
    if (this.persistenceAdapter?.getProductionUsageTotals) {
      try {
        const dbTotals = this.persistenceAdapter.getProductionUsageTotals();
        prodInputTokens = dbTotals.inputTokens || 0;
        prodOutputTokens = dbTotals.outputTokens || 0;
        prodTotalTokens = dbTotals.totalTokens || 0;
        prodMainTokens = dbTotals.mainTokens || 0;
        prodSubagentTokens = dbTotals.subagentTokens || 0;
        prodEstimatedCostUsd = dbTotals.estimatedCostUsd || 0;
        prodTaskCount = dbTotals.taskCount || 0;
        useSqlTotals = true;
      } catch (err) {
        console.warn('[UsageTrackingService] Failed to aggregate persisted production usage:', err);
      }
    }

    if (useSqlTotals && this.persistenceAdapter) {
      const persistedBySession = new Map<string, TaskUsageBreakdown>();
      try {
        const persistedList = this.persistenceAdapter.listSessionUsage({ limit });
        for (const item of persistedList) {
          const finalized = finalizeTaskUsageBreakdown(item);
          persistedBySession.set(finalized.sessionId, finalized);
          mergedBySession.set(finalized.sessionId, finalized);
        }
      } catch (err) {
        console.warn('[UsageTrackingService] Failed to read persisted session usage:', err);
      }

      const isProdActive = (item: TaskUsageBreakdown) =>
        item.production.totalTokens > 0 || item.production.turns > 0;

      for (const sessionSnap of liveSessions) {
        if (!sessionSnap.hasTaskState) continue;
        const live = finalizeTaskUsageBreakdown(
          sessionSnap.existingBreakdown ?? sessionSnap.buildBreakdown(),
        );
        const hasActivity =
          live.combinedTokens > 0 ||
          live.decision.totalCalls > 0 ||
          live.production.turns > 0;

        let persisted = persistedBySession.get(live.sessionId);
        if (!persisted) {
          try {
            const fetched = this.persistenceAdapter.getSessionUsage(live.sessionId);
            if (fetched) {
              persisted = finalizeTaskUsageBreakdown(fetched);
            }
          } catch (err) {
            console.warn('[UsageTrackingService] Failed to read live session baseline usage:', err);
          }
        }

        if (!persisted || live.updatedAt >= persisted.updatedAt) {
          prodInputTokens += (live.production.inputTokens || 0) - (persisted?.production.inputTokens || 0);
          prodOutputTokens += (live.production.outputTokens || 0) - (persisted?.production.outputTokens || 0);
          prodTotalTokens += (live.production.totalTokens || 0) - (persisted?.production.totalTokens || 0);
          prodMainTokens += (live.production.main.totalTokens || 0) - (persisted?.production.main.totalTokens || 0);
          prodSubagentTokens +=
            (live.production.subagents.totalTokens || 0) -
            (persisted?.production.subagents.totalTokens || 0);
          prodEstimatedCostUsd +=
            (live.production.estimatedCostUsd || 0) -
            (persisted?.production.estimatedCostUsd || 0);
          const liveActive = isProdActive(live);
          const persistedActive = persisted ? isProdActive(persisted) : false;
          if (liveActive && !persistedActive) {
            prodTaskCount += 1;
          } else if (!liveActive && persistedActive) {
            prodTaskCount -= 1;
          }

          if (hasActivity || mergedBySession.has(live.sessionId)) {
            mergedBySession.set(live.sessionId, live);
          }
        }
      }

      prodInputTokens = Math.max(0, prodInputTokens);
      prodOutputTokens = Math.max(0, prodOutputTokens);
      prodTotalTokens = Math.max(0, prodTotalTokens);
      prodMainTokens = Math.max(0, prodMainTokens);
      prodSubagentTokens = Math.max(0, prodSubagentTokens);
      prodTaskCount = Math.max(0, prodTaskCount);
      prodEstimatedCostUsd = roundUsd(Math.max(0, prodEstimatedCostUsd));
      sortedSessions = Array.from(mergedBySession.values()).sort(
        (a, b) => b.updatedAt - a.updatedAt,
      );
    } else {
      if (this.persistenceAdapter) {
        try {
          const persistedList = this.persistenceAdapter.listSessionUsage({
            limit: 500,
          });
          for (const item of persistedList) {
            mergedBySession.set(item.sessionId, finalizeTaskUsageBreakdown(item));
          }
        } catch (err) {
          console.warn('[UsageTrackingService] Failed to read persisted session usage:', err);
        }
      }

      for (const sessionSnap of liveSessions) {
        if (!sessionSnap.hasTaskState) continue;
        const live = sessionSnap.existingBreakdown ?? sessionSnap.buildBreakdown();
        const hasActivity =
          live.combinedTokens > 0 ||
          live.decision.totalCalls > 0 ||
          live.production.turns > 0;
        if (!hasActivity && !mergedBySession.has(live.sessionId)) {
          continue;
        }
        const existing = mergedBySession.get(live.sessionId);
        if (!existing || live.updatedAt >= existing.updatedAt) {
          mergedBySession.set(live.sessionId, finalizeTaskUsageBreakdown(live));
        }
      }

      sortedSessions = Array.from(mergedBySession.values()).sort(
        (a, b) => b.updatedAt - a.updatedAt,
      );

      for (const s of sortedSessions) {
        prodInputTokens += s.production.inputTokens || 0;
        prodOutputTokens += s.production.outputTokens || 0;
        prodTotalTokens += s.production.totalTokens || 0;
        prodMainTokens += s.production.main.totalTokens || 0;
        prodSubagentTokens += s.production.subagents.totalTokens || 0;
        prodEstimatedCostUsd += s.production.estimatedCostUsd || 0;
        if (s.production.totalTokens > 0 || s.production.turns > 0) {
          prodTaskCount += 1;
        }
      }
      prodEstimatedCostUsd = roundUsd(prodEstimatedCostUsd);
    }

    const decCalls = decisionTotals.totalCalls;
    const decInputTokens = decisionTotals.totalInputTokens ?? 0;
    const decOutputTokens = decisionTotals.totalOutputTokens ?? 0;
    const decTotalTokens = decisionTotals.totalTokens ?? 0;
    const decEstimatedCostUsd = roundUsd(decisionTotals.estimatedCostUsd ?? 0);
    const decUsageReportedCalls = decisionTotals.usageReportedCalls ?? 0;

    const combinedTokens = prodTotalTokens + decTotalTokens;
    const combinedEstimatedCostUsd = roundUsd(
      prodEstimatedCostUsd + decEstimatedCostUsd,
    );

    return {
      production: {
        inputTokens: prodInputTokens,
        outputTokens: prodOutputTokens,
        totalTokens: prodTotalTokens,
        mainTokens: prodMainTokens,
        subagentTokens: prodSubagentTokens,
        estimatedCostUsd: prodEstimatedCostUsd,
        taskCount: prodTaskCount,
      },
      decision: {
        calls: decCalls,
        inputTokens: decInputTokens,
        outputTokens: decOutputTokens,
        totalTokens: decTotalTokens,
        estimatedCostUsd: decEstimatedCostUsd,
        usageReportedCalls: decUsageReportedCalls,
      },
      combinedTokens,
      combinedEstimatedCostUsd,
      decisionTokenShare:
        combinedTokens > 0 ? roundShare(decTotalTokens / combinedTokens) : 0,
      decisionCostShare:
        combinedEstimatedCostUsd > 0
          ? roundShare(decEstimatedCostUsd / combinedEstimatedCostUsd)
          : 0,
      bySession: sortedSessions.slice(0, limit),
      updatedAt: Date.now(),
    };
  }
}
