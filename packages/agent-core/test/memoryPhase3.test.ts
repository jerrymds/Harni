import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ChatMessage,
  MemoryEmbeddingConfig,
  ToolCallMiddlewareContext,
  ToolResult,
  WorkflowPluginContext,
} from '@harni/types';
import {
  AgentCoreEngine,
  DecisionService,
  EpisodicRecallService,
  ExperienceLearningPlugin,
  GitCheckpointService,
  MemoryEmbeddingClient,
  MemoryPromoter,
  MemorySearchTool,
  MemoryService,
  MemoryStalenessChecker,
  SkillRegistry,
  SqliteMemoryStore,
  cosineSimilarity,
  deserializeVector,
  fuseRanksWithRrf,
  normalizeToolArguments,
  serializeVector,
} from '../src/index.js';

const execFileAsync = promisify(execFile);

async function runGit(args: string[], cwd: string): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd, windowsHide: true });
  return stdout.trim();
}

function makePluginContext(params: {
  workspaceRoot: string;
  sessionId?: string;
  messages?: ChatMessage[];
  prompt?: string;
}): WorkflowPluginContext {
  const pluginStates = new Map<string, unknown>();
  return {
    sessionId: params.sessionId ?? 'sess-p3-1',
    taskId: 'task-p3-1',
    taskState: {
      id: 'task-p3-1',
      sessionId: params.sessionId ?? 'sess-p3-1',
      prompt: params.prompt ?? 'Inspect files',
      status: 'running',
      mode: 'build',
      provider: 'anthropic',
      model: 'claude-sonnet-4-5',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    },
    getWorkspaceRoot: () => params.workspaceRoot,
    getMainWorkspaceRoot: () => params.workspaceRoot,
    getMessages: () => params.messages ?? [],
    getPluginState: <T>(pluginId: string, initializer?: () => T): T => {
      if (!pluginStates.has(pluginId) && initializer) {
        pluginStates.set(pluginId, initializer());
      }
      return pluginStates.get(pluginId) as T;
    },
    emitEvent: vi.fn(),
  };
}

describe('Phase 3 Core Memory Features', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'harni-memory-p3-'));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  describe('1. Phase 3 SQLite Schema Migration & Staleness/Scoring', () => {
    it('idempotently migrates Phase 2 memories table, creates memory_embeddings, and supports stale filtering/penalty', () => {
      const dbPath = path.join(tempDir, 'phase2-upgrade.db');
      const legacyDb = new DatabaseSync(dbPath);
      const now = Date.now();

      try {
        legacyDb.exec(`
          CREATE TABLE memories (
            id TEXT PRIMARY KEY,
            scope TEXT NOT NULL CHECK (scope IN ('global', 'workspace')),
            workspace_root TEXT,
            workspace_key TEXT,
            category TEXT NOT NULL CHECK (category IN ('preference', 'fact', 'procedural', 'pitfall', 'decision')),
            title TEXT NOT NULL,
            content TEXT NOT NULL,
            trigger_condition TEXT,
            tags TEXT NOT NULL DEFAULT '[]',
            related_files TEXT NOT NULL DEFAULT '[]',
            pinned INTEGER NOT NULL DEFAULT 0,
            confidence REAL NOT NULL DEFAULT 0.85,
            source TEXT NOT NULL CHECK (source IN ('explicit_tool', 'user_ui', 'auto_experience', 'migrated', 'reflection', 'user_feedback', 'compaction_flush')),
            source_session_id TEXT,
            access_count INTEGER NOT NULL DEFAULT 0,
            last_accessed_at INTEGER,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
          );
          CREATE VIRTUAL TABLE memories_fts USING fts5(
            memory_id UNINDEXED,
            title_tokens,
            content_tokens,
            tags_tokens,
            files_tokens,
            tokenize = 'unicode61'
          );
        `);

        legacyDb
          .prepare(
            `INSERT INTO memories (
              id, scope, category, title, content, tags, related_files,
              pinned, confidence, source, access_count, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            'p2_mem_1',
            'global',
            'fact',
            'ESM Imports',
            'Always use .js extensions on relative ESM imports.',
            JSON.stringify(['esm']),
            JSON.stringify([]),
            0,
            0.9,
            'reflection',
            1,
            now - 1000,
            now - 1000,
          );
        legacyDb
          .prepare(
            `INSERT INTO memories_fts (memory_id, title_tokens, content_tokens, tags_tokens, files_tokens)
             VALUES (?, ?, ?, ?, ?)`,
          )
          .run('p2_mem_1', 'esm imports', 'always use js extensions relative esm imports', 'esm', '');
      } finally {
        legacyDb.close();
      }

      const store = new SqliteMemoryStore({ dbPath });
      store.initSchema(); // Verify idempotency on repeated call

      const cols = store
        .getDatabase()
        .prepare('PRAGMA table_info(memories)')
        .all() as Array<Record<string, unknown>>;
      const colNames = new Set(cols.map((c) => String(c.name)));
      expect(colNames.has('stale')).toBe(true);
      expect(colNames.has('stale_reason')).toBe(true);
      expect(colNames.has('stale_checked_at')).toBe(true);
      expect(colNames.has('git_commit')).toBe(true);
      expect(colNames.has('promoted_to')).toBe(true);

      const embTable = store
        .getDatabase()
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'memory_embeddings'")
        .get() as Record<string, unknown> | undefined;
      expect(embTable?.name).toBe('memory_embeddings');

      const embIndex = store
        .getDatabase()
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_memory_embeddings_model_dim'")
        .get() as Record<string, unknown> | undefined;
      expect(embIndex?.name).toBe('idx_memory_embeddings_model_dim');

      const migrated = store.getById('p2_mem_1');
      expect(migrated).not.toBeNull();
      expect(migrated?.stale).toBe(false);

      // Create a fresh matching memory and mark the migrated one stale -> fresh one should rank higher
      const fresh = store.create({
        scope: 'global',
        category: 'fact',
        title: 'ESM Imports Modern Rule',
        content: 'Use .js extensions on relative ESM imports across TypeScript packages.',
        tags: ['esm'],
        gitCommit: 'abc1234',
      });
      expect(fresh.gitCommit).toBe('abc1234');

      const marked = store.markStale('p2_mem_1', true, 'Outdated note');
      expect(marked?.stale).toBe(true);
      expect(marked?.staleReason).toBe('Outdated note');
      expect(typeof marked?.staleCheckedAt).toBe('number');

      const included = store.search({ query: 'ESM imports', scope: 'global' });
      expect(included.memories.map((m) => m.id)[0]).toBe(fresh.id);

      const excluded = store.search({
        query: 'ESM imports',
        scope: 'global',
        excludeStale: true,
      });
      expect(excluded.memories.map((m) => m.id)).toEqual([fresh.id]);

      store.close();
    });
  });

  describe('2. JIT File-Linked Memory Injection, Deduplication & Stale Formatting', () => {
    it('prioritizes pitfall > decision > procedural, excludes stale/seen, and injects once per session via ExperienceLearningPlugin', async () => {
      const wsRoot = path.join(tempDir, 'ws-jit');
      await fs.mkdir(path.join(wsRoot, 'src'), { recursive: true });
      const memoryService = new MemoryService({ dbPath: ':memory:' });

      const pinnedMem = memoryService.saveMemory({
        scope: 'workspace',
        workspaceRoot: wsRoot,
        category: 'fact',
        title: 'Pinned Stale Rule',
        content: 'Check old config path.',
        pinned: true,
      });
      memoryService.getStore().markStale(pinnedMem.id, true, 'Missing config');

      const relevantStale = memoryService.saveMemory({
        scope: 'workspace',
        workspaceRoot: wsRoot,
        category: 'pitfall',
        title: 'Stale File Pitfall',
        content: 'Do not inject stale file pitfall.',
        relatedFiles: ['src/auth.ts'],
      });
      memoryService.getStore().markStale(relevantStale.id, true, 'File changed');

      const factMem = memoryService.saveMemory({
        scope: 'workspace',
        workspaceRoot: wsRoot,
        category: 'fact',
        title: 'Token Endpoint Fact',
        content: 'Endpoint lives at /oauth/token.',
        relatedFiles: ['src/auth.ts'],
      });
      const decisionMem = memoryService.saveMemory({
        scope: 'workspace',
        workspaceRoot: wsRoot,
        category: 'decision',
        title: 'Signature Algorithm Choice',
        content: 'Prefer RS256 over HS256 for service signatures.',
        relatedFiles: ['./src/auth.ts'],
      });
      const pitfallMem = memoryService.saveMemory({
        scope: 'workspace',
        workspaceRoot: wsRoot,
        category: 'pitfall',
        title: 'JWT Clock Skew Pitfall',
        content: 'Always allow 30s clock tolerance when verifying JWT.',
        relatedFiles: [path.join(wsRoot, 'src', 'auth.ts')],
      });

      // Verify prompt formatting & stale handling
      const promptMemories = memoryService.getPromptMemories(wsRoot, 'JWT');
      expect(promptMemories.pinned.map((m) => m.id)).toContain(pinnedMem.id);
      expect(promptMemories.relevant.some((m) => m.id === relevantStale.id)).toBe(false);

      const formatted = memoryService.formatMemoriesForPrompt(promptMemories);
      expect(formatted).toContain('[STALE - verify against current code] [PINNED]');

      // Verify direct getFileLinkedMemories priority + stale exclusion + accessCount
      const beforeAccess = memoryService.getMemory(pitfallMem.id)?.accessCount ?? 0;
      const directLinked = memoryService.getFileLinkedMemories(
        wsRoot,
        path.join(wsRoot, 'src', 'auth.ts'),
        new Set<string>(),
        3,
      );
      expect(directLinked.map((m) => m.id)).toEqual([
        pitfallMem.id,
        decisionMem.id,
        factMem.id,
      ]);
      expect(memoryService.getMemory(pitfallMem.id)?.accessCount).toBe(beforeAccess + 1);

      // Verify plugin onToolCall JIT injection & deduplication
      const plugin = new ExperienceLearningPlugin({
        workspaceRoot: wsRoot,
        getIsEnabled: () => true,
        memoryService,
      });

      const ctx = makePluginContext({
        workspaceRoot: wsRoot,
        prompt: 'JWT',
      });
      // Seed prompt experiences first: pinnedMem & pitfallMem are marked injected
      await plugin.getCachedExperiences(ctx);

      const readCtx: ToolCallMiddlewareContext = {
        canonicalToolName: 'read_file',
        toolCall: {
          id: 'tc-1',
          name: 'read_file',
          arguments: { path: 'src/auth.ts' },
        },
        turnNumber: 1,
      };

      const firstResult = await plugin.onToolCall(
        ctx,
        readCtx,
        async (): Promise<ToolResult> => ({
          toolCallId: 'tc-1',
          isError: false,
          output: 'export const verify = () => true;',
          summary: 'Read src/auth.ts',
        }),
      );

      expect(typeof firstResult.output).toBe('string');
      expect(firstResult.output).toContain('==== RELATED WORKSPACE MEMORIES (JIT) ====');
      expect(firstResult.output).toContain(decisionMem.title);
      expect(firstResult.output).toContain(factMem.title);
      // pitfallMem was already injected via system prompt -> deduplicated!
      expect(firstResult.output).not.toContain(pitfallMem.title);
      expect(firstResult.output).not.toContain(relevantStale.title);

      const jitSection = firstResult.output.slice(
        firstResult.output.indexOf('==== RELATED WORKSPACE MEMORIES (JIT) ===='),
      );
      expect(jitSection.length).toBeLessThanOrEqual(800);

      // Second read on same file should NOT inject duplicate memories
      const secondResult = await plugin.onToolCall(
        ctx,
        readCtx,
        async (): Promise<ToolResult> => ({
          toolCallId: 'tc-2',
          isError: false,
          output: 'raw file output',
          summary: 'Read src/auth.ts again',
        }),
      );
      expect(secondResult.output).toBe('raw file output');

      memoryService.close();
    });

    it('captures gitCommit in ExperienceLearningPlugin reflection when inside a git repo', async () => {
      const repoDir = path.join(tempDir, 'ws-reflect-git');
      await fs.mkdir(repoDir, { recursive: true });
      await runGit(['init'], repoDir);
      await runGit(['config', 'user.email', 'test@example.com'], repoDir);
      await runGit(['config', 'user.name', 'Test User'], repoDir);
      await fs.writeFile(path.join(repoDir, 'app.ts'), 'export const v = 1;\n', 'utf-8');
      await runGit(['add', '.'], repoDir);
      await runGit(['commit', '-m', 'init'], repoDir);
      const headCommit = await runGit(['rev-parse', 'HEAD'], repoDir);

      const memoryService = new MemoryService({ dbPath: ':memory:' });
      const gitSvc = new GitCheckpointService();
      const plugin = new ExperienceLearningPlugin({
        workspaceRoot: repoDir,
        getIsEnabled: () => true,
        memoryService,
        gitCheckpointService: gitSvc,
        getLearningMode: () => 'light',
      });

      const ctx = makePluginContext({
        workspaceRoot: repoDir,
        prompt: 'Fix app.ts export',
      });

      await plugin.onToolCall(
        ctx,
        {
          canonicalToolName: 'edit_file',
          toolCall: { id: 'tc-edit', name: 'edit_file', arguments: { path: 'app.ts' } },
          turnNumber: 1,
        },
        async () => ({
          toolCallId: 'tc-edit',
          isError: false,
          output: 'ok',
          summary: 'Edited app.ts',
        }),
      );

      await plugin.onTaskCompleted(ctx);
      await plugin.awaitPendingSaves(ctx.sessionId);

      const saved = memoryService.searchMemories({ workspaceRoot: repoDir }).memories;
      expect(saved.length).toBeGreaterThan(0);
      expect(saved[0]?.gitCommit).toBe(headCommit);

      memoryService.close();
    });
  });

  describe('3. Embedding Client, Vector Math, RRF Fusion & Hybrid Search Fallback', () => {
    it('serializes/deserializes vectors, handles cosineSimilarity edge cases, and fuses ranks with RRF', () => {
      const orig = new Float32Array([1, 2, -3.5]);
      const bytes = serializeVector(orig);
      const restored = deserializeVector(bytes);
      expect(Array.from(restored)).toEqual(Array.from(orig));

      expect(cosineSimilarity(new Float32Array([1, 0]), new Float32Array([1, 0]))).toBeCloseTo(1);
      expect(cosineSimilarity(new Float32Array([1, 0]), new Float32Array([0, 1]))).toBeCloseTo(0);
      expect(cosineSimilarity(new Float32Array([]), new Float32Array([]))).toBe(0);
      expect(cosineSimilarity(new Float32Array([1, 2]), new Float32Array([1]))).toBe(0);
      expect(cosineSimilarity(new Float32Array([0, 0]), new Float32Array([1, 1]))).toBe(0);

      const items = [
        { id: 'fts-only', pinned: false, stale: false },
        { id: 'both-pinned', pinned: true, stale: false },
        { id: 'vec-stale', pinned: false, stale: true },
      ];
      const itemsById = new Map(items.map((i) => [i.id, i]));
      const fused = fuseRanksWithRrf({
        ftsRanked: [items[0]!, items[1]!],
        vectorRanked: [
          { id: 'both-pinned', similarity: 0.92 },
          { id: 'vec-stale', similarity: 0.9 },
        ],
        itemsById,
      });
      expect(fused.map((i) => i.id)).toEqual(['both-pinned', 'fts-only', 'vec-stale']);
    });

    it('hides apiKey in getPublicConfig, performs hybrid search via mock fetch, and falls back to FTS5 on errors', async () => {
      const memoryService = new MemoryService({ dbPath: ':memory:' });
      const wsRoot = path.join(tempDir, 'ws-hybrid');

      const semanticTarget = memoryService.saveMemory({
        scope: 'workspace',
        workspaceRoot: wsRoot,
        category: 'procedural',
        title: 'Container Orchestration Workflow',
        content: 'Run blue-green rollout with health probes before draining traffic.',
      });
      const keywordTarget = memoryService.saveMemory({
        scope: 'workspace',
        workspaceRoot: wsRoot,
        category: 'fact',
        title: 'Database Pool Config',
        content: 'Set max pool size to 10 connections.',
      });

      const config: MemoryEmbeddingConfig = {
        enabled: true,
        provider: 'openai',
        baseURL: 'https://api.example.com/v1/',
        model: 'text-embedding-3-small',
        apiKey: 'secret-api-key-12345',
      };

      const fetchMock = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { input?: string };
        const text = body.input ?? '';
        let vec = [0.0, 1.0, 0.0];
        if (text.includes('Container Orchestration') || text.includes('zero-downtime deployment')) {
          vec = [1.0, 0.0, 0.0];
        }
        return new Response(JSON.stringify({ data: [{ embedding: vec }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      });

      memoryService.setEmbeddingConfig(config, fetchMock as typeof fetch);
      const pubCfg = memoryService.getEmbeddingPublicConfig();
      expect(pubCfg).toEqual({
        enabled: true,
        provider: 'openai',
        baseURL: 'https://api.example.com/v1/',
        model: 'text-embedding-3-small',
        hasApiKey: true,
      });
      expect('apiKey' in pubCfg).toBe(false);

      const reindexRes = await memoryService.reindexEmbeddings(wsRoot);
      expect(reindexRes).toEqual({ indexedCount: 2, failedCount: 0 });

      // Query with zero FTS overlap with "Container Orchestration Workflow"
      const hybridRes = await memoryService.searchMemoriesHybrid({
        query: 'zero-downtime deployment',
        workspaceRoot: wsRoot,
        limit: 5,
      });
      expect(hybridRes.memories.map((m) => m.id)).toContain(semanticTarget.id);
      expect(hybridRes.memories[0]?.id).toBe(semanticTarget.id);

      // Graceful fallback when embedding HTTP endpoint returns 500
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const failingFetch = vi.fn(async () => new Response('Server Error', { status: 500 }));
      memoryService.setEmbeddingConfig(config, failingFetch as typeof fetch);

      const fallbackRes = await memoryService.searchMemoriesHybrid({
        query: 'Database Pool',
        workspaceRoot: wsRoot,
      });
      expect(fallbackRes.memories.map((m) => m.id)).toContain(keywordTarget.id);
      expect(warnSpy).toHaveBeenCalled();

      // Disabled client returns null
      const disabledClient = new MemoryEmbeddingClient({
        enabled: false,
        provider: 'ollama',
        baseURL: 'http://localhost:11434/v1',
        model: 'nomic-embed-text',
      });
      expect(await disabledClient.embedText('anything')).toBeNull();

      memoryService.close();
    });

    it('aborts embedBatch immediately on HTTP 401/403/404 without falling back to sequential embedText', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const baseConfig: MemoryEmbeddingConfig = {
        enabled: true,
        provider: 'openai',
        baseURL: 'https://api.example.com/v1',
        model: 'text-embedding-3-small',
        apiKey: 'bad-key',
      };

      for (const status of [401, 403, 404]) {
        const fetchMock = vi.fn(async () => new Response('Error', { status }));
        const client = new MemoryEmbeddingClient(baseConfig, fetchMock as typeof fetch);

        // 18 items (> BATCH_SIZE of 16) should still call fetch only once and return all nulls
        const texts = Array.from({ length: 18 }, (_, i) => `memory text ${i}`);
        const vectors = await client.embedBatch(texts);

        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(vectors).toHaveLength(18);
        expect(vectors.every((v) => v === null)).toBe(true);
      }

      expect(warnSpy).toHaveBeenCalled();
    });
  });

  describe('4. EpisodicRecallService & memory_search(includeEpisodes: true)', () => {
    it('returns [] cleanly when session tables do not exist, and searches transcripts when populated', async () => {
      const memoryService = new MemoryService({ dbPath: ':memory:' });
      const db = memoryService.getStore().getDatabase();

      const episodic = new EpisodicRecallService(db);
      expect(episodic.hasSessionTables()).toBe(false);
      expect(episodic.searchEpisodes({ query: 'vitest' })).toEqual([]);

      // Create sessions/messages/folders tables matching DBService schema
      db.exec(`
        CREATE TABLE folders (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          path TEXT,
          created_at INTEGER NOT NULL,
          is_collapsed INTEGER DEFAULT 0,
          sort_order INTEGER DEFAULT 0
        );
        CREATE TABLE sessions (
          id TEXT PRIMARY KEY,
          folder_id TEXT,
          title TEXT NOT NULL,
          mode TEXT NOT NULL,
          provider TEXT,
          model TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE messages (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          role TEXT NOT NULL,
          content TEXT NOT NULL,
          thinking TEXT,
          tool_calls TEXT,
          tool_call_id TEXT,
          tool_result TEXT,
          timestamp INTEGER NOT NULL
        );
      `);

      const wsTarget = path.join(tempDir, 'ws-episodes');
      const wsOther = path.join(tempDir, 'ws-other');
      const now = Date.now();

      db.prepare('INSERT INTO folders (id, name, path, created_at) VALUES (?, ?, ?, ?)').run(
        'folder-1',
        'Target',
        wsTarget,
        now,
      );
      db.prepare('INSERT INTO folders (id, name, path, created_at) VALUES (?, ?, ?, ?)').run(
        'folder-2',
        'Other',
        wsOther,
        now,
      );

      db.prepare(
        'INSERT INTO sessions (id, folder_id, title, mode, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
      ).run('sess-target', 'folder-1', 'Vitest ESM Fix', 'build', now, now);
      db.prepare(
        'INSERT INTO sessions (id, folder_id, title, mode, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
      ).run('sess-current', 'folder-1', 'Current Session', 'build', now, now);
      db.prepare(
        'INSERT INTO sessions (id, folder_id, title, mode, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
      ).run('sess-other', 'folder-2', 'Other Workspace Vitest', 'build', now, now);

      const longPrefix = 'A'.repeat(200);
      const insertMsg = db.prepare(
        'INSERT INTO messages (id, session_id, role, content, timestamp) VALUES (?, ?, ?, ?, ?)',
      );
      insertMsg.run('m1', 'sess-target', 'user', `${longPrefix} vitest migration issue fixed`, now - 500);
      insertMsg.run('m2', 'sess-target', 'assistant', 'Ran vitest with ESM config.', now - 400);
      insertMsg.run('m3', 'sess-target', 'assistant', 'Third vitest note in same session.', now - 300);
      insertMsg.run('m4', 'sess-current', 'user', 'Ignore current session vitest hit', now - 200);
      insertMsg.run('m5', 'sess-other', 'user', 'Other workspace vitest hit', now - 100);

      expect(episodic.hasSessionTables()).toBe(true);

      const hits = memoryService.searchEpisodes({
        query: 'vitest',
        workspaceRoot: wsTarget,
        excludeSessionId: 'sess-current',
        limit: 10,
      });
      expect(hits.length).toBe(2); // Capped at 2 per session; excludes sess-current & wsOther
      expect(hits.every((h) => h.sessionId === 'sess-target')).toBe(true);
      expect(hits.every((h) => h.snippet.length <= 260)).toBe(true);
      expect(hits.some((h) => h.snippet.includes('vitest'))).toBe(true);

      // Test memory_search tool + toolAdapter normalization
      const normArgs = normalizeToolArguments('memory_search', {
        query: 'vitest',
        include_episodes: 'true',
      });
      expect(normArgs.includeEpisodes).toBe(true);

      const searchTool = new MemorySearchTool();
      const toolResult = await searchTool.execute(
        { query: 'vitest', includeEpisodes: true },
        {
          workspaceRoot: wsTarget,
          sessionId: 'sess-current',
          memoryService,
        },
      );
      expect(toolResult.isError).toBe(false);
      const parsed = JSON.parse(toolResult.output) as {
        memories: unknown[];
        episodes?: Array<{ sessionId: string }>;
      };
      expect(Array.isArray(parsed.episodes)).toBe(true);
      expect(parsed.episodes?.length).toBe(2);
      expect(toolResult.summary).toContain('2 episode(s)');

      memoryService.close();
    });
  });

  describe('5. MemoryStalenessChecker on Git Repo & verifyMemory', () => {
    it('detects missing files and large git diffs (>= 50 lines), preserves small diffs, and verifies memory', async () => {
      const repoDir = path.join(tempDir, 'ws-stale-git');
      await fs.mkdir(path.join(repoDir, 'src'), { recursive: true });
      await runGit(['init'], repoDir);
      await runGit(['config', 'user.email', 'test@example.com'], repoDir);
      await runGit(['config', 'user.name', 'Test User'], repoDir);

      const largeFile = path.join(repoDir, 'src', 'large.ts');
      const smallFile = path.join(repoDir, 'src', 'small.ts');
      const deletedFile = path.join(repoDir, 'src', 'deleted.ts');

      await fs.writeFile(largeFile, 'export const a = 1;\n', 'utf-8');
      await fs.writeFile(smallFile, 'export const b = 1;\n', 'utf-8');
      await fs.writeFile(deletedFile, 'export const c = 1;\n', 'utf-8');

      await runGit(['add', '.'], repoDir);
      await runGit(['commit', '-m', 'initial commit'], repoDir);
      const commit1 = await runGit(['rev-parse', 'HEAD'], repoDir);

      // Modify large.ts by 55 lines, small.ts by 3 lines, and delete deleted.ts
      const addedLines = Array.from({ length: 55 }, (_, i) => `export const x${i} = ${i};`).join('\n');
      await fs.writeFile(largeFile, `export const a = 1;\n${addedLines}\n`, 'utf-8');
      await fs.writeFile(smallFile, 'export const b = 2;\nexport const b2 = 3;\n', 'utf-8');
      await fs.unlink(deletedFile);

      await runGit(['add', '-A'], repoDir);
      await runGit(['commit', '-m', 'update files'], repoDir);
      const commit2 = await runGit(['rev-parse', 'HEAD'], repoDir);

      const memoryService = new MemoryService({ dbPath: ':memory:' });
      const gitSvc = new GitCheckpointService();
      const checker = new MemoryStalenessChecker(memoryService, gitSvc);

      const memMissing = memoryService.saveMemory({
        scope: 'workspace',
        workspaceRoot: repoDir,
        category: 'fact',
        title: 'Deleted File Memory',
        content: 'Notes about deleted.ts',
        relatedFiles: ['src/deleted.ts'],
        gitCommit: commit1,
      });
      const memLargeDiff = memoryService.saveMemory({
        scope: 'workspace',
        workspaceRoot: repoDir,
        category: 'procedural',
        title: 'Large Diff Memory',
        content: 'Notes about large.ts',
        relatedFiles: ['src/large.ts'],
        gitCommit: commit1,
      });
      const memSmallDiff = memoryService.saveMemory({
        scope: 'workspace',
        workspaceRoot: repoDir,
        category: 'decision',
        title: 'Small Diff Memory',
        content: 'Notes about small.ts',
        relatedFiles: ['src/small.ts'],
        gitCommit: commit1,
      });

      const report = await checker.checkWorkspaceStaleness(repoDir);
      expect(report.checkedCount).toBe(3);
      expect(report.staleCount).toBe(2);
      expect(report.verifiedCount).toBe(1);
      expect(new Set(report.staleIds)).toEqual(new Set([memMissing.id, memLargeDiff.id]));

      expect(memoryService.getMemory(memMissing.id)?.staleReason).toContain('關聯檔案已不存在');
      expect(memoryService.getMemory(memLargeDiff.id)?.staleReason).toContain('大幅修改');
      expect(memoryService.getMemory(memSmallDiff.id)?.stale).toBe(false);

      const verified = await checker.verifyMemory(memLargeDiff.id, repoDir);
      expect(verified?.stale).toBe(false);
      expect(verified?.staleReason).toBeUndefined();
      expect(verified?.gitCommit).toBe(commit2);

      memoryService.close();
    });
  });

  describe('6. MemoryPromoter (.harnirules, .skills, SkillRegistry & Path Traversal Guard) & Engine Methods', () => {
    it('promotes memories to .harnirules and .skills, reloads SkillRegistry, and blocks symlink path traversal', async () => {
      const wsRoot = path.join(tempDir, 'ws-promote');
      const outsideDir = path.join(tempDir, 'outside-secret');
      await fs.mkdir(wsRoot, { recursive: true });
      await fs.mkdir(outsideDir, { recursive: true });

      const memoryService = new MemoryService({ dbPath: ':memory:' });
      const skillRegistry = new SkillRegistry(true);
      const promoter = new MemoryPromoter(memoryService, skillRegistry);

      // Slug generation checks
      expect(promoter.buildSafeSlug('Strict ESM Rule!!', 'mem_123456')).toBe('strict-esm-rule-123456');
      expect(promoter.buildSafeSlug('純中文規則標題', 'abcdef987654')).toBe('rule-987654');
      expect(promoter.buildSafeSlug('../../etc/passwd', '../id999')).toBe('etc-passwd-id999');

      const ruleMem = memoryService.saveMemory({
        scope: 'workspace',
        workspaceRoot: wsRoot,
        category: 'decision',
        title: 'Strict ESM Relative Imports',
        content: 'Always append .js extension to relative TypeScript imports.',
        relatedFiles: ['packages/agent-core/src/engine.ts'],
        tags: ['esm', 'typescript'],
      });

      const ruleResult = await promoter.promote(ruleMem.id, 'harnirules', wsRoot);
      expect(ruleResult.target).toBe('harnirules');
      expect(ruleResult.promotedTo).toMatch(/^\.harnirules\/learned-strict-esm-relative-imports-[a-z0-9]+\.md$/);
      expect(ruleResult.memory.promotedTo).toBe(ruleResult.promotedTo);
      const ruleFileContent = await fs.readFile(ruleResult.absolutePath, 'utf-8');
      expect(ruleFileContent).toContain('Strict ESM Relative Imports');

      const skillMem = memoryService.saveMemory({
        scope: 'workspace',
        workspaceRoot: wsRoot,
        category: 'procedural',
        title: 'Run Core Typecheck Workflow',
        content: 'Run pnpm --filter @harni/agent-core build before running vitest.',
        triggerCondition: 'Before merging changes to agent-core',
      });

      const skillResult = await promoter.promote(skillMem.id, 'skill', wsRoot);
      expect(skillResult.target).toBe('skill');
      expect(skillResult.promotedTo).toMatch(/^\.skills\/learned-run-core-typecheck-workflow-[a-z0-9]+\/SKILL\.md$/);
      const skillName = skillResult.promotedTo.split('/')[1]!;
      const loadedSkill = skillRegistry.getSkill(skillName);
      expect(loadedSkill).toBeDefined();
      expect(loadedSkill?.name).toBe(skillName);
      expect(loadedSkill?.description).toBe('Run Core Typecheck Workflow');
      expect(loadedSkill?.category).toBe('workflow');
      expect(loadedSkill?.requiredTools).toEqual(['read_file', 'edit_file']);

      // Path traversal guard via symlinked .harnirules pointing outside workspace
      const symlinkWs = path.join(tempDir, 'ws-symlink');
      await fs.mkdir(symlinkWs, { recursive: true });
      let symlinkCreated = false;
      try {
        await fs.symlink(outsideDir, path.join(symlinkWs, '.harnirules'), 'junction');
        symlinkCreated = true;
      } catch {
        // Fallback if symlinks are disallowed on current runner
      }
      if (symlinkCreated) {
        await expect(promoter.promote(ruleMem.id, 'harnirules', symlinkWs)).rejects.toThrow(
          /Path traversal denied/i,
        );
      }

      memoryService.close();
    });

    it('exposes Phase 3 convenience methods on AgentCoreEngine', async () => {
      const wsRoot = path.join(tempDir, 'ws-engine');
      await fs.mkdir(wsRoot, { recursive: true });

      const engine = new AgentCoreEngine({
        workspaceRoot: wsRoot,
        memoryDbPath: ':memory:',
      });

      expect(engine.getMemoryEmbeddingConfig().enabled).toBe(false);
      engine.setMemoryEmbeddingConfig({
        enabled: true,
        provider: 'ollama',
        baseURL: 'http://localhost:11434/v1',
        model: 'nomic-embed-text',
      });
      expect(engine.getMemoryEmbeddingConfig()).toEqual({
        enabled: true,
        provider: 'ollama',
        baseURL: 'http://localhost:11434/v1',
        model: 'nomic-embed-text',
        hasApiKey: false,
      });
      engine.setMemoryEmbeddingConfig({
        enabled: false,
        provider: 'ollama',
        baseURL: 'http://localhost:11434/v1',
        model: 'nomic-embed-text',
      });

      const mem = engine.getMemoryService()!.saveMemory({
        scope: 'workspace',
        workspaceRoot: wsRoot,
        category: 'fact',
        title: 'Engine Convenience Check',
        content: 'Ensure engine convenience methods delegate properly.',
        relatedFiles: ['missing-file.ts'],
      });

      const report = await engine.checkMemoryStaleness(wsRoot);
      expect(report.staleCount).toBe(1);
      expect(report.staleIds).toEqual([mem.id]);

      const verified = await engine.verifyMemory(mem.id, wsRoot);
      expect(verified?.stale).toBe(false);

      const promoted = await engine.promoteMemory(mem.id, 'harnirules', wsRoot);
      expect(promoted.promotedTo).toContain('.harnirules/learned-engine-convenience-check-');

      expect(engine.searchMemoryEpisodes({ query: 'anything', workspaceRoot: wsRoot })).toEqual([]);

      engine.getMemoryService()?.close();
    });

    it('MemoryStalenessChecker detects uncommitted working-tree changes even when gitCommit equals HEAD', async () => {
      const repoDir = path.join(tempDir, 'ws-stale-working-tree');
      await fs.mkdir(repoDir, { recursive: true });
      await runGit(['init'], repoDir);
      await runGit(['config', 'user.email', 'test@example.com'], repoDir);
      await runGit(['config', 'user.name', 'Test User'], repoDir);

      const targetFile = path.join(repoDir, 'module.ts');
      await fs.writeFile(
        targetFile,
        Array.from({ length: 10 }, (_, i) => `export const line${i} = ${i};`).join('\n') + '\n',
        'utf-8',
      );
      await runGit(['add', '.'], repoDir);
      await runGit(['commit', '-m', 'init'], repoDir);

      const gitSvc = new GitCheckpointService();
      const headCommit = await gitSvc.getHeadCommit(repoDir);
      const memoryService = new MemoryService({ dbPath: ':memory:' });
      try {
        const mem = memoryService.saveMemory({
          scope: 'workspace',
          workspaceRoot: repoDir,
          category: 'fact',
          title: 'Module structure note',
          content: 'Original 10-line module structure.',
          relatedFiles: ['module.ts'],
          gitCommit: headCommit,
        });

        // Modify working tree without committing (>= 50 changed lines)
        await fs.writeFile(
          targetFile,
          Array.from({ length: 70 }, (_, i) => `export const updated${i} = ${i * 2};`).join('\n') +
            '\n',
          'utf-8',
        );

        const checker = new MemoryStalenessChecker(memoryService, gitSvc);
        const report = await checker.checkWorkspaceStaleness(repoDir, { diffLineThreshold: 50 });

        expect(report.staleCount).toBe(1);
        expect(report.staleIds).toEqual([mem.id]);
        expect(memoryService.getMemory(mem.id)?.stale).toBe(true);
      } finally {
        memoryService.close();
      }
    });

    it('MemoryService.reindexEmbeddings batches multiple pending memories into one POST /embeddings call', async () => {
      const memoryService = new MemoryService({ dbPath: ':memory:' });
      const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as { model: string; input: string | string[] };
        const inputs = Array.isArray(body.input) ? body.input : [body.input ?? ''];
        return new Response(
          JSON.stringify({
            data: inputs.map((_, index) => ({
              index,
              embedding: [index + 0.1, 0.2, 0.3],
            })),
          }),
          { status: 200 },
        );
      });

      try {
        memoryService.setEmbeddingConfig(
          {
            enabled: true,
            provider: 'openai',
            baseURL: 'https://api.example.com/v1',
            model: 'text-embedding-batch',
            apiKey: 'sk-test',
          },
          fetchMock as unknown as typeof fetch,
        );

        const m1 = memoryService.saveMemory({
          scope: 'global',
          category: 'fact',
          title: 'Batch Item 1',
          content: 'First batch embedding content.',
        });
        const m2 = memoryService.saveMemory({
          scope: 'global',
          category: 'fact',
          title: 'Batch Item 2',
          content: 'Second batch embedding content.',
        });

        // Clear any background single calls and reset embeddings to simulate pending batch reindex
        memoryService.getStore().getDatabase().prepare('DELETE FROM memory_embeddings').run();
        fetchMock.mockClear();

        const res = await memoryService.reindexEmbeddings(undefined, 50);
        expect(res).toEqual({ indexedCount: 2, failedCount: 0 });
        expect(fetchMock).toHaveBeenCalledTimes(1);

        const sentBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as {
          input: unknown;
        };
        expect(Array.isArray(sentBody.input)).toBe(true);
        expect((sentBody.input as string[]).length).toBe(2);

        const remaining = memoryService
          .getStore()
          .listIdsNeedingEmbedding('text-embedding-batch');
        expect(remaining).toHaveLength(0);
        expect(memoryService.getMemory(m1.id)).not.toBeNull();
        expect(memoryService.getMemory(m2.id)).not.toBeNull();
      } finally {
        memoryService.close();
      }
    });

    it('MemoryStalenessChecker batches git diff calls once per unique gitCommit', async () => {
      const repoDir = path.join(tempDir, 'ws-stale-batch-commit');
      await fs.mkdir(repoDir, { recursive: true });
      await fs.writeFile(path.join(repoDir, 'a.ts'), 'export const a = 1;\n', 'utf-8');
      await fs.writeFile(path.join(repoDir, 'b.ts'), 'export const b = 2;\n', 'utf-8');

      const mockGit = {
        isGitRepo: vi.fn(async () => true),
        getHeadCommit: vi.fn(async () => 'commit_head'),
        runGit: vi.fn(async () => ({
          exitCode: 0,
          stdout: '60\t10\ta.ts\n2\t1\tb.ts\n',
          stderr: '',
        })),
      } as unknown as GitCheckpointService;

      const memoryService = new MemoryService({ dbPath: ':memory:' });
      try {
        const memA = memoryService.saveMemory({
          scope: 'workspace',
          workspaceRoot: repoDir,
          category: 'fact',
          title: 'Memory A',
          content: 'Covers a.ts',
          relatedFiles: ['a.ts'],
          gitCommit: 'a1b2c3d4',
        });
        const memB = memoryService.saveMemory({
          scope: 'workspace',
          workspaceRoot: repoDir,
          category: 'fact',
          title: 'Memory B',
          content: 'Covers b.ts',
          relatedFiles: ['b.ts'],
          gitCommit: 'a1b2c3d4',
        });

        const checker = new MemoryStalenessChecker(memoryService, mockGit);
        const report = await checker.checkWorkspaceStaleness(repoDir, { diffLineThreshold: 50 });

        expect((mockGit.runGit as ReturnType<typeof vi.fn>)).toHaveBeenCalledTimes(1);
        expect((mockGit.runGit as ReturnType<typeof vi.fn>)).toHaveBeenCalledWith(
          ['-c', 'core.quotepath=false', 'diff', '--numstat', 'a1b2c3d4', '--', 'a.ts', 'b.ts'],
          repoDir,
          5000,
        );
        expect(report.staleCount).toBe(1);
        expect(report.staleIds).toEqual([memA.id]);
        expect(report.verifiedCount).toBe(1);
        expect(memoryService.getMemory(memA.id)?.stale).toBe(true);
        expect(memoryService.getMemory(memB.id)?.stale).toBe(false);

        // Invalid/flag-like gitCommit must be skipped and never passed to git diff
        const mockGitFlag = {
          isGitRepo: vi.fn(async () => true),
          getHeadCommit: vi.fn(async () => 'deadbeef'),
          runGit: vi.fn(async () => ({ exitCode: 0, stdout: '', stderr: '' })),
        } as unknown as GitCheckpointService;
        memoryService.saveMemory({
          scope: 'workspace',
          workspaceRoot: repoDir,
          category: 'fact',
          title: 'Memory Bad Commit',
          content: 'Flag-like commit',
          relatedFiles: ['a.ts'],
          gitCommit: '--output=pwn',
        });
        const checkerFlag = new MemoryStalenessChecker(memoryService, mockGitFlag);
        await checkerFlag.checkWorkspaceStaleness(repoDir, { diffLineThreshold: 50 });
        const calledArgs = (mockGitFlag.runGit as ReturnType<typeof vi.fn>).mock.calls.map(
          (c) => (c[0] as string[]).join(' '),
        );
        expect(calledArgs.some((a) => a.includes('--output=pwn'))).toBe(false);
      } finally {
        memoryService.close();
      }
    });

    it('MemoryService.getPromptMemoriesAsync uses DecisionService rerankMemories when enabled and falls back on error', async () => {
      const wsRoot = path.join(tempDir, 'ws-rerank');
      await fs.mkdir(wsRoot, { recursive: true });
      const memoryService = new MemoryService({ dbPath: ':memory:' });

      try {
        const m1 = memoryService.saveMemory({
          scope: 'workspace',
          workspaceRoot: wsRoot,
          category: 'fact',
          title: 'JWT Verification Helper',
          content: 'Verify JWT tokens using RS256 public key.',
        });
        const m2 = memoryService.saveMemory({
          scope: 'workspace',
          workspaceRoot: wsRoot,
          category: 'pitfall',
          title: 'JWT Expiration Pitfall',
          content: 'Ensure JWT exp claim is checked in UTC seconds.',
        });

        const decideMock = vi.fn(async () => ({
          answers: {
            m_0: { type: 'noul' as const, noul: 0.45, confidence: 0.55 },
            m_1: { type: 'noul' as const, noul: 0.95, confidence: 0.95 },
          },
          latencyMs: 30,
        }));

        const decisionService = new DecisionService(
          {
            enabled: true,
            provider: 'gemini',
            baseURL: 'https://generativelanguage.googleapis.com',
            model: 'gemini-decision-2',
            useSharedGeminiKey: false,
            apiKey: 'test-key',
            timeoutMs: 2500,
            minConfidence: 0.75,
            features: {
              subagentIntent: true,
              memoryRerank: true,
            },
          },
          () => ({ decide: decideMock }),
        );
        memoryService.setDecisionService(decisionService);

        const reranked = await memoryService.getPromptMemoriesAsync(wsRoot, 'JWT');
        expect(decideMock).toHaveBeenCalledTimes(1);
        expect(reranked.relevant.map((m) => m.id)).toHaveLength(2);
        expect(new Set(reranked.relevant.map((m) => m.id))).toEqual(
          new Set([m1.id, m2.id]),
        );

        // When reranker returns empty array (all below threshold), respect [] rather than falling back
        decideMock.mockResolvedValueOnce({
          answers: {
            m_0: { type: 'noul' as const, noul: 0.1, confidence: 0.9 },
            m_1: { type: 'noul' as const, noul: 0.15, confidence: 0.85 },
          },
          latencyMs: 20,
        });
        const filteredOut = await memoryService.getPromptMemoriesAsync(wsRoot, 'JWT');
        expect(filteredOut.relevant).toEqual([]);

        // When reranker errors -> returns null -> falls back to hybrid search candidates
        decideMock.mockRejectedValueOnce(new Error('network error'));
        const fallback = await memoryService.getPromptMemoriesAsync(wsRoot, 'JWT');
        expect(fallback.relevant.length).toBe(2);
      } finally {
        memoryService.close();
      }
    });
  });
});
