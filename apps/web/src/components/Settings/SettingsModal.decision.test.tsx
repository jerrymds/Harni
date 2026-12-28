import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { DecisionModelPublicConfig, DecisionStatsSnapshot } from '@harni/types';
import { SettingsModal } from './SettingsModal.js';
import { useAgentStore } from '../../store/useAgentStore.js';
import { setCurrentLocale } from '../../i18n/index.js';

const MOCK_DECISION_SETTINGS: DecisionModelPublicConfig = {
  enabled: false,
  provider: 'gemini',
  baseURL: 'https://generativelanguage.googleapis.com',
  model: 'gemini-decision-2',
  authMode: 'x-goog-api-key',
  useSharedProviderKey: true,
  useSharedGeminiKey: true,
  sharedKeyProvider: 'gemini',
  hasOwnApiKey: false,
  hasSharedProviderKey: false,
  hasSharedGeminiKey: false,
  requiresApiKey: true,
  effectiveAvailable: false,
  blockedByLocalOnly: false,
  timeoutMs: 2500,
  minConfidence: 0.75,
  features: {
    subagentIntent: true,
    memoryRerank: true,
  },
};

const EMPTY_DECISION_STATS: DecisionStatsSnapshot = {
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
};

function getUrlString(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof Request) return input.url;
  return String(input);
}

describe('SettingsModal - Decision Tab', () => {
  const originalActions = {
    fetchWorkflowPlugins: useAgentStore.getState().fetchWorkflowPlugins,
    fetchCredentials: useAgentStore.getState().fetchCredentials,
    fetchAnthropicAuthStatus: useAgentStore.getState().fetchAnthropicAuthStatus,
    fetchOpenAIAuthStatus: useAgentStore.getState().fetchOpenAIAuthStatus,
    fetchModels: useAgentStore.getState().fetchModels,
    fetchSkills: useAgentStore.getState().fetchSkills,
    setSettingsOpen: useAgentStore.getState().setSettingsOpen,
    openSettingsTab: useAgentStore.getState().openSettingsTab,
  };

  beforeEach(() => {
    localStorage.clear();
    setCurrentLocale('zh-TW');
    vi.restoreAllMocks();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = getUrlString(input);
      if (url.includes('/api/decision/settings')) {
        return new Response(JSON.stringify(MOCK_DECISION_SETTINGS), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/api/decision/stats')) {
        return new Response(JSON.stringify(EMPTY_DECISION_STATS), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    useAgentStore.setState({
      ...originalActions,
      locale: 'zh-TW',
      fetchWorkflowPlugins: vi.fn().mockResolvedValue(undefined),
      fetchCredentials: vi.fn().mockResolvedValue(undefined),
      fetchAnthropicAuthStatus: vi.fn().mockResolvedValue(undefined),
      fetchOpenAIAuthStatus: vi.fn().mockResolvedValue(undefined),
      fetchModels: vi.fn().mockResolvedValue(undefined),
      fetchSkills: vi.fn().mockResolvedValue(undefined),
      isSettingsOpen: false,
      settingsInitialTab: null,
    });
  });

  afterEach(() => {
    useAgentStore.setState({
      ...originalActions,
      isSettingsOpen: false,
      settingsInitialTab: null,
    });
    vi.restoreAllMocks();
  });

  it('does not render DecisionModelSection inside the default Models tab', () => {
    useAgentStore.setState({ isSettingsOpen: true, settingsInitialTab: 'models' });
    render(<SettingsModal />);

    expect(screen.queryByRole('switch', { name: /切換 決策模型/i })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('決策模型供應商')).not.toBeInTheDocument();
  });

  it('switches to the Decision tab, shows DecisionModelSection, and hides Models tab content', async () => {
    useAgentStore.setState({ isSettingsOpen: true, settingsInitialTab: 'models' });
    render(<SettingsModal />);

    const decisionTabBtn = screen.getByRole('button', { name: '決策模型' });
    fireEvent.click(decisionTabBtn);

    expect(decisionTabBtn.className).toContain('border-b-2');
    expect(await screen.findByRole('switch', { name: /切換 決策模型/i })).toBeInTheDocument();
    expect(screen.getByLabelText('決策模型供應商')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '儲存決策設定' })).toBeInTheDocument();
    expect(screen.queryByRole('switch', { name: /切換 純本機隱私模式/i })).not.toBeInTheDocument();
  });

  it('opens directly on the Decision tab when openSettingsTab("decision") is called', async () => {
    useAgentStore.getState().openSettingsTab('decision');
    render(<SettingsModal />);

    const decisionTabBtn = screen.getByRole('button', { name: '決策模型' });
    expect(decisionTabBtn.className).toContain('border-b-2');
    expect(await screen.findByRole('switch', { name: /切換 決策模型/i })).toBeInTheDocument();
    expect(screen.getByLabelText('決策模型供應商')).toBeInTheDocument();
  });

  it('renders clean tab labels without English suffixes in Chinese locales and preserves English labels', () => {
    const cases: Array<{ locale: 'zh-TW' | 'zh-CN' | 'en'; expected: string[] }> = [
      { locale: 'zh-TW', expected: ['模型', '決策模型', '工具', '技能', '記憶', 'MCP', '外觀'] },
      { locale: 'zh-CN', expected: ['模型', '决策模型', '工具', '技能', '记忆', 'MCP', '外观'] },
      { locale: 'en', expected: ['Models', 'Decision', 'Tools', 'Skills', 'Memory', 'MCP', 'Appearance'] },
    ];

    for (const { locale, expected } of cases) {
      setCurrentLocale(locale);
      useAgentStore.setState({ locale, isSettingsOpen: true, settingsInitialTab: 'models' });
      const { unmount } = render(<SettingsModal />);
      for (const label of expected) {
        expect(screen.getByRole('button', { name: label })).toBeInTheDocument();
      }
      unmount();
    }
  });
});
