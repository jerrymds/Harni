import React, { useEffect } from 'react';
import { Clock, GitBranch, Layers, ShieldAlert, Sparkles } from 'lucide-react';
import { useI18n } from '../../i18n/useI18n.js';
import { useAgentStore, useShallow } from '../../store/useAgentStore.js';

export const AutomationTemplatesView: React.FC = () => {
  const { t } = useI18n();
  const { templates, fetchAutomationTemplates, openAutomationTemplateModal } = useAgentStore(
    useShallow((s) => ({
      templates: s.automationTemplates,
      fetchAutomationTemplates: s.fetchAutomationTemplates,
      openAutomationTemplateModal: s.openAutomationTemplateModal,
    })),
  );

  useEffect(() => {
    void fetchAutomationTemplates();
  }, [fetchAutomationTemplates]);

  return (
    <div data-testid="automation-templates-view" className="flex-1 overflow-y-auto p-4 pr-7 sm:p-5 sm:pr-9 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-sm font-bold text-ag-textPrimary">
            <Layers className="h-4 w-4 text-ag-primary shrink-0" />
            <span>{t('automations.templates.heading')}</span>
          </h2>
          <p className="mt-1 text-xs text-ag-textMuted">{t('automations.templates.subtitle')}</p>
        </div>
        <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-[11px] font-medium text-amber-800 dark:text-amber-300">
          <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
          <span>{t('automations.templates.pausedNotice')}</span>
        </span>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {templates.map((tpl) => (
          <article
            key={tpl.id}
            data-testid={`automation-template-card-${tpl.id}`}
            className="flex flex-col justify-between rounded-xl border border-ag-border bg-ag-panel p-4 space-y-3 min-w-0"
          >
            <div className="space-y-2.5 min-w-0">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="text-sm font-semibold text-ag-textPrimary">{tpl.name}</h3>
                  <p className="mt-0.5 text-xs text-ag-textSecondary">{tpl.description}</p>
                </div>
                <div className="flex flex-wrap items-center gap-1 shrink-0">
                  <span className="rounded-full border border-ag-border bg-ag-sidebar px-2 py-0.5 text-[10px] font-medium text-ag-textSecondary">
                    {tpl.executionKind === 'write'
                      ? t('automations.badges.write')
                      : t('automations.badges.readonly')}
                  </span>
                  {tpl.worktreeIsolation && (
                    <span className="inline-flex items-center gap-0.5 rounded-full border border-indigo-400/30 bg-indigo-500/10 px-2 py-0.5 text-[10px] font-medium text-indigo-700 dark:text-indigo-300">
                      <GitBranch className="h-3 w-3" />
                      <span>{t('automations.badges.worktree')}</span>
                    </span>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 text-[11px] text-ag-textMuted">
                <span className="inline-flex items-center gap-1 rounded bg-ag-sidebar px-2 py-0.5 font-mono">
                  <Clock className="h-3 w-3" />
                  <span>{tpl.recommendedCron}</span>
                  <span>({tpl.recommendedTimezone})</span>
                </span>
                <span className="rounded bg-ag-sidebar px-2 py-0.5 font-mono">
                  {t('automations.cost.monthlyCap')}: ${tpl.defaultBudget.monthlyMaxCostUsd.toFixed(2)} /{' '}
                  {tpl.defaultBudget.monthlyMaxTokens.toLocaleString()} tok
                </span>
              </div>

              <pre className="max-h-28 overflow-auto rounded-lg border border-ag-border bg-ag-sidebar p-2.5 font-mono text-[10px] text-ag-textSecondary whitespace-pre-wrap break-words">
                {tpl.prompt}
              </pre>

              <div className="space-y-1">
                <div className="text-[11px] font-medium text-ag-textSecondary">
                  {t('automations.templates.recommendedGrants')} ({tpl.recommendedGrants.length})
                </div>
                <ul className="space-y-1">
                  {tpl.recommendedGrants.map((g, idx) => (
                    <li
                      key={`${tpl.id}-g-${idx}`}
                      className="rounded-md border border-ag-border bg-ag-bg px-2 py-1 text-[10px] text-ag-textSecondary break-words"
                    >
                      <span className="font-mono font-semibold text-ag-textPrimary">
                        {g.kind === 'command'
                          ? `cmd: ${g.commandPattern}`
                          : g.pathPattern
                            ? `${g.toolName}(${g.pathPattern})`
                            : g.toolName}
                      </span>
                      <span className="mx-1.5 text-ag-textMuted">—</span>
                      <span>{g.reason}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>

            <div className="flex items-center justify-end border-t border-ag-border pt-2.5">
              <button
                type="button"
                data-testid={`apply-template-btn-${tpl.id}`}
                onClick={() => openAutomationTemplateModal(tpl)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-ag-primary px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90 cursor-pointer"
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span>{t('automations.actions.applyTemplate')}</span>
              </button>
            </div>
          </article>
        ))}
      </div>
    </div>
  );
};
