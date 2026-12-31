import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type {
  AutomationNotificationPayload,
  DecisionRequest,
  DecisionResponse,
} from '@harni/types';
import {
  AgentCoreEngine,
  AutomationService,
  InMemoryAutomationSecretVault,
  MockProvider,
  SqliteAutomationStore,
  getAutomationMonthKey,
  getAutomationTemplates,
  getNextMonthResetAt,
  type IDecisionClient,
} from '../src/index.js';

const execFileAsync = promisify(execFile);

async function runGit(args: string[], cwd: string): Promise<void> {
  await execFileAsync('git', args, { cwd, windowsHide: true });
}

async function initTempGitRepo(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'harni-auto-p2-'));
  await runGit(['init', '-b', 'main'], dir);
  await runGit(['config', 'user.email', 'harni-p2@example.com'], dir);
  await runGit(['config', 'user.name', 'Harni P2'], dir);
  await fs.writeFile(
    path.join(dir, 'package.json'),
    JSON.stringify({
      name: 'phase2-test-repo',
      private: true,
      scripts: {
        test: 'node -e "console.log(\'test ok\')"',
      },
    }),
    'utf-8',
  );
  await fs.writeFile(path.join(dir, 'README.md'), '# Phase 2 Repo\n', 'utf-8');
  await fs.writeFile(path.join(dir, '.gitignore'), '.env\n.harni-worktrees\n', 'utf-8');
  await runGit(['add', '.'], dir);
  await runGit(['commit', '-m', 'chore: init phase 2 repo'], dir);
  await fs.writeFile(path.join(dir, '.env'), 'TOP_SECRET=sk-proj-supersecret99999999\n', 'utf-8');
  return dir;
}

describe('Automation Phase 2 (Operations, Notifications, Monthly Budget, Templates, Agent Board)', () => {
  let repoDir = '';
  let dbDir = '';
  let engine: AgentCoreEngine;
  let store: SqliteAutomationStore;
  let secretVault: InMemoryAutomationSecretVault;
  let fakeNowMs = Date.UTC(2026, 11, 30, 1, 0, 0); // 2026-12-30 09:00 Asia/Taipei
  let desktopEvents: AutomationNotificationPayload[] = [];
  let webhookCalls: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
  let webhookMode: 'ok' | 'fail_503' = 'ok';
  let service: AutomationService;

  beforeEach(async () => {
    repoDir = await initTempGitRepo();
    dbDir = await fs.mkdtemp(path.join(os.tmpdir(), 'harni-auto-p2-db-'));
    fakeNowMs = Date.UTC(2026, 11, 30, 1, 0, 0);
    desktopEvents = [];
    webhookCalls = [];
    webhookMode = 'ok';

    engine = new AgentCoreEngine({
      workspaceRoot: repoDir,
      defaultProvider: 'ollama',
      defaultModel: 'mock-model-v1',
      gitCheckpointEnabled: true,
      autoTestEnabled: false,
      experienceLearningEnabled: false,
    });
    store = new SqliteAutomationStore({
      dbPath: path.join(dbDir, 'phase2.db'),
      globalExportPath: path.join(dbDir, 'global-automations.json'),
    });
    secretVault = new InMemoryAutomationSecretVault();

    const webhookFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const rawHeaders = init?.headers as Record<string, string> | undefined;
      webhookCalls.push({
        url,
        headers: rawHeaders ?? {},
        body: String(init?.body ?? ''),
      });
      if (webhookMode === 'fail_503') {
        return new Response('upstream unavailable', { status: 503 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };

    service = new AutomationService({
      engine,
      store,
      secretVault,
      nowFn: () => fakeNowMs,
      jitterFn: () => 0,
      webhookFetch,
      webhookRetryBaseDelayMs: 0,
    });
    service.on('automation:notification', (payload: { notification: AutomationNotificationPayload }) => {
      desktopEvents.push(payload.notification);
    });
    service.initialize();
  });

  afterEach(async () => {
    service.dispose();
    store.close();
    await engine.dispose();
    await fs.rm(repoDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 }).catch(() => {});
    await fs.rm(dbDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 }).catch(() => {});
  });

  it('computes calendar-month rollover accurately across Asia/Taipei and America/New_York', () => {
    // 2026-12-31T16:30:00Z is already 2027-01-01 00:30 in Asia/Taipei, still 2026-12-31 11:30 in America/New_York
    const boundaryMs = Date.UTC(2026, 11, 31, 16, 30, 0);
    expect(getAutomationMonthKey(boundaryMs, 'Asia/Taipei')).toBe('2027-01');
    expect(getAutomationMonthKey(boundaryMs, 'America/New_York')).toBe('2026-12');

    // Next reset for 2026-12 in Asia/Taipei is 2026-12-31T16:00:00Z (2027-01-01 00:00 +08:00)
    const decTaipei = Date.UTC(2026, 11, 15, 0, 0, 0);
    expect(getNextMonthResetAt(decTaipei, 'Asia/Taipei')).toBe(Date.UTC(2026, 11, 31, 16, 0, 0));
    // Next reset for 2026-12 in America/New_York (EST UTC-5) is 2027-01-01T05:00:00Z
    expect(getNextMonthResetAt(decTaipei, 'America/New_York')).toBe(Date.UTC(2027, 0, 1, 5, 0, 0));
  });

  it('provides 5 templates, creates paused automations with empty grants, and never auto-approves recommended grants', () => {
    const templates = getAutomationTemplates('zh-TW');
    expect(templates.map((t) => t.id)).toEqual([
      'daily-pr-check',
      'nightly-test-report',
      'dependency-update-scan',
      'docs-sync',
      'issue-triage',
    ]);

    const created = service.createFromTemplate({
      templateId: 'daily-pr-check',
      workspaceRoot: repoDir,
      prompt: '自訂後的唯讀 PR 檢查 prompt（原樣執行，不含任何密鑰 sk-proj-1234567890abcdef）',
    });

    expect(created.enabled).toBe(false);
    expect(created.pausedReason).toBe('created_paused');
    expect(created.permissionGrants).toEqual([]);
    expect(created.templateId).toBe('daily-pr-check');
    expect(created.recommendedGrants?.length).toBeGreaterThanOrEqual(3);
    expect(created.prompt).toContain('自訂後的唯讀 PR 檢查 prompt');
  });

  it(
    'enforces monthly budget auto-pause, rolls over cleanly next month, and reports unmeasured usage truthfully',
    async () => {
      const created = service.createAutomation({
        name: 'Monthly Cap Test',
        prompt: 'UNIQUE_SECRET_PROMPT_LINE_FOR_REDACTION_TEST_9876543210',
        cronExpression: '0 9 * * *',
        timezone: 'Asia/Taipei',
        workspaceRoot: repoDir,
        verificationStages: ['test'],
        budget: {
          maxTokensPerRun: 250,
          maxCostUsdPerRun: 1.0,
          maxTotalTokens: 5_000,
          maxTotalCostUsd: 10.0,
          monthlyMaxTokens: 400,
          monthlyMaxCostUsd: 10.0,
        },
      });
      service.setEnabled(created.id, true);

      // Run 1: Unmeasured provider (no usage reported) — must be marked unmeasured, NOT estimated
      const unmeasuredRes = await service.runNow(created.id, {
        mode: 'strict',
        customProvider: new MockProvider({
          script: [{ text: 'Unmeasured provider response without usage stats.', omitUsage: true }],
        }),
      });
      expect(unmeasuredRes.run.layerUsage?.production.status).toBe('unmeasured');
      expect(unmeasuredRes.run.layerUsage?.production.totalTokens).toBeUndefined();
      expect(unmeasuredRes.run.layerUsage?.decision.status).toBe('not_invoked');
      expect(unmeasuredRes.automation.monthlyTokensUsed).toBe(0);
      expect(unmeasuredRes.automation.monthlyUnmeasuredRuns).toBe(1);
      expect(unmeasuredRes.automation.enabled).toBe(true);

      // Run 2: Measured provider consuming 220 tokens (< 250 per-run, < 400 monthly) -> stays enabled
      const firstMeasuredRes = await service.runNow(created.id, {
        mode: 'strict',
        customProvider: new MockProvider({
          script: [
            {
              text: 'First measured run within monthly budget.',
              usage: { promptTokens: 150, completionTokens: 70, totalTokens: 220 },
            },
          ],
        }),
      });
      expect(firstMeasuredRes.run.layerUsage?.production.status).toBe('measured');
      expect(firstMeasuredRes.run.layerUsage?.production.totalTokens).toBe(220);
      expect(firstMeasuredRes.automation.monthlyTokensUsed).toBe(220);
      expect(firstMeasuredRes.automation.enabled).toBe(true);

      // Run 3: Measured provider consuming 220 tokens (< 250 per-run, cumulative monthly 440 >= 400) -> auto-pause + budget_paused notification
      const measuredRes = await service.runNow(created.id, {
        mode: 'strict',
        customProvider: new MockProvider({
          script: [
            {
              text: 'Second measured run exceeding cumulative monthly token budget.',
              usage: { promptTokens: 150, completionTokens: 70, totalTokens: 220 },
            },
          ],
        }),
      });
      expect(measuredRes.run.layerUsage?.production.status).toBe('measured');
      expect(measuredRes.run.layerUsage?.production.totalTokens).toBe(220);
      expect(measuredRes.run.autoPausedAutomation).toBe(true);
      expect(measuredRes.run.autoPauseReason).toContain('monthly_budget_exceeded');
      expect(measuredRes.automation.enabled).toBe(false);
      expect(desktopEvents.some((e) => e.event === 'budget_paused')).toBe(true);

      const costBefore = service.getCostOverview({ workspaceRoot: repoDir });
      const summaryBefore = costBefore.automations.find((a) => a.automationId === created.id)!;
      expect(summaryBefore.monthKey).toBe('2026-12');
      expect(summaryBefore.isOverBudget).toBe(true);
      expect(summaryBefore.unmeasuredRuns).toBe(1);
      expect(summaryBefore.production.measuredTokens).toBe(440);

      // Attempting to re-enable in the same month must fail
      expect(() => service.setEnabled(created.id, true)).toThrow(/monthly token budget exceeded/i);

      // Advance clock into 2027-01 in Asia/Taipei -> monthly counters reset to 0, still stays paused until user enables!
      fakeNowMs = Date.UTC(2026, 11, 31, 16, 5, 0); // 2027-01-01 00:05 Asia/Taipei
      const afterRollover = service.getAutomation(created.id)!;
      expect(afterRollover.budgetMonthKey).toBe('2027-01');
      expect(afterRollover.monthlyTokensUsed).toBe(0);
      expect(afterRollover.monthlyUnmeasuredRuns).toBe(0);
      expect(afterRollover.enabled).toBe(false);

      // Now user can explicitly re-enable in the new month
      const reEnabled = service.setEnabled(created.id, true);
      expect(reEnabled.enabled).toBe(true);
    },
    60_000,
  );

  it(
    'delivers signed webhooks without secrets/prompt, bounds retries on failure without altering run status, and blocks metadata SSRF',
    async () => {
      // Metadata SSRF must be blocked
      expect(() =>
        service.createWebhook({
          name: 'Bad SSRF',
          url: 'http://169.254.169.254/latest/meta-data/',
        }),
      ).toThrow(/unsafe/i);

      const secret = 'whsec_test_hmac_secret_123456';
      const wh = service.createWebhook({
        name: 'Healthy Hook',
        url: 'https://hooks.example.com/harni',
        secret,
        maxRetries: 2,
      });
      expect(wh.hasSecret).toBe(true);
      expect(JSON.stringify(wh)).not.toContain(secret);

      const secretPrompt =
        'VERY_SENSITIVE_FULL_PROMPT_MUST_NEVER_APPEAR_IN_WEBHOOK_BODY_999888777';
      const auto = service.createAutomation({
        name: 'Webhook Safety Auto',
        prompt: secretPrompt,
        cronExpression: '0 9 * * *',
        timezone: 'Asia/Taipei',
        workspaceRoot: repoDir,
        verificationEnabled: false,
      });

      const okRes = await service.runNow(auto.id, {
        mode: 'strict',
        customProvider: new MockProvider({
          script: [
            {
              text: `echo ${secretPrompt} sk-ant-api03-abcdefghijklmnopqrstuvwxyz012345`,
              usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 },
            },
          ],
        }),
      });
      expect(okRes.run.status).toBe('succeeded');
      expect(webhookCalls).toHaveLength(1);
      const sentBody = webhookCalls[0]!.body;
      expect(sentBody).not.toContain(secretPrompt);
      expect(sentBody).not.toContain('sk-ant-api03-');
      expect(sentBody).not.toContain(secret);
      const expectedSig = `sha256=${crypto.createHmac('sha256', secret).update(sentBody).digest('hex')}`;
      expect(webhookCalls[0]!.headers['X-Harni-Signature-256']).toBe(expectedSig);

      // Now simulate webhook 503 failure -> maxRetries=2 => 3 attempts max, run STILL succeeds!
      webhookCalls = [];
      webhookMode = 'fail_503';
      const failRes = await service.runNow(auto.id, {
        mode: 'strict',
        customProvider: new MockProvider({
          script: [
            {
              text: 'Completed despite webhook outage.',
              usage: { promptTokens: 40, completionTokens: 20, totalTokens: 60 },
            },
          ],
        }),
      });
      expect(failRes.run.status).toBe('succeeded');
      expect(webhookCalls).toHaveLength(3);
      const failedDeliveries = service.listNotificationDeliveries({
        channel: 'webhook',
        status: 'failed',
      });
      expect(failedDeliveries.length).toBeGreaterThanOrEqual(1);
      expect(failedDeliveries[0]!.attempts).toBe(3);
      expect(failedDeliveries[0]!.maxAttempts).toBe(3);
      expect(failedDeliveries[0]!.httpStatus).toBe(503);
    },
    60_000,
  );

  it(
    'supports Agent Board board_only creation, graceful local fallback on failure, filtered runs including needs_human, and zero token export',
    async () => {
      // Configure board token in encrypted vault only
      const boardToken = 'tibclaw_board_token_secret_never_export_xyz';
      service.updateAgentBoardConfig({
        defaultEndpointUrl: 'http://127.0.0.1:4999/mcp',
        token: boardToken,
      });

      const status = service.getAgentBoardStatus();
      expect(status.tokenConfigured).toBe(true);
      expect(JSON.stringify(status)).not.toContain(boardToken);

      // Re-create service with custom dispatcher returning success then failure
      service.dispose();
      let boardShouldFail = false;
      service = new AutomationService({
        engine,
        store,
        secretVault,
        nowFn: () => fakeNowMs,
        jitterFn: () => 0,
        agentBoardDispatcher: async ({ token }) => {
          expect(token).toBe(boardToken);
          if (boardShouldFail) {
            return { ok: false, transport: 'http', errorReason: 'Agent Board 503 Unavailable' };
          }
          return { ok: true, transport: 'http', taskId: 't_101', taskKey: 'BOARD-101' };
        },
      });
      service.initialize();

      const auto = service.createAutomation({
        name: 'Board Integrated Auto',
        prompt: 'Inspect docs and write summary.',
        cronExpression: '0 9 * * *',
        timezone: 'Asia/Taipei',
        workspaceRoot: repoDir,
        executionKind: 'write',
        worktreeIsolation: true,
        verificationEnabled: false,
        agentBoard: {
          mode: 'board_only',
          transport: 'http',
          boardIdOrSlug: 'harni-dev',
          assignedAgentId: 'harni-agent',
        },
      });

      // Verify exported JSON contains ZERO token
      const exported = service.exportJson('workspace', repoDir);
      expect(JSON.stringify(exported)).not.toContain(boardToken);
      const wsFile = await fs.readFile(path.join(repoDir, '.harni', 'automations.json'), 'utf-8');
      expect(wsFile).not.toContain(boardToken);

      // Case 1: Agent Board succeeds in board_only mode -> skips local execution
      const okBoardRun = await service.runNow(auto.id, { mode: 'strict' });
      expect(okBoardRun.run.status).toBe('succeeded');
      expect(okBoardRun.run.agentBoardResult?.status).toBe('created');
      expect(okBoardRun.run.agentBoardResult?.taskKey).toBe('BOARD-101');
      expect(okBoardRun.run.layerUsage?.production.status).toBe('not_invoked');

      // Case 2: Agent Board fails in board_only mode -> gracefully degrades to local worktree run (which flags needs_human!)
      boardShouldFail = true;
      service.approveGrants(auto.id, [{ kind: 'tool', toolName: 'write_file' }]);
      const fallbackRun = await service.runNow(auto.id, {
        mode: 'strict',
        customProvider: new MockProvider({
          script: [
            {
              text: 'Writing isolated report during fallback.',
              toolCalls: [
                {
                  id: 'fb_1',
                  name: 'write_file',
                  arguments: { path: 'docs/fallback.md', content: '# Fallback ok\n' },
                },
              ],
              usage: { promptTokens: 80, completionTokens: 40, totalTokens: 120 },
            },
            {
              text: 'Fallback write completed in worktree.',
              usage: { promptTokens: 90, completionTokens: 30, totalTokens: 120 },
            },
          ],
        }),
      });
      expect(fallbackRun.run.status).toBe('succeeded');
      expect(fallbackRun.run.agentBoardResult?.status).toBe('failed_fallback_local');
      expect(fallbackRun.run.agentBoardResult?.fallbackToLocalRun).toBe(true);
      expect(fallbackRun.run.agentBoardResult?.errorReason).toContain('503');
      expect(fallbackRun.run.needsHuman).toBe(true);
      expect(fallbackRun.run.diffSummary?.acceptStatus).toBe('pending');

      // Verify filtered runs query finds needs_human
      const needsHumanRuns = service.listRunsFiltered({
        automationId: auto.id,
        status: 'needs_human',
      });
      expect(needsHumanRuns).toHaveLength(1);
      expect(needsHumanRuns[0]!.id).toBe(fallbackRun.run.id);

      const searchRuns = service.listRunsFiltered({ search: 'fallback' });
      expect(searchRuns.some((r) => r.id === fallbackRun.run.id)).toBe(true);
    },
    60_000,
  );

  it('captures measured decision layer usage alongside production usage without inflating production counts', async () => {
    const mockDecisionClient: IDecisionClient = {
      decide: async (_req: DecisionRequest): Promise<DecisionResponse> => ({
        latencyMs: 10,
        answers: {
          cadence: {
            type: 'choice',
            choice: 'daily',
            probabilities: { daily: 0.99 },
            confidence: 0.99,
          },
          executionKind: {
            type: 'choice',
            choice: 'readonly',
            probabilities: { readonly: 0.99 },
            confidence: 0.99,
          },
          conversationMode: {
            type: 'choice',
            choice: 'new',
            probabilities: { new: 0.99 },
            confidence: 0.99,
          },
        },
        usage: { totalInputTokens: 45, totalOutputTokens: 0, totalTokens: 45, costUsd: 0.0001 },
      }),
    };
    const ds = engine.getDecisionService();
    Object.defineProperty(ds, 'createClient', { value: () => mockDecisionClient });
    ds.updateConfig({
      enabled: true,
      provider: 'ollama',
      baseURL: 'http://127.0.0.1:11434',
      model: 'd1',
      authMode: 'none',
      useSharedProviderKey: false,
      useSharedGeminiKey: false,
      timeoutMs: 2500,
      minConfidence: 0.75,
      features: { subagentIntent: true, memoryRerank: true },
    });

    const auto = service.createAutomation({
      name: 'Decision Telemetry Auto',
      prompt: 'Check status.',
      cronExpression: '0 9 * * *',
      timezone: 'Asia/Taipei',
      workspaceRoot: repoDir,
      verificationEnabled: false,
    });

    // Run 1: Measured decision call (45 tokens) scoped to run session alongside 125 measured production tokens
    let decisionReportedFlag = true;
    const onStarted = ({ run }: { run: { sessionId: string } }) => {
      const onTaskState = (state: { sessionId?: string }) => {
        if (state.sessionId !== run.sessionId) return;
        engine.off('task:state', onTaskState);
        ds.recordCallEvent({
          feature: 'memoryRerank',
          provider: 'ollama',
          model: 'd1',
          outcome: 'success',
          latencyMs: 12,
          sessionId: run.sessionId,
          ...(decisionReportedFlag
            ? {
                inputTokens: 45,
                outputTokens: 0,
                totalTokens: 45,
                estimatedCostUsd: 0.0001,
                usageReported: true,
              }
            : { usageReported: false }),
        });
      };
      engine.on('task:state', onTaskState);
    };
    service.on('automation:run:started', onStarted);

    const res = await service.runNow(auto.id, {
      mode: 'strict',
      customProvider: new MockProvider({
        script: [
          {
            text: 'Done',
            latencyMs: 30,
            usage: { promptTokens: 100, completionTokens: 25, totalTokens: 125 },
          },
        ],
      }),
    });
    expect(res.run.layerUsage?.production.status).toBe('measured');
    expect(res.run.layerUsage?.production.totalTokens).toBe(125);
    expect(res.run.layerUsage?.decision.status).toBe('measured');
    expect(res.run.layerUsage?.decision.totalTokens).toBe(45);
    expect(res.run.layerUsage?.decision.calls).toBe(1);

    // Run 2: Decision call invoked WITHOUT usage reported -> must show unmeasured (NOT 0 or estimated)
    decisionReportedFlag = false;
    const resUnmeasuredDec = await service.runNow(auto.id, {
      mode: 'strict',
      customProvider: new MockProvider({
        script: [
          {
            text: 'Done 2',
            latencyMs: 30,
            usage: { promptTokens: 100, completionTokens: 25, totalTokens: 125 },
          },
        ],
      }),
    });
    service.off('automation:run:started', onStarted);
    expect(resUnmeasuredDec.run.layerUsage?.production.totalTokens).toBe(125);
    expect(resUnmeasuredDec.run.layerUsage?.decision.status).toBe('unmeasured');
    expect(resUnmeasuredDec.run.layerUsage?.decision.calls).toBe(1);
    expect(resUnmeasuredDec.run.layerUsage?.decision.totalTokens).toBeUndefined();
  });
});
