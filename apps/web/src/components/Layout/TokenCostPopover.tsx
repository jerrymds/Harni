import React, { useEffect, useRef, useState } from 'react';
import { BarChart3, Cpu, Flame, Scale, X } from 'lucide-react';
import {
  formatCostUsd,
  type LLMProviderType,
  type TaskUsageBreakdown,
  type TokenUsage,
} from '@harni/types';
import { useI18n } from '../../i18n/useI18n.js';

interface TokenCostPopoverProps {
  tokenUsage: TokenUsage;
  usageBreakdown: TaskUsageBreakdown | null;
  selectedProvider: LLMProviderType;
  selectedModel: string;
  onOpenDecisionAnalytics: () => void;
}

export const TokenCostPopover: React.FC<TokenCostPopoverProps> = ({
  tokenUsage,
  usageBreakdown,
  selectedProvider,
  selectedModel,
  onOpenDecisionAnalytics,
}) => {
  const { t } = useI18n();
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setIsOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  const displayTokens =
    usageBreakdown?.combinedTokens ?? tokenUsage.totalTokens ?? 0;
  const showCostInTrigger = Boolean(
    usageBreakdown &&
      (usageBreakdown.combinedEstimatedCostUsd > 0 ||
        usageBreakdown.decision.totalCalls > 0),
  );
  const triggerCostLabel = usageBreakdown
    ? formatCostUsd(usageBreakdown.combinedEstimatedCostUsd, {
        priced:
          usageBreakdown.production.pricingSource !== 'unknown' ||
          usageBreakdown.decision.pricingSource !== 'unknown',
      })
    : '';

  const prod = usageBreakdown?.production;
  const dec = usageBreakdown?.decision;
  const combinedTokens = usageBreakdown?.combinedTokens ?? displayTokens;
  const decTokenPct =
    combinedTokens > 0 && dec
      ? Math.round((dec.totalTokens / combinedTokens) * 100)
      : 0;
  const prodTokenPct = combinedTokens > 0 ? Math.max(0, 100 - decTokenPct) : 0;

  const prodInput = prod ? prod.inputTokens : tokenUsage.promptTokens;
  const prodOutput = prod ? prod.outputTokens : tokenUsage.completionTokens;
  const prodTotal = prod ? prod.totalTokens : tokenUsage.totalTokens;
  const prodPriced = prod ? prod.pricingSource !== 'unknown' : false;
  const prodIsLocal = prod?.pricingSource === 'local_free';
  const prodCostText = prod
    ? formatCostUsd(prod.estimatedCostUsd, { priced: prodPriced })
    : '—';

  const decPriced = dec ? dec.pricingSource !== 'unknown' : false;
  const decIsLocal = dec?.pricingSource === 'local_free';
  const decCostText = dec
    ? formatCostUsd(dec.estimatedCostUsd, { priced: decPriced })
    : '$0.00';

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        data-testid="header-token-cost-trigger"
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        aria-label={t('layout.header.tokenBreakdown.triggerAria')}
        title={t('layout.header.tokenBreakdown.triggerAria')}
        onClick={() => setIsOpen((prev) => !prev)}
        className="flex items-center space-x-1.5 rounded-xl border border-amber-300/50 bg-amber-50 px-2.5 py-1 text-xs text-amber-800 font-mono shadow-soft hover:border-amber-400 hover:bg-amber-100/70 transition-colors cursor-pointer"
      >
        <Flame className="h-3.5 w-3.5 text-amber-500 shrink-0" />
        <span>{displayTokens.toLocaleString()}</span>
        {showCostInTrigger && triggerCostLabel !== '—' && (
          <span className="text-[10.5px] font-medium text-amber-700/90 border-l border-amber-300/60 pl-1.5">
            {triggerCostLabel}
          </span>
        )}
      </button>

      {isOpen && (
        <div
          role="dialog"
          data-testid="header-token-cost-popover"
          aria-label={t('layout.header.tokenBreakdown.title')}
          className="absolute right-0 mt-1.5 w-80 rounded-2xl border border-ag-border bg-ag-panel p-3.5 shadow-2xl z-50 space-y-3 text-xs text-ag-textPrimary"
        >
          {/* Header */}
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-ag-textPrimary">
              {t('layout.header.tokenBreakdown.title')}
            </span>
            <button
              type="button"
              onClick={() => setIsOpen(false)}
              aria-label={t('common.actions.close')}
              className="rounded-lg p-1 text-ag-textMuted hover:bg-ag-sidebar hover:text-ag-textPrimary transition-colors cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* Combined summary + split bar */}
          <div className="rounded-xl border border-ag-border bg-ag-sidebar/60 p-2.5 space-y-2">
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-[10.5px] font-medium text-ag-textMuted">
                {t('layout.header.tokenBreakdown.combinedLabel')}
              </span>
              <div className="flex items-baseline gap-2 font-mono">
                <span className="text-sm font-bold text-ag-textPrimary">
                  {combinedTokens.toLocaleString()}
                </span>
                {usageBreakdown && (
                  <span className="text-[11px] font-semibold text-amber-700">
                    {formatCostUsd(usageBreakdown.combinedEstimatedCostUsd, {
                      priced: prodPriced || decPriced,
                    })}
                  </span>
                )}
              </div>
            </div>

            {combinedTokens > 0 && (
              <div className="space-y-1">
                <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-ag-border/60">
                  <div
                    className="h-full bg-amber-500 transition-all"
                    style={{ width: `${prodTokenPct}%` }}
                  />
                  <div
                    className="h-full bg-indigo-500 transition-all"
                    style={{ width: `${decTokenPct}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-[10px] text-ag-textMuted">
                  <span className="inline-flex items-center gap-1">
                    <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                    {t('layout.header.tokenBreakdown.productionLayer')} ({prodTokenPct}%)
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="h-1.5 w-1.5 rounded-full bg-indigo-500" />
                    {t('layout.header.tokenBreakdown.decisionShareBadge', {
                      percent: decTokenPct,
                    })}
                  </span>
                </div>
              </div>
            )}
          </div>

          {/* Production Layer */}
          <div className="rounded-xl border border-amber-200/70 bg-amber-50/40 p-2.5 space-y-1">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-medium text-amber-900">
                <Cpu className="h-3.5 w-3.5 text-amber-600 shrink-0" />
                <span>{t('layout.header.tokenBreakdown.productionLayer')}</span>
                {prodIsLocal ? (
                  <span className="rounded border border-emerald-200 bg-emerald-50 px-1 py-0.5 text-[9.5px] font-medium text-emerald-700">
                    {t('layout.header.tokenBreakdown.localFreeTag')}
                  </span>
                ) : (
                  prod?.estimatedTokens && (
                    <span className="rounded border border-amber-200 bg-white px-1 py-0.5 text-[9.5px] font-medium text-amber-700">
                      {t('layout.header.tokenBreakdown.estimatedTag')}
                    </span>
                  )
                )}
              </div>
              <span className="font-mono text-[11px] font-semibold text-amber-900">
                {prodCostText}
              </span>
            </div>

            <div className="flex items-center justify-between gap-2 text-[10.5px] text-ag-textMuted font-mono">
              <span className="truncate">
                {prod?.provider || selectedProvider} / {prod?.model || selectedModel || '—'}
              </span>
              <span className="shrink-0 font-semibold text-ag-textPrimary">
                {prodTotal.toLocaleString()}
              </span>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-ag-textMuted font-mono">
              <span>
                {t('layout.header.tokenBreakdown.inOutTokens', {
                  input: prodInput.toLocaleString(),
                  output: prodOutput.toLocaleString(),
                })}
              </span>
              {prod && prod.subagents.totalTokens > 0 && (
                <span>
                  {t('layout.header.tokenBreakdown.mainSubSplit', {
                    main: prod.main.totalTokens.toLocaleString(),
                    sub: prod.subagents.totalTokens.toLocaleString(),
                  })}
                </span>
              )}
            </div>
          </div>

          {/* Decision Layer */}
          <div className="rounded-xl border border-indigo-200/70 bg-indigo-50/40 p-2.5 space-y-1">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-medium text-indigo-900">
                <Scale className="h-3.5 w-3.5 text-indigo-600 shrink-0" />
                <span>{t('layout.header.tokenBreakdown.decisionLayer')}</span>
                {decIsLocal && (
                  <span className="rounded border border-emerald-200 bg-emerald-50 px-1 py-0.5 text-[9.5px] font-medium text-emerald-700">
                    {t('layout.header.tokenBreakdown.localFreeTag')}
                  </span>
                )}
              </div>
              <span className="font-mono text-[11px] font-semibold text-indigo-900">
                {decCostText}
              </span>
            </div>

            {!dec || dec.totalCalls === 0 ? (
              <p className="text-[10.5px] text-ag-textMuted">
                {t('layout.header.tokenBreakdown.decisionEmpty')}
              </p>
            ) : (
              <>
                <div className="flex items-center justify-between gap-2 text-[10.5px] text-ag-textMuted font-mono">
                  <span className="truncate">
                    {dec.provider || '—'} / {dec.model || '—'} ·{' '}
                    {t('layout.header.tokenBreakdown.decisionCallsMeta', {
                      calls: dec.totalCalls,
                    })}
                  </span>
                  <span className="shrink-0 font-semibold text-ag-textPrimary">
                    {dec.totalTokens.toLocaleString()}
                  </span>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-ag-textMuted font-mono">
                  <span>
                    {t('layout.header.tokenBreakdown.inOutTokens', {
                      input: dec.inputTokens.toLocaleString(),
                      output: dec.outputTokens.toLocaleString(),
                    })}
                  </span>
                  <span>
                    {t('layout.header.tokenBreakdown.decisionFeatureSplit', {
                      intent: dec.byFeature.subagentIntent.calls,
                      rerank: dec.byFeature.memoryRerank.calls,
                    })}
                  </span>
                </div>
              </>
            )}
          </div>

          {/* Shortcut to Decision Analytics */}
          <button
            type="button"
            data-testid="open-decision-analytics-btn"
            onClick={() => {
              setIsOpen(false);
              onOpenDecisionAnalytics();
            }}
            className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-ag-border bg-white px-3 py-1.5 text-[11px] font-medium text-ag-primary hover:bg-ag-primaryLight/40 hover:border-ag-primary/40 transition-colors cursor-pointer"
          >
            <BarChart3 className="h-3.5 w-3.5" />
            <span>{t('layout.header.tokenBreakdown.openDecisionAnalytics')}</span>
          </button>
        </div>
      )}
    </div>
  );
};
