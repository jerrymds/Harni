import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Check,
  Copy,
  KeyRound,
  RefreshCw,
  Send,
  Server,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash2,
  Zap,
} from 'lucide-react';
import type {
  AutomationEventTriggerKind,
  AutomationTriggerEventOutcome,
} from '@harni/types';
import { useI18n } from '../../i18n/useI18n.js';
import { useAgentStore, useShallow } from '../../store/useAgentStore.js';

function outcomeBadgeClass(outcome: AutomationTriggerEventOutcome): string {
  switch (outcome) {
    case 'triggered':
      return 'border-emerald-500/30 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300';
    case 'gate_skipped':
      return 'border-indigo-500/30 bg-indigo-500/15 text-indigo-700 dark:text-indigo-300';
    case 'deduplicated':
    case 'cooldown_skipped':
      return 'border-amber-500/30 bg-amber-500/15 text-amber-800 dark:text-amber-300';
    case 'signature_failed':
      return 'border-rose-500/40 bg-rose-500/15 text-rose-700 dark:text-rose-300';
    case 'paused_ignored':
    case 'filter_mismatch':
    default:
      return 'border-ag-border bg-ag-sidebar text-ag-textMuted';
  }
}

export const AutomationEventsView: React.FC = () => {
  const { t } = useI18n();
  const {
    automations,
    selectedAutomationId,
    triggerEvents,
    conditionOverview,
    daemonStatus,
    setSelectedAutomationId,
    fetchAutomationTriggerEvents,
    fetchAutomationConditionOverview,
    fetchAutomationDaemonStatus,
    dispatchAutomationEvent,
    setAutomationInboundSecret,
    clearAutomationInboundSecret,
  } = useAgentStore(
    useShallow((s) => ({
      automations: s.automations,
      selectedAutomationId: s.selectedAutomationId,
      triggerEvents: s.automationTriggerEvents,
      conditionOverview: s.automationConditionOverview,
      daemonStatus: s.automationDaemonStatus,
      setSelectedAutomationId: s.setSelectedAutomationId,
      fetchAutomationTriggerEvents: s.fetchAutomationTriggerEvents,
      fetchAutomationConditionOverview: s.fetchAutomationConditionOverview,
      fetchAutomationDaemonStatus: s.fetchAutomationDaemonStatus,
      dispatchAutomationEvent: s.dispatchAutomationEvent,
      setAutomationInboundSecret: s.setAutomationInboundSecret,
      clearAutomationInboundSecret: s.clearAutomationInboundSecret,
    })),
  );

  const selected = useMemo(
    () => automations.find((a) => a.id === selectedAutomationId) ?? automations[0] ?? null,
    [automations, selectedAutomationId],
  );

  const [inboundSecretInput, setInboundSecretInput] = useState('');
  const [isSavingSecret, setIsSavingSecret] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Simulator state
  const [simKind, setSimKind] = useState<AutomationEventTriggerKind>('git_push');
  const [simBranch, setSimBranch] = useState('main');
  const [simFilesText, setSimFilesText] = useState('src/index.ts');
  const [simWorkflow, setSimWorkflow] = useState('ci-checks');
  const [simSummary, setSimSummary] = useState('');
  const [isDispatching, setIsDispatching] = useState(false);

  // Audit filters
  const [filterKind, setFilterKind] = useState<'all' | AutomationEventTriggerKind>('all');
  const [filterOutcome, setFilterOutcome] = useState<'all' | AutomationTriggerEventOutcome>('all');

  useEffect(() => {
    void fetchAutomationConditionOverview();
    void fetchAutomationDaemonStatus();
    void fetchAutomationTriggerEvents({ limit: 50 });
  }, [
    fetchAutomationConditionOverview,
    fetchAutomationDaemonStatus,
    fetchAutomationTriggerEvents,
  ]);

  useEffect(() => {
    void fetchAutomationTriggerEvents({
      ...(filterKind !== 'all' ? { kind: filterKind } : {}),
      ...(filterOutcome !== 'all' ? { outcome: filterOutcome } : {}),
      limit: 50,
    });
  }, [filterKind, filterOutcome, fetchAutomationTriggerEvents]);

  const handleCopy = async (key: string, text: string) => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      }
      setCopiedId(key);
      setTimeout(() => {
        setCopiedId((cur) => (cur === key ? null : cur));
      }, 1500);
    } catch {
      // Non-fatal clipboard fallback
    }
  };

  const handleSaveSecret = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected || !inboundSecretInput.trim()) return;
    setIsSavingSecret(true);
    try {
      const updated = await setAutomationInboundSecret(selected.id, inboundSecretInput.trim());
      if (updated) {
        setInboundSecretInput('');
      }
    } finally {
      setIsSavingSecret(false);
    }
  };

  const handleDispatchEvent = async (kindOverride?: AutomationEventTriggerKind) => {
    const kind = kindOverride ?? simKind;
    setIsDispatching(true);
    try {
      const changedFiles = simFilesText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      await dispatchAutomationEvent({
        kind,
        source: 'web_simulator',
        eventId: `sim-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        ...(selected ? { automationId: selected.id } : {}),
        ...(simBranch.trim() ? { branch: simBranch.trim() } : {}),
        ...(changedFiles.length > 0 ? { changedFiles } : {}),
        ...(kind === 'ci_failure'
          ? {
              ciWorkflow: simWorkflow.trim() || 'unit-tests',
              ciStatus: 'failure',
              ...(simSummary.trim() ? { ciErrorSummary: simSummary.trim() } : {}),
            }
          : {}),
        ...(simSummary.trim() ? { payloadSummary: simSummary.trim() } : {}),
      });
    } finally {
      setIsDispatching(false);
    }
  };

  const inboundEndpointPath = selected
    ? `/api/automations/inbound/${selected.id}`
    : '/api/automations/inbound/<automationId>';

  const totals = conditionOverview?.totals;
  const cliSnippets = [
    'harni daemon start --cwd . --port 4899 --host 127.0.0.1',
    'harni daemon status --format json',
    'harni daemon logs --lines 100',
    'harni daemon stop',
    'harni trigger --kind git_push --branch main --files src/index.ts',
  ];

  return (
    <div
      data-testid="automation-events-view"
      className="flex-1 min-w-0 overflow-y-auto overflow-x-hidden p-4 pr-7 sm:p-5 sm:pr-9 space-y-5"
    >
      {/* Header */}
      <div className="min-w-0">
        <h2 className="flex items-center gap-2 text-sm font-bold text-ag-textPrimary">
          <Zap className="h-4 w-4 text-ag-primary shrink-0" />
          <span className="truncate">{t('automations.events.heading')}</span>
        </h2>
        <p className="mt-1 text-xs text-ag-textMuted break-words">
          {t('automations.events.subtitle')}
        </p>
      </div>

      {/* Section 1: Conditional Gate Observability */}
      <section
        data-testid="condition-observability-section"
        className="rounded-xl border border-ag-border bg-ag-panel p-4 space-y-4 min-w-0"
      >
        <div className="flex items-center justify-between gap-2 min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <Sparkles className="h-4 w-4 text-ag-primary shrink-0" />
            <h3 className="truncate text-xs font-semibold text-ag-textPrimary">
              {t('automations.condition.heading')}
            </h3>
          </div>
          <button
            type="button"
            onClick={() => void fetchAutomationConditionOverview()}
            className="inline-flex items-center gap-1 rounded-md border border-ag-border bg-ag-bg px-2 py-1 text-[11px] text-ag-textSecondary hover:bg-ag-sidebar cursor-pointer shrink-0"
          >
            <RefreshCw className="h-3 w-3" />
            <span>{t('automations.actions.refresh')}</span>
          </button>
        </div>

        {/* KPI Cards */}
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
          <div className="rounded-lg border border-ag-border bg-ag-bg p-2.5 min-w-0">
            <div className="text-[10px] text-ag-textMuted truncate">
              {t('automations.condition.evaluatedCount')}
            </div>
            <div
              data-testid="condition-kpi-evaluated"
              className="mt-1 font-mono text-sm font-bold text-ag-textPrimary"
            >
              {totals?.evaluatedCount ?? 0}
            </div>
          </div>
          <div className="rounded-lg border border-ag-border bg-ag-bg p-2.5 min-w-0">
            <div className="text-[10px] text-ag-textMuted truncate">
              {t('automations.condition.executedCount')}
            </div>
            <div className="mt-1 font-mono text-sm font-bold text-emerald-700 dark:text-emerald-300">
              {totals?.executedCount ?? 0}
            </div>
          </div>
          <div className="rounded-lg border border-indigo-500/30 bg-indigo-500/10 p-2.5 min-w-0">
            <div className="text-[10px] text-indigo-700 dark:text-indigo-300 truncate">
              {t('automations.condition.skippedCount')}
            </div>
            <div
              data-testid="condition-kpi-skipped"
              className="mt-1 font-mono text-sm font-bold text-indigo-800 dark:text-indigo-200"
            >
              {totals?.skippedCount ?? 0}
            </div>
          </div>
          <div className="rounded-lg border border-ag-border bg-ag-bg p-2.5 min-w-0">
            <div className="text-[10px] text-ag-textMuted truncate">
              {t('automations.condition.skipRatePct')}
            </div>
            <div className="mt-1 font-mono text-sm font-bold text-ag-textPrimary">
              {(totals?.skipRatePct ?? 0).toFixed(1)}%
            </div>
          </div>
          <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-2.5 min-w-0">
            <div className="text-[10px] text-emerald-800 dark:text-emerald-300 truncate">
              {t('automations.condition.estimatedSaved')}
            </div>
            <div
              data-testid="condition-kpi-saved-cost"
              className="mt-1 font-mono text-sm font-bold text-emerald-800 dark:text-emerald-200 truncate"
            >
              ${(totals?.estimatedSavedCostUsd ?? 0).toFixed(4)}
            </div>
            <div className="font-mono text-[10px] text-emerald-700/80 dark:text-emerald-300/80 truncate">
              {(totals?.estimatedSavedTokens ?? 0).toLocaleString()} tok
            </div>
          </div>
          <div className="rounded-lg border border-ag-border bg-ag-bg p-2.5 min-w-0">
            <div className="text-[10px] text-ag-textMuted truncate">
              {t('automations.condition.decisionCost')}
            </div>
            <div className="mt-1 font-mono text-sm font-bold text-ag-textPrimary truncate">
              ${(totals?.decisionCostSpent ?? 0).toFixed(4)}
            </div>
            <div className="font-mono text-[10px] text-ag-textMuted truncate">
              {(totals?.decisionTokensSpent ?? 0).toLocaleString()} tok
            </div>
          </div>
        </div>

        {/* Per-automation summary */}
        {conditionOverview && conditionOverview.automations.length > 0 && (
          <div className="space-y-2 min-w-0">
            <div className="text-[11px] font-medium text-ag-textSecondary">
              {t('automations.condition.perAutomationHeading')}
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {conditionOverview.automations.map((stat) => (
                <div
                  key={stat.automationId}
                  className="rounded-lg border border-ag-border bg-ag-bg p-2.5 text-[11px] space-y-1 min-w-0"
                >
                  <div className="flex items-center justify-between gap-2 min-w-0">
                    <span className="truncate font-semibold text-ag-textPrimary">
                      {stat.automationName}
                    </span>
                    <span className="shrink-0 font-mono text-[10px] text-indigo-700 dark:text-indigo-300">
                      {stat.skippedCount}/{stat.evaluatedCount} ({stat.skipRatePct.toFixed(1)}%)
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-1 font-mono text-[10px] text-ag-textMuted">
                    <span>
                      {t('automations.condition.savedLabel')}: ${stat.estimatedSavedCostUsd.toFixed(4)} (
                      {stat.estimatedSavedTokens.toLocaleString()} tok)
                    </span>
                    <span>
                      {t('automations.condition.decisionTokensLabel')}:{' '}
                      {stat.decisionTokensSpent.toLocaleString()} tok
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Recent Gate Decisions */}
        <div className="space-y-2 min-w-0">
          <div className="text-[11px] font-medium text-ag-textSecondary">
            {t('automations.condition.recentDecisionsHeading')}
          </div>
          {!conditionOverview || conditionOverview.recentDecisions.length === 0 ? (
            <p className="text-xs text-ag-textMuted">{t('automations.condition.noDecisions')}</p>
          ) : (
            <div className="space-y-2">
              {conditionOverview.recentDecisions.slice(0, 8).map((item) => {
                const ev = item.evaluation;
                const isSkip = ev.decision === 'skip';
                return (
                  <div
                    key={`${item.runId}-${ev.evaluatedAt}`}
                    data-testid={`gate-decision-${item.runId}`}
                    className={`rounded-lg border p-2.5 text-xs space-y-1 min-w-0 ${
                      isSkip
                        ? 'border-indigo-500/30 bg-indigo-500/10'
                        : 'border-emerald-500/30 bg-emerald-500/10'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                            isSkip
                              ? 'border-indigo-500/40 bg-indigo-500/20 text-indigo-800 dark:text-indigo-200'
                              : 'border-emerald-500/40 bg-emerald-500/20 text-emerald-800 dark:text-emerald-200'
                          }`}
                        >
                          {isSkip
                            ? t('automations.condition.skipBadge')
                            : t('automations.condition.runBadge')}
                        </span>
                        <span className="font-semibold text-ag-textPrimary truncate">
                          {item.automationName}
                        </span>
                        <span className="rounded bg-ag-panel px-1.5 py-0.5 font-mono text-[10px] text-ag-textSecondary">
                          {t(
                            `automations.condition.sources.${ev.decisionSource}` as 'automations.condition.sources.heuristic',
                          )}
                        </span>
                        {ev.confidence !== undefined && (
                          <span className="font-mono text-[10px] text-ag-textMuted">
                            {Math.round(ev.confidence * 100)}%
                          </span>
                        )}
                      </div>
                      <span className="font-mono text-[10px] text-ag-textMuted shrink-0">
                        {new Date(item.startedAt).toLocaleString()}
                      </span>
                    </div>
                    <p className="text-[11px] text-ag-textPrimary break-words">{ev.reason}</p>
                    {isSkip && ev.estimatedSavedCostUsd !== undefined && (
                      <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] text-indigo-800 dark:text-indigo-200">
                        <span>
                          {t('automations.condition.savedLabel')}: $
                          {ev.estimatedSavedCostUsd.toFixed(4)} (
                          {(ev.estimatedSavedTokens ?? 0).toLocaleString()} tok)
                        </span>
                        {ev.savingsMethod && (
                          <span>
                            · {t('automations.condition.savingsMethodLabel')}:{' '}
                            {t(
                              `automations.condition.savingsMethods.${ev.savingsMethod}` as 'automations.condition.savingsMethods.budget_cap',
                            )}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* Section 2: Event Triggers, Inbound Webhook Secret & Trigger Simulator */}
      <section className="rounded-xl border border-ag-border bg-ag-panel p-4 space-y-4 min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <KeyRound className="h-4 w-4 text-ag-primary shrink-0" />
            <h3 className="truncate text-xs font-semibold text-ag-textPrimary">
              {t('automations.events.inboundHeading')}
            </h3>
          </div>
          {automations.length > 0 && (
            <select
              data-testid="events-target-automation-select"
              value={selected?.id ?? ''}
              onChange={(e) => setSelectedAutomationId(e.target.value || null)}
              className="max-w-full rounded-lg border border-ag-border bg-ag-bg px-2.5 py-1 text-xs text-ag-textPrimary"
            >
              {automations.map((auto) => (
                <option key={auto.id} value={auto.id}>
                  {auto.name} ({auto.enabled ? t('automations.status.enabled') : t('automations.status.paused')})
                </option>
              ))}
            </select>
          )}
        </div>

        {!selected ? (
          <p className="text-xs text-ag-textMuted">{t('automations.events.selectAutomationHint')}</p>
        ) : (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 min-w-0">
            {/* Inbound Endpoint + Vault Secret */}
            <div className="rounded-lg border border-ag-border bg-ag-bg p-3 space-y-3 min-w-0">
              <div className="space-y-1 min-w-0">
                <div className="text-[11px] font-medium text-ag-textSecondary">
                  {t('automations.events.endpointLabel')}
                </div>
                <div className="flex items-center gap-2 min-w-0">
                  <code
                    data-testid="inbound-webhook-endpoint"
                    className="flex-1 min-w-0 truncate rounded border border-ag-border bg-ag-sidebar px-2 py-1 font-mono text-[11px] text-ag-textPrimary"
                  >
                    {inboundEndpointPath}
                  </code>
                  <button
                    type="button"
                    onClick={() => void handleCopy('endpoint', inboundEndpointPath)}
                    className="inline-flex shrink-0 items-center gap-1 rounded border border-ag-border bg-ag-panel px-2 py-1 text-[11px] text-ag-textSecondary hover:bg-ag-sidebar cursor-pointer"
                  >
                    {copiedId === 'endpoint' ? (
                      <>
                        <Check className="h-3 w-3 text-emerald-500" />
                        <span>{t('automations.events.copiedLabel')}</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3 w-3" />
                        <span>{t('automations.events.copyLabel')}</span>
                      </>
                    )}
                  </button>
                </div>
              </div>

              <div className="flex items-center gap-1.5 text-[11px]">
                <ShieldCheck
                  className={`h-3.5 w-3.5 shrink-0 ${
                    selected.triggers?.hasWebhookSecret ? 'text-emerald-500' : 'text-amber-500'
                  }`}
                />
                <span className="text-ag-textSecondary break-words">
                  {selected.triggers?.hasWebhookSecret
                    ? t('automations.events.secretStatusConfigured', {
                        masked: selected.triggers.maskedWebhookSecret ?? '***',
                      })
                    : t('automations.events.secretStatusMissing')}
                </span>
              </div>

              <form onSubmit={handleSaveSecret} className="space-y-2">
                <label className="block text-[11px] font-medium text-ag-textSecondary">
                  {t('automations.events.secretInputLabel')}
                </label>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    data-testid="inbound-secret-input"
                    type="password"
                    value={inboundSecretInput}
                    onChange={(e) => setInboundSecretInput(e.target.value)}
                    placeholder={t('automations.events.secretInputPlaceholder')}
                    className="flex-1 min-w-0 rounded-lg border border-ag-border bg-ag-panel px-2.5 py-1.5 font-mono text-xs text-ag-textPrimary"
                  />
                  <button
                    type="submit"
                    data-testid="save-inbound-secret-btn"
                    disabled={isSavingSecret || !inboundSecretInput.trim()}
                    className="rounded-lg bg-ag-primary px-3 py-1.5 text-xs font-medium text-white hover:opacity-90 disabled:opacity-50 cursor-pointer shrink-0"
                  >
                    {t('automations.events.saveSecretBtn')}
                  </button>
                  {selected.triggers?.hasWebhookSecret && (
                    <button
                      type="button"
                      data-testid="clear-inbound-secret-btn"
                      onClick={() => void clearAutomationInboundSecret(selected.id)}
                      className="inline-flex items-center justify-center gap-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-xs text-rose-700 dark:text-rose-300 hover:bg-rose-500/20 cursor-pointer shrink-0"
                    >
                      <Trash2 className="h-3 w-3" />
                      <span>{t('automations.events.clearSecretBtn')}</span>
                    </button>
                  )}
                </div>
              </form>
            </div>

            {/* Event Trigger Simulator */}
            <div className="rounded-lg border border-ag-border bg-ag-bg p-3 space-y-2.5 min-w-0">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-ag-textPrimary">
                <Activity className="h-3.5 w-3.5 text-ag-primary shrink-0" />
                <span>{t('automations.events.simulatorHeading')}</span>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-ag-textSecondary">
                    {t('automations.events.simulatorKindLabel')}
                  </label>
                  <select
                    data-testid="simulator-kind-select"
                    value={simKind}
                    onChange={(e) => setSimKind(e.target.value as AutomationEventTriggerKind)}
                    className="w-full rounded-lg border border-ag-border bg-ag-panel px-2.5 py-1.5 font-mono text-xs text-ag-textPrimary"
                  >
                    <option value="git_push">git_push</option>
                    <option value="file_change">file_change</option>
                    <option value="ci_failure">ci_failure</option>
                    <option value="webhook">webhook</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-ag-textSecondary">
                    {t('automations.events.simulatorBranchLabel')}
                  </label>
                  <input
                    type="text"
                    value={simBranch}
                    onChange={(e) => setSimBranch(e.target.value)}
                    className="w-full rounded-lg border border-ag-border bg-ag-panel px-2.5 py-1.5 font-mono text-xs text-ag-textPrimary"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-[11px] font-medium text-ag-textSecondary">
                    {t('automations.events.simulatorFilesLabel')}
                  </label>
                  <input
                    type="text"
                    value={simFilesText}
                    onChange={(e) => setSimFilesText(e.target.value)}
                    placeholder="src/index.ts, docs/README.md"
                    className="w-full rounded-lg border border-ag-border bg-ag-panel px-2.5 py-1.5 font-mono text-xs text-ag-textPrimary"
                  />
                </div>
                {simKind === 'ci_failure' && (
                  <div className="sm:col-span-2">
                    <label className="mb-1 block text-[11px] font-medium text-ag-textSecondary">
                      {t('automations.events.simulatorWorkflowLabel')}
                    </label>
                    <input
                      type="text"
                      value={simWorkflow}
                      onChange={(e) => setSimWorkflow(e.target.value)}
                      className="w-full rounded-lg border border-ag-border bg-ag-panel px-2.5 py-1.5 font-mono text-xs text-ag-textPrimary"
                    />
                  </div>
                )}
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-[11px] font-medium text-ag-textSecondary">
                    {t('automations.events.simulatorSummaryLabel')}
                  </label>
                  <input
                    type="text"
                    value={simSummary}
                    onChange={(e) => setSimSummary(e.target.value)}
                    className="w-full rounded-lg border border-ag-border bg-ag-panel px-2.5 py-1.5 text-xs text-ag-textPrimary"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                <button
                  type="button"
                  data-testid="simulator-dispatch-btn"
                  disabled={isDispatching}
                  onClick={() => void handleDispatchEvent()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-ag-primary px-3 py-1.5 text-xs font-medium text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
                >
                  <Send className="h-3 w-3" />
                  <span>
                    {isDispatching
                      ? t('automations.events.dispatchingBtn')
                      : t('automations.events.dispatchBtn')}
                  </span>
                </button>
                {(['git_push', 'file_change', 'ci_failure'] as const).map((quickKind) => (
                  <button
                    key={quickKind}
                    type="button"
                    disabled={isDispatching}
                    onClick={() => void handleDispatchEvent(quickKind)}
                    className="rounded-lg border border-ag-border bg-ag-panel px-2 py-1 font-mono text-[10px] text-ag-textSecondary hover:border-ag-primary hover:text-ag-primary cursor-pointer"
                  >
                    {quickKind}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Section 3: Self-Hosted Headless Daemon Status */}
      <section
        data-testid="daemon-status-section"
        className="rounded-xl border border-ag-border bg-ag-panel p-4 space-y-3 min-w-0"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <Server className="h-4 w-4 text-ag-primary shrink-0" />
            <h3 className="text-xs font-semibold text-ag-textPrimary">
              {t('automations.daemon.heading')}
            </h3>
            <span
              data-testid="daemon-running-badge"
              className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                daemonStatus?.running
                  ? 'border-emerald-500/30 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                  : 'border-ag-border bg-ag-sidebar text-ag-textMuted'
              }`}
            >
              {daemonStatus?.running
                ? t('automations.daemon.runningBadge')
                : t('automations.daemon.stoppedBadge')}
            </span>
            {daemonStatus?.pid !== undefined && (
              <span className="rounded bg-ag-sidebar px-2 py-0.5 font-mono text-[10px] text-ag-textSecondary">
                {t('automations.daemon.pidLabel')}: {daemonStatus.pid}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => void fetchAutomationDaemonStatus()}
            className="inline-flex items-center gap-1 rounded-md border border-ag-border bg-ag-bg px-2 py-1 text-[11px] text-ag-textSecondary hover:bg-ag-sidebar cursor-pointer shrink-0"
          >
            <RefreshCw className="h-3 w-3" />
            <span>{t('automations.daemon.refreshBtn')}</span>
          </button>
        </div>

        {daemonStatus?.selfHostedNote && (
          <p className="rounded-lg border border-ag-border bg-ag-bg px-3 py-2 text-[11px] text-ag-textSecondary break-words">
            {daemonStatus.selfHostedNote}
          </p>
        )}

        <div className="grid grid-cols-1 gap-2 text-[11px] md:grid-cols-2 min-w-0">
          <div className="rounded-lg border border-ag-border bg-ag-bg px-3 py-2 min-w-0">
            <div className="text-[10px] text-ag-textMuted">{t('automations.daemon.stateFileLabel')}</div>
            <div
              data-testid="daemon-state-path"
              className="mt-0.5 font-mono text-[10px] text-ag-textPrimary break-all"
            >
              {daemonStatus?.stateFilePath || '~/.harni/daemon.json'}
            </div>
          </div>
          <div className="rounded-lg border border-ag-border bg-ag-bg px-3 py-2 min-w-0">
            <div className="text-[10px] text-ag-textMuted">{t('automations.daemon.logFileLabel')}</div>
            <div
              data-testid="daemon-log-path"
              className="mt-0.5 font-mono text-[10px] text-ag-textPrimary break-all"
            >
              {daemonStatus?.logPath || '~/.harni/logs/automation-daemon.log'}
            </div>
          </div>
        </div>

        {daemonStatus && (
          <div className="flex flex-wrap items-center gap-2 text-[10px] font-mono text-ag-textSecondary">
            <span className="rounded bg-ag-bg border border-ag-border px-2 py-0.5">
              {t('automations.daemon.armedLabel')}: {daemonStatus.armedAutomations}
            </span>
            <span className="rounded bg-ag-bg border border-ag-border px-2 py-0.5">
              {t('automations.daemon.watchedLabel')}: {daemonStatus.watchedWorkspaces.length}
            </span>
            <span className="rounded bg-ag-bg border border-ag-border px-2 py-0.5">
              triggers={daemonStatus.stats.triggersReceived} · runs={daemonStatus.stats.runsExecuted} ·
              skipped={daemonStatus.stats.runsSkippedByGate} · saved=$
              {daemonStatus.stats.estimatedSavedCostUsd.toFixed(4)}
            </span>
          </div>
        )}

        <div className="space-y-1.5 min-w-0">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-ag-textSecondary">
            <Terminal className="h-3.5 w-3.5 text-ag-primary shrink-0" />
            <span>{t('automations.daemon.commandsHeading')}</span>
          </div>
          <div className="space-y-1">
            {cliSnippets.map((cmd, idx) => (
              <div
                key={idx}
                className="flex items-center justify-between gap-2 rounded-md border border-ag-border bg-ag-sidebar px-2.5 py-1.5 min-w-0"
              >
                <code className="flex-1 min-w-0 truncate font-mono text-[10px] text-ag-textPrimary">
                  {cmd}
                </code>
                <button
                  type="button"
                  onClick={() => void handleCopy(`cli-${idx}`, cmd)}
                  className="shrink-0 rounded border border-ag-border bg-ag-panel px-1.5 py-0.5 text-[10px] text-ag-textSecondary hover:text-ag-primary cursor-pointer"
                >
                  {copiedId === `cli-${idx}`
                    ? t('automations.events.copiedLabel')
                    : t('automations.events.copyLabel')}
                </button>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Section 4: Trigger Event Audit Log */}
      <section
        data-testid="trigger-audit-log-section"
        className="rounded-xl border border-ag-border bg-ag-panel p-4 space-y-3 min-w-0"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
          <h3 className="text-xs font-semibold text-ag-textPrimary">
            {t('automations.events.auditHeading')} ({triggerEvents.length})
          </h3>
          <div className="flex flex-wrap items-center gap-2">
            <select
              data-testid="audit-filter-kind"
              value={filterKind}
              onChange={(e) => setFilterKind(e.target.value as 'all' | AutomationEventTriggerKind)}
              className="rounded-lg border border-ag-border bg-ag-bg px-2 py-1 text-[11px] text-ag-textPrimary"
            >
              <option value="all">{t('automations.events.filterAllKinds')}</option>
              <option value="git_push">git_push</option>
              <option value="file_change">file_change</option>
              <option value="webhook">webhook</option>
              <option value="ci_failure">ci_failure</option>
            </select>
            <select
              data-testid="audit-filter-outcome"
              value={filterOutcome}
              onChange={(e) =>
                setFilterOutcome(e.target.value as 'all' | AutomationTriggerEventOutcome)
              }
              className="rounded-lg border border-ag-border bg-ag-bg px-2 py-1 text-[11px] text-ag-textPrimary"
            >
              <option value="all">{t('automations.events.filterAllOutcomes')}</option>
              <option value="triggered">{t('automations.events.outcomes.triggered')}</option>
              <option value="gate_skipped">{t('automations.events.outcomes.gate_skipped')}</option>
              <option value="deduplicated">{t('automations.events.outcomes.deduplicated')}</option>
              <option value="cooldown_skipped">
                {t('automations.events.outcomes.cooldown_skipped')}
              </option>
              <option value="signature_failed">
                {t('automations.events.outcomes.signature_failed')}
              </option>
              <option value="paused_ignored">
                {t('automations.events.outcomes.paused_ignored')}
              </option>
              <option value="filter_mismatch">
                {t('automations.events.outcomes.filter_mismatch')}
              </option>
            </select>
          </div>
        </div>

        {triggerEvents.length === 0 ? (
          <p className="text-xs text-ag-textMuted">{t('automations.events.auditEmpty')}</p>
        ) : (
          <div className="space-y-2">
            {triggerEvents.map((ev) => (
              <div
                key={ev.id}
                data-testid={`trigger-audit-row-${ev.id}`}
                className="rounded-lg border border-ag-border bg-ag-bg p-3 space-y-1.5 text-xs min-w-0"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                    <span
                      className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${outcomeBadgeClass(ev.outcome)}`}
                    >
                      {t(
                        `automations.events.outcomes.${ev.outcome}` as 'automations.events.outcomes.triggered',
                      )}
                    </span>
                    <span className="rounded bg-ag-sidebar px-1.5 py-0.5 font-mono text-[10px] text-ag-textPrimary">
                      {ev.kind}
                    </span>
                    {ev.automationName && (
                      <span className="font-medium text-ag-textPrimary truncate">
                        {ev.automationName}
                      </span>
                    )}
                    <span className="font-mono text-[10px] text-ag-textMuted">{ev.source}</span>
                  </div>
                  <span className="font-mono text-[10px] text-ag-textMuted shrink-0">
                    {new Date(ev.createdAt).toLocaleString()}
                  </span>
                </div>
                <p className="text-[11px] text-ag-textSecondary break-words">{ev.reason}</p>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
