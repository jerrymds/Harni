import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type {
  DecisionModelPublicConfig,
  DecisionStatsSnapshot,
  UsageLayerSummary,
} from '@harni/types';
import { DecisionModelSection } from './DecisionModelSection.js';
import { useAgentStore } from '../../../store/useAgentStore.js';
import { setCurrentLocale } from '../../../i18n/index.js';

const GEMINI_PUBLIC: DecisionModelPublicConfig = {
  enabled: true,
  provider: 'gemini',
  baseURL: 'https://generativelanguage.googleapis.com',
  model: 'gemini-decision-2',
  authMode: 'x-goog-api-key',
  useSharedProviderKey: true,
  useSharedGeminiKey: true,
  sharedKeyProvider: 'gemini',
  hasOwnApiKey: false,
  hasSharedProviderKey: true,
  hasSharedGeminiKey: true,
  requiresApiKey: true,
  effectiveAvailable: true,
  blockedByLocalOnly: false,
  timeoutMs: 2500,
  minConfidence: 0.75,
  features: {
    subagentIntent: true,
    memoryRerank: true,
  },
};

function getUrlString(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof Request) return input.url;
  return String(input);
}

describe('DecisionModelSection', () => {
  beforeEach(() => {
    setCurrentLocale('en');
    vi.restoreAllMocks();
    useAgentStore.setState({
      locale: 'en',
      localOnlyMode: false,
      credentials: {
        gemini: { configured: true },
        openrouter: { configured: true },
      },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('switches providers, auto-populates defaults, displays shared OpenRouter key, and saves payloads', async () => {
    const fetchCalls: Array<{ url: string; method: string; body?: Record<string, unknown> }> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = getUrlString(input);
      const method = init?.method ?? 'GET';
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
      fetchCalls.push({ url, method, body });

      if (url.includes('/api/decision/settings') && method === 'GET') {
        return new Response(JSON.stringify(GEMINI_PUBLIC), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/api/decision/settings') && method === 'POST') {
        return new Response(
          JSON.stringify({
            ...GEMINI_PUBLIC,
            provider: body?.provider ?? 'gemini',
            baseURL: body?.baseURL ?? '',
            model: body?.model ?? '',
            authMode: body?.authMode ?? 'bearer',
            useSharedProviderKey: Boolean(body?.useSharedProviderKey),
            useSharedGeminiKey: Boolean(body?.useSharedGeminiKey),
            sharedKeyProvider: body?.provider === 'openrouter' ? 'openrouter' : null,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/api/decision/test') && method === 'POST') {
        return new Response(
          JSON.stringify({ ok: true, model: String(body?.model ?? ''), latencyMs: 18 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    render(<DecisionModelSection />);

    // Hydrates Gemini config and expands automatically because enabled=true
    const providerSelect = (await screen.findByLabelText('Decision Provider')) as HTMLSelectElement;
    expect(providerSelect.value).toBe('gemini');
    expect(screen.getByText('Shared Gemini key ready')).toBeInTheDocument();

    // Switch to OpenRouter -> shared OpenRouter key toggle appears
    fireEvent.change(providerSelect, { target: { value: 'openrouter' } });
    expect((screen.getByLabelText('Decision Model ID') as HTMLInputElement).value).toBe('levanto/sage2');
    expect(screen.getByText('Reuse shared OpenRouter Provider API key')).toBeInTheDocument();
    expect(screen.getByText('Shared OpenRouter key ready')).toBeInTheDocument();

    // Switch to Microsoft Foundry -> Base URL appears directly in primary section
    fireEvent.change(providerSelect, { target: { value: 'microsoft' } });
    const baseUrlInputs = screen.getAllByLabelText('API Base URL');
    expect(baseUrlInputs).toHaveLength(1);
    expect((baseUrlInputs[0] as HTMLInputElement).value).toBe('');
    expect(screen.getByText('Base URL Required')).toBeInTheDocument();

    // Open Advanced Parameters and verify there is still only ONE #decision-base-url
    fireEvent.click(screen.getByRole('button', { name: /Advanced Parameters/i }));
    expect(screen.getAllByLabelText('API Base URL')).toHaveLength(1);
    expect((screen.getByLabelText('Auth Mode') as HTMLSelectElement).value).toBe('api-key');

    // Fill Foundry URL and save
    fireEvent.change(baseUrlInputs[0]!, {
      target: { value: 'https://foundry.services.ai.azure.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save Decision Settings' }));

    await waitFor(() => {
      const saveCall = fetchCalls.find(
        (c) => c.url.includes('/api/decision/settings') && c.method === 'POST',
      );
      expect(saveCall?.body).toMatchObject({
        enabled: true,
        provider: 'microsoft',
        authMode: 'api-key',
        baseURL: 'https://foundry.services.ai.azure.com',
        model: 'Microsoft-Decision-1.1',
        useSharedProviderKey: false,
        useSharedGeminiKey: false,
      });
    });
  });

  it('shows keyless ready badge for local Ollama and allows it under Local-Only Mode', async () => {
    useAgentStore.setState({ localOnlyMode: true, credentials: {} });
    const fetchCalls: Array<{ url: string; method: string; body?: Record<string, unknown> }> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = getUrlString(input);
      const method = init?.method ?? 'GET';
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
      fetchCalls.push({ url, method, body });

      if (url.includes('/api/decision/settings') && method === 'GET') {
        return new Response(
          JSON.stringify({
            ...GEMINI_PUBLIC,
            blockedByLocalOnly: true,
            effectiveAvailable: false,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/api/decision/test') && method === 'POST') {
        return new Response(
          JSON.stringify({ ok: true, model: 'd1', latencyMs: 11 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    render(<DecisionModelSection />);

    // Initially blocked under Local-Only Mode when Gemini is selected
    expect(await screen.findByText('Blocked by Local-Only Mode')).toBeInTheDocument();

    // Switch to Ollama -> unblocked and keyless ready
    fireEvent.change(screen.getByLabelText('Decision Provider'), { target: { value: 'ollama' } });
    expect(screen.queryByText('Blocked by Local-Only Mode')).not.toBeInTheDocument();
    expect(screen.getAllByText('Keyless ready').length).toBeGreaterThanOrEqual(1);

    fireEvent.click(screen.getByRole('button', { name: 'Test Connection' }));
    await waitFor(() => {
      expect(screen.getByText('Connection succeeded (11 ms)')).toBeInTheDocument();
    });

    const testCall = fetchCalls.find((c) => c.url.includes('/api/decision/test'));
    expect(testCall?.body).toMatchObject({
      provider: 'ollama',
      authMode: 'none',
      baseURL: 'http://127.0.0.1:11434',
      model: 'd1',
      useSharedProviderKey: false,
      useSharedGeminiKey: false,
    });
    expect(testCall?.body?.apiKey).toBeUndefined();
  });

  it('renders execution stats, expands/filters recent events, refreshes, and resets stats', async () => {
    const sampleStats: DecisionStatsSnapshot = {
      totals: {
        totalCalls: 4,
        successCount: 2,
        fallbackCount: 1,
        failureCount: 1,
        successRate: 0.5,
        totalLatencyMs: 200,
        avgLatencyMs: 50,
        totalInputTokens: 900,
        totalOutputTokens: 100,
        totalTokens: 1000,
        estimatedCostUsd: 0.00013,
        usageReportedCalls: 3,
        lastSuccessAt: 1_700_000_001_000,
        lastFallbackAt: 1_700_000_002_000,
        lastFailureAt: 1_700_000_003_000,
        lastErrorType: 'http_429',
        lastErrorMessage: 'Rate limit reached',
        lastEventAt: 1_700_000_003_000,
      },
      byFeature: {
        subagentIntent: {
          totalCalls: 3,
          successCount: 1,
          fallbackCount: 1,
          failureCount: 1,
          successRate: 0.3333,
          totalLatencyMs: 120,
          avgLatencyMs: 40,
          totalInputTokens: 400,
          totalOutputTokens: 40,
          totalTokens: 440,
          estimatedCostUsd: 0.00006,
          usageReportedCalls: 2,
          lastFailureAt: 1_700_000_003_000,
          lastErrorType: 'http_429',
          lastErrorMessage: 'Rate limit reached',
        },
        memoryRerank: {
          totalCalls: 1,
          successCount: 1,
          fallbackCount: 0,
          failureCount: 0,
          successRate: 1,
          totalLatencyMs: 80,
          avgLatencyMs: 80,
          totalInputTokens: 500,
          totalOutputTokens: 60,
          totalTokens: 560,
          estimatedCostUsd: 0.00007,
          usageReportedCalls: 1,
        },
        connectionTest: {
          totalCalls: 2,
          successCount: 1,
          fallbackCount: 0,
          failureCount: 1,
          successRate: 0.5,
          totalLatencyMs: 30,
          avgLatencyMs: 15,
          totalInputTokens: 0,
          totalOutputTokens: 0,
          totalTokens: 0,
          estimatedCostUsd: 0,
          usageReportedCalls: 0,
        },
      },
      byModel: [],
      recentEvents: [
        {
          id: 3,
          feature: 'subagentIntent',
          provider: 'gemini',
          model: 'gemini-decision-2',
          outcome: 'failure',
          latencyMs: 60,
          errorType: 'http_429',
          errorMessage: 'Rate limit reached',
          timestamp: 1_700_000_003_000,
        },
        {
          id: 2,
          feature: 'subagentIntent',
          provider: 'gemini',
          model: 'gemini-decision-2',
          outcome: 'fallback',
          latencyMs: 25,
          confidence: 0.61,
          detail: 'intent=general (0.61 < 0.75)',
          inputTokens: 400,
          outputTokens: 40,
          totalTokens: 440,
          estimatedCostUsd: 0.00006,
          usageReported: true,
          timestamp: 1_700_000_002_000,
        },
        {
          id: 1,
          feature: 'memoryRerank',
          provider: 'ollama',
          model: 'd1',
          outcome: 'success',
          latencyMs: 80,
          detail: 'kept 2/5 candidates',
          inputTokens: 500,
          outputTokens: 60,
          totalTokens: 560,
          estimatedCostUsd: 0.00007,
          usageReported: true,
          timestamp: 1_700_000_001_000,
        },
      ],
      recentEventsLimit: 50,
      updatedAt: 1_700_000_003_000,
    };

    const emptyStats: DecisionStatsSnapshot = {
      totals: {
        totalCalls: 0,
        successCount: 0,
        fallbackCount: 0,
        failureCount: 0,
        successRate: 0,
        totalLatencyMs: 0,
        avgLatencyMs: 0,
        totalInputTokens: 0,
        totalOutputTokens: 0,
        totalTokens: 0,
        estimatedCostUsd: 0,
        usageReportedCalls: 0,
      },
      byFeature: {
        subagentIntent: {
          totalCalls: 0,
          successCount: 0,
          fallbackCount: 0,
          failureCount: 0,
          successRate: 0,
          totalLatencyMs: 0,
          avgLatencyMs: 0,
          totalInputTokens: 0,
          totalOutputTokens: 0,
          totalTokens: 0,
          estimatedCostUsd: 0,
          usageReportedCalls: 0,
        },
        memoryRerank: {
          totalCalls: 0,
          successCount: 0,
          fallbackCount: 0,
          failureCount: 0,
          successRate: 0,
          totalLatencyMs: 0,
          avgLatencyMs: 0,
          totalInputTokens: 0,
          totalOutputTokens: 0,
          totalTokens: 0,
          estimatedCostUsd: 0,
          usageReportedCalls: 0,
        },
        connectionTest: {
          totalCalls: 0,
          successCount: 0,
          fallbackCount: 0,
          failureCount: 0,
          successRate: 0,
          totalLatencyMs: 0,
          avgLatencyMs: 0,
          totalInputTokens: 0,
          totalOutputTokens: 0,
          totalTokens: 0,
          estimatedCostUsd: 0,
          usageReportedCalls: 0,
        },
      },
      byModel: [],
      recentEvents: [],
      recentEventsLimit: 50,
      updatedAt: 1_700_000_004_000,
    };

    const sampleUsage: UsageLayerSummary = {
      production: {
        inputTokens: 8000,
        outputTokens: 1000,
        totalTokens: 9000,
        mainTokens: 7000,
        subagentTokens: 2000,
        estimatedCostUsd: 0.039,
        taskCount: 1,
      },
      decision: {
        calls: 4,
        inputTokens: 900,
        outputTokens: 100,
        totalTokens: 1000,
        estimatedCostUsd: 0.00013,
        usageReportedCalls: 3,
      },
      combinedTokens: 10000,
      combinedEstimatedCostUsd: 0.03913,
      decisionTokenShare: 0.1,
      decisionCostShare: 0.0033,
      bySession: [
        {
          sessionId: 'sess_usage_1',
          title: 'Refactor Auth Flow',
          production: {
            provider: 'anthropic',
            model: 'claude-sonnet-4-5',
            inputTokens: 8000,
            outputTokens: 1000,
            totalTokens: 9000,
            estimatedCostUsd: 0.039,
            main: { inputTokens: 6000, outputTokens: 1000, totalTokens: 7000, estimatedCostUsd: 0.033 },
            subagents: { inputTokens: 2000, outputTokens: 0, totalTokens: 2000, estimatedCostUsd: 0.006 },
            turns: 3,
          },
          decision: {
            provider: 'gemini',
            model: 'gemini-decision-2',
            inputTokens: 900,
            outputTokens: 100,
            totalTokens: 1000,
            estimatedCostUsd: 0.00013,
            totalCalls: 4,
            successCount: 2,
            fallbackCount: 1,
            failureCount: 1,
            usageReportedCalls: 3,
            byFeature: {
              subagentIntent: { calls: 3, inputTokens: 400, outputTokens: 40, totalTokens: 440, estimatedCostUsd: 0.00006 },
              memoryRerank: { calls: 1, inputTokens: 500, outputTokens: 60, totalTokens: 560, estimatedCostUsd: 0.00007 },
            },
          },
          combinedTokens: 10000,
          combinedEstimatedCostUsd: 0.03913,
          decisionTokenShare: 0.1,
          decisionCostShare: 0.0033,
          updatedAt: 1_700_000_003_000,
        },
      ],
      updatedAt: 1_700_000_003_000,
    };

    const emptyUsage: UsageLayerSummary = {
      production: {
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        mainTokens: 0,
        subagentTokens: 0,
        estimatedCostUsd: 0,
        taskCount: 0,
      },
      decision: {
        calls: 0,
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        estimatedCostUsd: 0,
        usageReportedCalls: 0,
      },
      combinedTokens: 0,
      combinedEstimatedCostUsd: 0,
      decisionTokenShare: 0,
      decisionCostShare: 0,
      bySession: [],
      updatedAt: 1_700_000_004_000,
    };

    let statsFetchCount = 0;
    let resetCallCount = 0;
    let wasReset = false;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = getUrlString(input);
      const method = init?.method ?? 'GET';

      if (url.includes('/api/decision/settings') && method === 'GET') {
        return new Response(JSON.stringify(GEMINI_PUBLIC), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/api/decision/stats/reset') && method === 'POST') {
        resetCallCount += 1;
        wasReset = true;
        return new Response(JSON.stringify(emptyStats), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/api/decision/usage') && method === 'GET') {
        return new Response(JSON.stringify(wasReset ? emptyUsage : sampleUsage), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/api/decision/stats') && method === 'GET') {
        statsFetchCount += 1;
        return new Response(JSON.stringify(wasReset ? emptyStats : sampleStats), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    render(<DecisionModelSection />);

    expect(await screen.findByText('4 calls')).toBeInTheDocument();
    expect(screen.getByText('50% success')).toBeInTheDocument();
    expect(screen.getByText('50 ms')).toBeInTheDocument();
    expect(screen.getByText('OK 1 · Fallback 1 · Fail 1')).toBeInTheDocument();
    expect(screen.getByText('OK 1 · Fallback 0 · Fail 0')).toBeInTheDocument();
    expect(screen.getByText('Connection tests (excluded from totals): OK 1 · Fail 1')).toBeInTheDocument();
    expect(screen.getByText('Latest Runtime Failure')).toBeInTheDocument();
    expect(screen.getByText('Rate limit reached')).toBeInTheDocument();

    // Token & Cost KPI strip + Decision vs Production comparison card
    expect(await screen.findByTestId('decision-vs-production-card')).toBeInTheDocument();
    expect(screen.getByText('Decision Tokens')).toBeInTheDocument();
    expect(screen.getByText('Decision Est. Cost')).toBeInTheDocument();
    expect(screen.getByText('10% tok · 0% cost')).toBeInTheDocument();
    expect(screen.getByText('3/4 reported')).toBeInTheDocument();
    expect(screen.getByText('440 tok (400 in · 40 out) · <$0.0001')).toBeInTheDocument();

    // Expand per-task breakdown
    fireEvent.click(screen.getByRole('button', { name: /Per-Task Token & Cost Breakdown \(1\)/i }));
    expect(screen.getByText('Refactor Auth Flow')).toBeInTheDocument();
    expect(screen.getByText('Dec 10%')).toBeInTheDocument();

    // Expand recent events details
    fireEvent.click(screen.getByRole('button', { name: /Recent Call & Error Details \(3\)/i }));
    expect(screen.getByText('intent=general (0.61 < 0.75)')).toBeInTheDocument();
    expect(screen.getByText('kept 2/5 candidates')).toBeInTheDocument();
    expect(screen.getByText('440 tok')).toBeInTheDocument();

    // Filter failures
    fireEvent.click(screen.getByRole('button', { name: 'Failures (1)' }));
    expect(screen.queryByText('kept 2/5 candidates')).not.toBeInTheDocument();
    expect(screen.queryByText('intent=general (0.61 < 0.75)')).not.toBeInTheDocument();

    // Filter fallbacks
    fireEvent.click(screen.getByRole('button', { name: 'Fallbacks (1)' }));
    expect(screen.getByText('intent=general (0.61 < 0.75)')).toBeInTheDocument();
    expect(screen.queryByText('kept 2/5 candidates')).not.toBeInTheDocument();

    // Refresh
    const fetchesBeforeRefresh = statsFetchCount;
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => {
      expect(statsFetchCount).toBe(fetchesBeforeRefresh + 1);
    });

    // Reset
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    await waitFor(() => {
      expect(resetCallCount).toBe(1);
      expect(screen.getByText('No decision model calls recorded yet.')).toBeInTheDocument();
    });
  });

  it('displays full settings form and execution statistics immediately when disabled', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = getUrlString(input);
      const method = init?.method ?? 'GET';

      if (url.includes('/api/decision/settings') && method === 'GET') {
        return new Response(
          JSON.stringify({
            ...GEMINI_PUBLIC,
            enabled: false,
            effectiveAvailable: false,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/api/decision/stats') && method === 'GET') {
        return new Response(
          JSON.stringify({
            totals: {
              totalCalls: 0,
              successCount: 0,
              fallbackCount: 0,
              failureCount: 0,
              successRate: 0,
              totalLatencyMs: 0,
              avgLatencyMs: 0,
              totalInputTokens: 0,
              totalOutputTokens: 0,
              totalTokens: 0,
              estimatedCostUsd: 0,
              usageReportedCalls: 0,
            },
            byFeature: {
              subagentIntent: {
                totalCalls: 0,
                successCount: 0,
                fallbackCount: 0,
                failureCount: 0,
                successRate: 0,
                totalLatencyMs: 0,
                avgLatencyMs: 0,
                totalInputTokens: 0,
                totalOutputTokens: 0,
                totalTokens: 0,
                estimatedCostUsd: 0,
                usageReportedCalls: 0,
              },
              memoryRerank: {
                totalCalls: 0,
                successCount: 0,
                fallbackCount: 0,
                failureCount: 0,
                successRate: 0,
                totalLatencyMs: 0,
                avgLatencyMs: 0,
                totalInputTokens: 0,
                totalOutputTokens: 0,
                totalTokens: 0,
                estimatedCostUsd: 0,
                usageReportedCalls: 0,
              },
              connectionTest: {
                totalCalls: 0,
                successCount: 0,
                fallbackCount: 0,
                failureCount: 0,
                successRate: 0,
                totalLatencyMs: 0,
                avgLatencyMs: 0,
                totalInputTokens: 0,
                totalOutputTokens: 0,
                totalTokens: 0,
                estimatedCostUsd: 0,
                usageReportedCalls: 0,
              },
            },
            byModel: [],
            recentEvents: [],
            recentEventsLimit: 50,
            updatedAt: 1_700_000_000_000,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    render(<DecisionModelSection />);

    expect(await screen.findByText('Disabled')).toBeInTheDocument();
    expect(screen.getByLabelText('Decision Provider')).toBeInTheDocument();
    expect(screen.getByLabelText('Decision Model ID')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Test Connection' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save Decision Settings' })).toBeInTheDocument();
    expect(screen.getByText('Execution Statistics')).toBeInTheDocument();
  });
});
