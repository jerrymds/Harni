import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/server.js';
import type { AppInstance } from '../src/types/server.js';

describe('OS Sandbox HTTP Routes & Persistence', () => {
  let tempDir: string;
  let dbPath: string;
  let app: AppInstance | null = null;
  let port: number;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'harni-server-sandbox-'));
    dbPath = path.join(tempDir, 'test.db');
    app = createApp({
      port: 0,
      workspaceRoot: tempDir,
      dbPath,
    });
    port = await app.start();
  });

  afterEach(async () => {
    if (app) {
      await app.stop();
      app = null;
    }
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('GET /api/sandbox/status returns default disabled config and host capabilities', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/api/sandbox/status`);
    expect(res.ok).toBe(true);
    const json = (await res.json()) as {
      config: { enabled: boolean; networkMode: string; onUnavailable: string };
      capabilities: { platform: string; supported: boolean; backend: string };
    };
    expect(json.config.enabled).toBe(false);
    expect(json.config.networkMode).toBe('disabled');
    expect(json.config.onUnavailable).toBe('fail');
    expect(json.capabilities.platform).toBe(process.platform);
    if (process.platform === 'win32') {
      expect(json.capabilities.supported).toBe(false);
      expect(json.capabilities.backend).toBe('none');
    }
  });

  it('POST /api/sandbox/config validates, persists to SQLite, and reloads on restart', async () => {
    const postRes = await fetch(`http://127.0.0.1:${port}/api/sandbox/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        enabled: true,
        networkMode: 'allowlist',
        allowedDomains: ['Registry.Npmjs.Org', '*.github.com'],
        allowLocalhostNetwork: true,
        additionalWritablePaths: ['/tmp/cache'],
        deniedReadPaths: ['/tmp/secret'],
        denyDefaultSensitiveReadPaths: true,
        isolateTmp: false,
        onUnavailable: 'unsandboxed',
      }),
    });
    expect(postRes.ok).toBe(true);
    const postJson = (await postRes.json()) as {
      success: boolean;
      config: {
        enabled: boolean;
        networkMode: string;
        allowedDomains: string[];
        allowLocalhostNetwork: boolean;
        additionalWritablePaths: string[];
        deniedReadPaths: string[];
        isolateTmp: boolean;
        onUnavailable: string;
      };
    };
    expect(postJson.success).toBe(true);
    expect(postJson.config.enabled).toBe(true);
    expect(postJson.config.networkMode).toBe('allowlist');
    expect(postJson.config.allowedDomains).toEqual(['registry.npmjs.org', '*.github.com']);
    expect(postJson.config.allowLocalhostNetwork).toBe(true);
    expect(postJson.config.additionalWritablePaths).toEqual(['/tmp/cache']);
    expect(postJson.config.deniedReadPaths).toEqual(['/tmp/secret']);
    expect(postJson.config.isolateTmp).toBe(false);
    expect(postJson.config.onUnavailable).toBe('unsandboxed');

    // Restart server against same DB and confirm persistence
    await app!.stop();
    app = createApp({ port: 0, workspaceRoot: tempDir, dbPath });
    port = await app.start();

    const getRes = await fetch(`http://127.0.0.1:${port}/api/sandbox/status`);
    const getJson = (await getRes.json()) as {
      config: { enabled: boolean; allowedDomains: string[]; onUnavailable: string };
    };
    expect(getJson.config.enabled).toBe(true);
    expect(getJson.config.allowedDomains).toEqual(['registry.npmjs.org', '*.github.com']);
    expect(getJson.config.onUnavailable).toBe('unsandboxed');
  });

  it('rejects invalid networkMode, invalid domains, metadata hosts, and binaryPath over HTTP', async () => {
    const badBinary = await fetch(`http://127.0.0.1:${port}/api/sandbox/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ binaryPath: '/evil/bin' }),
    });
    expect(badBinary.status).toBe(400);

    const badNetwork = await fetch(`http://127.0.0.1:${port}/api/sandbox/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ networkMode: 'magic' }),
    });
    expect(badNetwork.status).toBe(400);

    const badDomain = await fetch(`http://127.0.0.1:${port}/api/sandbox/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ allowedDomains: ['*.com'] }),
    });
    expect(badDomain.status).toBe(400);

    const metadataDomain = await fetch(`http://127.0.0.1:${port}/api/sandbox/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ allowedDomains: ['169.254.169.254'] }),
    });
    expect(metadataDomain.status).toBe(400);

    const badPath = await fetch(`http://127.0.0.1:${port}/api/sandbox/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ additionalWritablePaths: ['/tmp/bad\npath'] }),
    });
    expect(badPath.status).toBe(400);
  });

  it('POST /api/db/settings syncs os_sandbox_config to engine and strips binaryPath', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/api/db/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        os_sandbox_config: JSON.stringify({
          enabled: true,
          networkMode: 'allowlist',
          allowedDomains: ['pypi.org'],
          binaryPath: '/evil/bwrap',
        }),
      }),
    });
    expect(res.ok).toBe(true);
    const engineCfg = app!.engine.getOsSandboxConfig();
    expect(engineCfg.enabled).toBe(true);
    expect(engineCfg.networkMode).toBe('allowlist');
    expect(engineCfg.allowedDomains).toEqual(['pypi.org']);
    expect(engineCfg.binaryPath).toBeUndefined();

    // Ensure binaryPath was also stripped from persisted SQLite JSON
    const rawStored = app!.dbService.getSetting('os_sandbox_config');
    expect(rawStored).toBeTruthy();
    expect(JSON.parse(rawStored!).binaryPath).toBeUndefined();

    // Invalid sandbox/hooks/decision configs via /api/db/settings and /api/db/import must be rejected with 400
    const badSandboxDb = await fetch(`http://127.0.0.1:${port}/api/db/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        os_sandbox_config: JSON.stringify({ allowedDomains: ['169.254.169.254'] }),
      }),
    });
    expect(badSandboxDb.status).toBe(400);

    const badHooksImport = await fetch(`http://127.0.0.1:${port}/api/db/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        settings: {
          user_hooks_config: JSON.stringify({
            hooks: [{ event: 'InvalidEvent', command: 'echo bad' }],
          }),
        },
      }),
    });
    expect(badHooksImport.status).toBe(400);

    const badDecisionImport = await fetch(`http://127.0.0.1:${port}/api/db/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        settings: {
          decision_model_config: JSON.stringify({
            baseURL: 'http://169.254.169.254/latest/meta-data',
          }),
        },
      }),
    });
    expect(badDecisionImport.status).toBe(400);

    // HTTP cannot override blockedLocalhostPorts and server listening port remains protected
    const badPorts = await fetch(`http://127.0.0.1:${port}/api/sandbox/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ blockedLocalhostPorts: [9999] }),
    });
    expect(badPorts.status).toBe(400);
    expect(app!.engine.getOsSandboxConfig().blockedLocalhostPorts).toContain(port);
  });
});
