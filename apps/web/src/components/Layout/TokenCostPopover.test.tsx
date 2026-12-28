import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { TaskUsageBreakdown } from '@harni/types';
import { TokenCostPopover } from './TokenCostPopover.js';
import { setCurrentLocale } from '../../i18n/index.js';
import { useAgentStore } from '../../store/useAgentStore.js';

const SAMPLE_BREAKDOWN: TaskUsageBreakdown = {
  sessionId: 'sess_pop_1',
  taskId: 'task_pop_1',
  title: 'Token breakdown test',
  production: {
    provider: 'anthropic',
    model: 'claude-sonnet-4-5',
    inputTokens: 10000,
    outputTokens: 2000,
    totalTokens: 12000,
    estimatedCostUsd: 0.06,
    estimatedTokens: false,
    pricingSource: 'catalog',
    main: {
      inputTokens: 8000,
      outputTokens: 1500,
      totalTokens: 9500,
      estimatedCostUsd: 0.0465,
      estimatedTokens: false,
      pricingSource: 'catalog',
    },
    subagents: {
      inputTokens: 2000,
      outputTokens: 500,
      totalTokens: 2500,
      estimatedCostUsd: 0.0135,
      pricingSource: 'catalog',
    },
    turns: 3,
  },
  decision: {
    provider: 'gemini',
    model: 'gemini-decision-2',
    inputTokens: 800,
    outputTokens: 100,
    totalTokens: 900,
    estimatedCostUsd: 0.00012,
    pricingSource: 'catalog',
    totalCalls: 2,
    successCount: 2,
    fallbackCount: 0,
    failureCount: 0,
    usageReportedCalls: 2,
    byFeature: {
      subagentIntent: {
        calls: 1,
        inputTokens: 300,
        outputTokens: 40,
        totalTokens: 340,
        estimatedCostUsd: 0.00005,
      },
      memoryRerank: {
        calls: 1,
        inputTokens: 500,
        outputTokens: 60,
        totalTokens: 560,
        estimatedCostUsd: 0.00007,
      },
    },
  },
  combinedTokens: 12900,
  combinedEstimatedCostUsd: 0.06012,
  decisionTokenShare: 0.0698,
  decisionCostShare: 0.002,
  updatedAt: 1_700_000_000_000,
};

describe('TokenCostPopover', () => {
  beforeEach(() => {
    setCurrentLocale('en');
    useAgentStore.setState({ locale: 'en' });
  });

  it('renders combined tokens and cost on trigger, opens popover with split breakdown, closes on Escape, and opens Decision analytics', () => {
    const onOpenDecision = vi.fn();
    render(
      <TokenCostPopover
        tokenUsage={{ promptTokens: 10000, completionTokens: 2000, totalTokens: 12000 }}
        usageBreakdown={SAMPLE_BREAKDOWN}
        selectedProvider="anthropic"
        selectedModel="claude-sonnet-4-5"
        onOpenDecisionAnalytics={onOpenDecision}
      />,
    );

    const trigger = screen.getByTestId('header-token-cost-trigger');
    expect(trigger).toHaveTextContent('12,900');
    expect(trigger).toHaveTextContent('$0.0601');

    // Open popover
    fireEvent.click(trigger);
    const popover = screen.getByTestId('header-token-cost-popover');
    expect(popover).toBeInTheDocument();
    expect(popover).toHaveTextContent('Production Layer');
    expect(popover).toHaveTextContent('Decision Layer');
    expect(popover).toHaveTextContent('Main 9,500 · Sub 2,500');
    expect(popover).toHaveTextContent('Intent 1 · Rerank 1');
    expect(popover).toHaveTextContent('Decision 7%');

    // Close on Escape
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('header-token-cost-popover')).not.toBeInTheDocument();

    // Reopen and click shortcut to Decision Analytics
    fireEvent.click(trigger);
    fireEvent.click(screen.getByTestId('open-decision-analytics-btn'));
    expect(onOpenDecision).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('header-token-cost-popover')).not.toBeInTheDocument();
  });

  it('falls back cleanly when usageBreakdown is null', () => {
    render(
      <TokenCostPopover
        tokenUsage={{ promptTokens: 10, completionTokens: 20, totalTokens: 30 }}
        usageBreakdown={null}
        selectedProvider="antigravity"
        selectedModel="gemini-3.8-flash"
        onOpenDecisionAnalytics={vi.fn()}
      />,
    );

    const trigger = screen.getByTestId('header-token-cost-trigger');
    expect(trigger).toHaveTextContent('30');
    fireEvent.click(trigger);
    expect(screen.getByText('No decision calls recorded in this session yet.')).toBeInTheDocument();
  });
});
