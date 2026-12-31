import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { AutomationWithHistory } from '@harni/types';
import { AutomationsPanel } from './AutomationsPanel.js';
import { Header } from '../Layout/Header.js';
import { useAgentStore } from '../../store/useAgentStore.js';

const MOCK_AUTO: AutomationWithHistory = {
  id: 'auto_demo_1',
  name: '每日 PR 檢查',
  prompt: 'Check open PRs and produce a concise risk summary.',
  cronExpression: '0 9 * * *',
  timezone: 'Asia/Taipei',
  scope: 'workspace',
  workspaceRoot: '/test/workspace',
  model: 'gemini-2.5-flash',
  conversationMode: 'new',
  enabled: false,
  pausedReason: 'created_paused',
  executionKind: 'readonly',
  worktreeIsolation: false,
  permissionGrants: [],
  maxRuntimeMs: 300_000,
  budget: {
    maxTokensPerRun: 100_000,
    maxCostUsdPerRun: 0.5,
    maxTotalTokens: 1_000_000,
    maxTotalCostUsd: 5.0,
    monthlyMaxTokens: 1_000_000,
    monthlyMaxCostUsd: 5.0,
  },
  maxIterations: 50,
  iterationsCompleted: 0,
  jitterMs: 15_000,
  missedTriggerPolicy: 'skip',
  overlapPolicy: 'skip',
  maxParallelRuns: 1,
  verificationEnabled: true,
  cumulativeTokensUsed: 420,
  cumulativeCostUsd: 0.0012,
  createdAt: Date.now() - 60_000,
  updatedAt: Date.now(),
  runHistory: [
    {
      id: 'run_trial_1',
      automationId: 'auto_demo_1',
      trigger: 'dry_run',
      isDryRun: true,
      status: 'succeeded',
      sessionId: 'auto_run_trial_1',
      promptSnapshot: 'Check open PRs and produce a concise risk summary.',
      startedAt: Date.now() - 10_000,
      finishedAt: Date.now() - 5_000,
      durationMs: 5_000,
      tokenUsage: { promptTokens: 300, completionTokens: 120, totalTokens: 420 },
      estimatedCostUsd: 0.0012,
      checkpointId: 'ckpt_demo_1',
      diffSummary: {
        isWorktree: true,
        worktreeBranch: 'harni/task-auto_run_trial_1',
        checkpointId: 'ckpt_demo_1',
        files: [{ path: 'reports/daily.md', status: 'untracked', additions: 12, deletions: 0 }],
        totalAdditions: 12,
        totalDeletions: 0,
        patchPreview: '+++ new untracked file: reports/daily.md',
        acceptStatus: 'pending',
      },
      verificationReport: {
        passed: true,
        workspaceRoot: '/test/workspace',
        stages: [
          { stage: 'typecheck', status: 'passed', durationMs: 1200 },
          { stage: 'test', status: 'passed', durationMs: 800 },
        ],
        totalDurationMs: 2000,
        timestamp: Date.now(),
      },
      observedPermissions: [
        {
          id: 'sugg_1',
          kind: 'command',
          toolName: 'run_command',
          commandPattern: 'git status',
          observedInputPreview: 'git status',
          reason: "Allow single command prefix 'git status'",
          alreadyGranted: false,
        },
        {
          id: 'sugg_secret',
          kind: 'tool',
          toolName: 'read_file',
          pathPattern: '.env',
          observedInputPreview: '.env',
          reason: 'Blocked secret path access',
          alreadyGranted: false,
          nonGrantable: true,
          nonGrantableReason: 'Secret access is permanently denied',
        },
      ],
      permissionViolations: [
        {
          timestamp: Date.now() - 7_000,
          toolName: 'read_file',
          reason: 'secret_denied',
          target: '.env',
          message: "Access denied by SecretGuard: '.env' is protected.",
        },
      ],
      outputSummary: 'All PR checks passed; .env access was blocked.',
    },
  ],
};

describe('AutomationsPanel & Header view integration', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useAgentStore.setState({
      activeWorkspaceView: 'automations',
      automationActiveSubTab: 'overview',
      automations: [MOCK_AUTO],
      selectedAutomationId: MOCK_AUTO.id,
      isLoadingAutomations: false,
      isRunningAutomationId: null,
      isDraftingAutomation: false,
      automationError: null,
      automationModalOpen: false,
      automationEditingId: null,
      automationDraft: null,
      automationTemplateForModal: null,
      automationTemplates: [],
      automationRunsFiltered: [],
      automationCostOverview: null,
      automationNotificationSettings: null,
      automationNotificationDeliveries: [],
      automationLiveNotifications: [],
      automationAgentBoardStatus: null,
      automationAgentBoardCatalog: null,
      automationTriggerEvents: [],
      automationConditionOverview: null,
      automationDaemonStatus: null,
      workspaceInfo: { rootPath: '/test/workspace', totalFiles: 1, isGitRepo: true },
      folders: [{ id: 'f1', name: 'Workspace', path: '/test/workspace', createdAt: 0 }],
      activeFolderId: 'f1',
    });
  });

  it('switches to Automations view via Header dropdown', () => {
    useAgentStore.setState({ activeWorkspaceView: 'chat' });
    render(<Header />);
    const select = screen.getByTestId('workspace-view-select') as HTMLSelectElement;
    expect(screen.getByRole('option', { name: '自動化' })).toBeInTheDocument();
    fireEvent.change(select, { target: { value: 'automations' } });
    expect(useAgentStore.getState().activeWorkspaceView).toBe('automations');
  });

  it('renders list, verbatim prompt, trial suggestions (excluding non-grantable), run history, diff accept, and calls API actions', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/grants/approve')) {
        return new Response(
          JSON.stringify({
            automation: {
              ...MOCK_AUTO,
              permissionGrants: [
                {
                  id: 'g1',
                  kind: 'command',
                  toolName: 'run_command',
                  commandPattern: 'git status',
                  approvedAt: Date.now(),
                  source: 'dry_run_approved',
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/toggle')) {
        return new Response(
          JSON.stringify({ automation: { ...MOCK_AUTO, enabled: true, pausedReason: undefined } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/accept')) {
        return new Response(
          JSON.stringify({ success: true, automation: MOCK_AUTO }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ automations: [MOCK_AUTO] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    render(<AutomationsPanel />);

    expect(screen.getByTestId('automation-detail-prompt')).toHaveTextContent(MOCK_AUTO.prompt);
    expect(screen.getByText('cmd: git status')).toBeInTheDocument();
    expect(screen.getByText('不可授權')).toBeInTheDocument();
    expect(screen.getByText('typecheck: passed')).toBeInTheDocument();
    expect(screen.getByText('test: passed')).toBeInTheDocument();

    // Approve selected narrow grant (only the 1 grantable item should be selected)
    const approveBtn = screen.getByTestId('automation-approve-grants-btn');
    expect(approveBtn).toHaveTextContent('(1)');
    fireEvent.click(approveBtn);
    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        expect.stringContaining('/api/automations/auto_demo_1/grants/approve'),
        expect.any(Object),
      );
    });

    // Enable toggle
    fireEvent.click(screen.getByTestId('automation-toggle-auto_demo_1'));
    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        expect.stringContaining('/api/automations/auto_demo_1/toggle'),
        expect.any(Object),
      );
    });

    // Accept pending worktree diff
    fireEvent.click(screen.getByTestId('accept-diff-run_trial_1'));
    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        expect.stringContaining('/api/automations/auto_demo_1/runs/run_trial_1/accept'),
        expect.any(Object),
      );
    });
  });

  it('opens Create Automation modal, parses natural language draft, and submits paused creation', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/automations/draft')) {
        return new Response(
          JSON.stringify({
            draft: {
              name: '每日 PR 檢查',
              prompt: 'Self-contained PR inspection prompt',
              cronExpression: '0 9 * * *',
              timezone: 'Asia/Taipei',
              scope: 'workspace',
              workspaceRoot: '/test/workspace',
              model: 'gemini-2.5-flash',
              conversationMode: 'new',
              executionKind: 'readonly',
              worktreeIsolation: false,
              maxRuntimeMs: 300_000,
              budget: MOCK_AUTO.budget,
              maxIterations: 50,
              jitterMs: 15_000,
              missedTriggerPolicy: 'skip',
              overlapPolicy: 'skip',
              maxParallelRuns: 1,
              verificationEnabled: true,
              parserSource: 'decision_model',
              promptSource: 'llm',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/api/automations')) {
        return new Response(JSON.stringify({ automations: [MOCK_AUTO], automation: MOCK_AUTO }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ automations: [MOCK_AUTO] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    render(<AutomationsPanel />);
    fireEvent.click(screen.getByTestId('automation-new-btn'));
    expect(screen.getByTestId('automation-create-modal')).toBeInTheDocument();

    fireEvent.change(screen.getByTestId('automation-nl-input'), {
      target: { value: '每天早上 9 點在 Asia/Taipei 檢查 PR' },
    });
    fireEvent.click(screen.getByTestId('automation-nl-parse-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('automation-draft-parser-badge')).toHaveTextContent('決策模型');
    });
    expect((screen.getByTestId('automation-name-input') as HTMLInputElement).value).toBe('每日 PR 檢查');
    expect((screen.getByTestId('automation-prompt-input') as HTMLTextAreaElement).value).toBe(
      'Self-contained PR inspection prompt',
    );

    fireEvent.click(screen.getByTestId('automation-save-btn'));
    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        expect.stringContaining('/api/automations'),
        expect.objectContaining({ method: 'POST' }),
      );
    });
  });

  it('switches across Phase 2 sub-tabs (Templates, Cost with Unmeasured badge, Notifications) and filters run history', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/automations/templates')) {
        return new Response(
          JSON.stringify({
            templates: [
              'daily-pr-check',
              'nightly-test-report',
              'dependency-update-scan',
              'docs-sync',
              'issue-triage',
            ].map((id) => ({
              id,
              category: 'review',
              name: `Template ${id}`,
              description: `Description for ${id}`,
              prompt: `Prompt for ${id}`,
              recommendedCron: '0 9 * * *',
              recommendedTimezone: 'Asia/Taipei',
              executionKind: 'readonly',
              worktreeIsolation: false,
              recommendedGrants: [
                { kind: 'command', toolName: 'run_command', commandPattern: 'git status', reason: 'Read status' },
              ],
              defaultBudget: MOCK_AUTO.budget,
              defaultMaxIterations: 50,
              defaultMaxRuntimeMs: 300_000,
              verificationEnabled: true,
              tags: ['test'],
            })),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/api/automations/cost-summary')) {
        return new Response(
          JSON.stringify({
            generatedAt: Date.now(),
            automations: [
              {
                automationId: MOCK_AUTO.id,
                automationName: MOCK_AUTO.name,
                enabled: false,
                monthKey: '2026-12',
                timezone: 'Asia/Taipei',
                nextResetAt: Date.UTC(2026, 11, 31, 16, 0, 0),
                monthlyMaxTokens: 1_000_000,
                monthlyMaxCostUsd: 5.0,
                production: { measuredTokens: 0, measuredCostUsd: 0, measuredRuns: 0, unmeasuredRuns: 1 },
                decision: {
                  measuredTokens: 45,
                  measuredCostUsd: 0.0001,
                  measuredCalls: 1,
                  totalCalls: 1,
                  unmeasuredRuns: 0,
                  notInvokedRuns: 0,
                },
                combinedMeasuredTokens: 45,
                combinedMeasuredCostUsd: 0.0001,
                tokenUtilizationPct: 0.1,
                costUtilizationPct: 0.1,
                isOverBudget: false,
                totalRunsInMonth: 1,
                unmeasuredRuns: 1,
              },
            ],
            totals: {
              productionMeasuredTokens: 0,
              productionMeasuredCostUsd: 0,
              decisionMeasuredTokens: 45,
              decisionMeasuredCostUsd: 0.0001,
              decisionMeasuredCalls: 1,
              decisionTotalCalls: 1,
              combinedMeasuredTokens: 45,
              combinedMeasuredCostUsd: 0.0001,
              totalRunsInMonth: 1,
              unmeasuredRuns: 1,
              overBudgetCount: 0,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/api/automations/runs')) {
        return new Response(
          JSON.stringify({
            runs: [
              {
                ...MOCK_AUTO.runHistory[0]!,
                automationName: MOCK_AUTO.name,
                needsHuman: true,
                needsHumanReason: 'Waiting for accept',
                layerUsage: {
                  production: { status: 'unmeasured', costStatus: 'unmeasured' },
                  decision: {
                    status: 'measured',
                    calls: 1,
                    measuredCalls: 1,
                    totalTokens: 45,
                    costUsd: 0.0001,
                    costStatus: 'measured',
                  },
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/api/automations/notifications/settings')) {
        return new Response(
          JSON.stringify({
            settings: {
              desktopEnabled: true,
              desktopEvents: ['needs_human', 'budget_paused'],
              webhookEnabled: true,
              webhooks: [],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/api/automations/notifications/deliveries')) {
        return new Response(JSON.stringify({ deliveries: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/api/automations/agent-board/config')) {
        return new Response(
          JSON.stringify({
            status: { mcpConnected: false, httpEndpointConfigured: false, tokenConfigured: false },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/api/automations/condition-summary')) {
        return new Response(
          JSON.stringify({
            generatedAt: Date.now(),
            automations: [],
            totals: {
              evaluatedCount: 0,
              executedCount: 0,
              skippedCount: 0,
              skipRatePct: 0,
              estimatedSavedTokens: 0,
              estimatedSavedCostUsd: 0,
              decisionTokensSpent: 0,
              decisionCostSpent: 0,
            },
            recentDecisions: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ automations: [MOCK_AUTO] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    render(<AutomationsPanel />);

    // History filter triggers server filter query for needs_human
    fireEvent.change(screen.getByTestId('history-filter-status'), {
      target: { value: 'needs_human' },
    });
    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        expect.stringContaining('status=needs_human'),
        expect.anything(),
      );
    });

    // Templates tab renders all 5 built-in templates and opens prefilled modal
    fireEvent.click(screen.getByTestId('automation-tab-templates'));
    await waitFor(() => {
      expect(screen.getByTestId('automation-template-card-daily-pr-check')).toBeInTheDocument();
      expect(screen.getByTestId('automation-template-card-issue-triage')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId('apply-template-btn-daily-pr-check'));
    expect(screen.getByTestId('automation-create-modal')).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: '取消' })[0]!);

    // Cost tab explicitly shows 未量測 for unmeasured production layer
    fireEvent.click(screen.getByTestId('automation-tab-cost'));
    await waitFor(() => {
      expect(screen.getByTestId('cost-unmeasured-runs-count')).toHaveTextContent('1');
      expect(screen.getAllByText(/未量測/).length).toBeGreaterThanOrEqual(2);
    });

    // Notifications & Agent Board tab
    fireEvent.click(screen.getByTestId('automation-tab-notifications'));
    await waitFor(() => {
      expect(screen.getByTestId('automation-notifications-view')).toBeInTheDocument();
      expect(screen.getByTestId('desktop-notifications-toggle')).toBeChecked();
    });
  });

  it('renders conditional skip run card, supports skipped filter, and displays Phase 3 Events & Gate sub-tab', async () => {
    const skippedAuto: AutomationWithHistory = {
      ...MOCK_AUTO,
      triggers: {
        enabled: true,
        kinds: ['git_push', 'file_change', 'webhook', 'ci_failure'],
        cooldownMs: 60_000,
        dedupeWindowMs: 300_000,
        webhookEnabled: true,
        hasWebhookSecret: true,
        maskedWebhookSecret: 'inb***999',
      },
      condition: {
        enabled: true,
        rulePrompt: 'Skip docs-only edits.',
        watchPaths: ['src/**'],
        fallbackPolicy: 'heuristic',
      },
      runHistory: [
        {
          id: 'run_skipped_1',
          automationId: MOCK_AUTO.id,
          trigger: 'file_change',
          isDryRun: false,
          status: 'skipped',
          sessionId: 'auto_run_skipped_1',
          promptSnapshot: MOCK_AUTO.prompt,
          startedAt: Date.now() - 2_000,
          finishedAt: Date.now() - 1_900,
          durationMs: 100,
          permissionViolations: [],
          triggerEvent: {
            kind: 'file_change',
            source: 'fs_watch',
            changedFiles: ['docs/README.md'],
          },
          conditionEvaluation: {
            evaluated: true,
            decision: 'skip',
            reason: 'Only docs/README.md changed outside watchPaths src/**.',
            decisionSource: 'heuristic',
            confidence: 0.92,
            decisionTokens: 32,
            decisionCostUsd: 0.0001,
            decisionMeasured: true,
            estimatedSavedTokens: 3000,
            estimatedSavedCostUsd: 0.05,
            savingsMethod: 'configured_baseline',
            evaluatedAt: Date.now() - 1_950,
          },
        },
        ...MOCK_AUTO.runHistory,
      ],
    };

    useAgentStore.setState({
      automations: [skippedAuto],
      selectedAutomationId: skippedAuto.id,
    });

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/automations/runs')) {
        return new Response(
          JSON.stringify({
            runs: [
              {
                ...skippedAuto.runHistory[0]!,
                automationName: skippedAuto.name,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/api/automations/condition-summary')) {
        return new Response(
          JSON.stringify({
            generatedAt: Date.now(),
            automations: [
              {
                automationId: skippedAuto.id,
                automationName: skippedAuto.name,
                enabled: true,
                evaluatedCount: 4,
                executedCount: 1,
                skippedCount: 3,
                skipRatePct: 75,
                estimatedSavedTokens: 9000,
                estimatedSavedCostUsd: 0.15,
                decisionTokensSpent: 120,
                decisionCostSpent: 0.0003,
              },
            ],
            totals: {
              evaluatedCount: 4,
              executedCount: 1,
              skippedCount: 3,
              skipRatePct: 75,
              estimatedSavedTokens: 9000,
              estimatedSavedCostUsd: 0.15,
              decisionTokensSpent: 120,
              decisionCostSpent: 0.0003,
            },
            recentDecisions: [
              {
                runId: 'run_skipped_1',
                automationId: skippedAuto.id,
                automationName: skippedAuto.name,
                trigger: 'file_change',
                startedAt: Date.now() - 2_000,
                evaluation: skippedAuto.runHistory[0]!.conditionEvaluation!,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/api/automations/daemon-status')) {
        return new Response(
          JSON.stringify({
            status: {
              running: true,
              pid: 42424,
              startedAt: Date.now() - 30_000,
              logPath: '/home/user/.harni/logs/automation-daemon.log',
              stateFilePath: '/home/user/.harni/daemon.json',
              armedAutomations: 1,
              watchedWorkspaces: ['/test/workspace'],
              stats: {
                triggersReceived: 5,
                runsExecuted: 2,
                runsSkippedByGate: 3,
                triggersDeduplicated: 1,
                triggersCooldownSkipped: 0,
                signatureFailures: 1,
                estimatedSavedCostUsd: 0.15,
              },
              selfHostedNote: 'Self-hosted local headless daemon running on your own machine/server (no cloud hosting).',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/api/automations/events/trigger')) {
        return new Response(
          JSON.stringify({
            results: [
              {
                automationId: skippedAuto.id,
                auditRecord: {
                  id: 'trig_sim_1',
                  automationId: skippedAuto.id,
                  automationName: skippedAuto.name,
                  kind: 'git_push',
                  source: 'web_simulator',
                  outcome: 'triggered',
                  reason: 'Triggered by git_push',
                  createdAt: Date.now(),
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/api/automations/events')) {
        return new Response(
          JSON.stringify({
            events: [
              {
                id: 'trig_evt_1',
                automationId: skippedAuto.id,
                automationName: skippedAuto.name,
                kind: 'file_change',
                source: 'fs_watch',
                outcome: 'gate_skipped',
                reason: 'Skipped docs-only change',
                createdAt: Date.now() - 2_000,
              },
              {
                id: 'trig_evt_2',
                automationId: skippedAuto.id,
                automationName: skippedAuto.name,
                kind: 'webhook',
                source: 'inbound_webhook',
                outcome: 'signature_failed',
                reason: 'Invalid HMAC signature',
                createdAt: Date.now() - 1_000,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ automations: [skippedAuto] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    render(<AutomationsPanel />);

    // Verify skipped run card renders conditionEvaluation details & trigger event summary
    expect(screen.getByTestId('run-trigger-event-run_skipped_1')).toHaveTextContent('docs/README.md');
    expect(screen.getByTestId('run-condition-card-run_skipped_1')).toHaveTextContent(
      'Only docs/README.md changed outside watchPaths src/**.',
    );
    expect(screen.getByTestId('run-condition-card-run_skipped_1')).toHaveTextContent('$0.0500');

    // Verify 'skipped' status filter triggers server query
    fireEvent.change(screen.getByTestId('history-filter-status'), {
      target: { value: 'skipped' },
    });
    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        expect.stringContaining('status=skipped'),
        expect.anything(),
      );
    });

    // Switch to Phase 3 Events & Gate sub-tab
    fireEvent.click(screen.getByTestId('automation-tab-events'));
    await waitFor(() => {
      expect(screen.getByTestId('automation-events-view')).toBeInTheDocument();
      expect(screen.getByTestId('condition-kpi-evaluated')).toHaveTextContent('4');
      expect(screen.getByTestId('condition-kpi-skipped')).toHaveTextContent('3');
      expect(screen.getByTestId('condition-kpi-saved-cost')).toHaveTextContent('$0.1500');
      expect(screen.getByTestId('daemon-running-badge')).toHaveTextContent('執行中');
      expect(screen.getByTestId('trigger-audit-row-trig_evt_1')).toBeInTheDocument();
      expect(screen.getByTestId('trigger-audit-row-trig_evt_2')).toBeInTheDocument();
    });

    // Dispatch simulated event
    fireEvent.click(screen.getByTestId('simulator-dispatch-btn'));
    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        expect.stringContaining('/api/automations/events/trigger'),
        expect.objectContaining({ method: 'POST' }),
      );
    });
  });
});
