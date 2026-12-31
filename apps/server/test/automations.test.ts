import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFile } from 'node:child_process';
import * as crypto from 'node:crypto';
import { promisify } from 'node:util';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type {
  AutomationConditionOverview,
  AutomationDaemonStatus,
  AutomationDraft,
  AutomationExportPayload,
  AutomationTriggerAuditRecord,
  AutomationWithHistory,
} from '@harni/types';
import { MockProvider } from '@harni/agent-core';
import { createApp, type AppInstance } from '../src/server.js';

const execFileAsync = promisify(execFile);

describe('Server Automations REST API', () => {
  let tempDir = '';
  let dbDir = '';
  let app: AppInstance;
  let port: number;

  beforeAll(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'harni-srv-auto-'));
    dbDir = await fs.mkdtemp(path.join(os.tmpdir(), 'harni-srv-auto-db-'));
    await execFileAsync('git', ['init', '-b', 'main'], { cwd: tempDir, windowsHide: true });
    await execFileAsync('git', ['config', 'user.email', 'test@example.com'], { cwd: tempDir, windowsHide: true });
    await execFileAsync('git', ['config', 'user.name', 'Test'], { cwd: tempDir, windowsHide: true });
    await fs.writeFile(
      path.join(tempDir, 'package.json'),
      JSON.stringify({
        name: 'srv-auto-test',
        scripts: {
          test: 'node -e "console.log(\'ok\')"',
        },
      }),
      'utf-8',
    );
    await execFileAsync('git', ['add', '.'], { cwd: tempDir, windowsHide: true });
    await execFileAsync('git', ['commit', '-m', 'init'], { cwd: tempDir, windowsHide: true });

    app = createApp({
      port: 0,
      workspaceRoot: tempDir,
      dbPath: path.join(dbDir, 'server.db'),
      automationGlobalExportPath: path.join(dbDir, 'global-automations.json'),
      automationJitterFn: () => 0,
      automationCredentialResolver: () => ({
        customProvider: new MockProvider({
          script: [
            {
              text: 'Checking git status',
              toolCalls: [{ id: 'c1', name: 'run_command', arguments: { command: 'git status' } }],
              usage: { promptTokens: 50, completionTokens: 20, totalTokens: 70 },
            },
            {
              text: 'All clean',
              usage: { promptTokens: 60, completionTokens: 15, totalTokens: 75 },
            },
          ],
        }),
      }),
    });
    port = await app.start();
  }, 60_000);

  afterAll(async () => {
    if (app) await app.stop();
    await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
    await fs.rm(dbDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  });

  it(
    'supports draft → create (paused) → run-now trial → approve grants → toggle → export/import → delete',
    async () => {
      const base = `http://localhost:${port}`;

      // 1. Draft
      const draftRes = await fetch(`${base}/api/automations/draft`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          input: '每天早上 9 點在 Asia/Taipei 檢查開啟中的 PR',
          workspaceRoot: tempDir,
        }),
      });
      expect(draftRes.status).toBe(200);
      const { draft } = (await draftRes.json()) as { draft: AutomationDraft };
      expect(draft.cronExpression).toBe('0 9 * * *');
      expect(draft.timezone).toBe('Asia/Taipei');

      // 2. Create (always paused)
      const createRes = await fetch(`${base}/api/automations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: draft.name,
          prompt: draft.prompt,
          cronExpression: draft.cronExpression,
          timezone: draft.timezone,
          workspaceRoot: tempDir,
          verificationStages: ['test'],
        }),
      });
      expect(createRes.status).toBe(201);
      const { automation: created } = (await createRes.json()) as {
        automation: AutomationWithHistory;
      };
      expect(created.enabled).toBe(false);

      // 3. Reject invalid cron / grant
      const badCreate = await fetch(`${base}/api/automations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Bad Cron',
          prompt: 'hi',
          cronExpression: 'not a cron',
          workspaceRoot: tempDir,
        }),
      });
      expect(badCreate.status).toBe(400);

      // 4. Run Now (trial)
      const runRes = await fetch(`${base}/api/automations/${created.id}/run-now`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'trial' }),
      });
      expect(runRes.status).toBe(200);
      const runData = (await runRes.json()) as {
        run: { status: string; observedPermissions?: Array<{ commandPattern?: string }> };
      };
      expect(runData.run.status).toBe('succeeded');
      expect(
        runData.run.observedPermissions?.some((p) => p.commandPattern === 'git status'),
      ).toBe(true);

      // 5. Reject unsafe wildcard grant, then approve narrow grant
      const badGrantRes = await fetch(`${base}/api/automations/${created.id}/grants/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          grants: [{ kind: 'command', toolName: 'run_command', commandPattern: 'git *' }],
        }),
      });
      expect(badGrantRes.status).toBe(400);

      const grantRes = await fetch(`${base}/api/automations/${created.id}/grants/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          grants: [{ kind: 'command', toolName: 'run_command', commandPattern: 'git status' }],
        }),
      });
      expect(grantRes.status).toBe(200);
      const grantData = (await grantRes.json()) as { automation: AutomationWithHistory };
      expect(grantData.automation.permissionGrants).toHaveLength(1);
      const grantId = grantData.automation.permissionGrants[0]!.id;

      // 6. Toggle enable -> pause
      const enableRes = await fetch(`${base}/api/automations/${created.id}/toggle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: true }),
      });
      expect(enableRes.status).toBe(200);
      const enabledData = (await enableRes.json()) as { automation: AutomationWithHistory };
      expect(enabledData.automation.enabled).toBe(true);
      expect(enabledData.automation.nextRunAt).toBeGreaterThan(Date.now());

      // 7. Revoke grant
      const revokeRes = await fetch(
        `${base}/api/automations/${created.id}/grants/${grantId}`,
        { method: 'DELETE' },
      );
      expect(revokeRes.status).toBe(200);
      const revokedData = (await revokeRes.json()) as { automation: AutomationWithHistory };
      expect(revokedData.automation.permissionGrants).toHaveLength(0);

      // 8. Export & import (always imports paused)
      const exportRes = await fetch(
        `${base}/api/automations/export?scope=workspace&workspaceRoot=${encodeURIComponent(tempDir)}`,
      );
      expect(exportRes.status).toBe(200);
      const exportPayload = (await exportRes.json()) as AutomationExportPayload;
      expect(exportPayload.schemaVersion).toBe(1);
      expect(exportPayload.automations).toHaveLength(1);

      const importRes = await fetch(`${base}/api/automations/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(exportPayload),
      });
      expect(importRes.status).toBe(201);
      const importedData = (await importRes.json()) as { automations: AutomationWithHistory[] };
      expect(importedData.automations[0]?.enabled).toBe(false);

      // 9. Delete
      const delRes = await fetch(`${base}/api/automations/${created.id}`, { method: 'DELETE' });
      expect(delRes.status).toBe(200);
    },
    60_000,
  );

  it(
    'supports Phase 2 endpoints: templates, from-template (paused + empty grants), cost-summary, filtered runs, webhooks, and Agent Board vault security',
    async () => {
      const base = `http://localhost:${port}`;

      // 1. Templates (at least 5)
      const tplRes = await fetch(`${base}/api/automations/templates`);
      expect(tplRes.status).toBe(200);
      const { templates } = (await tplRes.json()) as {
        templates: Array<{ id: string; recommendedGrants: unknown[] }>;
      };
      expect(templates.length).toBeGreaterThanOrEqual(5);

      // 2. Reject secret inside agentBoard config on creation (HTTP 400)
      const secretLeakRes = await fetch(`${base}/api/automations/from-template`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          templateId: 'daily-pr-check',
          workspaceRoot: tempDir,
          agentBoard: { mode: 'board_only', boardIdOrSlug: 'harni-dev', token: 'plain_secret_bad' },
        }),
      });
      expect(secretLeakRes.status).toBe(400);

      // 3. Apply template cleanly -> paused + empty grants + recommendedGrants attached
      const applyRes = await fetch(`${base}/api/automations/from-template`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          templateId: 'daily-pr-check',
          workspaceRoot: tempDir,
          prompt: 'Customized template PR check prompt.',
        }),
      });
      expect(applyRes.status).toBe(201);
      const { automation: fromTpl } = (await applyRes.json()) as {
        automation: AutomationWithHistory;
      };
      expect(fromTpl.enabled).toBe(false);
      expect(fromTpl.permissionGrants).toEqual([]);
      expect(fromTpl.templateId).toBe('daily-pr-check');
      expect(fromTpl.recommendedGrants?.length).toBeGreaterThanOrEqual(3);

      // 4. Cost summary endpoint
      const costRes = await fetch(
        `${base}/api/automations/cost-summary?scope=workspace&workspaceRoot=${encodeURIComponent(tempDir)}`,
      );
      expect(costRes.status).toBe(200);
      const costData = (await costRes.json()) as {
        automations: Array<{ automationId: string; monthKey: string }>;
      };
      expect(costData.automations.some((a) => a.automationId === fromTpl.id)).toBe(true);

      // 5. Notification settings & Webhook CRUD + SSRF block + test ping + deliveries
      const notifGet = await fetch(`${base}/api/automations/notifications/settings`);
      expect(notifGet.status).toBe(200);

      const badHook = await fetch(`${base}/api/automations/notifications/webhooks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Metadata SSRF',
          url: 'http://169.254.169.254/latest/meta-data/',
        }),
      });
      expect(badHook.status).toBe(400);

      const whCreate = await fetch(`${base}/api/automations/notifications/webhooks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Server Test Hook',
          url: 'http://127.0.0.1:9/unreachable-test',
          secret: 'server_wh_secret_1234',
          maxRetries: 0,
        }),
      });
      expect(whCreate.status).toBe(201);
      const { webhook } = (await whCreate.json()) as {
        webhook: { id: string; hasSecret: boolean; maskedSecret?: string };
      };
      expect(webhook.hasSecret).toBe(true);
      expect(JSON.stringify(webhook)).not.toContain('server_wh_secret_1234');

      const whTest = await fetch(
        `${base}/api/automations/notifications/webhooks/${webhook.id}/test`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' },
      );
      expect(whTest.status).toBe(200);
      const { delivery } = (await whTest.json()) as {
        delivery: { status: string; attempts: number; maxAttempts: number };
      };
      expect(delivery.status).toBe('failed');
      expect(delivery.attempts).toBe(1);
      expect(delivery.maxAttempts).toBe(1);

      const deliveriesRes = await fetch(`${base}/api/automations/notifications/deliveries`);
      expect(deliveriesRes.status).toBe(200);
      const { deliveries } = (await deliveriesRes.json()) as { deliveries: unknown[] };
      expect(deliveries.length).toBeGreaterThanOrEqual(1);

      // 6. Agent Board encrypted vault config (secret masked, NOT in credentials status or export JSON)
      const boardPut = await fetch(`${base}/api/automations/agent-board/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          defaultEndpointUrl: 'http://127.0.0.1:4999/mcp',
          token: 'encrypted_board_token_987654',
        }),
      });
      expect(boardPut.status).toBe(200);
      const { status: boardStatus } = (await boardPut.json()) as {
        status: { tokenConfigured: boolean; maskedToken?: string };
      };
      expect(boardStatus.tokenConfigured).toBe(true);
      expect(JSON.stringify(boardStatus)).not.toContain('encrypted_board_token_987654');

      const credsStatus = app.dbService.getAllCredentialsStatus();
      expect(JSON.stringify(credsStatus)).not.toContain('encrypted_board_token_987654');

      const exportRes = await fetch(
        `${base}/api/automations/export?scope=workspace&workspaceRoot=${encodeURIComponent(tempDir)}`,
      );
      const exportText = await exportRes.text();
      expect(exportText).not.toContain('encrypted_board_token_987654');
      expect(exportText).not.toContain('server_wh_secret_1234');

      // 7. Filtered runs endpoint
      const runsRes = await fetch(
        `${base}/api/automations/runs?automationId=${fromTpl.id}&status=needs_human`,
      );
      expect(runsRes.status).toBe(200);

      // Cleanup
      await fetch(`${base}/api/automations/notifications/webhooks/${webhook.id}`, {
        method: 'DELETE',
      });
      await fetch(`${base}/api/automations/${fromTpl.id}`, { method: 'DELETE' });
    },
    60_000,
  );

  it(
    'supports Phase 3: inbound HMAC-SHA256 webhooks, secret vault isolation, dedupe/cooldown, git_push/file_change/ci_failure events, conditional gate skip & run, and daemon-status',
    async () => {
      const base = `http://localhost:${port}`;
      const inboundSecret = 'inbound_hmac_super_secret_999';

      // 1. Reject plain webhookSecret inside triggers field (must use vault endpoint)
      const badCreate = await fetch(`${base}/api/automations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Bad Trigger Secret',
          prompt: 'Verify changed files cleanly.',
          cronExpression: '0 9 * * *',
          workspaceRoot: tempDir,
          triggers: {
            enabled: true,
            kinds: ['webhook'],
            cooldownMs: 60_000,
            dedupeWindowMs: 300_000,
            webhookSecret: 'plain_secret_should_reject',
          },
        }),
      });
      expect(badCreate.status).toBe(400);

      // 2. Create Phase 3 event-driven + conditional automation (starts paused)
      const createRes = await fetch(`${base}/api/automations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Phase 3 Event Gate Automation',
          prompt: 'Inspect changed TypeScript files.',
          cronExpression: '0 9 * * *',
          workspaceRoot: tempDir,
          triggers: {
            enabled: true,
            kinds: ['webhook', 'git_push', 'file_change', 'ci_failure'],
            cooldownMs: 60_000,
            dedupeWindowMs: 300_000,
            webhookEnabled: true,
          },
          condition: {
            enabled: true,
            rulePrompt: 'Only run when src/** TypeScript files change.',
            watchPaths: ['src/**'],
            fallbackPolicy: 'heuristic',
            estimatedTokensPerRun: 2500,
            estimatedCostUsdPerRun: 0.05,
          },
        }),
      });
      expect(createRes.status).toBe(201);
      const { automation: created } = (await createRes.json()) as {
        automation: AutomationWithHistory;
      };
      expect(created.enabled).toBe(false);
      expect(created.triggers?.kinds).toEqual(['webhook', 'git_push', 'file_change', 'ci_failure']);
      expect(created.condition?.enabled).toBe(true);

      // 3. Set inbound webhook secret via vault endpoint & verify secret never leaks in export or JSON
      const secretRes = await fetch(`${base}/api/automations/${created.id}/webhook-secret`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ secret: inboundSecret }),
      });
      expect(secretRes.status).toBe(200);
      const secretPayload = (await secretRes.json()) as { automation: AutomationWithHistory };
      expect(secretPayload.automation.triggers?.hasWebhookSecret).toBe(true);
      expect(secretPayload.automation.triggers?.maskedWebhookSecret).toBeTruthy();
      expect(JSON.stringify(secretPayload)).not.toContain(inboundSecret);

      const exportRes = await fetch(
        `${base}/api/automations/export?scope=workspace&workspaceRoot=${encodeURIComponent(tempDir)}`,
      );
      const exportText = await exportRes.text();
      expect(exportText).not.toContain(inboundSecret);

      // 4. Invalid / missing HMAC signature on inbound webhook -> rejected (403) & recorded in events
      const badBody = JSON.stringify({ eventId: 'evt-bad-1', changedFiles: ['src/app.ts'] });
      const badSigRes = await fetch(`${base}/api/automations/inbound/${created.id}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Harni-Signature-256': 'sha256=' + '0'.repeat(64),
        },
        body: badBody,
      });
      expect(badSigRes.status).toBe(403);
      const badSigJson = (await badSigRes.json()) as {
        accepted: boolean;
        outcome: string;
      };
      expect(badSigJson.accepted).toBe(false);
      expect(badSigJson.outcome).toBe('signature_failed');

      // Enable automation & approve narrow grant so runs can execute
      await fetch(`${base}/api/automations/${created.id}/grants/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          grants: [{ kind: 'command', toolName: 'run_command', commandPattern: 'git status' }],
        }),
      });
      const toggleRes = await fetch(`${base}/api/automations/${created.id}/toggle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: true }),
      });
      expect(toggleRes.status).toBe(200);

      // 5. Valid HMAC-SHA256 signature on inbound webhook -> accepted & triggers automation
      const validBody = JSON.stringify({
        eventId: 'evt-wh-valid-1',
        changedFiles: ['src/index.ts'],
        payloadSummary: 'Webhook triggered for src/index.ts',
      });
      const validSig =
        'sha256=' +
        crypto.createHmac('sha256', inboundSecret).update(validBody).digest('hex');

      const goodWhRes = await fetch(`${base}/api/automations/inbound/${created.id}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Harni-Signature-256': validSig,
        },
        body: validBody,
      });
      expect(goodWhRes.status).toBe(200);
      const goodWhJson = (await goodWhRes.json()) as {
        accepted: boolean;
        outcome: string;
        run?: { id: string; status: string };
      };
      expect(goodWhJson.accepted).toBe(true);
      expect(goodWhJson.outcome).toBe('triggered');
      expect(goodWhJson.run?.status).toBe('succeeded');

      // 6. Deduplication (same eventId within dedupeWindowMs) -> deduplicated
      const dupWhRes = await fetch(`${base}/api/automations/inbound/${created.id}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Harni-Signature-256': validSig,
        },
        body: validBody,
      });
      expect(dupWhRes.status).toBe(200);
      const dupWhJson = (await dupWhRes.json()) as { accepted: boolean; outcome: string };
      expect(dupWhJson.accepted).toBe(false);
      expect(dupWhJson.outcome).toBe('deduplicated');

      // 7. Cooldown (different eventId within cooldownMs) -> cooldown_skipped
      const coolRes = await fetch(`${base}/api/automations/events/trigger`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          automationId: created.id,
          kind: 'git_push',
          source: 'git_hook',
          eventId: 'evt-cool-1',
          branch: 'main',
          changedFiles: ['src/index.ts'],
        }),
      });
      expect(coolRes.status).toBe(200);
      const coolJson = (await coolRes.json()) as {
        results: Array<{ auditRecord: AutomationTriggerAuditRecord }>;
      };
      expect(coolJson.results[0]?.auditRecord.outcome).toBe('cooldown_skipped');

      // 8. Create a zero-cooldown automation to test git_push, file_change, ci_failure & conditional gate skip
      const gateAutoRes = await fetch(`${base}/api/automations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Zero Cooldown Event Gate',
          prompt: 'Run check on src changes.',
          cronExpression: '0 9 * * *',
          workspaceRoot: tempDir,
          triggers: {
            enabled: true,
            kinds: ['git_push', 'file_change', 'ci_failure'],
            cooldownMs: 0,
            dedupeWindowMs: 300_000,
          },
          condition: {
            enabled: true,
            rulePrompt: 'Only run when src/** files are modified.',
            watchPaths: ['src/**'],
            fallbackPolicy: 'heuristic',
            estimatedTokensPerRun: 3000,
            estimatedCostUsdPerRun: 0.04,
          },
        }),
      });
      expect(gateAutoRes.status).toBe(201);
      const { automation: gateAuto } = (await gateAutoRes.json()) as {
        automation: AutomationWithHistory;
      };
      await fetch(`${base}/api/automations/${gateAuto.id}/grants/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          grants: [{ kind: 'command', toolName: 'run_command', commandPattern: 'git status' }],
        }),
      });
      await fetch(`${base}/api/automations/${gateAuto.id}/toggle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: true }),
      });

      // 8a. file_change outside watchPaths -> gate_skipped (run.status === 'skipped')
      const skipRes = await fetch(`${base}/api/automations/events/trigger`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          automationId: gateAuto.id,
          kind: 'file_change',
          source: 'fs_watch',
          eventId: 'evt-fc-skip-1',
          changedFiles: ['docs/README.md'],
        }),
      });
      expect(skipRes.status).toBe(200);
      const skipJson = (await skipRes.json()) as {
        results: Array<{
          auditRecord: AutomationTriggerAuditRecord;
          run?: { status: string; conditionEvaluation?: { decision: string; estimatedSavedCostUsd?: number } };
        }>;
      };
      expect(skipJson.results[0]?.auditRecord.outcome).toBe('gate_skipped');
      expect(skipJson.results[0]?.run?.status).toBe('skipped');
      expect(skipJson.results[0]?.run?.conditionEvaluation?.decision).toBe('skip');
      expect(skipJson.results[0]?.run?.conditionEvaluation?.estimatedSavedCostUsd).toBe(0.04);

      // 8b. git_push matching watchPaths -> triggered & succeeded
      const pushRes = await fetch(`${base}/api/automations/events/trigger`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          automationId: gateAuto.id,
          kind: 'git_push',
          source: 'git_hook',
          eventId: 'evt-push-run-1',
          branch: 'main',
          changedFiles: ['src/worker.ts'],
        }),
      });
      expect(pushRes.status).toBe(200);
      const pushJson = (await pushRes.json()) as {
        results: Array<{ auditRecord: AutomationTriggerAuditRecord; run?: { status: string } }>;
      };
      expect(pushJson.results[0]?.auditRecord.outcome).toBe('triggered');
      expect(pushJson.results[0]?.run?.status).toBe('succeeded');

      // 8c. ci_failure matching watchPaths -> triggered & succeeded
      const ciRes = await fetch(`${base}/api/automations/events/trigger`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          automationId: gateAuto.id,
          kind: 'ci_failure',
          source: 'github_actions',
          eventId: 'evt-ci-fail-1',
          ciWorkflow: 'unit-tests',
          ciStatus: 'failure',
          changedFiles: ['src/index.ts'],
        }),
      });
      expect(ciRes.status).toBe(200);
      const ciJson = (await ciRes.json()) as {
        results: Array<{ auditRecord: AutomationTriggerAuditRecord; run?: { status: string } }>;
      };
      expect(ciJson.results[0]?.auditRecord.outcome).toBe('triggered');
      expect(ciJson.results[0]?.run?.status).toBe('succeeded');

      // 9. Verify GET /api/automations/events & GET /api/automations/condition-summary
      const eventsRes = await fetch(`${base}/api/automations/events`);
      expect(eventsRes.status).toBe(200);
      const { events } = (await eventsRes.json()) as { events: AutomationTriggerAuditRecord[] };
      expect(events.some((e) => e.outcome === 'signature_failed')).toBe(true);
      expect(events.some((e) => e.outcome === 'deduplicated')).toBe(true);
      expect(events.some((e) => e.outcome === 'cooldown_skipped')).toBe(true);
      expect(events.some((e) => e.outcome === 'gate_skipped')).toBe(true);
      expect(events.some((e) => e.outcome === 'triggered')).toBe(true);

      const condRes = await fetch(
        `${base}/api/automations/condition-summary?scope=workspace&workspaceRoot=${encodeURIComponent(tempDir)}`,
      );
      expect(condRes.status).toBe(200);
      const condSummary = (await condRes.json()) as AutomationConditionOverview;
      expect(condSummary.totals.evaluatedCount).toBeGreaterThanOrEqual(4);
      expect(condSummary.totals.skippedCount).toBeGreaterThanOrEqual(1);
      expect(condSummary.totals.estimatedSavedCostUsd).toBeGreaterThan(0);

      // 10. Verify GET /api/automations/daemon-status returns self-hosted status structure
      const daemonRes = await fetch(`${base}/api/automations/daemon-status`);
      expect(daemonRes.status).toBe(200);
      const { status: daemonStatus } = (await daemonRes.json()) as {
        status: AutomationDaemonStatus;
      };
      expect(typeof daemonStatus.running).toBe('boolean');
      expect(daemonStatus.logPath).toBeTruthy();
      expect(daemonStatus.stateFilePath).toBeTruthy();
      expect(daemonStatus.selfHostedNote.toLowerCase()).toContain('self-hosted');

      // 11. Clear inbound webhook secret & cleanup
      const clearSecretRes = await fetch(`${base}/api/automations/${created.id}/webhook-secret`, {
        method: 'DELETE',
      });
      expect(clearSecretRes.status).toBe(200);
      const clearedJson = (await clearSecretRes.json()) as { automation: AutomationWithHistory };
      expect(clearedJson.automation.triggers?.hasWebhookSecret).toBe(false);

      await fetch(`${base}/api/automations/${created.id}`, { method: 'DELETE' });
      await fetch(`${base}/api/automations/${gateAuto.id}`, { method: 'DELETE' });
    },
    60_000,
  );

  it('exempts POST /api/automations/inbound/:id from authToken while still enforcing HMAC signature', async () => {
    const authDbDir = await fs.mkdtemp(path.join(os.tmpdir(), 'harni-srv-auto-auth-'));
    const daemonStatePath = path.join(authDbDir, 'daemon-state.json');
    await fs.writeFile(
      daemonStatePath,
      JSON.stringify({
        running: true,
        pid: process.pid,
        startedAt: Date.now() - 5000,
        logPath: path.join(authDbDir, 'daemon.log'),
        stateFilePath: daemonStatePath,
        armedAutomations: 0,
        watchedWorkspaces: [tempDir],
        stats: {
          triggersReceived: 2,
          runsExecuted: 1,
          runsSkippedByGate: 1,
          triggersDeduplicated: 0,
          triggersCooldownSkipped: 0,
          signatureFailures: 0,
          estimatedSavedCostUsd: 0.05,
        },
        selfHostedNote: 'Self-hosted local headless daemon.',
      }),
      'utf8',
    );
    const authApp = createApp({
      port: 0,
      authToken: 'test-server-auth-token-123',
      workspaceRoot: tempDir,
      dbPath: path.join(authDbDir, 'server-auth.db'),
      automationDaemonStatePath: daemonStatePath,
      automationJitterFn: () => 0,
    });
    const authPort = await authApp.start();
    try {
      const base = `http://localhost:${authPort}`;
      // Auth-protected endpoint rejects without token
      const unauthEvents = await fetch(`${base}/api/automations/events`);
      expect(unauthEvents.status).toBe(401);

      // Auth-protected daemon-status succeeds with token & reports live PID
      const daemonRes = await fetch(`${base}/api/automations/daemon-status`, {
        headers: { Authorization: 'Bearer test-server-auth-token-123' },
      });
      expect(daemonRes.status).toBe(200);
      const { status } = (await daemonRes.json()) as { status: AutomationDaemonStatus };
      expect(status.running).toBe(true);
      expect(status.pid).toBe(process.pid);
      expect(status.stats.runsSkippedByGate).toBe(1);

      // Public inbound webhook bypasses authToken check (falls through to HMAC/404 check, NOT 401 from router)
      const inboundRes = await fetch(`${base}/api/automations/inbound/nonexistent_id`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ eventId: 'e1' }),
      });
      expect(inboundRes.status).toBe(404);
    } finally {
      await authApp.stop();
      await fs.rm(authDbDir, { recursive: true, force: true });
    }
  }, 30_000);
});
