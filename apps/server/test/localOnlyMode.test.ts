import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { MockProvider, ProviderFactory } from '@harni/agent-core';
import { createApp, type AppInstance } from '../src/server.js';

describe('Server Local-Only Mode Persistence & Live Sync', () => {
  let tempDir: string;
  let dbPath: string;
  let app: AppInstance | undefined;
  let port: number;

  beforeAll(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'harni-server-local-only-'));
    dbPath = path.join(tempDir, 'server-local-only.db');
    app = createApp({
      port: 0,
      workspaceRoot: tempDir,
      dbPath,
    });
    port = await app.start();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    if (app) {
      await app.stop();
      app = undefined;
    }
    if (tempDir) {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it('hot-syncs local_only_mode via POST /api/db/settings and restores on server restart', async () => {
    expect(app!.engine.isLocalOnlyMode()).toBe(false);

    const enableRes = await fetch(`http://localhost:${port}/api/db/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ local_only_mode: 'true' }),
    });
    expect(enableRes.status).toBe(200);
    expect(app!.engine.isLocalOnlyMode()).toBe(true);

    // Restart app against the same SQLite database to verify startup restoration
    await app!.stop();
    app = createApp({
      port: 0,
      workspaceRoot: tempDir,
      dbPath,
    });
    port = await app.start();
    expect(app.engine.isLocalOnlyMode()).toBe(true);

    const disableRes = await fetch(`http://localhost:${port}/api/db/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ local_only_mode: 'false' }),
    });
    expect(disableRes.status).toBe(200);
    expect(app.engine.isLocalOnlyMode()).toBe(false);
  });

  it('refreshes reflection endpoint on POST /api/db/settings base_url_* update and blocks remote reflection in Local-Only Mode', async () => {
    const reflectDir = await fs.mkdtemp(path.join(os.tmpdir(), 'harni-server-reflect-local-'));
    const reflectDbPath = path.join(reflectDir, 'reflect-local.db');
    const reflectApp = createApp({
      port: 0,
      workspaceRoot: reflectDir,
      dbPath: reflectDbPath,
      experienceLearningEnabled: true,
      experienceStorageDir: path.join(reflectDir, 'experiences'),
    });
    const reflectPort = await reflectApp.start();

    try {
      reflectApp.engine.gitCheckpointEnabled = false;
      reflectApp.engine.autoTestEnabled = false;
      reflectApp.engine.autoApprove = true;

      // Enable local-only mode and configure local ollama base URL
      const initSettingsRes = await fetch(`http://localhost:${reflectPort}/api/db/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          local_only_mode: 'true',
          base_url_ollama: 'http://localhost:11434/v1',
        }),
      });
      expect(initSettingsRes.status).toBe(200);

      // Configure memory reflection to use ollama in auto learning mode
      const memSettingsRes = await fetch(`http://localhost:${reflectPort}/api/memories/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          learningMode: 'auto',
          reflectionModel: { provider: 'ollama', model: 'llama3.3' },
        }),
      });
      expect(memSettingsRes.status).toBe(200);

      const streamCompletion = vi.fn().mockResolvedValue({
        text: JSON.stringify({ candidates: [] }),
      });
      const createSpy = vi
        .spyOn(ProviderFactory, 'create')
        .mockReturnValue({ streamCompletion } as unknown as ReturnType<
          typeof ProviderFactory.create
        >);

      // Local ollama endpoint -> reflection IS allowed
      await reflectApp.engine.startTask('Create local-file.ts', {
        sessionId: 'sess_local_ok',
        customProvider: new MockProvider({
          script: [
            {
              toolCalls: [
                {
                  id: 'call_local_1',
                  name: 'write_file',
                  arguments: { path: 'local-file.ts', content: 'export const a = 1;\n' },
                },
              ],
            },
            { text: 'Done.' },
          ],
        }),
      });

      expect(createSpy).toHaveBeenCalledTimes(1);
      expect(createSpy).toHaveBeenCalledWith(
        'ollama',
        expect.objectContaining({
          baseURL: 'http://localhost:11434/v1',
          model: 'llama3.3',
        }),
      );

      // Update base_url_ollama to a remote URL via POST /api/db/settings -> immediately blocked
      createSpy.mockClear();
      const updateRemoteRes = await fetch(`http://localhost:${reflectPort}/api/db/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          base_url_ollama: 'http://192.168.1.99:11434/v1',
        }),
      });
      expect(updateRemoteRes.status).toBe(200);

      await reflectApp.engine.startTask('Create remote-file.ts', {
        sessionId: 'sess_remote_blocked',
        customProvider: new MockProvider({
          script: [
            {
              toolCalls: [
                {
                  id: 'call_remote_1',
                  name: 'write_file',
                  arguments: { path: 'remote-file.ts', content: 'export const b = 2;\n' },
                },
              ],
            },
            { text: 'Done.' },
          ],
        }),
      });

      expect(createSpy).not.toHaveBeenCalled();

      // Clearing base_url_ollama reverts to default local ollama -> reflection allowed again
      const clearRemoteRes = await fetch(`http://localhost:${reflectPort}/api/db/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          base_url_ollama: '',
        }),
      });
      expect(clearRemoteRes.status).toBe(200);

      await reflectApp.engine.startTask('Create local-restored.ts', {
        sessionId: 'sess_local_restored',
        customProvider: new MockProvider({
          script: [
            {
              toolCalls: [
                {
                  id: 'call_local_2',
                  name: 'write_file',
                  arguments: { path: 'local-restored.ts', content: 'export const c = 3;\n' },
                },
              ],
            },
            { text: 'Done.' },
          ],
        }),
      });

      expect(createSpy).toHaveBeenCalledTimes(1);
      expect(createSpy).toHaveBeenCalledWith(
        'ollama',
        expect.objectContaining({
          baseURL: undefined,
          model: 'llama3.3',
        }),
      );
    } finally {
      await reflectApp.stop();
      await fs.rm(reflectDir, { recursive: true, force: true });
    }
  });

  it('blocks POST /api/worktrees/create-pr with 403 in Local-Only Mode and validates POST /api/credentials payload types', async () => {
    const enableRes = await fetch(`http://localhost:${port}/api/db/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ local_only_mode: 'true' }),
    });
    expect(enableRes.status).toBe(200);

    try {
      const prRes = await fetch(`http://localhost:${port}/api/worktrees/create-pr`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Blocked PR' }),
      });
      expect(prRes.status).toBe(403);
      const prBody = (await prRes.json()) as { code?: string };
      expect(prBody.code).toBe('LOCAL_ONLY_MODE_BLOCKED');

      const badProviderRes = await fetch(`http://localhost:${port}/api/credentials`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: 123, apiKey: 'sk-test' }),
      });
      expect(badProviderRes.status).toBe(400);

      const badKeyRes = await fetch(`http://localhost:${port}/api/credentials`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: 'openai', apiKey: { nested: true } }),
      });
      expect(badKeyRes.status).toBe(400);
    } finally {
      await fetch(`http://localhost:${port}/api/db/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ local_only_mode: 'false' }),
      });
    }
  });
});
