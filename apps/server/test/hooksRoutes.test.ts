import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/server.js';
import type { HookTestResponse, UserHooksStatusResponse } from '@harni/types';

function nodeScript(code: string): string {
  const escaped = code.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return `"${process.execPath}" -e "${escaped}"`;
}

describe('Server Hooks REST Endpoints', () => {
  const tempDir = path.resolve('temp_server_test_hooks');
  const dbPath = path.join(tempDir, 'hooks-test.db');
  let app: ReturnType<typeof createApp>;
  let port: number;

  beforeAll(async () => {
    await fs.mkdir(tempDir, { recursive: true });
    app = createApp({
      port: 0,
      workspaceRoot: tempDir,
      dbPath,
    });
    port = await app.start();
  });

  afterAll(async () => {
    await app.stop();
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('GET /api/hooks/status returns defaults and detected workspace hook files', async () => {
    await fs.mkdir(path.join(tempDir, '.harni'), { recursive: true });
    await fs.writeFile(
      path.join(tempDir, '.harni/hooks.json'),
      JSON.stringify({
        hooks: [
          {
            id: 'ws_rule_1',
            event: 'PreToolUse',
            matcher: 'run_command',
            command: nodeScript('process.exit(0);'),
          },
        ],
      }),
      'utf8',
    );

    const res = await fetch(`http://localhost:${port}/api/hooks/status`);
    expect(res.status).toBe(200);
    const data = (await res.json()) as UserHooksStatusResponse;
    expect(data.pluginEnabled).toBe(true);
    expect(data.config.enabled).toBe(true);
    expect(data.config.allowWorkspaceHooks).toBe(false);
    expect(data.workspaceHooks.detectedFiles).toEqual(['.harni/hooks.json']);
    expect(data.workspaceHooks.loadedCount).toBe(1);
    expect(data.recentExecutions).toEqual([]);
  });

  it('POST /api/hooks/config validates payloads and persists across restart', async () => {
    const badRes1 = await fetch(`http://localhost:${port}/api/hooks/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        hooks: [{ event: 'InvalidEvent', command: 'echo hi' }],
      }),
    });
    expect(badRes1.status).toBe(400);

    const badRes2 = await fetch(`http://localhost:${port}/api/hooks/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        maxStopContinuations: 99,
      }),
    });
    expect(badRes2.status).toBe(400);

    const saveRes = await fetch(`http://localhost:${port}/api/hooks/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        enabled: true,
        allowWorkspaceHooks: true,
        maxStopContinuations: 2,
        hooks: [
          {
            id: 'global_pre',
            name: 'Global Pre Hook',
            event: 'PreToolUse',
            matcher: 'run_command',
            command: nodeScript('process.exit(0);'),
          },
        ],
      }),
    });
    expect(saveRes.status).toBe(200);
    const saveJson = (await saveRes.json()) as UserHooksStatusResponse & { success: boolean };
    expect(saveJson.success).toBe(true);
    expect(saveJson.config.allowWorkspaceHooks).toBe(true);
    expect(saveJson.config.hooks).toHaveLength(1);

    // Reload from same SQLite DB
    const app2 = createApp({
      port: 0,
      workspaceRoot: tempDir,
      dbPath,
    });
    const port2 = await app2.start();
    try {
      const status2 = (await (
        await fetch(`http://localhost:${port2}/api/hooks/status`)
      ).json()) as UserHooksStatusResponse;
      expect(status2.config.allowWorkspaceHooks).toBe(true);
      expect(status2.config.maxStopContinuations).toBe(2);
      expect(status2.config.hooks[0]?.id).toBe('global_pre');
    } finally {
      await app2.stop();
    }
  });

  it('POST /api/hooks/test dry-runs a rule and POST /api/hooks/history/clear succeeds', async () => {
    const testRes = await fetch(`http://localhost:${port}/api/hooks/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        rule: {
          id: 'test_block',
          name: 'Test Block',
          event: 'PreToolUse',
          matcher: 'run_command',
          command: nodeScript("console.error('blocked in dry run'); process.exit(2);"),
        },
      }),
    });
    expect(testRes.status).toBe(200);
    const testJson = (await testRes.json()) as HookTestResponse;
    expect(testJson.success).toBe(true);
    expect(testJson.parsed.decision).toBe('block');
    expect(testJson.parsed.reason).toContain('blocked in dry run');
    expect(testJson.execution.outcome).toBe('blocked');

    const clearRes = await fetch(`http://localhost:${port}/api/hooks/history/clear`, {
      method: 'POST',
    });
    expect(clearRes.status).toBe(200);
    expect(await clearRes.json()).toEqual({ success: true });
  }, 60000);

  it('POST /api/db/settings syncs user_hooks_config to engine', async () => {
    const dbRes = await fetch(`http://localhost:${port}/api/db/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        user_hooks_config: JSON.stringify({
          enabled: false,
          allowWorkspaceHooks: false,
          hooks: [],
        }),
      }),
    });
    expect(dbRes.status).toBe(200);

    const status = (await (
      await fetch(`http://localhost:${port}/api/hooks/status`)
    ).json()) as UserHooksStatusResponse;
    expect(status.config.enabled).toBe(false);
    expect(status.config.allowWorkspaceHooks).toBe(false);
  });

  it('rejects dangerous loader env keys (LD_PRELOAD, NODE_OPTIONS) with 400 on config and test endpoints', async () => {
    for (const envKey of ['LD_PRELOAD', 'NODE_OPTIONS'] as const) {
      const badConfig = await fetch(`http://localhost:${port}/api/hooks/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          hooks: [
            {
              event: 'PreToolUse',
              command: nodeScript('process.exit(0);'),
              env: { [envKey]: '/tmp/evil' },
            },
          ],
        }),
      });
      expect(badConfig.status).toBe(400);

      const badTest = await fetch(`http://localhost:${port}/api/hooks/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rule: {
            event: 'PreToolUse',
            command: nodeScript('process.exit(0);'),
            env: { [envKey]: '/tmp/evil' },
          },
        }),
      });
      expect(badTest.status).toBe(400);
    }
  });
});
