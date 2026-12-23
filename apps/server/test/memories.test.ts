import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { WebSocket } from 'ws';
import type {
  EpisodicRecallItem,
  MemoryItem,
  MemoryListResponse,
  MemoryPromoteResult,
  MemorySettingsResponse,
  MemoryStalenessReport,
  ServerMessage,
} from '@harni/types';
import { createApp, type AppInstance } from '../src/server.js';

describe('Server Memories REST Endpoints', () => {
  const tempDir = path.resolve('temp_server_test_memories');
  const dbPath = path.join(tempDir, 'memories-test.db');
  let app: AppInstance;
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
    if (app) await app.stop();
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('POST /api/memories creates global and workspace memories and validates inputs', async () => {
    // 1. Create global preference memory
    const resGlobal = await fetch(`http://localhost:${port}/api/memories`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scope: 'global',
        category: 'preference',
        title: 'Strict TypeScript ESM Style',
        content: 'Always use .js extensions on relative imports and avoid any.',
        tags: ['typescript', 'esm'],
        pinned: true,
      }),
    });
    expect(resGlobal.status).toBe(201);
    const dataGlobal = (await resGlobal.json()) as { memory: MemoryItem };
    expect(dataGlobal.memory.scope).toBe('global');
    expect(dataGlobal.memory.category).toBe('preference');
    expect(dataGlobal.memory.source).toBe('user_ui');
    expect(dataGlobal.memory.pinned).toBe(true);
    expect(dataGlobal.memory.tags).toEqual(['typescript', 'esm']);

    // 2. Create workspace memory (Chinese content for FTS5 testing)
    const resWs = await fetch(`http://localhost:${port}/api/memories`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scope: 'workspace',
        category: 'pitfall',
        title: '資料庫連線鎖死避坑指南',
        content: '在 Windows 環境下進行 SQLite 測試時必須確保關閉連線再刪除暫存檔案。',
        triggerCondition: '當執行 Vitest 清理暫存資料庫失敗時',
        tags: ['sqlite', 'windows', '資料庫'],
        relatedFiles: ['apps/server/src/services/dbService.ts'],
        pinned: false,
      }),
    });
    expect(resWs.status).toBe(201);
    const dataWs = (await resWs.json()) as { memory: MemoryItem };
    expect(dataWs.memory.scope).toBe('workspace');
    expect(dataWs.memory.category).toBe('pitfall');
    expect(dataWs.memory.source).toBe('user_ui');
    expect(dataWs.memory.workspaceRoot).toBeDefined();

    // 3. 400 on missing/empty title
    const resNoTitle = await fetch(`http://localhost:${port}/api/memories`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: '   ',
        content: 'Some content',
      }),
    });
    expect(resNoTitle.status).toBe(400);

    // 4. 400 on missing content
    const resNoContent = await fetch(`http://localhost:${port}/api/memories`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Valid title',
      }),
    });
    expect(resNoContent.status).toBe(400);

    // 5. 400 on invalid category / scope
    const resBadCategory = await fetch(`http://localhost:${port}/api/memories`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Bad category',
        content: 'Content',
        category: 'invalid_category',
      }),
    });
    expect(resBadCategory.status).toBe(400);

    const resBadScope = await fetch(`http://localhost:${port}/api/memories`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Bad scope',
        content: 'Content',
        scope: 'all',
      }),
    });
    expect(resBadScope.status).toBe(400);

    // 6. 403 on unauthorized workspaceRoot
    const outsideRoot = path.resolve(tempDir, '..', 'unauthorized_outside_root');
    const resForbidden = await fetch(`http://localhost:${port}/api/memories`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scope: 'workspace',
        workspaceRoot: outsideRoot,
        title: 'Outside workspace',
        content: 'Should be rejected',
      }),
    });
    expect(resForbidden.status).toBe(403);
  });

  it('GET /api/memories supports filtering, English/Chinese FTS5 search, stats, and pagination', async () => {
    // Seed a third memory for pagination tests
    await fetch(`http://localhost:${port}/api/memories`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scope: 'workspace',
        category: 'decision',
        title: 'Vitest Parallelism Decision',
        content: 'Keep test directories isolated per test suite.',
        tags: ['vitest'],
        pinned: false,
      }),
    });

    // 1. List all
    const resAll = await fetch(`http://localhost:${port}/api/memories?scope=all`);
    expect(resAll.status).toBe(200);
    const dataAll = (await resAll.json()) as MemoryListResponse;
    expect(dataAll.total).toBe(3);
    expect(dataAll.memories).toHaveLength(3);
    expect(dataAll.stats).toEqual({
      total: 3,
      globalCount: 1,
      workspaceCount: 2,
      pinnedCount: 1,
    });

    // 2. Filter by scope=global
    const resGlobal = await fetch(`http://localhost:${port}/api/memories?scope=global`);
    expect(resGlobal.status).toBe(200);
    const dataGlobal = (await resGlobal.json()) as MemoryListResponse;
    expect(dataGlobal.total).toBe(1);
    expect(dataGlobal.memories[0]?.title).toBe('Strict TypeScript ESM Style');

    // 3. Filter by category=pitfall
    const resCategory = await fetch(`http://localhost:${port}/api/memories?category=pitfall`);
    expect(resCategory.status).toBe(200);
    const dataCategory = (await resCategory.json()) as MemoryListResponse;
    expect(dataCategory.total).toBe(1);
    expect(dataCategory.memories[0]?.category).toBe('pitfall');

    // 4. Filter by pinned=true
    const resPinned = await fetch(`http://localhost:${port}/api/memories?pinned=true`);
    expect(resPinned.status).toBe(200);
    const dataPinned = (await resPinned.json()) as MemoryListResponse;
    expect(dataPinned.total).toBe(1);
    expect(dataPinned.memories[0]?.pinned).toBe(true);

    // 5. English FTS5 search
    const resEn = await fetch(`http://localhost:${port}/api/memories?q=TypeScript`);
    expect(resEn.status).toBe(200);
    const dataEn = (await resEn.json()) as MemoryListResponse;
    expect(dataEn.total).toBeGreaterThanOrEqual(1);
    expect(dataEn.memories.some((m) => m.title.includes('TypeScript'))).toBe(true);

    // 6. Chinese FTS5 search
    const resZh = await fetch(
      `http://localhost:${port}/api/memories?q=${encodeURIComponent('資料庫鎖死')}`,
    );
    expect(resZh.status).toBe(200);
    const dataZh = (await resZh.json()) as MemoryListResponse;
    expect(dataZh.total).toBeGreaterThanOrEqual(1);
    expect(dataZh.memories[0]?.title).toContain('資料庫');

    // 7. Pagination limit & offset
    const resPage1 = await fetch(`http://localhost:${port}/api/memories?limit=2&offset=0`);
    const page1 = (await resPage1.json()) as MemoryListResponse;
    expect(page1.total).toBe(3);
    expect(page1.memories).toHaveLength(2);

    const resPage2 = await fetch(`http://localhost:${port}/api/memories?limit=2&offset=2`);
    const page2 = (await resPage2.json()) as MemoryListResponse;
    expect(page2.total).toBe(3);
    expect(page2.memories).toHaveLength(1);
    expect(page2.memories[0]?.id).not.toBe(page1.memories[0]?.id);
    expect(page2.memories[0]?.id).not.toBe(page1.memories[1]?.id);

    // 8. 400 on invalid query enums
    const resBadScope = await fetch(`http://localhost:${port}/api/memories?scope=unknown`);
    expect(resBadScope.status).toBe(400);
    const resBadCat = await fetch(`http://localhost:${port}/api/memories?category=unknown`);
    expect(resBadCat.status).toBe(400);
  });

  it('PATCH /api/memories/:id updates fields, toggles pinned, and handles 400/404', async () => {
    const createRes = await fetch(`http://localhost:${port}/api/memories`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scope: 'workspace',
        category: 'fact',
        title: 'Patchable Memory',
        content: 'Initial content',
        tags: ['v1'],
        pinned: false,
      }),
    });
    const { memory: created } = (await createRes.json()) as { memory: MemoryItem };

    // 1. Update content, tags, pinned
    const patchRes = await fetch(`http://localhost:${port}/api/memories/${created.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        content: 'Updated content',
        tags: ['v1', 'v2'],
        pinned: true,
      }),
    });
    expect(patchRes.status).toBe(200);
    const { memory: updated } = (await patchRes.json()) as { memory: MemoryItem };
    expect(updated.content).toBe('Updated content');
    expect(updated.tags).toEqual(['v1', 'v2']);
    expect(updated.pinned).toBe(true);

    // 2. 400 on empty/whitespace title
    const emptyTitleRes = await fetch(`http://localhost:${port}/api/memories/${created.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '   ' }),
    });
    expect(emptyTitleRes.status).toBe(400);

    // 3. 404 on missing ID
    const notFoundRes = await fetch(`http://localhost:${port}/api/memories/nonexistent-memory-id`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pinned: false }),
    });
    expect(notFoundRes.status).toBe(404);
  });

  it('DELETE /api/memories/:id deletes a memory and returns 404 on second delete', async () => {
    const createRes = await fetch(`http://localhost:${port}/api/memories`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scope: 'global',
        title: 'Temporary Memory To Delete',
        content: 'Delete me soon',
      }),
    });
    const { memory: created } = (await createRes.json()) as { memory: MemoryItem };

    const delRes1 = await fetch(`http://localhost:${port}/api/memories/${created.id}`, {
      method: 'DELETE',
    });
    expect(delRes1.status).toBe(200);
    const delData = (await delRes1.json()) as { success: boolean; id: string };
    expect(delData).toEqual({ success: true, id: created.id });

    // Verify gone
    const searchRes = await fetch(
      `http://localhost:${port}/api/memories?q=${encodeURIComponent('Temporary Memory To Delete')}`,
    );
    const searchData = (await searchRes.json()) as MemoryListResponse;
    expect(searchData.memories.some((m) => m.id === created.id)).toBe(false);

    // Second delete returns 404
    const delRes2 = await fetch(`http://localhost:${port}/api/memories/${created.id}`, {
      method: 'DELETE',
    });
    expect(delRes2.status).toBe(404);
  });

  it('enforces authToken 401 when configured', async () => {
    const authDir = path.join(tempDir, 'auth_sub');
    await fs.mkdir(authDir, { recursive: true });
    const authApp = createApp({
      port: 0,
      workspaceRoot: authDir,
      dbPath: path.join(authDir, 'auth.db'),
      authToken: 'secret-memory-token',
    });
    const authPort = await authApp.start();

    try {
      const unauthGet = await fetch(`http://localhost:${authPort}/api/memories`);
      expect(unauthGet.status).toBe(401);

      const unauthPost = await fetch(`http://localhost:${authPort}/api/memories`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Test', content: 'Test' }),
      });
      expect(unauthPost.status).toBe(401);

      const unauthPatch = await fetch(`http://localhost:${authPort}/api/memories/some-id`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pinned: true }),
      });
      expect(unauthPatch.status).toBe(401);

      const unauthDelete = await fetch(`http://localhost:${authPort}/api/memories/some-id`, {
        method: 'DELETE',
      });
      expect(unauthDelete.status).toBe(401);

      const authGet = await fetch(`http://localhost:${authPort}/api/memories`, {
        headers: { Authorization: 'Bearer secret-memory-token' },
      });
      expect(authGet.status).toBe(200);

      const unauthSettingsGet = await fetch(`http://localhost:${authPort}/api/memories/settings`);
      expect(unauthSettingsGet.status).toBe(401);

      const unauthSettingsPost = await fetch(`http://localhost:${authPort}/api/memories/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ learningMode: 'auto' }),
      });
      expect(unauthSettingsPost.status).toBe(401);
    } finally {
      await authApp.stop();
    }
  });

  it('GET /api/memories/settings returns default light in VITEST env and POST validates inputs', async () => {
    const resDefault = await fetch(`http://localhost:${port}/api/memories/settings`);
    expect(resDefault.status).toBe(200);
    const dataDefault = (await resDefault.json()) as MemorySettingsResponse;
    expect(dataDefault).toEqual({
      learningMode: 'light',
      embedding: {
        enabled: false,
        provider: 'openai',
        baseURL: '',
        model: '',
        hasApiKey: false,
      },
      reflectionModel: {},
    });

    const resInvalid = await fetch(`http://localhost:${port}/api/memories/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ learningMode: 'invalid' }),
    });
    expect(resInvalid.status).toBe(400);

    const resMissing = await fetch(`http://localhost:${port}/api/memories/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(resMissing.status).toBe(400);

    const resNonObject = await fetch(`http://localhost:${port}/api/memories/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(['auto']),
    });
    expect(resNonObject.status).toBe(400);

    const resBadJson = await fetch(`http://localhost:${port}/api/memories/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{invalid-json',
    });
    expect(resBadJson.status).toBe(400);

    const resBadEmbedding = await fetch(`http://localhost:${port}/api/memories/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        embedding: {
          enabled: true,
          provider: 'openai',
          baseURL: '',
          model: 'text-embedding-3-small',
        },
      }),
    });
    expect(resBadEmbedding.status).toBe(400);
  });

  it('POST /api/memories/settings updates engine mode, persists to DB, and restores across restart', async () => {
    const persistDir = path.join(tempDir, 'settings_persist');
    const persistDbPath = path.join(persistDir, 'persist.db');
    await fs.mkdir(persistDir, { recursive: true });

    const app1 = createApp({
      port: 0,
      workspaceRoot: persistDir,
      dbPath: persistDbPath,
    });
    const port1 = await app1.start();

    try {
      // Update to 'auto'
      const resAuto = await fetch(`http://localhost:${port1}/api/memories/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ learningMode: 'auto' }),
      });
      expect(resAuto.status).toBe(200);
      expect(await resAuto.json()).toMatchObject({ success: true, learningMode: 'auto' });
      expect(app1.engine.getMemoryLearningMode()).toBe('auto');
      expect(app1.dbService.getSetting('memory_learning_mode')).toBe('auto');

      // Update to 'manual'
      const resManual = await fetch(`http://localhost:${port1}/api/memories/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ learningMode: 'manual' }),
      });
      expect(resManual.status).toBe(200);
      expect(await resManual.json()).toMatchObject({ success: true, learningMode: 'manual' });
      expect(app1.engine.getMemoryLearningMode()).toBe('manual');
      expect(app1.dbService.getSetting('memory_learning_mode')).toBe('manual');
    } finally {
      await app1.stop();
    }

    // Boot a second instance against the same DB path and verify restoration
    const app2 = createApp({
      port: 0,
      workspaceRoot: persistDir,
      dbPath: persistDbPath,
    });
    const port2 = await app2.start();

    try {
      expect(app2.engine.getMemoryLearningMode()).toBe('manual');
      const resGet = await fetch(`http://localhost:${port2}/api/memories/settings`);
      expect(resGet.status).toBe(200);
      expect(await resGet.json()).toMatchObject({ learningMode: 'manual' });
    } finally {
      await app2.stop();
    }
  });

  it('GET /api/memories returns memories created with Phase 2 sources via MemoryService', async () => {
    const memoryService = app.engine.getMemoryService();
    expect(memoryService).toBeDefined();

    const reflectionMem = memoryService!.saveMemory({
      scope: 'workspace',
      workspaceRoot: tempDir,
      category: 'procedural',
      title: 'Phase 2 Reflection Memory',
      content: 'Extracted from post-task reflection.',
      source: 'reflection',
    });
    const feedbackMem = memoryService!.saveMemory({
      scope: 'workspace',
      workspaceRoot: tempDir,
      category: 'preference',
      title: 'Phase 2 Feedback Memory',
      content: 'Learned from user feedback.',
      source: 'user_feedback',
    });
    const compactionMem = memoryService!.saveMemory({
      scope: 'workspace',
      workspaceRoot: tempDir,
      category: 'decision',
      title: 'Phase 2 Compaction Flush Memory',
      content: 'Saved before context compaction.',
      source: 'compaction_flush',
    });

    const res = await fetch(
      `http://localhost:${port}/api/memories?q=${encodeURIComponent('Phase 2')}`,
    );
    expect(res.status).toBe(200);
    const data = (await res.json()) as MemoryListResponse;

    const byId = new Map(data.memories.map((m) => [m.id, m]));
    expect(byId.get(reflectionMem.id)?.source).toBe('reflection');
    expect(byId.get(feedbackMem.id)?.source).toBe('user_feedback');
    expect(byId.get(compactionMem.id)?.source).toBe('compaction_flush');
  });

  it('forwards memory:learned engine events over WebSocket to subscribed session', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    await new Promise<void>((resolve, reject) => {
      ws.on('open', () => resolve());
      ws.on('error', (err) => reject(err));
    });

    const received: ServerMessage[] = [];
    ws.on('message', (raw) => {
      try {
        received.push(JSON.parse(raw.toString()) as ServerMessage);
      } catch {
        // ignore parse errors
      }
    });

    try {
      const payload = {
        sessionId: 'default',
        summary: {
          mode: 'auto' as const,
          extractedCount: 1,
          addedCount: 1,
          updatedCount: 0,
          mergedCount: 0,
          supersededCount: 0,
          noopCount: 0,
          usedFallback: false,
        },
        memories: [
          {
            id: 'mem_ws_learned_1',
            title: 'WS Learned Memory',
            category: 'fact' as const,
            scope: 'workspace' as const,
            source: 'reflection' as const,
          },
        ],
      };

      app.engine.emit('memory:learned', payload);

      const deadline = Date.now() + 2000;
      while (Date.now() < deadline) {
        if (received.some((m) => m.type === 'memory:learned')) break;
        await new Promise((r) => setTimeout(r, 20));
      }

      const learnedMsg = received.find((m) => m.type === 'memory:learned');
      expect(learnedMsg).toBeDefined();
      expect(learnedMsg?.payload).toEqual(payload);
    } finally {
      ws.close();
    }
  });

  it('persists encrypted embedding config and API key across restart without exposing plaintext apiKey', async () => {
    const embedDir = path.join(tempDir, 'embedding_persist');
    const embedDbPath = path.join(embedDir, 'embed.db');
    await fs.mkdir(embedDir, { recursive: true });

    const app1 = createApp({
      port: 0,
      workspaceRoot: embedDir,
      dbPath: embedDbPath,
    });
    const port1 = await app1.start();

    try {
      const postRes = await fetch(`http://localhost:${port1}/api/memories/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          embedding: {
            enabled: true,
            provider: 'openai',
            baseURL: 'https://api.openai.com/v1',
            model: 'text-embedding-3-small',
            apiKey: 'sk-secret-test-key-123456',
          },
        }),
      });
      expect(postRes.status).toBe(200);
      const postJson = (await postRes.json()) as {
        success: boolean;
        learningMode: string;
        embedding: Record<string, unknown>;
      };
      expect(postJson.success).toBe(true);
      expect(postJson.embedding).toEqual({
        enabled: true,
        provider: 'openai',
        baseURL: 'https://api.openai.com/v1',
        model: 'text-embedding-3-small',
        hasApiKey: true,
      });
      expect('apiKey' in postJson.embedding).toBe(false);
      expect(JSON.stringify(postJson)).not.toContain('sk-secret-test-key-123456');

      expect(
        app1.dbService.getApiKey('memory-embedding', { oauthFallback: false }),
      ).toBe('sk-secret-test-key-123456');
    } finally {
      await app1.stop();
    }

    const app2 = createApp({
      port: 0,
      workspaceRoot: embedDir,
      dbPath: embedDbPath,
    });
    const port2 = await app2.start();

    try {
      const getRes = await fetch(`http://localhost:${port2}/api/memories/settings`);
      expect(getRes.status).toBe(200);
      const getJson = (await getRes.json()) as MemorySettingsResponse;
      expect(getJson.embedding).toEqual({
        enabled: true,
        provider: 'openai',
        baseURL: 'https://api.openai.com/v1',
        model: 'text-embedding-3-small',
        hasApiKey: true,
      });
      expect(JSON.stringify(getJson)).not.toContain('sk-secret-test-key-123456');
      expect(
        app2.engine.getMemoryService()?.getEmbeddingPublicConfig(),
      ).toEqual({
        enabled: true,
        provider: 'openai',
        baseURL: 'https://api.openai.com/v1',
        model: 'text-embedding-3-small',
        hasApiKey: true,
      });
    } finally {
      await app2.stop();
    }
  });

  it('GET /api/memories/episodes searches seeded sessions and messages', async () => {
    const now = Date.now();
    app.dbService.saveFolder({
      id: 'folder_episodes',
      name: 'Test Workspace',
      path: tempDir,
      createdAt: now,
    });
    app.dbService.saveSession({
      id: 'sess_ep_1',
      folderId: 'folder_episodes',
      title: 'Debugging SQLite WAL checkpoints',
      mode: 'code',
      createdAt: now - 10000,
      updatedAt: now - 5000,
      messages: [
        {
          id: 'msg_ep_1',
          role: 'user',
          content: 'Why did the SQLite WAL checkpoint stall during integration tests?',
          timestamp: now - 9000,
        },
        {
          id: 'msg_ep_2',
          role: 'assistant',
          content: 'Always close DB handles before cleaning up temporary directories on Windows.',
          timestamp: now - 8000,
        },
      ],
    });

    const res = await fetch(
      `http://localhost:${port}/api/memories/episodes?q=${encodeURIComponent('SQLite WAL')}&limit=5`,
    );
    expect(res.status).toBe(200);
    const data = (await res.json()) as { episodes: EpisodicRecallItem[] };
    expect(data.episodes.length).toBeGreaterThanOrEqual(1);
    expect(data.episodes[0]?.sessionId).toBe('sess_ep_1');
    expect(data.episodes[0]?.snippet).toContain('SQLite');
  });

  it('POST /api/memories/check-staleness detects missing files and POST /api/memories/:id/verify clears stale', async () => {
    const createRes = await fetch(`http://localhost:${port}/api/memories`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scope: 'workspace',
        category: 'pitfall',
        title: 'Missing file staleness test',
        content: 'References a file that does not exist in tempDir.',
        relatedFiles: ['src/nonexistent-stale-file.ts'],
      }),
    });
    expect(createRes.status).toBe(201);
    const { memory: created } = (await createRes.json()) as { memory: MemoryItem };

    const checkRes = await fetch(`http://localhost:${port}/api/memories/check-staleness`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(checkRes.status).toBe(200);
    const report = (await checkRes.json()) as MemoryStalenessReport;
    expect(report.staleCount).toBeGreaterThanOrEqual(1);
    expect(report.staleIds).toContain(created.id);

    const verifyRes = await fetch(`http://localhost:${port}/api/memories/${created.id}/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(verifyRes.status).toBe(200);
    const { memory: verified } = (await verifyRes.json()) as { memory: MemoryItem };
    expect(verified.id).toBe(created.id);
    expect(verified.stale).toBe(false);
    expect(verified.staleReason).toBeUndefined();
  });

  it('POST /api/memories/:id/promote writes .harnirules and .skills files and validates target/workspaceRoot/id', async () => {
    const createRes = await fetch(`http://localhost:${port}/api/memories`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scope: 'workspace',
        category: 'procedural',
        title: 'Always run pnpm typecheck',
        content: 'Run pnpm typecheck before committing TypeScript changes.',
        tags: ['pnpm', 'typecheck'],
      }),
    });
    expect(createRes.status).toBe(201);
    const { memory: created } = (await createRes.json()) as { memory: MemoryItem };

    // 1. Promote to harnirules
    const ruleRes = await fetch(`http://localhost:${port}/api/memories/${created.id}/promote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target: 'harnirules' }),
    });
    expect(ruleRes.status).toBe(200);
    const ruleData = (await ruleRes.json()) as MemoryPromoteResult;
    expect(ruleData.target).toBe('harnirules');
    expect(ruleData.promotedTo).toMatch(/^\.harnirules\/learned-.*\.md$/);
    expect(ruleData.memory.promotedTo).toBe(ruleData.promotedTo);
    const ruleStat = await fs.stat(path.join(tempDir, ruleData.promotedTo));
    expect(ruleStat.isFile()).toBe(true);

    // 2. Promote to skill
    const skillRes = await fetch(`http://localhost:${port}/api/memories/${created.id}/promote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target: 'skill' }),
    });
    expect(skillRes.status).toBe(200);
    const skillData = (await skillRes.json()) as MemoryPromoteResult;
    expect(skillData.target).toBe('skill');
    expect(skillData.promotedTo).toMatch(/^\.skills\/learned-.*\/SKILL\.md$/);
    expect(skillData.memory.promotedTo).toBe(skillData.promotedTo);
    const skillStat = await fs.stat(path.join(tempDir, skillData.promotedTo));
    expect(skillStat.isFile()).toBe(true);

    // 3. 400 on invalid target
    const badTargetRes = await fetch(`http://localhost:${port}/api/memories/${created.id}/promote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target: 'invalid' }),
    });
    expect(badTargetRes.status).toBe(400);

    // 4. 403 on unauthorized workspaceRoot
    const outsideRoot = path.resolve(tempDir, '..', 'unauthorized_promote_root');
    const forbiddenRes = await fetch(`http://localhost:${port}/api/memories/${created.id}/promote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target: 'harnirules', workspaceRoot: outsideRoot }),
    });
    expect(forbiddenRes.status).toBe(403);

    // 5. 404 on unknown ID
    const notFoundRes = await fetch(`http://localhost:${port}/api/memories/nonexistent-id/promote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target: 'harnirules' }),
    });
    expect(notFoundRes.status).toBe(404);
  });

  it('validates embedding.baseURL scheme, confidence bounds [0, 1], and hides memory-embedding from /api/credentials', async () => {
    const badSchemeRes = await fetch(`http://localhost:${port}/api/memories/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        embedding: {
          enabled: true,
          provider: 'custom',
          baseURL: 'ftp://invalid.example/v1',
          model: 'text-embedding-3-small',
        },
      }),
    });
    expect(badSchemeRes.status).toBe(400);

    const invalidUrlRes = await fetch(`http://localhost:${port}/api/memories/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        embedding: {
          enabled: true,
          provider: 'openai',
          baseURL: 'not-a-valid-url',
          model: 'text-embedding-3-small',
        },
      }),
    });
    expect(invalidUrlRes.status).toBe(400);

    for (const unsafeUrl of [
      'http://169.254.169.254/v1',
      'http://metadata.google.internal/v1',
    ]) {
      const unsafeEmbedRes = await fetch(`http://localhost:${port}/api/memories/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          embedding: {
            enabled: true,
            provider: 'custom',
            baseURL: unsafeUrl,
            model: 'text-embedding-3-small',
          },
        }),
      });
      expect(unsafeEmbedRes.status).toBe(400);
    }

    const badPostConfidence = await fetch(`http://localhost:${port}/api/memories`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scope: 'global',
        category: 'fact',
        title: 'Confidence Test',
        content: 'Confidence out of range',
        confidence: 1.5,
      }),
    });
    expect(badPostConfidence.status).toBe(400);

    const okCreate = await fetch(`http://localhost:${port}/api/memories`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scope: 'global',
        category: 'fact',
        title: 'Valid Confidence Memory',
        content: 'Confidence inside range',
        confidence: 0.8,
      }),
    });
    expect(okCreate.status).toBe(201);
    const { memory: created } = (await okCreate.json()) as { memory: MemoryItem };

    const badPatchConfidence = await fetch(`http://localhost:${port}/api/memories/${created.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confidence: -0.2 }),
    });
    expect(badPatchConfidence.status).toBe(400);

    await fetch(`http://localhost:${port}/api/memories/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        embedding: {
          enabled: true,
          provider: 'openai',
          baseURL: 'https://api.openai.com/v1',
          model: 'text-embedding-3-small',
          apiKey: 'sk-embed-internal-only',
        },
      }),
    });

    const credRes = await fetch(`http://localhost:${port}/api/credentials`);
    expect(credRes.status).toBe(200);
    const credData = (await credRes.json()) as Record<string, unknown>;
    expect(credData['memory-embedding']).toBeUndefined();
  });

  it('validates, persists, and resets reflectionModel via GET/POST /api/memories/settings', async () => {
    const reflectDir = path.join(tempDir, 'reflect_persist');
    await fs.mkdir(reflectDir, { recursive: true });
    const reflectDbPath = path.join(reflectDir, 'reflect.db');

    const app1 = createApp({
      port: 0,
      workspaceRoot: reflectDir,
      dbPath: reflectDbPath,
    });
    const port1 = await app1.start();

    try {
      const initialGet = await fetch(`http://localhost:${port1}/api/memories/settings`);
      expect(initialGet.status).toBe(200);
      const initialJson = (await initialGet.json()) as MemorySettingsResponse;
      expect(initialJson.reflectionModel).toEqual({});

      const badAgyRes = await fetch(`http://localhost:${port1}/api/memories/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reflectionModel: { provider: 'antigravity', model: 'gemini-3.8-flash' },
        }),
      });
      expect(badAgyRes.status).toBe(400);

      const missingModelRes = await fetch(`http://localhost:${port1}/api/memories/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reflectionModel: { provider: 'openai', model: '   ' },
        }),
      });
      expect(missingModelRes.status).toBe(400);

      const saveRes = await fetch(`http://localhost:${port1}/api/memories/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reflectionModel: { provider: ' openai ', model: ' gpt-4o-mini ' },
        }),
      });
      expect(saveRes.status).toBe(200);
      const saveJson = (await saveRes.json()) as MemorySettingsResponse & { success: boolean };
      expect(saveJson.success).toBe(true);
      expect(saveJson.reflectionModel).toEqual({
        provider: 'openai',
        model: 'gpt-4o-mini',
      });
      expect(app1.engine.getMemoryReflectionConfig()).toEqual({
        provider: 'openai',
        model: 'gpt-4o-mini',
      });
    } finally {
      await app1.stop();
    }

    const app2 = createApp({
      port: 0,
      workspaceRoot: reflectDir,
      dbPath: reflectDbPath,
    });
    const port2 = await app2.start();

    try {
      const getAfterRestart = await fetch(`http://localhost:${port2}/api/memories/settings`);
      expect(getAfterRestart.status).toBe(200);
      const restartJson = (await getAfterRestart.json()) as MemorySettingsResponse;
      expect(restartJson.reflectionModel).toEqual({
        provider: 'openai',
        model: 'gpt-4o-mini',
      });
      expect(app2.engine.getMemoryReflectionConfig()).toEqual({
        provider: 'openai',
        model: 'gpt-4o-mini',
      });

      const resetRes = await fetch(`http://localhost:${port2}/api/memories/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reflectionModel: {} }),
      });
      expect(resetRes.status).toBe(200);
      const resetJson = (await resetRes.json()) as MemorySettingsResponse;
      expect(resetJson.reflectionModel).toEqual({});
      expect(app2.engine.getMemoryReflectionConfig()).toEqual({});
    } finally {
      await app2.stop();
    }
  });

  it('POST /api/memories/:id/verify and /promote reject cross-workspace memories with 403', async () => {
    const memoryService = app.engine.getMemoryService()!;
    const foreignWorkspace = path.resolve(tempDir, '..', 'foreign_unauthorized_workspace');

    const foreignMem = memoryService.saveMemory({
      scope: 'workspace',
      workspaceRoot: foreignWorkspace,
      category: 'fact',
      title: 'Foreign workspace secret',
      content: 'Belongs to another workspace',
      source: 'user_ui',
    });

    const verifyRes = await fetch(`http://localhost:${port}/api/memories/${foreignMem.id}/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(verifyRes.status).toBe(403);

    const promoteRes = await fetch(`http://localhost:${port}/api/memories/${foreignMem.id}/promote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target: 'harnirules' }),
    });
    expect(promoteRes.status).toBe(403);

    // Clean up directly via service
    memoryService.deleteMemory(foreignMem.id);
  });
});
