import React, { useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  RefreshCw,
  RotateCcw,
  XCircle,
} from 'lucide-react';
import type {
  DecisionCallOutcome,
  DecisionErrorType,
  DecisionStatFeature,
  DecisionStatsSnapshot,
} from '@harni/types';
import { useI18n } from '../../../i18n/useI18n.js';

type EventFilter = 'all' | 'failure' | 'fallback';

interface DecisionModelStatsPanelProps {
  stats: DecisionStatsSnapshot | null;
  isLoading: boolean;
  isResetting: boolean;
  error: string | null;
  onRefresh: () => void;
  onReset: () => void;
}

function formatEventTime(timestamp?: number): string {
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp)) {
    return '';
  }
  try {
    return new Date(timestamp).toLocaleString();
  } catch {
    return '';
  }
}

export const DecisionModelStatsPanel: React.FC<DecisionModelStatsPanelProps> = ({
  stats,
  isLoading,
  isResetting,
  error,
  onRefresh,
  onReset,
}) => {
  const { t } = useI18n();
  const [isDetailsOpen, setIsDetailsOpen] = useState<boolean>(false);
  const [filter, setFilter] = useState<EventFilter>('all');

  const totals = stats?.totals;
  const intentStats = stats?.byFeature.subagentIntent;
  const rerankStats = stats?.byFeature.memoryRerank;
  const testStats = stats?.byFeature.connectionTest;
  const recentEvents = stats?.recentEvents ?? [];

  const hasAnyData = Boolean(
    stats &&
      (stats.totals.totalCalls > 0 ||
        stats.byFeature.connectionTest.totalCalls > 0 ||
        stats.recentEvents.length > 0),
  );

  const failureEventsCount = recentEvents.filter((e) => e.outcome === 'failure').length;
  const fallbackEventsCount = recentEvents.filter((e) => e.outcome === 'fallback').length;
  const filteredEvents =
    filter === 'all'
      ? recentEvents
      : recentEvents.filter((e) => e.outcome === filter);

  const getFeatureShortLabel = (feature: DecisionStatFeature): string => {
    switch (feature) {
      case 'subagentIntent':
        return t('settings.models.decision.stats.featureIntentShort');
      case 'memoryRerank':
        return t('settings.models.decision.stats.featureRerankShort');
      case 'connectionTest':
        return t('settings.models.decision.stats.featureTestShort');
    }
  };

  const getOutcomePillClass = (outcome: DecisionCallOutcome): string => {
    switch (outcome) {
      case 'success':
        return 'border-emerald-200 bg-emerald-50 text-emerald-700';
      case 'fallback':
        return 'border-amber-200 bg-amber-50 text-amber-700';
      case 'failure':
        return 'border-rose-200 bg-rose-50 text-rose-700';
    }
  };

  const getErrorTypeLabel = (errorType: DecisionErrorType): string => {
    return t(`settings.models.decision.stats.errorTypes.${errorType}`);
  };

  const renderLatency = (totalCalls: number, avgLatencyMs: number): string => {
    if (totalCalls <= 0) {
      return t('settings.models.decision.stats.notAvailable');
    }
    return t('settings.models.decision.stats.latencyValue', { ms: avgLatencyMs });
  };

  return (
    <div className="space-y-3 rounded-xl border border-ag-border bg-ag-panel p-3 shadow-soft">
      {/* Header row */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <Activity className="h-3.5 w-3.5 text-ag-blue shrink-0" />
          <span className="text-xs font-medium text-ag-textPrimary">
            {t('settings.models.decision.stats.title')}
          </span>
          {totals && totals.totalCalls > 0 && (
            <>
              <span className="inline-flex items-center rounded-full border border-ag-border bg-ag-sidebar px-2 py-0.5 text-[10px] font-medium text-ag-textMuted">
                {t('settings.models.decision.stats.totalCallsBadge', {
                  count: totals.totalCalls,
                })}
              </span>
              <span className="inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
                {t('settings.models.decision.stats.successRateBadge', {
                  rate: Math.round(totals.successRate * 100),
                })}
              </span>
            </>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={onRefresh}
            disabled={isLoading || isResetting}
            className="inline-flex items-center space-x-1 rounded-lg border border-ag-border bg-white px-2.5 py-1 text-[10.5px] font-medium text-ag-textPrimary hover:bg-ag-sidebar disabled:opacity-50 transition-colors cursor-pointer"
          >
            <RefreshCw className={`h-3 w-3 ${isLoading ? 'animate-spin' : ''}`} />
            <span>{t('settings.models.decision.stats.refreshButton')}</span>
          </button>
          <button
            type="button"
            onClick={onReset}
            disabled={isResetting || !hasAnyData}
            className="inline-flex items-center space-x-1 rounded-lg border border-ag-border bg-white px-2.5 py-1 text-[10.5px] font-medium text-rose-600 hover:bg-rose-50 hover:border-rose-200 disabled:opacity-50 transition-colors cursor-pointer"
          >
            <RotateCcw className="h-3 w-3" />
            <span>
              {isResetting
                ? t('settings.models.decision.stats.resettingButton')
                : t('settings.models.decision.stats.resetButton')}
            </span>
          </button>
        </div>
      </div>

      {/* Error Banner */}
      {error && (
        <div className="flex items-center space-x-2 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] font-medium text-rose-800">
          <XCircle className="h-3.5 w-3.5 text-rose-600 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Body */}
      {!stats || !hasAnyData ? (
        <p className="py-2 text-[11px] text-ag-textMuted">
          {t('settings.models.decision.stats.emptyState')}
        </p>
      ) : (
        <div className="space-y-3">
          {/* 4 KPI Tiles (runtime calls only) */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <div className="rounded-lg border border-emerald-200/80 bg-emerald-50/50 px-2.5 py-2">
              <div className="flex items-center space-x-1 text-[10px] font-medium text-emerald-700">
                <CheckCircle2 className="h-3 w-3 shrink-0" />
                <span>{t('settings.models.decision.stats.metricSuccess')}</span>
              </div>
              <div className="mt-0.5 font-mono text-sm font-semibold text-emerald-800">
                {stats.totals.successCount}
              </div>
            </div>

            <div className="rounded-lg border border-amber-200/80 bg-amber-50/50 px-2.5 py-2">
              <div className="flex items-center space-x-1 text-[10px] font-medium text-amber-700">
                <AlertTriangle className="h-3 w-3 shrink-0" />
                <span>{t('settings.models.decision.stats.metricFallback')}</span>
              </div>
              <div className="mt-0.5 font-mono text-sm font-semibold text-amber-800">
                {stats.totals.fallbackCount}
              </div>
            </div>

            <div className="rounded-lg border border-rose-200/80 bg-rose-50/50 px-2.5 py-2">
              <div className="flex items-center space-x-1 text-[10px] font-medium text-rose-700">
                <XCircle className="h-3 w-3 shrink-0" />
                <span>{t('settings.models.decision.stats.metricFailure')}</span>
              </div>
              <div className="mt-0.5 font-mono text-sm font-semibold text-rose-800">
                {stats.totals.failureCount}
              </div>
            </div>

            <div className="rounded-lg border border-ag-border bg-ag-sidebar/50 px-2.5 py-2">
              <div className="flex items-center space-x-1 text-[10px] font-medium text-ag-textMuted">
                <Clock className="h-3 w-3 shrink-0" />
                <span>{t('settings.models.decision.stats.metricAvgLatency')}</span>
              </div>
              <div className="mt-0.5 font-mono text-sm font-semibold text-ag-textPrimary">
                {renderLatency(stats.totals.totalCalls, stats.totals.avgLatencyMs)}
              </div>
            </div>
          </div>

          {/* Per-feature breakdown */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {intentStats && (
              <div className="rounded-lg border border-ag-border bg-white px-2.5 py-2 space-y-0.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-ag-textPrimary">
                    {t('settings.models.decision.featureSubagentIntent')}
                  </span>
                  <span className="font-mono text-[10px] text-ag-textMuted">
                    {renderLatency(intentStats.totalCalls, intentStats.avgLatencyMs)}
                  </span>
                </div>
                <div className="text-[10.5px] text-ag-textMuted">
                  {t('settings.models.decision.stats.featureSummary', {
                    success: intentStats.successCount,
                    fallback: intentStats.fallbackCount,
                    failure: intentStats.failureCount,
                  })}
                </div>
              </div>
            )}

            {rerankStats && (
              <div className="rounded-lg border border-ag-border bg-white px-2.5 py-2 space-y-0.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-ag-textPrimary">
                    {t('settings.models.decision.featureMemoryRerank')}
                  </span>
                  <span className="font-mono text-[10px] text-ag-textMuted">
                    {renderLatency(rerankStats.totalCalls, rerankStats.avgLatencyMs)}
                  </span>
                </div>
                <div className="text-[10.5px] text-ag-textMuted">
                  {t('settings.models.decision.stats.featureSummary', {
                    success: rerankStats.successCount,
                    fallback: rerankStats.fallbackCount,
                    failure: rerankStats.failureCount,
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Separate note for connection test counts */}
          {testStats && testStats.totalCalls > 0 && (
            <p className="text-[10.5px] text-ag-textMuted">
              {t('settings.models.decision.stats.connectionTestsNote', {
                success: testStats.successCount,
                failure: testStats.failureCount,
              })}
            </p>
          )}

          {/* Latest runtime failure summary */}
          {stats.totals.lastErrorMessage && (
            <div className="rounded-lg border border-rose-200 bg-rose-50/80 px-2.5 py-2 space-y-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <AlertTriangle className="h-3.5 w-3.5 text-rose-600 shrink-0" />
                  <span className="text-[11px] font-semibold text-rose-800">
                    {t('settings.models.decision.stats.latestErrorTitle')}
                  </span>
                  {stats.totals.lastErrorType && (
                    <span className="inline-flex items-center rounded-full border border-rose-300 bg-white px-1.5 py-0.5 text-[10px] font-medium text-rose-700">
                      {getErrorTypeLabel(stats.totals.lastErrorType)}
                    </span>
                  )}
                </div>
                {stats.totals.lastFailureAt && (
                  <span className="text-[10px] text-rose-700">
                    {formatEventTime(stats.totals.lastFailureAt)}
                  </span>
                )}
              </div>
              <p className="break-words font-mono text-[10.5px] text-rose-900 leading-relaxed">
                {stats.totals.lastErrorMessage}
              </p>
            </div>
          )}

          {/* Expandable Recent Call & Error Details */}
          <div className="space-y-2 border-t border-ag-border pt-2">
            <button
              type="button"
              onClick={() => setIsDetailsOpen((prev) => !prev)}
              aria-expanded={isDetailsOpen}
              className="inline-flex items-center space-x-1.5 text-[11px] font-medium text-ag-textMuted hover:text-ag-textPrimary transition-colors cursor-pointer"
            >
              {isDetailsOpen ? (
                <ChevronDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5" />
              )}
              <span>
                {t('settings.models.decision.stats.recentEventsToggle', {
                  count: recentEvents.length,
                })}
              </span>
            </button>

            {isDetailsOpen && (
              <div className="space-y-2">
                {/* Filter buttons */}
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    aria-pressed={filter === 'all'}
                    onClick={() => setFilter('all')}
                    className={`rounded-lg border px-2 py-0.5 text-[10.5px] font-medium transition-colors cursor-pointer ${
                      filter === 'all'
                        ? 'border-ag-blue bg-blue-50 text-ag-blue'
                        : 'border-ag-border bg-white text-ag-textMuted hover:text-ag-textPrimary'
                    }`}
                  >
                    {t('settings.models.decision.stats.filterAll', {
                      count: recentEvents.length,
                    })}
                  </button>
                  <button
                    type="button"
                    aria-pressed={filter === 'failure'}
                    onClick={() => setFilter('failure')}
                    className={`rounded-lg border px-2 py-0.5 text-[10.5px] font-medium transition-colors cursor-pointer ${
                      filter === 'failure'
                        ? 'border-rose-300 bg-rose-50 text-rose-700'
                        : 'border-ag-border bg-white text-ag-textMuted hover:text-ag-textPrimary'
                    }`}
                  >
                    {t('settings.models.decision.stats.filterFailures', {
                      count: failureEventsCount,
                    })}
                  </button>
                  <button
                    type="button"
                    aria-pressed={filter === 'fallback'}
                    onClick={() => setFilter('fallback')}
                    className={`rounded-lg border px-2 py-0.5 text-[10.5px] font-medium transition-colors cursor-pointer ${
                      filter === 'fallback'
                        ? 'border-amber-300 bg-amber-50 text-amber-700'
                        : 'border-ag-border bg-white text-ag-textMuted hover:text-ag-textPrimary'
                    }`}
                  >
                    {t('settings.models.decision.stats.filterFallbacks', {
                      count: fallbackEventsCount,
                    })}
                  </button>
                </div>

                {/* Scrollable events list */}
                {filteredEvents.length === 0 ? (
                  <p className="py-2 text-[11px] text-ag-textMuted">
                    {t('settings.models.decision.stats.recentEventsEmpty')}
                  </p>
                ) : (
                  <div className="max-h-64 overflow-y-auto space-y-1.5 pr-1">
                    {filteredEvents.map((event) => {
                      const hasSecondLine = Boolean(
                        event.errorType || event.errorMessage || event.detail,
                      );
                      return (
                        <div
                          key={event.id}
                          className="rounded-lg border border-ag-border bg-white px-2.5 py-2 space-y-1"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                              <span
                                className={`inline-flex items-center rounded-full border px-1.5 py-0.5 text-[10px] font-semibold ${getOutcomePillClass(
                                  event.outcome,
                                )}`}
                              >
                                {t(`settings.models.decision.stats.outcomes.${event.outcome}`)}
                              </span>
                              <span className="inline-flex items-center rounded-full border border-ag-border bg-ag-sidebar px-1.5 py-0.5 text-[10px] font-medium text-ag-textPrimary">
                                {getFeatureShortLabel(event.feature)}
                              </span>
                              <span className="truncate font-mono text-[10.5px] text-ag-textMuted">
                                {event.provider} / {event.model}
                              </span>
                            </div>

                            <div className="flex items-center gap-2 shrink-0 text-[10px] text-ag-textMuted">
                              <span className="font-mono">
                                {t('settings.models.decision.stats.latencyValue', {
                                  ms: event.latencyMs,
                                })}
                              </span>
                              <span>{formatEventTime(event.timestamp)}</span>
                            </div>
                          </div>

                          {hasSecondLine && (
                            <div className="flex flex-wrap items-center gap-1.5 text-[10.5px]">
                              {event.outcome === 'failure' ? (
                                <>
                                  {event.errorType && (
                                    <span className="inline-flex items-center rounded border border-rose-200 bg-rose-50 px-1.5 py-0.5 text-[9.5px] font-medium text-rose-700">
                                      {getErrorTypeLabel(event.errorType)}
                                    </span>
                                  )}
                                  {event.errorMessage && (
                                    <span className="break-words font-mono text-rose-800">
                                      {event.errorMessage}
                                    </span>
                                  )}
                                </>
                              ) : (
                                event.detail && (
                                  <span className="break-words font-mono text-ag-textMuted">
                                    {event.detail}
                                  </span>
                                )
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
