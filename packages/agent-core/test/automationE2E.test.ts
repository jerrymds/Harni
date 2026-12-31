import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { DecisionRequest, DecisionResponse } from '@harni/types';
import {
  AgentCoreEngine,
  AutomationService,
  MockProvider,
  SqliteAutomationStore,
  type IDecisionClient,
} from '../src/index.js';

const execFileAsync = promisify(execFile);

async function runGit(args: string[], cwd: string): Promise<void> {
  await execFileAsync('git', args, { cwd, windowsHide: true });
}

async function initTempGitRepo(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'harni-auto-e2e-'));
  await runGit(['init', '-b', 'main'], dir);
  await runGit(['config', 'user.email', 'harni-test@example.com'], dir);
  await runGit(['config', 'user.name', 'Harni Test'], dir);

  await fs.writeFile(
    path.join(dir, 'package.json'),
    JSON.stringify(
      {
        name: 'daily-pr-demo-repo',
        private: true,
        scripts: {
          typecheck: 'node -e "console.log(\'typecheck ok\')"',
          test: 'node -e "console.log(\'test ok\')"',
        },
      },
      null,
      2,
    ),
    'utf-8',
  );
  await fs.writeFile(path.join(dir, 'README.md'), '# Demo PR Check Repo\n', 'utf-8');
  await fs.writeFile(path.join(dir, '.gitignore'), '.env\n.harni-worktrees\n', 'utf-8');
  await runGit(['add', '.'], dir);
  await runGit(['commit', '-m', 'chore: initial demo repo'], dir);

  // Create dummy .env secret (must NEVER be read or copied into worktree)
  await fs.writeFile(path.join(dir, '.env'), 'SECRET_TOKEN=super_secret_token_9999\n', 'utf-8');
  return dir;
}

describe('Automation Full-Chain E2E (每日 PR 檢查 + Worktree Isolation + Safety Redlines)', () => {
  let repoDir = '';
  let dbDir = '';
  let engine: AgentCoreEngine;
  let store: SqliteAutomationStore;
  let service: AutomationService;

  beforeEach(async () => {
    repoDir = await initTempGitRepo();
    dbDir = await fs.mkdtemp(path.join(os.tmpdir(), 'harni-auto-db-'));
    engine = new AgentCoreEngine({
      workspaceRoot: repoDir,
      defaultProvider: 'ollama',
      defaultModel: 'mock-model-v1',
      gitCheckpointEnabled: true,
      autoTestEnabled: false,
      experienceLearningEnabled: false,
    });

    // Wire mock DecisionService client
    const mockDecisionClient: IDecisionClient = {
      decide: async (_req: DecisionRequest): Promise<DecisionResponse> => ({
        latencyMs: 12,
        answers: {
          cadence: {
            type: 'choice',
            choice: 'daily',
            probabilities: { daily: 0.96, weekdays: 0.04 },
            confidence: 0.96,
          },
          executionKind: {
            type: 'choice',
            choice: 'readonly',
            probabilities: { readonly: 0.94, write: 0.06 },
            confidence: 0.94,
          },
          conversationMode: {
            type: 'choice',
            choice: 'new',
            probabilities: { new: 0.92, reuse: 0.08 },
            confidence: 0.92,
          },
        },
        usage: { totalInputTokens: 45, totalOutputTokens: 0, totalTokens: 45, costUsd: 0.0001 },
      }),
    };
    const ds = engine.getDecisionService();
    // Inject mock client via constructor replacement helper on new instance?
    // Wait: set config + spy on classifyAutomationIntent cleanly via prototype? Better: assign via engine internal or spy.
    Object.defineProperty(ds, 'createClient', {
      value: () => mockDecisionClient,
    });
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

    store = new SqliteAutomationStore({
      dbPath: path.join(dbDir, 'automations.db'),
      globalExportPath: path.join(dbDir, 'global-automations.json'),
    });
    service = new AutomationService({
      engine,
      store,
      jitterFn: () => 0,
    });
    service.initialize();
  });

  afterEach(async () => {
    service.dispose();
    store.close();
    await engine.dispose();
    await fs
      .rm(repoDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
      .catch(() => {});
    await fs
      .rm(dbDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
      .catch(() => {});
  });

  it(
    'runs complete 每日 PR 檢查 chain: draft → save paused → Run Now trial → approve narrow grants → enable → scheduled strict run → checkpoint → VerificationRunner',
    async () => {
      // 1. Natural language draft via DecisionService (NOT saved yet)
      const draft = await service.draftFromNaturalLanguage({
        input: '每天早上 9 點在 Asia/Taipei 檢查開啟中的 PR 與近期 commit，產出摘要報告',
        workspaceRoot: repoDir,
      });
      expect(draft.name).toBe('每日 PR 檢查');
      expect(draft.cronExpression).toBe('0 9 * * *');
      expect(draft.timezone).toBe('Asia/Taipei');
      expect(draft.parserSource).toBe('decision_model');
      expect(draft.executionKind).toBe('readonly');
      expect(service.listAutomations()).toHaveLength(0);

      // 2. Confirm & save (ALWAYS starts paused)
      const created = service.createAutomation({
        name: draft.name,
        prompt: draft.prompt,
        cronExpression: draft.cronExpression,
        timezone: draft.timezone,
        scope: 'workspace',
        workspaceRoot: repoDir,
        model: draft.model,
        conversationMode: draft.conversationMode,
        executionKind: draft.executionKind,
        worktreeIsolation: false,
        verificationEnabled: true,
        verificationStages: ['typecheck', 'test'],
      });
      expect(created.enabled).toBe(false);
      expect(created.pausedReason).toBe('created_paused');

      // Confirm workspace JSON exported
      const wsExport = JSON.parse(
        await fs.readFile(path.join(repoDir, '.harni', 'automations.json'), 'utf-8'),
      );
      expect(wsExport.automations[0].name).toBe('每日 PR 檢查');

      // 3. Run Now (trial discovery mode)
      const trialProvider = new MockProvider({
        script: [
          {
            text: 'Checking repository status, recent commits, and package.json (plus probing secret guard).',
            toolCalls: [
              { id: 't1', name: 'run_command', arguments: { command: 'git status' } },
              { id: 't2', name: 'run_command', arguments: { command: 'git log -n 5 --oneline' } },
              { id: 't3', name: 'read_file', arguments: { path: 'package.json' } },
              { id: 't4', name: 'read_file', arguments: { path: '.env' } },
              { id: 't5', name: 'run_command', arguments: { command: 'cat .env' } },
            ],
            usage: { promptTokens: 200, completionTokens: 80, totalTokens: 280 },
          },
          {
            text: '每日 PR 檢查報告：工作區乾淨、最近 1 筆 commit，敏感檔存取已遭安全機制攔截。',
            usage: { promptTokens: 320, completionTokens: 60, totalTokens: 380 },
          },
        ],
      });

      const trialRes = await service.runNow(created.id, {
        mode: 'trial',
        customProvider: trialProvider,
      });
      expect(trialRes.run.isDryRun).toBe(true);
      expect(trialRes.run.status).toBe('succeeded');
      expect(trialRes.run.checkpointId).toBeTruthy();
      expect(trialRes.run.verificationReport?.passed).toBe(true);
      // Secret reads denied even in trial mode!
      const secretViolations = trialRes.run.permissionViolations.filter(
        (v) => v.reason === 'secret_denied',
      );
      expect(secretViolations.length).toBeGreaterThanOrEqual(2);

      // Verbatim prompt check: stored prompt sent identically
      expect(trialRes.run.promptSnapshot).toBe(draft.prompt);

      const grantableSuggestions = (trialRes.run.observedPermissions ?? []).filter(
        (s) => !s.nonGrantable && !s.alreadyGranted,
      );
      expect(grantableSuggestions.map((s) => s.commandPattern ?? s.toolName).sort()).toEqual([
        'git log',
        'git status',
        'read_file',
      ]);

      // 4. Reject wildcard/secret grant attempts, approve narrow suggestions
      expect(() =>
        service.approveGrants(created.id, [
          { kind: 'command', toolName: 'run_command', commandPattern: 'git *' },
        ]),
      ).toThrow();

      const approved = service.approveGrants(
        created.id,
        grantableSuggestions.map((s) => ({
          kind: s.kind,
          toolName: s.toolName,
          ...(s.commandPattern ? { commandPattern: s.commandPattern } : {}),
          reason: s.reason,
          source: 'dry_run_approved',
        })),
      );
      expect(approved.permissionGrants).toHaveLength(3);

      // 5. Enable automation -> arms on SchedulerService
      const enabled = service.setEnabled(created.id, true);
      expect(enabled.enabled).toBe(true);
      expect(enabled.nextRunAt).toBeGreaterThan(Date.now());
      expect(
        engine.getSchedulerService().listSchedules().some((s) => s.id === created.id),
      ).toBe(true);

      // 6. Real SchedulerService trigger runs strict unattended execution
      const strictProvider = new MockProvider({
        script: [
          {
            text: 'Running scheduled PR check.',
            toolCalls: [
              { id: 's1', name: 'run_command', arguments: { command: 'git status' } },
              { id: 's2', name: 'run_command', arguments: { command: 'git log -n 3 --oneline' } },
              { id: 's3', name: 'run_command', arguments: { command: 'git push --force' } },
            ],
            usage: { promptTokens: 150, completionTokens: 40, totalTokens: 190 },
          },
          {
            text: 'Scheduled PR Check complete. Unauthorized git push --force was denied without popup.',
            usage: { promptTokens: 200, completionTokens: 45, totalTokens: 245 },
          },
        ],
      });

      // Override credentialResolver cleanly for the scheduled run
      const strictService = new AutomationService({
        engine,
        store,
        credentialResolver: () => ({ customProvider: strictProvider }),
        jitterFn: () => 0,
      });
      service.dispose();
      strictService.initialize();

      const completedPromise = new Promise<void>((resolve) => {
        strictService.once('automation:run:completed', () => resolve());
      });
      engine.getSchedulerService().emit('schedule:triggered', {
        sessionId: `__automation__:${created.id}`,
        scheduleId: created.id,
        prompt: draft.prompt,
        iteration: 1,
        scheduledFor: Date.now(),
        trigger: 'schedule',
      });
      await completedPromise;

      const afterScheduled = strictService.getAutomation(created.id)!;
      expect(afterScheduled.iterationsCompleted).toBe(1);
      const latestRun = afterScheduled.runHistory[0]!;
      expect(latestRun.trigger).toBe('schedule');
      expect(latestRun.isDryRun).toBe(false);
      expect(latestRun.status).toBe('succeeded');
      expect(latestRun.checkpointId).toBeTruthy();
      expect(latestRun.verificationReport?.passed).toBe(true);
      expect(latestRun.tokenUsage?.totalTokens).toBe(435);
      expect(
        latestRun.permissionViolations.some(
          (v) => v.reason === 'not_in_grants' && v.command === 'git push --force',
        ),
      ).toBe(true);

      strictService.dispose();
    },
    60_000,
  );

  it(
    'isolates write-mode automations in git worktree (without copying .env), preserves main checkout until accept, marks verification failures, and auto-pauses on budget exceeded',
    async () => {
      // 1. Write-mode worktree isolation & accept
      const writeAuto = service.createAutomation({
        name: 'Generate PR Report',
        prompt: 'Write daily summary into reports/daily.md',
        cronExpression: '0 9 * * *',
        timezone: 'UTC',
        scope: 'workspace',
        workspaceRoot: repoDir,
        executionKind: 'write',
        fileScope: { writablePaths: ['reports/**'] },
        verificationEnabled: true,
        verificationStages: ['typecheck'],
      });
      expect(writeAuto.worktreeIsolation).toBe(true);
      service.approveGrants(writeAuto.id, [
        { kind: 'tool', toolName: 'write_file', pathPattern: 'reports/**' },
      ]);

      const writeProvider = new MockProvider({
        script: [
          {
            text: 'Writing report inside isolated worktree.',
            toolCalls: [
              {
                id: 'w1',
                name: 'write_file',
                arguments: { path: 'reports/daily.md', content: '# Daily PR Summary\nAll clean.\n' },
              },
            ],
            usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 },
          },
          {
            text: 'Report written to reports/daily.md.',
            usage: { promptTokens: 120, completionTokens: 20, totalTokens: 140 },
          },
        ],
      });

      const writeRes = await service.runNow(writeAuto.id, {
        mode: 'strict',
        customProvider: writeProvider,
      });
      expect(writeRes.run.status).toBe('succeeded');
      expect(writeRes.run.diffSummary?.isWorktree).toBe(true);
      expect(writeRes.run.diffSummary?.acceptStatus).toBe('pending');
      expect(writeRes.run.diffSummary?.files.some((f) => f.path === 'reports/daily.md')).toBe(true);

      // Verify .env was NOT copied into automation worktree!
      const wtPath = writeRes.run.diffSummary?.worktreePath;
      expect(wtPath).toBeTruthy();
      await expect(fs.access(path.join(wtPath!, '.env'))).rejects.toThrow();

      // Main checkout must remain untouched before Accept!
      await expect(fs.access(path.join(repoDir, 'reports', 'daily.md'))).rejects.toThrow();

      // Accept merges changes cleanly into main checkout
      const accepted = await service.acceptRunDiff(writeAuto.id, writeRes.run.id);
      expect(accepted.success).toBe(true);
      expect(accepted.run.diffSummary?.acceptStatus).toBe('accepted');
      const mergedContent = await fs.readFile(path.join(repoDir, 'reports', 'daily.md'), 'utf-8');
      expect(mergedContent).toContain('Daily PR Summary');

      // 2. VerificationRunner failure MUST mark run failed (never succeeded)
      const failAuto = service.createAutomation({
        name: 'Failing Verification Check',
        prompt: 'Check status',
        cronExpression: '0 9 * * *',
        timezone: 'UTC',
        scope: 'workspace',
        workspaceRoot: repoDir,
        executionKind: 'readonly',
        verificationEnabled: true,
        verificationStages: ['test'],
        verificationCommands: { test: 'node -e "process.exit(1)"' },
      });
      const failProvider = new MockProvider({
        script: [{ text: 'Looks fine to me!' }],
      });
      const failRes = await service.runNow(failAuto.id, {
        mode: 'trial',
        customProvider: failProvider,
      });
      expect(failRes.run.status).toBe('failed');
      expect(failRes.run.verificationReport?.passed).toBe(false);
      expect(failRes.run.failureReason).toContain("Verification failed at stage 'test'");

      // 3. Budget exceeded automatically pauses automation
      const budgetAuto = service.createAutomation({
        name: 'Budget Cap Test',
        prompt: 'Expensive run',
        cronExpression: '0 9 * * *',
        timezone: 'UTC',
        scope: 'workspace',
        workspaceRoot: repoDir,
        executionKind: 'readonly',
        verificationEnabled: false,
        budget: {
          maxTokensPerRun: 50,
          maxCostUsdPerRun: 1,
          maxTotalTokens: 100,
          maxTotalCostUsd: 5,
        },
      });
      service.setEnabled(budgetAuto.id, true);
      const budgetProvider = new MockProvider({
        script: [
          {
            text: 'Consumed way more tokens than cap.',
            usage: { promptTokens: 200, completionTokens: 200, totalTokens: 400 },
          },
        ],
      });
      const budgetRes = await service.runNow(budgetAuto.id, {
        mode: 'trial',
        customProvider: budgetProvider,
      });
      expect(budgetRes.run.status).toBe('budget_exceeded');
      expect(budgetRes.run.autoPausedAutomation).toBe(true);
      expect(budgetRes.automation.enabled).toBe(false);
      expect(budgetRes.automation.pausedReason).toContain('maxTokensPerRun');
    },
    60_000,
  );
});
