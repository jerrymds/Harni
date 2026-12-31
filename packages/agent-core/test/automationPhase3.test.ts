import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import type {
  AutomationNotificationPayload,
  AutomationTriggerAuditRecord,
  DecisionRequest,
  DecisionResponse,
} from '@harni/types';
import {
  AgentCoreEngine,
  AutomationDaemon,
  AutomationService,
  InMemoryAutomationSecretVault,
  MockProvider,
  SqliteAutomationStore,
  type IDecisionClient,
} from '../src/index.js';

const execFileAsync = promisify(execFile);

async function runGit(args: string[], cwd: string): Promise<void> {
  await execFileAsync('git', args, { cwd, windowsHide: true });
}

async function initTempGitRepo(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'harni-auto-p3-'));
  await runGit(['init', '-b', 'main'], dir);
  await runGit(['config', 'user.email', 'harni-p3@example.com'], dir);
  await runGit(['config', 'user.name', 'Harni P3'], dir);
  await fs.mkdir(path.join(dir, 'src'), { recursive: true });
  await fs.mkdir(path.join(dir, 'docs'), { recursive: true });
  await fs.writeFile(
    path.join(dir, 'package.json'),
    JSON.stringify({
      name: 'phase3-test-repo',
      private: true,
      scripts: { test: 'node -e "process.exit(0)"' },
    }),
    'utf-8',
  );
  await fs.writeFile(path.join(dir, 'src', 'index.ts'), 'export const v = 1;\n', 'utf-8');
  await fs.writeFile(path.join(dir, 'docs', 'README.md'), '# Docs\n', 'utf-8');
  await fs.writeFile(path.join(dir, '.gitignore'), '.env\n.harni-worktrees\n', 'utf-8');
  await runGit(['add', '.'], dir);
  await runGit(['commit', '-m', 'chore: init phase 3 repo'], dir);
  await fs.writeFile(path.join(dir, '.env'), 'SECRET_TOKEN=sk-proj-phase3secret99999999\n', 'utf-8');
  return dir;
}

function signWebhook(secret: string, body: string): string {
  const hex = crypto.createHmac('sha256', secret).update(body).digest('hex');
  return `sha256=${hex}`;
}

describe('Automation Phase 3 (Event Triggers, Conditional Gate, Headless Daemon)', () => {
  let repoDir = '';
  let dbDir = '';
  let fakeNowMs = Date.UTC(2026, 11, 30, 8, 0, 0);
  let engine: AgentCoreEngine;
  let store: SqliteAutomationStore;
  let secretVault: InMemoryAutomationSecretVault;
  let service: AutomationService;
  let triggerAuditEvents: AutomationTriggerAuditRecord[] = [];
  let notifications: AutomationNotificationPayload[] = [];

  beforeEach(async () => {
    repoDir = await initTempGitRepo();
    dbDir = await fs.mkdtemp(path.join(os.tmpdir(), 'harni-auto-p3-db-'));
    fakeNowMs = Date.UTC(2026, 11, 30, 8, 0, 0);
    triggerAuditEvents = [];
    notifications = [];

    engine = new AgentCoreEngine({
      workspaceRoot: repoDir,
      defaultProvider: 'ollama',
      defaultModel: 'mock-model-v1',
      gitCheckpointEnabled: true,
      autoTestEnabled: false,
      experienceLearningEnabled: false,
    });
    store = new SqliteAutomationStore({
      dbPath: path.join(dbDir, 'phase3.db'),
      globalExportPath: path.join(dbDir, 'global-automations.json'),
    });
    secretVault = new InMemoryAutomationSecretVault();
    service = new AutomationService({
      engine,
      store,
      secretVault,
      nowFn: () => fakeNowMs,
      jitterFn: () => 0,
    });
    service.on('automation:trigger:event', (ev: AutomationTriggerAuditRecord) => {
      triggerAuditEvents.push(ev);
    });
    service.on('automation:notification', (payload: { notification: AutomationNotificationPayload }) => {
      notifications.push(payload.notification);
    });
    service.initialize();
  }, 60_000);

  afterEach(async () => {
    service.dispose();
    store.close();
    await engine.dispose();
    await fs.rm(repoDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 }).catch(() => {});
    await fs.rm(dbDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 }).catch(() => {});
  }, 60_000);

  it('ignores events for paused automations (paused_ignored) and enforces dedupe + cooldown', async () => {
    const auto = service.createAutomation({
      name: 'Event Guarded Auto',
      prompt: 'Inspect pushed code.',
      cronExpression: '0 9 * * *',
      timezone: 'UTC',
      workspaceRoot: repoDir,
      verificationEnabled: false,
      triggers: {
        enabled: true,
        kinds: ['git_push', 'file_change', 'webhook', 'ci_failure'],
        cooldownMs: 60_000,
        dedupeWindowMs: 300_000,
        branchPatterns: ['main', 'release/*'],
      },
    });
    expect(auto.enabled).toBe(false);

    // 1. Newly created paused automation MUST ignore event triggers
    const pausedRes = await service.dispatchEventTrigger(
      {
        kind: 'git_push',
        source: 'git_hook',
        branch: 'main',
        commitSha: '111111111111',
        changedFiles: ['src/index.ts'],
      },
      { automationId: auto.id },
    );
    expect(pausedRes).toHaveLength(1);
    expect(pausedRes[0]!.auditRecord.outcome).toBe('paused_ignored');
    expect(pausedRes[0]!.run).toBeUndefined();

    // Enable automation
    service.setEnabled(auto.id, true);

    // 2. First git_push executes
    const mockProvider = new MockProvider({
      script: [
        { text: 'Checked push 1.', usage: { promptTokens: 40, completionTokens: 10, totalTokens: 50 } },
        { text: 'Checked push 2.', usage: { promptTokens: 40, completionTokens: 10, totalTokens: 50 } },
      ],
    });
    const firstRes = await service.dispatchEventTrigger(
      {
        kind: 'git_push',
        source: 'git_hook',
        eventId: 'evt-push-1',
        branch: 'main',
        commitSha: 'aaaa1111',
        changedFiles: ['src/index.ts'],
      },
      { automationId: auto.id, customProvider: mockProvider },
    );
    expect(firstRes[0]!.auditRecord.outcome).toBe('triggered');
    expect(firstRes[0]!.run?.status).toBe('succeeded');
    expect(firstRes[0]!.run?.trigger).toBe('git_push');

    // 3. Same eventId within dedupeWindowMs -> deduplicated
    fakeNowMs += 5_000;
    const dedupRes = await service.dispatchEventTrigger(
      {
        kind: 'git_push',
        source: 'git_hook',
        eventId: 'evt-push-1',
        branch: 'main',
        commitSha: 'aaaa1111',
        changedFiles: ['src/index.ts'],
      },
      { automationId: auto.id, customProvider: mockProvider },
    );
    expect(dedupRes[0]!.auditRecord.outcome).toBe('deduplicated');
    expect(dedupRes[0]!.run).toBeUndefined();

    // 4. Different event within cooldownMs (60_000ms) -> cooldown_skipped
    fakeNowMs += 10_000;
    const cooldownRes = await service.dispatchEventTrigger(
      {
        kind: 'ci_failure',
        source: 'ci',
        eventId: 'evt-ci-1',
        branch: 'main',
        ciWorkflow: 'test',
        ciStatus: 'failure',
      },
      { automationId: auto.id, customProvider: mockProvider },
    );
    expect(cooldownRes[0]!.auditRecord.outcome).toBe('cooldown_skipped');
    expect(cooldownRes[0]!.run).toBeUndefined();

    // 5. After cooldownMs elapses -> triggers ci_failure
    fakeNowMs += 65_000;
    const ciRes = await service.dispatchEventTrigger(
      {
        kind: 'ci_failure',
        source: 'ci',
        eventId: 'evt-ci-2',
        branch: 'main',
        ciWorkflow: 'test',
        ciStatus: 'failure',
      },
      { automationId: auto.id, customProvider: mockProvider },
    );
    expect(ciRes[0]!.auditRecord.outcome).toBe('triggered');
    expect(ciRes[0]!.run?.status).toBe('succeeded');
    expect(ciRes[0]!.run?.trigger).toBe('ci_failure');

    // Audit records persisted in SQLite
    const storedEvents = service.listTriggerEvents({ automationId: auto.id });
    expect(storedEvents.map((e) => e.outcome)).toEqual([
      'triggered',
      'cooldown_skipped',
      'deduplicated',
      'triggered',
      'paused_ignored',
    ]);
    expect(triggerAuditEvents.length).toBeGreaterThanOrEqual(5);
  });

  it('enforces HMAC-SHA256 webhook signature verification without storing or leaking secrets', async () => {
    const rawSecret = 'super-inbound-secret-sk-live-1234567890';
    const auto = service.createAutomation({
      name: 'Webhook Auto',
      prompt: 'Handle webhook.',
      cronExpression: '0 9 * * *',
      timezone: 'UTC',
      workspaceRoot: repoDir,
      verificationEnabled: false,
      triggers: {
        enabled: true,
        kinds: ['webhook', 'git_push'],
        cooldownMs: 0,
        dedupeWindowMs: 300_000,
        webhookEnabled: true,
      },
    });
    service.setEnabled(auto.id, true);

    const body = JSON.stringify({
      kind: 'webhook',
      eventId: 'wh-evt-1',
      payloadSummary: 'Deploy webhook',
    });

    // 1. No secret configured -> 401 signature_failed
    const noSecretRes = await service.handleInboundWebhook({
      automationId: auto.id,
      rawBody: body,
      headers: { 'x-harni-signature-256': signWebhook(rawSecret, body) },
      remoteIp: '127.0.0.1',
    });
    expect(noSecretRes.accepted).toBe(false);
    expect(noSecretRes.statusCode).toBe(401);
    expect(noSecretRes.outcome).toBe('signature_failed');

    // 2. Store secret in vault (NOT in automations table or export JSON)
    const hydrated = service.setInboundWebhookSecret(auto.id, rawSecret);
    expect(hydrated.triggers?.hasWebhookSecret).toBe(true);
    expect(hydrated.triggers?.maskedWebhookSecret).toBeTruthy();
    expect(hydrated.triggers?.maskedWebhookSecret).not.toContain(rawSecret);

    const exported = service.exportJson('workspace', repoDir);
    const exportedJson = JSON.stringify(exported);
    expect(exportedJson).not.toContain(rawSecret);
    expect(exported.automations[0]?.triggers?.hasWebhookSecret).toBeUndefined();

    // 3. Invalid signature -> 403 signature_failed, secret never leaked in audit reason
    const badSigRes = await service.handleInboundWebhook({
      automationId: auto.id,
      rawBody: body,
      headers: { 'x-harni-signature-256': `sha256=${'0'.repeat(64)}` },
      remoteIp: '127.0.0.1',
    });
    expect(badSigRes.accepted).toBe(false);
    expect(badSigRes.statusCode).toBe(403);
    expect(badSigRes.outcome).toBe('signature_failed');
    expect(badSigRes.auditRecord.reason).not.toContain(rawSecret);

    // 4. Valid signature -> 200 triggered
    const goodSigRes = await service.handleInboundWebhook({
      automationId: auto.id,
      rawBody: body,
      headers: { 'x-harni-signature-256': signWebhook(rawSecret, body) },
      remoteIp: '127.0.0.1',
    });
    expect(goodSigRes.accepted).toBe(true);
    expect(goodSigRes.statusCode).toBe(200);
    expect(goodSigRes.outcome).toBe('triggered');
    expect(goodSigRes.auditRecord.signatureValid).toBe(true);
    expect(goodSigRes.run?.trigger).toBe('webhook');
  });

  it('evaluates conditional gate via DecisionService before production LLM, preserves verbatim prompt, and tracks savings', async () => {
    let nextGateDecision: 'run' | 'skip' = 'skip';
    let nextReasonCat: 'irrelevant_files' | 'actionable_change' = 'irrelevant_files';
    const capturedDecisionInputs: string[] = [];

    const mockDecisionClient: IDecisionClient = {
      decide: async (req: DecisionRequest): Promise<DecisionResponse> => {
        capturedDecisionInputs.push(req.input);
        return {
          latencyMs: 14,
          answers: {
            decision: {
              type: 'choice',
              choice: nextGateDecision,
              probabilities: { run: nextGateDecision === 'run' ? 0.94 : 0.06, skip: nextGateDecision === 'skip' ? 0.94 : 0.06 },
              confidence: 0.94,
            },
            reasonCategory: {
              type: 'choice',
              choice: nextReasonCat,
              probabilities: { [nextReasonCat]: 0.92 },
              confidence: 0.92,
            },
          },
          usage: {
            totalInputTokens: 60,
            totalOutputTokens: 0,
            totalTokens: 60,
            costUsd: 0.0002,
          },
        };
      },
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

    const verbatimPrompt = 'EXACT VERBATIM PROMPT: Audit src/ changes and summarize.';
    const conditionRule = 'Only run when TypeScript files under src/ changed; skip docs-only edits.';

    const auto = service.createAutomation({
      name: 'Conditional Gate Auto',
      prompt: verbatimPrompt,
      cronExpression: '0 9 * * *',
      timezone: 'UTC',
      workspaceRoot: repoDir,
      verificationEnabled: false,
      budget: {
        maxTokensPerRun: 50_000,
        maxCostUsdPerRun: 0.25,
        maxTotalTokens: 500_000,
        maxTotalCostUsd: 2.5,
        monthlyMaxTokens: 500_000,
        monthlyMaxCostUsd: 2.5,
      },
      triggers: {
        enabled: true,
        kinds: ['git_push'],
        cooldownMs: 0,
        dedupeWindowMs: 300_000,
      },
      condition: {
        enabled: true,
        rulePrompt: conditionRule,
        watchPaths: ['src/**'],
        skipWhenNoDiff: false,
        fallbackPolicy: 'heuristic',
        estimatedTokensPerRun: 12_000,
        estimatedCostUsdPerRun: 0.08,
      },
    });
    service.setEnabled(auto.id, true);

    let prodCalls = 0;
    const seenProductionPrompts: string[] = [];
    const countingProvider = new MockProvider({
      script: [
        {
          text: 'Audited src/index.ts cleanly.',
          usage: { promptTokens: 200, completionTokens: 50, totalTokens: 250 },
        },
      ],
    });
    const origStream = countingProvider.streamCompletion.bind(countingProvider);
    countingProvider.streamCompletion = async (
      messages,
      systemPrompt,
      tools,
      onChunk,
      signal,
    ) => {
      prodCalls += 1;
      for (const msg of messages) {
        if (msg.role === 'user') {
          seenProductionPrompts.push(String(msg.content));
        }
      }
      return origStream(messages, systemPrompt, tools, onChunk, signal);
    };

    // Case 1: docs-only change -> DecisionService returns 'skip'
    nextGateDecision = 'skip';
    nextReasonCat = 'irrelevant_files';
    const skipRes = await service.dispatchEventTrigger(
      {
        kind: 'git_push',
        source: 'git_hook',
        eventId: 'gate-skip-1',
        branch: 'main',
        changedFiles: ['docs/README.md'],
      },
      { automationId: auto.id, customProvider: countingProvider },
    );
    expect(prodCalls).toBe(0);
    expect(skipRes[0]!.auditRecord.outcome).toBe('gate_skipped');
    expect(skipRes[0]!.run?.status).toBe('skipped');
    expect(skipRes[0]!.run?.conditionEvaluation?.decision).toBe('skip');
    expect(skipRes[0]!.run?.conditionEvaluation?.decisionSource).toBe('decision_model');
    expect(skipRes[0]!.run?.conditionEvaluation?.estimatedSavedTokens).toBe(12_000);
    expect(skipRes[0]!.run?.conditionEvaluation?.estimatedSavedCostUsd).toBe(0.08);
    expect(skipRes[0]!.run?.conditionEvaluation?.savingsMethod).toBe('configured_baseline');
    expect(skipRes[0]!.run?.layerUsage?.production.status).toBe('not_invoked');
    expect(skipRes[0]!.run?.layerUsage?.decision.status).toBe('measured');
    expect(skipRes[0]!.run?.layerUsage?.decision.totalTokens).toBe(60);
    expect(notifications.some((n) => n.event === 'run_skipped')).toBe(true);

    // Case 2: src/ change -> DecisionService returns 'run'; production LLM runs with verbatim prompt (no rulePrompt injected!)
    nextGateDecision = 'run';
    nextReasonCat = 'actionable_change';
    const runRes = await service.dispatchEventTrigger(
      {
        kind: 'git_push',
        source: 'git_hook',
        eventId: 'gate-run-1',
        branch: 'main',
        changedFiles: ['src/index.ts'],
      },
      { automationId: auto.id, customProvider: countingProvider },
    );
    expect(prodCalls).toBe(1);
    expect(runRes[0]!.auditRecord.outcome).toBe('triggered');
    expect(runRes[0]!.run?.status).toBe('succeeded');
    expect(runRes[0]!.run?.conditionEvaluation?.decision).toBe('run');
    expect(runRes[0]!.run?.layerUsage?.production.totalTokens).toBe(250);
    expect(runRes[0]!.run?.layerUsage?.decision.status).toBe('measured');
    expect(runRes[0]!.run?.layerUsage?.decision.totalTokens).toBe(60);
    expect(runRes[0]!.run?.promptSnapshot).toBe(verbatimPrompt);
    expect(seenProductionPrompts.join('\n')).toContain(verbatimPrompt);
    expect(seenProductionPrompts.join('\n')).not.toContain(conditionRule);
    expect(capturedDecisionInputs.length).toBe(2);

    const overview = service.getConditionOverview({ workspaceRoot: repoDir });
    expect(overview.totals.evaluatedCount).toBe(2);
    expect(overview.totals.executedCount).toBe(1);
    expect(overview.totals.skippedCount).toBe(1);
    expect(overview.totals.skipRatePct).toBe(50);
    expect(overview.totals.estimatedSavedTokens).toBe(12_000);
    expect(overview.totals.estimatedSavedCostUsd).toBe(0.08);
    expect(overview.totals.decisionTokensSpent).toBe(120);
  });

  it('runs AutomationDaemon headless lifecycle with HTTP inbound webhook, git_push ref poll, status & secret-redacted logs', async () => {
    const daemonDbPath = path.join(dbDir, 'daemon.db');
    const stateFilePath = path.join(dbDir, 'daemon.json');
    const logFilePath = path.join(dbDir, 'logs', 'daemon.log');
    const daemonSecretVault = new InMemoryAutomationSecretVault();
    const webhookSecret = 'whsec_daemon_secret_abcdef1234567890';

    // Pre-seed an automation in daemonDbPath
    const seedStore = new SqliteAutomationStore({ dbPath: daemonDbPath, autoExportJson: false });
    const created = seedStore.create({
      name: 'Daemon Monitored Auto',
      prompt: 'Analyze repo changes.',
      cronExpression: '0 9 * * *',
      timezone: 'UTC',
      workspaceRoot: repoDir,
      verificationEnabled: false,
      triggers: {
        enabled: true,
        kinds: ['git_push', 'webhook', 'file_change'],
        cooldownMs: 0,
        dedupeWindowMs: 300_000,
        webhookEnabled: true,
      },
    });
    seedStore.update(created.id, { enabled: true, pausedReason: null });
    seedStore.close();

    daemonSecretVault.setSecret(`automation-inbound-webhook:${created.id}`, webhookSecret);

    const daemon = new AutomationDaemon({
      workspaceRoot: repoDir,
      dbPath: daemonDbPath,
      stateFilePath,
      logFilePath,
      httpPort: 0,
      httpBindHost: '127.0.0.1',
      watchFiles: true,
      pollGitIntervalMs: 0,
      heartbeatIntervalMs: 0,
      secretVault: daemonSecretVault,
      customProvider: new MockProvider({
        script: [
          { text: 'Handled inbound webhook.', usage: { promptTokens: 20, completionTokens: 10, totalTokens: 30 } },
          { text: 'Handled file_change watch.', usage: { promptTokens: 20, completionTokens: 10, totalTokens: 30 } },
          { text: 'Handled git ref poll.', usage: { promptTokens: 20, completionTokens: 10, totalTokens: 30 } },
        ],
      }),
    });

    const startedStatus = await daemon.start();
    try {
      expect(startedStatus.running).toBe(true);
      expect(startedStatus.pid).toBe(process.pid);
      expect(startedStatus.httpPort).toBeGreaterThan(0);
      expect(startedStatus.armedAutomations).toBe(1);
      expect(startedStatus.watchedWorkspaces).toContain(path.resolve(repoDir));

      // 1. Check /health endpoint
      const healthRes = await fetch(`http://127.0.0.1:${startedStatus.httpPort}/health`);
      expect(healthRes.status).toBe(200);
      const healthJson = (await healthRes.json()) as { running: boolean; armedAutomations: number };
      expect(healthJson.running).toBe(true);
      expect(healthJson.armedAutomations).toBe(1);

      // 2. Check /inbound/:id with invalid signature -> 403
      const payload = JSON.stringify({
        kind: 'webhook',
        eventId: 'daemon-wh-1',
        payloadSummary: 'Ping with secret sk-proj-shouldberedacted99999999',
      });
      const badRes = await fetch(
        `http://127.0.0.1:${startedStatus.httpPort}/inbound/${created.id}`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Harni-Signature-256': `sha256=${'f'.repeat(64)}`,
          },
          body: payload,
        },
      );
      expect(badRes.status).toBe(403);

      // 3. Check /inbound/:id with valid HMAC-SHA256 signature -> 200
      const goodRes = await fetch(
        `http://127.0.0.1:${startedStatus.httpPort}/inbound/${created.id}`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Harni-Signature-256': signWebhook(webhookSecret, payload),
          },
          body: payload,
        },
      );
      expect(goodRes.status).toBe(200);
      const goodJson = (await goodRes.json()) as { accepted: boolean; outcome: string; runStatus?: string };
      expect(goodJson.accepted).toBe(true);
      expect(goodJson.outcome).toBe('triggered');
      expect(goodJson.runStatus).toBe('succeeded');

      // 4. Test file_change fs.watch and git ref polling on new commit
      await daemon.pollGitRefsNow(); // seeds initial snapshot
      await fs.writeFile(path.join(repoDir, 'src', 'index.ts'), 'export const v = 2;\n', 'utf-8');
      // Wait for 300ms fs.watch debounce + execution
      const watchDeadline = Date.now() + 5000;
      while (Date.now() < watchDeadline && daemon.getStatus().stats.runsExecuted < 2) {
        await new Promise((r) => setTimeout(r, 100));
      }
      await runGit(['add', 'src/index.ts'], repoDir);
      await runGit(['commit', '-m', 'feat: bump v'], repoDir);
      await daemon.pollGitRefsNow();

      const midStatus = daemon.getStatus();
      expect(midStatus.stats.runsExecuted).toBeGreaterThanOrEqual(2);
      expect(midStatus.stats.signatureFailures).toBe(1);
      const runs = daemon.getStore().listRuns(created.id, 20);
      expect(runs.some((r) => r.trigger === 'webhook')).toBe(true);
      expect(runs.some((r) => r.trigger === 'git_push')).toBe(true);
    } finally {
      const stoppedStatus = await daemon.stop();
      expect(stoppedStatus.running).toBe(false);
    }

    // Verify state file & redacted log file persisted on disk
    const persistedState = JSON.parse(await fs.readFile(stateFilePath, 'utf-8')) as { running: boolean };
    expect(persistedState.running).toBe(false);

    const logContent = await fs.readFile(logFilePath, 'utf-8');
    expect(logContent).toContain('AutomationDaemon started');
    expect(logContent).toContain('AutomationDaemon stopped cleanly');
    expect(logContent).not.toContain(webhookSecret);
  }, 60_000);
});
