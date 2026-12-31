import React, { useEffect } from 'react';
import { AlertTriangle, Coins, Cpu, HelpCircle, Sparkles } from 'lucide-react';
import { useI18n } from '../../i18n/useI18n.js';
import { useAgentStore, useShallow } from '../../store/useAgentStore.js';

function formatResetTime(ms: number): string {
  return new Date(ms).toLocaleString();
}

export const AutomationCostView: React.FC = () => {
  const { t } = useI18n();
  const {
    costOverview,
    conditionOverview,
    runs,
    fetchAutomationCostOverview,
    fetchAutomationConditionOverview,
    fetchFilteredAutomationRuns,
  } = useAgentStore(
    useShallow((s) => ({
      costOverview: s.automationCostOverview,
      conditionOverview: s.automationConditionOverview,
      runs: s.automationRunsFiltered,
      fetchAutomationCostOverview: s.fetchAutomationCostOverview,
      fetchAutomationConditionOverview: s.fetchAutomationConditionOverview,
      fetchFilteredAutomationRuns: s.fetchFilteredAutomationRuns,
    })),
  );

  useEffect(() => {
    void fetchAutomationCostOverview();
    void fetchAutomationConditionOverview();
    void fetchFilteredAutomationRuns({ limit: 40 });
  }, [
    fetchAutomationCostOverview,
    fetchAutomationConditionOverview,
    fetchFilteredAutomationRuns,
  ]);

  const totals = costOverview?.totals;
  const conditionTotals = conditionOverview?.totals;

  return (
    <div data-testid="automation-cost-view" className="flex-1 overflow-y-auto p-4 pr-7 sm:p-5 sm:pr-9 space-y-5">
      <div className="min-w-0">
        <h2 className="flex items-center gap-2 text-sm font-bold text-ag-textPrimary">
          <Coins className="h-4 w-4 text-ag-primary shrink-0" />
          <span>{t('automations.cost.heading')}</span>
        </h2>
        <p className="mt-1 text-xs text-ag-textMuted">{t('automations.cost.subtitle')}</p>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <div className="rounded-xl border border-ag-border bg-ag-panel p-3 min-w-0">
          <div className="text-[11px] text-ag-textMuted">{t('automations.cost.totalMeasuredTokens')}</div>
          <div className="mt-1 font-mono text-base font-bold text-ag-textPrimary">
            {(totals?.combinedMeasuredTokens ?? 0).toLocaleString()}
          </div>
          <div className="font-mono text-[11px] text-ag-textSecondary">
            ${(totals?.combinedMeasuredCostUsd ?? 0).toFixed(4)}
          </div>
        </div>

        <div className="rounded-xl border border-ag-border bg-ag-panel p-3 min-w-0">
          <div className="flex items-center gap-1 text-[11px] text-ag-textMuted">
            <Cpu className="h-3.5 w-3.5 shrink-0 text-sky-500" />
            <span className="truncate">{t('automations.cost.productionMeasured')}</span>
          </div>
          <div className="mt-1 font-mono text-base font-bold text-ag-textPrimary">
            {(totals?.productionMeasuredTokens ?? 0).toLocaleString()}
          </div>
          <div className="font-mono text-[11px] text-ag-textSecondary">
            ${(totals?.productionMeasuredCostUsd ?? 0).toFixed(4)}
          </div>
        </div>

        <div className="rounded-xl border border-ag-border bg-ag-panel p-3 min-w-0">
          <div className="flex items-center gap-1 text-[11px] text-ag-textMuted">
            <Sparkles className="h-3.5 w-3.5 shrink-0 text-indigo-500" />
            <span className="truncate">{t('automations.cost.decisionMeasured')}</span>
          </div>
          <div className="mt-1 font-mono text-base font-bold text-ag-textPrimary">
            {(totals?.decisionMeasuredTokens ?? 0).toLocaleString()}
          </div>
          <div className="font-mono text-[11px] text-ag-textSecondary">
            ${(totals?.decisionMeasuredCostUsd ?? 0).toFixed(4)} ·{' '}
            {totals?.decisionMeasuredCalls ?? 0}/{totals?.decisionTotalCalls ?? 0}{' '}
            {t('automations.cost.callsSuffix')}
          </div>
        </div>

        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 min-w-0">
          <div className="flex items-center gap-1 text-[11px] text-amber-800 dark:text-amber-300">
            <HelpCircle className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{t('automations.cost.unmeasuredRuns')}</span>
          </div>
          <div
            data-testid="cost-unmeasured-runs-count"
            className="mt-1 font-mono text-base font-bold text-amber-900 dark:text-amber-200"
          >
            {totals?.unmeasuredRuns ?? 0}
          </div>
          <div className="text-[10px] text-amber-800/80 dark:text-amber-300/80">
            {t('automations.badges.unmeasured')}
          </div>
        </div>

        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 min-w-0 col-span-2 lg:col-span-1">
          <div className="flex items-center gap-1 text-[11px] text-rose-700 dark:text-rose-300">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{t('automations.cost.overBudgetCount')}</span>
          </div>
          <div className="mt-1 font-mono text-base font-bold text-rose-700 dark:text-rose-200">
            {totals?.overBudgetCount ?? 0}
          </div>
        </div>
      </div>

      {/* Conditional Gate Savings Banner */}
      {conditionTotals && conditionTotals.evaluatedCount > 0 && (
        <div
          data-testid="cost-condition-savings-banner"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-indigo-500/30 bg-indigo-500/10 px-4 py-2.5 text-xs text-indigo-900 dark:text-indigo-200"
        >
          <div className="flex items-center gap-2 min-w-0">
            <Sparkles className="h-4 w-4 shrink-0 text-indigo-500" />
            <span className="break-words">
              {t('automations.condition.savingsVsCostBanner', {
                skipped: conditionTotals.skippedCount,
                rate: conditionTotals.skipRatePct.toFixed(1),
                saved: conditionTotals.estimatedSavedCostUsd.toFixed(4),
                spent: conditionTotals.decisionCostSpent.toFixed(4),
              })}
            </span>
          </div>
          <span className="font-mono text-[11px] shrink-0">
            {(conditionTotals.estimatedSavedTokens ?? 0).toLocaleString()} tok saved
          </span>
        </div>
      )}

      {/* Per-Automation Monthly Progress */}
      <div className="space-y-3">
        {!costOverview || costOverview.automations.length === 0 ? (
          <div className="rounded-xl border border-dashed border-ag-border bg-ag-panel p-6 text-center text-xs text-ag-textMuted">
            {t('automations.empty.noCostData')}
          </div>
        ) : (
          costOverview.automations.map((item) => {
            const pct = Math.max(item.tokenUtilizationPct, item.costUtilizationPct);
            const barWidth = Math.min(100, pct);
            return (
              <div
                key={item.automationId}
                data-testid={`cost-card-${item.automationId}`}
                className="rounded-xl border border-ag-border bg-ag-panel p-4 space-y-2.5 min-w-0"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-ag-textPrimary">
                        {item.automationName}
                      </span>
                      <span className="rounded bg-ag-sidebar px-1.5 py-0.5 font-mono text-[10px] text-ag-textMuted">
                        {item.monthKey} · {item.timezone}
                      </span>
                      {item.isOverBudget && (
                        <span className="rounded-full border border-rose-500/40 bg-rose-500/15 px-2 py-0.5 text-[10px] font-semibold text-rose-700 dark:text-rose-300">
                          {t('automations.badges.overBudget')}
                        </span>
                      )}
                      {item.unmeasuredRuns > 0 && (
                        <span className="rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-800 dark:text-amber-300">
                          {t('automations.badges.unmeasured')} ({item.unmeasuredRuns})
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 text-[11px] text-ag-textMuted">
                      {t('automations.cost.resetRule')}: {formatResetTime(item.nextResetAt)}
                    </div>
                  </div>
                  <div className="text-right font-mono text-[11px] text-ag-textPrimary shrink-0">
                    <div>
                      {item.combinedMeasuredTokens.toLocaleString()} /{' '}
                      {item.monthlyMaxTokens.toLocaleString()} tok
                    </div>
                    <div className="text-ag-textSecondary">
                      ${item.combinedMeasuredCostUsd.toFixed(4)} / $
                      {item.monthlyMaxCostUsd.toFixed(2)}
                    </div>
                  </div>
                </div>

                <div className="h-2 w-full overflow-hidden rounded-full bg-ag-sidebar">
                  <div
                    className={`h-full transition-all ${
                      item.isOverBudget
                        ? 'bg-rose-500'
                        : pct >= 80
                          ? 'bg-amber-500'
                          : 'bg-emerald-500'
                    }`}
                    style={{ width: `${barWidth}%` }}
                  />
                </div>

                <div className="grid grid-cols-1 gap-2 text-[11px] sm:grid-cols-2">
                  <div className="rounded-lg border border-ag-border bg-ag-bg px-3 py-2 flex items-center justify-between gap-2">
                    <span className="text-ag-textSecondary">
                      {t('automations.details.productionLayerLabel')}
                    </span>
                    <span className="font-mono text-ag-textPrimary">
                      {item.production.measuredRuns === 0 && item.production.unmeasuredRuns > 0
                        ? t('automations.badges.unmeasured')
                        : `${item.production.measuredTokens.toLocaleString()} tok · $${item.production.measuredCostUsd.toFixed(4)}`}
                    </span>
                  </div>
                  <div className="rounded-lg border border-ag-border bg-ag-bg px-3 py-2 flex items-center justify-between gap-2">
                    <span className="text-ag-textSecondary">
                      {t('automations.details.decisionLayerLabel')}
                    </span>
                    <span className="font-mono text-ag-textPrimary">
                      {item.decision.totalCalls === 0
                        ? t('automations.badges.notInvoked')
                        : item.decision.measuredCalls === 0
                          ? t('automations.badges.unmeasured')
                          : `${item.decision.measuredTokens.toLocaleString()} tok · $${item.decision.measuredCostUsd.toFixed(4)} (${item.decision.measuredCalls}/${item.decision.totalCalls})`}
                    </span>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Per-Run Dual-Layer Telemetry Table */}
      <div className="rounded-xl border border-ag-border bg-ag-panel p-4 space-y-3 min-w-0">
        <h3 className="text-xs font-semibold text-ag-textPrimary">
          {t('automations.cost.usageTableHeading')}
        </h3>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[540px] text-left text-[11px]">
            <thead className="border-b border-ag-border text-ag-textMuted">
              <tr>
                <th className="py-2 pr-3 font-medium">{t('automations.cost.colRun')}</th>
                <th className="py-2 pr-3 font-medium">{t('automations.cost.colProduction')}</th>
                <th className="py-2 pr-3 font-medium">{t('automations.cost.colDecision')}</th>
                <th className="py-2 font-medium">{t('automations.cost.colStatus')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-ag-border/60 font-mono">
              {runs.map((r) => {
                const prod = r.layerUsage?.production;
                const dec = r.layerUsage?.decision;
                return (
                  <tr key={r.id}>
                    <td className="py-2 pr-3">
                      <div className="font-sans font-medium text-ag-textPrimary">{r.automationName}</div>
                      <div className="text-[10px] text-ag-textMuted">{r.id}</div>
                    </td>
                    <td className="py-2 pr-3">
                      {!prod || prod.status === 'unmeasured' ? (
                        <span
                          title={t('automations.cost.unmeasuredHint')}
                          className="rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[10px] text-amber-800 dark:text-amber-300"
                        >
                          {t('automations.badges.unmeasured')}
                        </span>
                      ) : prod.status === 'not_invoked' ? (
                        <span className="text-ag-textMuted">{t('automations.badges.notInvoked')}</span>
                      ) : (
                        <span>
                          {(prod.totalTokens ?? 0).toLocaleString()} tok ·{' '}
                          {prod.costStatus === 'measured'
                            ? `$${(prod.costUsd ?? 0).toFixed(4)}`
                            : t('automations.badges.unmeasured')}
                        </span>
                      )}
                    </td>
                    <td className="py-2 pr-3">
                      {!dec || dec.status === 'not_invoked' ? (
                        <span className="text-ag-textMuted">{t('automations.badges.notInvoked')}</span>
                      ) : dec.status === 'unmeasured' ? (
                        <span
                          title={t('automations.cost.unmeasuredHint')}
                          className="rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[10px] text-amber-800 dark:text-amber-300"
                        >
                          {t('automations.badges.unmeasured')} ({dec.calls ?? 0})
                        </span>
                      ) : (
                        <span>
                          {(dec.totalTokens ?? 0).toLocaleString()} tok ·{' '}
                          {dec.costStatus === 'measured'
                            ? `$${(dec.costUsd ?? 0).toFixed(4)}`
                            : t('automations.badges.unmeasured')}
                        </span>
                      )}
                    </td>
                    <td className="py-2 font-sans text-ag-textSecondary">
                      {t(`automations.status.${r.status}` as 'automations.status.succeeded')}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
