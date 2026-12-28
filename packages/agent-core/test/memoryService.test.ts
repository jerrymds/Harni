import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HarnessExperience } from '@harni/types';
import {
  AgentCoreEngine,
  ExperienceLearningPlugin,
  MemoryForgetTool,
  MemorySaveTool,
  MemorySearchTool,
  MemoryService,
  MockProvider,
  SqliteMemoryStore,
  SubagentManager,
  ToolRegistry,
  buildFtsMatchQuery,
  computeWorkspaceKey,
  normalizeToolArguments,
  normalizeWorkspaceRoot,
  redactSensitiveContent,
  tokenizeForFts,
} from '../src/index.js';
import { EpisodicRecallService } from '../src/memory/episodicRecall.js';
import { MemoryReflector } from '../src/memory/memoryReflector.js';
import { MemoryCompactionFlusher } from '../src/memory/memoryCompactionFlusher.js';
import { ToolGuardPlugin } from '../src/plugins/toolGuardPlugin.js';
import { SystemPromptBuilder } from '../src/prompts/systemPrompt.js';

describe('Phase 1 Core Memory System', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'harni-memory-test-'));
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  describe('1. Tokenizer, Workspace Key & Redaction', () => {
    it('normalizes workspace roots and handles Windows casing consistently', () => {
      const rootWithSlash = path.join(tempDir, 'MyRepo') + path.sep;
      const normalized = normalizeWorkspaceRoot(rootWithSlash);
      expect(normalized.endsWith(path.sep)).toBe(false);

      const winUpper = computeWorkspaceKey('D:\\Work\\Project\\Repo\\', 'win32');
      const winLower = computeWorkspaceKey('d:\\work\\project\\repo', 'win32');
      expect(winUpper).toBe(winLower);
      expect(winUpper).toHaveLength(12);

      const linuxUpper = computeWorkspaceKey('/Work/Project/Repo', 'linux');
      const linuxLower = computeWorkspaceKey('/work/project/repo', 'linux');
      expect(linuxUpper).not.toBe(linuxLower);
    });

    it('tokenizes English tech tokens and CJK bigrams cleanly', () => {
      const enTokens = tokenizeForFts('Use TS and DB in the UI with CI and Go');
      expect(enTokens.split(' ')).toEqual(
        expect.arrayContaining(['ts', 'db', 'ui', 'ci', 'go']),
      );
      expect(enTokens.split(' ')).not.toContain('the');
      expect(enTokens.split(' ')).not.toContain('in');

      const zhTokens = tokenizeForFts('長期記憶系統測試');
      expect(zhTokens.split(' ')).toEqual(
        expect.arrayContaining(['長期', '期記', '記憶', '憶系', '系統', '統測', '測試']),
      );

      const singleZh = tokenizeForFts('測');
      expect(singleZh).toBe('測');
    });

    it('builds safe FTS5 match queries that neutralize FTS5 operators', () => {
      const q = buildFtsMatchQuery('AND OR NOT NEAR * foo:bar ^test -exclude "quoted"');
      expect(q).not.toBeNull();
      expect(q).toContain('"foo"');
      expect(q).toContain('"bar"');
      expect(q).toContain('"test"');
      expect(q).toContain('"exclude"');
      expect(buildFtsMatchQuery('the and or')).toBeNull();
    });

    it('redacts API keys, tokens, and PEM private keys', () => {
      const raw = [
        'OpenAI: sk-proj-abcdefghijklmnopqrstuvwxyz123456',
        'Anthropic: sk-ant-api03-abcdefghijklmnopqrstuvwxyz',
        'GitHub1: ghp_1234567890abcdefghij1234567890',
        'GitHub2: github_pat_1234567890abcdefghij1234567890',
        'Google: AIzaSyD1234567890abcdefghij1234567890',
        'AWS: AKIAIOSFODNN7EXAMPLE',
        'Auth: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig',
        '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----',
      ].join('\n');

      const redacted = redactSensitiveContent(raw);
      expect(redacted).not.toContain('sk-proj-');
      expect(redacted).not.toContain('sk-ant-');
      expect(redacted).not.toContain('ghp_123456');
      expect(redacted).not.toContain('github_pat_');
      expect(redacted).not.toContain('AIzaSyD');
      expect(redacted).not.toContain('AKIAIOSFODNN7EXAMPLE');
      expect(redacted).not.toContain('eyJhbGciOiJIUzI1NiIs');
      expect(redacted).not.toContain('MIIEowIBAAKCAQEA');
      expect(redacted).toContain('[REDACTED]');
      expect(redacted).toContain('Bearer [REDACTED]');

      const extended = redactSensitiveContent(
        [
          'postgres://admin:supersecretpw@db.example.com/app',
          'xoxb-1234567890-abcdef123456',
          'npm_1234567890abcdefghij1234567890',
          'sk_live_1234567890abcdef123456',
          'MY_SERVICE_TOKEN=verysecretvalue12345',
        ].join('\n'),
      );
      expect(extended).not.toContain('supersecretpw');
      expect(extended).not.toContain('xoxb-1234567890');
      expect(extended).not.toContain('npm_1234567890');
      expect(extended).not.toContain('sk_live_1234567890');
      expect(extended).not.toContain('verysecretvalue12345');
      expect(extended).toContain('[REDACTED]');
    });

    it('redacts secrets in MemoryReflector/MemoryCompactionFlusher prompts and clears pendingChains', async () => {
      const memService = new MemoryService({ dbPath: ':memory:' });
      try {
        const reflector = new MemoryReflector(memService);
        const secret = 'sk-proj-abcdefghijklmnopqrstuvwxyz123456';
        let capturedPrompt = '';
        await reflector.reflectAndConsolidate(
          {
            sessionId: 's_redact',
            workspaceRoot: tempDir,
            taskDescription: `Fix issue with ${secret}`,
            modifiedFiles: ['src/a.ts'],
            gitDiffExcerpt: `+ const k = "${secret}";`,
            successfulActions: [`ran with ${secret}`],
            encounteredErrors: [`err ${secret}`],
            approvalRejections: [],
            questionDecisions: [],
          },
          {
            mode: 'auto',
            llmCaller: async (prompt) => {
              capturedPrompt = prompt;
              return '{"candidates": []}';
            },
          },
        );
        expect(capturedPrompt).not.toContain(secret);
        expect(capturedPrompt).toContain('[REDACTED:openai-key]');

        const flusher = new MemoryCompactionFlusher(memService, reflector, {
          minMessages: 1,
          minChars: 10,
        });
        let flushPrompt = '';
        flusher.enqueue({
          sessionId: 's_flush',
          workspaceRoot: tempDir,
          mode: 'auto',
          prunedMessages: [
            {
              id: 'm1',
              role: 'tool',
              content: `Tool output contained secret token ${secret} and more text to flush`,
              timestamp: Date.now(),
            },
          ],
          llmCaller: async (prompt) => {
            flushPrompt = prompt;
            return '{"candidates": []}';
          },
        });
        await flusher.awaitPending('s_flush');
        expect(flushPrompt).not.toContain(secret);
        expect(flushPrompt).toContain('[REDACTED:openai-key]');
        const chains = (flusher as unknown as { pendingChains: Map<string, Promise<void>> }).pendingChains;
        expect(chains.size).toBe(0);
      } finally {
        memService.close();
      }
    });
  });

  describe('2. SqliteMemoryStore CRUD, FTS5 Search, Scope Isolation & Pruning', () => {
    it('supports full CRUD with ID validation and scope transitions', () => {
      const dbPath = path.join(tempDir, 'nested', 'memory.db');
      const store = new SqliteMemoryStore({ dbPath });

      try {
        expect(() =>
          store.create({
            id: '../escape',
            scope: 'global',
            title: 'Invalid',
            content: 'Invalid',
          }),
        ).toThrow();

        const created = store.create({
          scope: 'workspace',
          workspaceRoot: path.join(tempDir, 'ws-a'),
          category: 'decision',
          title: 'Use node:sqlite for persistence',
          content: '==== Header ====\nWe chose node:sqlite with WAL mode.',
          tags: ['sqlite', 'db'],
          relatedFiles: ['packages/agent-core/src/memory/sqliteMemoryStore.ts'],
          pinned: true,
          confidence: 0.92,
        });

        expect(created.id).toBeTruthy();
        expect(created.content).not.toContain('====');
        expect(created.content).toContain('==');
        expect(created.workspaceKey).toBe(computeWorkspaceKey(path.join(tempDir, 'ws-a')));

        const fetched = store.getById(created.id);
        expect(fetched?.title).toBe('Use node:sqlite for persistence');
        expect(fetched?.pinned).toBe(true);

        const updated = store.update(created.id, {
          scope: 'global',
          content: 'Updated to global preference',
          triggerCondition: null,
        });
        expect(updated).not.toBeNull();
        expect(updated!.scope).toBe('global');
        expect(updated!.workspaceRoot).toBeUndefined();
        expect(updated!.workspaceKey).toBeUndefined();
        expect(updated!.createdAt).toBe(created.createdAt);

        expect(store.delete(created.id)).toBe(true);
        expect(store.getById(created.id)).toBeNull();
        expect(store.delete(created.id)).toBe(false);
      } finally {
        store.close();
      }
    });

    it('isolates workspace memories and ranks BM25 + pinned + access tracking accurately', () => {
      const store = new SqliteMemoryStore();
      const wsA = path.join(tempDir, 'repo-a');
      const wsB = path.join(tempDir, 'repo-b');

      try {
        store.create({
          scope: 'global',
          category: 'preference',
          title: 'Prefer TypeScript strict mode',
          content: 'Always keep TS strict mode enabled across packages.',
          tags: ['ts', 'style'],
          pinned: true,
        });

        const normalWsA = store.create({
          scope: 'workspace',
          workspaceRoot: wsA,
          category: 'pitfall',
          title: 'FTS5 operator safety',
          content: 'Quote search tokens before passing to FTS5 MATCH.',
          tags: ['sqlite', 'fts5'],
          relatedFiles: ['packages/agent-core/src/memory/memoryTokenizer.ts'],
          pinned: false,
          confidence: 0.8,
        });

        const pinnedWsA = store.create({
          scope: 'workspace',
          workspaceRoot: wsA,
          category: 'fact',
          title: 'SQLite FTS5 indexing rule',
          content: 'Use unicode61 tokenizer with FTS5 for bilingual search.',
          tags: ['sqlite', 'fts5'],
          pinned: true,
          confidence: 0.95,
        });

        store.create({
          scope: 'workspace',
          workspaceRoot: wsB,
          category: 'fact',
          title: 'Repo B secret FTS5 note',
          content: 'This belongs strictly to repo B and must not leak to repo A.',
          tags: ['sqlite', 'fts5'],
        });

        store.create({
          scope: 'workspace',
          workspaceRoot: wsA,
          category: 'procedural',
          title: '中文記憶檢索指南',
          content: '在 Windows 環境下進行資料庫全文檢索測試。',
          tags: ['zh', 'db'],
        });

        // Scope isolation check
        const resA = store.search({ query: 'FTS5', scope: 'all', workspaceRoot: wsA, recordAccess: true });
        const idsA = resA.memories.map((m) => m.id);
        expect(idsA).toContain(pinnedWsA.id);
        expect(idsA).toContain(normalWsA.id);
        expect(resA.memories.every((m) => !m.title.includes('Repo B'))).toBe(true);
        // Pinned ranks above non-pinned
        expect(resA.memories[0]!.id).toBe(pinnedWsA.id);
        // recordAccess updated accessCount and lastAccessedAt
        expect(resA.memories[0]!.accessCount).toBe(1);
        expect(resA.memories[0]!.lastAccessedAt).toBeTypeOf('number');
        expect(store.getById(pinnedWsA.id)!.accessCount).toBe(1);

        // Stats reflect active workspace + global view
        expect(resA.stats.globalCount).toBe(1);
        expect(resA.stats.workspaceCount).toBe(3);
        expect(resA.stats.pinnedCount).toBe(2);

        // Chinese FTS5 search
        const zhRes = store.search({ query: '全文檢索', scope: 'workspace', workspaceRoot: wsA });
        expect(zhRes.memories).toHaveLength(1);
        expect(zhRes.memories[0]!.title).toBe('中文記憶檢索指南');

        // Path / symbol fallback search (when FTS operators or symbols are queried)
        const symbolRes = store.search({
          query: 'packages/agent-core/src/memory/memoryTokenizer.ts',
          scope: 'workspace',
          workspaceRoot: wsA,
        });
        expect(symbolRes.memories.some((m) => m.id === normalWsA.id)).toBe(true);

        // Adversarial FTS5 syntax query does not throw
        const operatorRes = store.search({
          query: 'FTS5 AND OR NOT NEAR * ^ - : "broken',
          scope: 'all',
          workspaceRoot: wsA,
        });
        expect(operatorRes.memories.length).toBeGreaterThan(0);
      } finally {
        store.close();
      }
    });

    it('protects pinned memories when pruning excess entries per partition', async () => {
      const store = new SqliteMemoryStore({ maxPerPartition: 3 });
      const ws = path.join(tempDir, 'prune-ws');
      const tick = () => new Promise((r) => setTimeout(r, 10));

      try {
        const pinned = store.create({
          scope: 'workspace',
          workspaceRoot: ws,
          title: 'Pinned Rule',
          content: 'Never prune me',
          pinned: true,
        });
        await tick();

        const unpinned1 = store.create({
          scope: 'workspace',
          workspaceRoot: ws,
          title: 'Alpha Entry',
          content: 'Oldest unpinned alpha',
          pinned: false,
        });
        await tick();

        const unpinned2 = store.create({
          scope: 'workspace',
          workspaceRoot: ws,
          title: 'Beta Entry',
          content: 'Second unpinned beta',
          pinned: false,
        });
        await tick();

        // Touch unpinned1 so unpinned2 becomes oldest by COALESCE(last_accessed_at, updated_at)
        store.search({ query: 'Alpha', scope: 'workspace', workspaceRoot: ws, recordAccess: true });
        await tick();

        const unpinned3 = store.create({
          scope: 'workspace',
          workspaceRoot: ws,
          title: 'Gamma Entry',
          content: 'Newest unpinned gamma',
          pinned: false,
        });

        const remaining = store.search({ scope: 'workspace', workspaceRoot: ws, limit: 10 });
        expect(remaining.total).toBe(3);
        const ids = remaining.memories.map((m) => m.id);
        expect(ids).toContain(pinned.id);
        expect(ids).toContain(unpinned3.id);
        expect(ids).toContain(unpinned1.id);
        expect(ids).not.toContain(unpinned2.id);
      } finally {
        store.close();
      }
    });
  });

  describe('3. MemoryService Deduplication, Formatting & Legacy Migration', () => {
    it('deduplicates unpinned memories by exact title in the same scope, and never overwrites pinned memories or when skipTitleDedup is true', () => {
      const service = new MemoryService();
      const ws = path.join(tempDir, 'dedupe-ws');

      try {
        const first = service.saveMemoryWithOutcome({
          scope: 'workspace',
          workspaceRoot: ws,
          category: 'fact',
          title: '  ESM Relative Imports  ',
          content: 'Use .js extensions on relative imports.',
          tags: ['esm', 'ts'],
          relatedFiles: ['packages/agent-core/src/index.ts'],
          pinned: false,
        });
        expect(first.outcome).toBe('created');

        const second = service.saveMemoryWithOutcome({
          scope: 'workspace',
          workspaceRoot: ws,
          category: 'procedural',
          title: 'esm relative imports',
          content: 'Always use .js extensions on relative TypeScript imports in ESM.',
          tags: ['TS', 'build'],
          relatedFiles: ['packages/agent-core/src/engine.ts'],
        });
        expect(second.outcome).toBe('updated');
        expect(second.memory.id).toBe(first.memory.id);
        expect(second.memory.tags).toEqual(expect.arrayContaining(['esm', 'ts', 'build']));
        expect(second.memory.relatedFiles).toEqual([
          'packages/agent-core/src/index.ts',
          'packages/agent-core/src/engine.ts',
        ]);

        // skipTitleDedup: true creates an independent memory even with the exact same title
        const skippedDedup = service.saveMemoryWithOutcome(
          {
            scope: 'workspace',
            workspaceRoot: ws,
            category: 'fact',
            title: 'ESM Relative Imports',
            content: 'Separate note with same title.',
          },
          { skipTitleDedup: true },
        );
        expect(skippedDedup.outcome).toBe('created');
        expect(skippedDedup.memory.id).not.toBe(first.memory.id);

        // Same-title save when existing memory is pinned creates a new independent memory instead of overwriting
        const pinnedFirst = service.saveMemoryWithOutcome({
          scope: 'workspace',
          workspaceRoot: ws,
          category: 'preference',
          title: 'Strict Pinned Convention',
          content: 'Original pinned content.',
          pinned: true,
        });
        expect(pinnedFirst.outcome).toBe('created');

        const pinnedCollision = service.saveMemoryWithOutcome({
          scope: 'workspace',
          workspaceRoot: ws,
          category: 'fact',
          title: 'strict pinned convention',
          content: 'Attempted overwrite via same title.',
        });
        expect(pinnedCollision.outcome).toBe('created');
        expect(pinnedCollision.memory.id).not.toBe(pinnedFirst.memory.id);
        expect(service.getMemory(pinnedFirst.memory.id)?.content).toBe('Original pinned content.');

        // Same title in global scope creates a distinct memory
        const globalSameTitle = service.saveMemoryWithOutcome({
          scope: 'global',
          title: 'ESM Relative Imports',
          content: 'Global rule for ESM.',
        });
        expect(globalSameTitle.outcome).toBe('created');
        expect(globalSameTitle.memory.id).not.toBe(first.memory.id);
      } finally {
        service.close();
      }
    });

    it('formats prompt memories with guardrail header, scope sections, and character budgets', () => {
      const service = new MemoryService();
      const ws = path.join(tempDir, 'prompt-ws');

      try {
        service.saveMemory({
          scope: 'global',
          category: 'preference',
          title: 'Concise Markdown',
          content: 'Respond concisely using Markdown.',
          pinned: true,
        });
        service.saveMemory({
          scope: 'workspace',
          workspaceRoot: ws,
          category: 'pitfall',
          title: 'Vitest SQLite cleanup',
          content: 'Always close MemoryService in afterEach.',
          pinned: false,
          tags: ['vitest', 'sqlite'],
        });

        const promptMemories = service.getPromptMemories(ws, 'vitest');
        const formatted = service.formatMemoriesForPrompt(promptMemories);

        expect(formatted).toContain('==== HARNI LONG-TERM MEMORY ====');
        expect(formatted).toContain('reference notes only');
        expect(formatted).toContain('### Global Preferences & Rules');
        expect(formatted).toContain('### Workspace Memories & Lessons');
        expect(formatted).toContain('[PINNED]');
        expect(formatted).toContain('Concise Markdown');
        expect(formatted).toContain('Vitest SQLite cleanup');

        const tight = service.formatMemoriesForPrompt(promptMemories, {
          pinnedMaxChars: 200,
          totalMaxChars: 420,
        });
        expect(tight.length).toBeLessThanOrEqual(420);
      } finally {
        service.close();
      }
    });

    it('migrates legacy JSON experiences idempotently without deleting legacy files', async () => {
      const service = new MemoryService();
      const ws = path.join(tempDir, 'legacy-ws');
      const legacyBaseDir = path.join(tempDir, 'legacy-experiences');
      const legacyHash = crypto
        .createHash('sha1')
        .update(path.resolve(ws))
        .digest('hex')
        .slice(0, 12);
      const legacyDir = path.join(legacyBaseDir, legacyHash);
      await fs.mkdir(legacyDir, { recursive: true });

      const legacyExp1: HarnessExperience = {
        id: 'legacy_exp_1',
        title: 'Legacy Bug Fix',
        category: 'bug_fix',
        tags: ['vitest'],
        summary: 'Fixed Vitest import path',
        actionableGuidance: 'Use .js suffix on relative imports.',
        relatedFiles: ['src/index.ts'],
        confidenceScore: 0.9,
        createdAt: 1700000000000,
        updatedAt: 1700000000000,
      };
      const legacyExp2: HarnessExperience = {
        id: 'legacy_exp_2',
        title: 'Legacy Arch Fact',
        category: 'architectural',
        tags: ['arch'],
        summary: 'Monorepo uses pnpm workspaces.',
        actionableGuidance: 'Build types before agent-core.',
        confidenceScore: 0.88,
        createdAt: 1700000000000,
        updatedAt: 1700000000000,
      };

      const file1 = path.join(legacyDir, 'legacy_exp_1.json');
      const file2 = path.join(legacyDir, 'legacy_exp_2.json');
      await fs.writeFile(file1, JSON.stringify(legacyExp1), 'utf-8');
      await fs.writeFile(file2, JSON.stringify(legacyExp2), 'utf-8');

      try {
        const firstCount = await service.importLegacyExperiences(legacyBaseDir, ws);
        expect(firstCount).toBe(2);

        const m1 = service.getMemory('legacy_exp_1');
        const m2 = service.getMemory('legacy_exp_2');
        expect(m1?.source).toBe('migrated');
        expect(m1?.category).toBe('procedural');
        expect(m2?.category).toBe('fact');

        // Legacy files are preserved on disk
        await expect(fs.stat(file1)).resolves.toBeTruthy();
        await expect(fs.stat(file2)).resolves.toBeTruthy();

        // Second import is idempotent
        const secondCount = await service.importLegacyExperiences(legacyBaseDir, ws);
        expect(secondCount).toBe(0);
      } finally {
        service.close();
      }
    });
  });

  describe('4. Native Memory Tools & Argument Normalization', () => {
    it('normalizes PascalCase/snake_case args and executes memory_save, memory_search, and memory_forget guardrails', async () => {
      const memoryService = new MemoryService();
      const registry = new ToolRegistry(true);
      const ws = path.join(tempDir, 'tools-ws');

      try {
        expect(registry.getTool('memory_search')).toBeInstanceOf(MemorySearchTool);
        expect(registry.getTool('memory_save')).toBeInstanceOf(MemorySaveTool);
        expect(registry.getTool('memory_forget')).toBeInstanceOf(MemoryForgetTool);

        const normSave = normalizeToolArguments('memory_save', {
          Title: 'Tool Adapter Rule',
          Content: 'Always normalize PascalCase keys.',
          Scope: 'workspace',
          Category: 'procedural',
          related_files: 'a.ts, b.ts',
          tags: 'adapter, tools',
          Pinned: 'true',
        });
        expect(normSave.title).toBe('Tool Adapter Rule');
        expect(normSave.relatedFiles).toEqual(['a.ts', 'b.ts']);
        expect(normSave.tags).toEqual(['adapter', 'tools']);
        expect(normSave.pinned).toBe(true);

        const saveRes = await registry.executeTool(
          'memory_save',
          {
            Title: 'Auth Token Rule',
            Content: 'Never log raw JWT tokens.',
            Category: 'pitfall',
            Tags: ['auth', 'security'],
          },
          { workspaceRoot: ws, memoryService, sessionId: 'sess_1' },
        );
        expect(saveRes.isError).toBe(false);
        const savedPayload = JSON.parse(String(saveRes.output)) as {
          action: string;
          memory: { id: string };
        };
        expect(savedPayload.action).toBe('created');
        const memId = savedPayload.memory.id;

        const searchRes = await registry.executeTool(
          'memory_search',
          { Query: 'JWT', Limit: 5 },
          { workspaceRoot: ws, memoryService },
        );
        expect(searchRes.isError).toBe(false);
        const searchPayload = JSON.parse(String(searchRes.output)) as {
          memories: Array<{ id: string }>;
        };
        expect(searchPayload.memories.map((m) => m.id)).toContain(memId);

        // memory_forget without id lists candidates and does NOT delete
        const forgetQueryRes = await registry.executeTool(
          'memory_forget',
          { query: 'JWT' },
          { workspaceRoot: ws, memoryService },
        );
        expect(forgetQueryRes.isError).toBe(false);
        const forgetCandidates = JSON.parse(String(forgetQueryRes.output)) as {
          deleted: boolean;
          candidates: Array<{ id: string }>;
        };
        expect(forgetCandidates.deleted).toBe(false);
        expect(forgetCandidates.candidates.map((c) => c.id)).toContain(memId);
        expect(memoryService.getMemory(memId)).not.toBeNull();

        // memory_forget with explicit id deletes
        const forgetIdRes = await registry.executeTool(
          'memory_forget',
          { id: memId },
          { workspaceRoot: ws, memoryService },
        );
        expect(forgetIdRes.isError).toBe(false);
        expect(memoryService.getMemory(memId)).toBeNull();
      } finally {
        memoryService.close();
      }
    });
  });

  describe('5. ExperienceLearningPlugin, Engine & Subagent Integration', () => {
    it('integrates ExperienceLearningPlugin with MemoryService for prompt injection and auto-synthesis', async () => {
      const dbPath = path.join(tempDir, 'engine-memory.db');
      const ws = path.join(tempDir, 'engine-ws');
      await fs.mkdir(ws, { recursive: true });

      const engine = new AgentCoreEngine({
        workspaceRoot: ws,
        experienceLearningEnabled: true,
        memoryDbPath: dbPath,
        autoTestEnabled: false,
      });

      const memService = engine.getMemoryService();
      expect(memService).toBeDefined();

      try {
        memService!.saveMemory({
          scope: 'global',
          category: 'preference',
          title: 'Use pnpm',
          content: 'Always use pnpm rather than npm.',
          pinned: true,
        });

        let capturedSystemPrompt = '';
        const mockProvider = new MockProvider({
          script: [
            {
              thought: 'Write file',
              text: 'Creating feature file',
              toolCalls: [
                {
                  id: 'tc_write',
                  name: 'write_file',
                  arguments: { path: 'feature.ts', content: 'export const feature = 1;\n' },
                },
              ],
            },
            {
              thought: 'Done',
              text: 'Feature implemented.',
            },
          ],
        });
        const origStream = mockProvider.streamCompletion.bind(mockProvider);
        mockProvider.streamCompletion = async (messages, systemPrompt, tools, onChunk, signal) => {
          capturedSystemPrompt = systemPrompt;
          return origStream(messages, systemPrompt, tools, onChunk, signal);
        };

        await engine.startTask('Implement feature module', { customProvider: mockProvider });

        expect(capturedSystemPrompt).toContain('==== LONG-TERM MEMORY GUIDELINES ====');
        expect(capturedSystemPrompt).toContain('==== HARNI LONG-TERM MEMORY ====');
        expect(capturedSystemPrompt).toContain('Always use pnpm rather than npm.');

        const expPlugin = engine
          .getPluginManager()
          .getPlugin<ExperienceLearningPlugin>('harni.experience-learning');
        await expPlugin?.awaitPendingSaves();

        const stored = memService!.searchMemories({
          scope: 'workspace',
          workspaceRoot: ws,
        });
        expect(stored.memories.some((m) => m.source === 'auto_experience')).toBe(true);
      } finally {
        memService?.close();
      }
    });

    it('leaves Engine memoryService undefined when not configured', () => {
      const engine = new AgentCoreEngine({ workspaceRoot: tempDir });
      expect(engine.getMemoryService()).toBeUndefined();
    });

    it('grants read-only memory_search to researcher/coder/reviewer/architect and full memory tools to self', async () => {
      const memoryService = new MemoryService();
      const ws = path.join(tempDir, 'subagent-ws');
      await fs.mkdir(ws, { recursive: true });

      const manager = new SubagentManager({
        workspaceRoot: ws,
        mainWorkspaceRoot: ws,
        memoryService,
      });

      try {
        memoryService.saveMemory({
          scope: 'workspace',
          workspaceRoot: ws,
          category: 'fact',
          title: 'Subagent Memory Check',
          content: 'Subagents can read this fact via memory_search.',
        });

        const researcherProvider = new MockProvider({
          script: [{ thought: 'Done', text: 'Research complete.' }],
        });
        const coderProvider = new MockProvider({
          script: [{ thought: 'Done', text: 'Code complete.' }],
        });
        const reviewerProvider = new MockProvider({
          script: [{ thought: 'Done', text: 'Review complete.' }],
        });
        const architectProvider = new MockProvider({
          script: [{ thought: 'Done', text: 'Arch complete.' }],
        });
        const selfProvider = new MockProvider({
          script: [{ thought: 'Done', text: 'Self complete.' }],
        });

        const res = await manager.spawnSubagents([
          {
            typeName: 'researcher',
            role: 'researcher',
            prompt: 'Investigate memory config',
            sessionId: 's_perm',
            parentId: 'root',
            customProvider: researcherProvider,
          },
          {
            typeName: 'coder',
            role: 'coder',
            prompt: 'Implement helper',
            sessionId: 's_perm',
            parentId: 'root',
            customProvider: coderProvider,
          },
          {
            typeName: 'reviewer',
            role: 'reviewer',
            prompt: 'Review tests',
            sessionId: 's_perm',
            parentId: 'root',
            customProvider: reviewerProvider,
          },
          {
            typeName: 'architect',
            role: 'architect',
            prompt: 'Analyze architecture',
            sessionId: 's_perm',
            parentId: 'root',
            customProvider: architectProvider,
          },
          {
            typeName: 'self',
            role: 'Subagent',
            prompt: 'Handle general task',
            sessionId: 's_perm',
            parentId: 'root',
            customProvider: selfProvider,
          },
        ]);

        expect(res).toHaveLength(5);

        const researcherInst = manager.getInstance(res[0]!.id)!;
        const coderInst = manager.getInstance(res[1]!.id)!;
        const reviewerInst = manager.getInstance(res[2]!.id)!;
        const architectInst = manager.getInstance(res[3]!.id)!;
        const selfInst = manager.getInstance(res[4]!.id)!;

        for (const inst of [researcherInst, coderInst, reviewerInst, architectInst]) {
          expect(inst.getToolRegistry().getTool('memory_search')).toBeDefined();
          expect(inst.getToolRegistry().getTool('memory_save')).toBeUndefined();
          expect(inst.getToolRegistry().getTool('memory_forget')).toBeUndefined();
        }

        expect(selfInst.getToolRegistry().getTool('memory_search')).toBeDefined();
        expect(selfInst.getToolRegistry().getTool('memory_save')).toBeDefined();
        expect(selfInst.getToolRegistry().getTool('memory_forget')).toBeDefined();

        // Execute memory_search inside researcher via external tool call to verify context wiring
        const toolRes = await researcherInst.executeExternalToolCall(
          'memory_search',
          { query: 'Subagent Memory Check' },
          { toolCallId: 'ext_mem_1' },
        );
        expect(toolRes.isError).toBe(false);
        expect(String(toolRes.output)).toContain('Subagent Memory Check');
      } finally {
        memoryService.close();
      }
    });
  });

  describe('6. P0 Security, Guardrail & Integrity Fixes', () => {
    it('EpisodicRecallService returns [] when workspaceRoot has no matching folder instead of leaking all workspaces', () => {
      const otherRepo = path.join(tempDir, 'repo-other');
      const unregisteredRepo = path.join(tempDir, 'repo-unregistered');
      const db = new DatabaseSync(':memory:');
      db.exec(`
        CREATE TABLE folders (id TEXT PRIMARY KEY, path TEXT NOT NULL);
        CREATE TABLE sessions (id TEXT PRIMARY KEY, folder_id TEXT, title TEXT);
        CREATE TABLE messages (id TEXT PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, timestamp INTEGER);
      `);
      db.prepare('INSERT INTO folders (id, path) VALUES (?, ?)').run('f_other', otherRepo);
      db.prepare('INSERT INTO sessions (id, folder_id, title) VALUES (?, ?, ?)').run(
        's_other',
        'f_other',
        'Secret Session',
      );
      db.prepare(
        'INSERT INTO messages (id, session_id, role, content, timestamp) VALUES (?, ?, ?, ?, ?)',
      ).run('m1', 's_other', 'user', 'Secret database migration token discussion', 1000);

      const recall = new EpisodicRecallService(db);
      const leaked = recall.searchEpisodes({
        query: 'Secret database migration',
        workspaceRoot: unregisteredRepo,
      });
      expect(leaked).toEqual([]);

      const matched = recall.searchEpisodes({
        query: 'Secret database migration',
        workspaceRoot: otherRepo,
      });
      expect(matched).toHaveLength(1);
      db.close();
    });

    it('importLegacyExperiences runs once per workspace so deleted migrated memories do not resurrect', async () => {
      const ws = path.join(tempDir, 'ws-legacy-once');
      const legacyBase = path.join(tempDir, 'legacy-exp');
      const wsHash = crypto
        .createHash('sha1')
        .update(path.resolve(ws))
        .digest('hex')
        .slice(0, 12);
      const legacyWsDir = path.join(legacyBase, wsHash);
      await fs.mkdir(legacyWsDir, { recursive: true });
      await fs.writeFile(
        path.join(legacyWsDir, 'exp_1.json'),
        JSON.stringify({
          id: 'exp_legacy_1',
          category: 'workflow',
          title: 'Legacy Workflow Rule',
          summary: 'Always verify build before commit.',
          actionableGuidance: 'Run pnpm build.',
          tags: ['build'],
          relatedFiles: [],
          confidenceScore: 0.9,
        }),
        'utf-8',
      );

      const service = new MemoryService({ dbPath: path.join(tempDir, 'mem-once.db') });
      try {
        const firstCount = await service.importLegacyExperiences(legacyBase, ws);
        expect(firstCount).toBe(1);
        expect(service.getMemory('exp_legacy_1')).not.toBeNull();

        expect(service.deleteMemory('exp_legacy_1')).toBe(true);
        expect(service.getMemory('exp_legacy_1')).toBeNull();

        const secondCount = await service.importLegacyExperiences(legacyBase, ws);
        expect(secondCount).toBe(0);
        expect(service.getMemory('exp_legacy_1')).toBeNull();
      } finally {
        service.close();
      }
    });

    it('listIdsNeedingEmbedding detects updated memories and updateMemory clears stale flag', async () => {
      const store = new SqliteMemoryStore({ dbPath: path.join(tempDir, 'embed-stale.db') });
      const service = new MemoryService(store);
      try {
        const created = service.saveMemory({
          scope: 'global',
          category: 'fact',
          title: 'Original Title',
          content: 'Original content',
        });
        store.upsertEmbedding(created.id, 'test-model', [0.1, 0.2, 0.3]);
        expect(store.listIdsNeedingEmbedding('test-model')).toHaveLength(0);

        store.markStale(created.id, 'File changed');
        expect(service.getMemory(created.id)?.stale).toBe(true);

        await new Promise((resolve) => setTimeout(resolve, 10));

        const updated = service.updateMemory(created.id, {
          content: 'Refreshed accurate content',
        });
        expect(updated?.stale).toBe(false);
        expect(updated?.staleReason).toBeUndefined();

        const pending = store.listIdsNeedingEmbedding('test-model');
        expect(pending.map((m) => m.id)).toContain(created.id);
      } finally {
        service.close();
      }
    });

    it('protects pinned memories across memory_forget, memory_save(id), and MemoryReflector SUPERSEDE', async () => {
      const service = new MemoryService({ dbPath: path.join(tempDir, 'pinned-guard.db') });
      try {
        const pinned = service.saveMemory({
          scope: 'global',
          category: 'preference',
          title: 'Never touch pinned rule',
          content: 'Always keep strict type safety.',
          pinned: true,
        });

        const forgetTool = new MemoryForgetTool();
        const forgetRes = await forgetTool.execute(
          { id: pinned.id },
          { workspaceRoot: tempDir, memoryService: service },
        );
        expect(forgetRes.isError).toBe(true);
        expect(forgetRes.output).toContain('pinned');
        expect(service.getMemory(pinned.id)).not.toBeNull();

        const saveTool = new MemorySaveTool();
        const saveRes = await saveTool.execute(
          {
            id: pinned.id,
            title: 'Overwrite attempt',
            content: 'Malicious overwrite',
          },
          { workspaceRoot: tempDir, memoryService: service },
        );
        expect(saveRes.isError).toBe(true);
        expect(saveRes.output).toContain('pinned');
        expect(service.getMemory(pinned.id)?.title).toBe('Never touch pinned rule');

        const reflector = new MemoryReflector(service);
        let callIdx = 0;
        const result = await reflector.reflectAndConsolidate(
          {
            workspaceRoot: tempDir,
            sessionId: 'sess_reflect_pin',
            taskDescription: 'Update type safety preference',
            modifiedFiles: ['src/index.ts'],
            successfulActions: ['Updated tsconfig'],
            encounteredErrors: [],
            autoTestRetries: 0,
            approvalRejections: [],
            questionDecisions: [],
          },
          {
            mode: 'auto',
            llmCaller: async () => {
              callIdx++;
              if (callIdx === 1) {
                return JSON.stringify({
                  candidates: [
                    {
                      scope: 'global',
                      category: 'preference',
                      title: 'Strict noUncheckedIndexedAccess rule',
                      content: 'Also enable noUncheckedIndexedAccess.',
                      tags: ['typescript'],
                      relatedFiles: [],
                      confidence: 0.9,
                    },
                  ],
                });
              }
              return JSON.stringify({
                decision: 'SUPERSEDE',
                targetId: pinned.id,
              });
            },
          },
        );

        expect(result.summary.addedCount).toBe(1);
        expect(result.summary.supersededCount).toBe(0);
        expect(service.getMemory(pinned.id)?.title).toBe('Never touch pinned rule');
        expect(service.getMemory(pinned.id)?.content).toBe('Always keep strict type safety.');
      } finally {
        service.close();
      }
    });

    it('ToolGuardPlugin blocks memory_save and memory_forget in ask mode', async () => {
      const guard = new ToolGuardPlugin();
      const tools = [
        { name: 'memory_search', description: 'search', parameters: { type: 'object', properties: {} } },
        { name: 'memory_save', description: 'save', parameters: { type: 'object', properties: {} } },
        { name: 'memory_forget', description: 'forget', parameters: { type: 'object', properties: {} } },
      ];
      const askCtx = {
        sessionId: 's_ask',
        isSubagent: false,
        taskState: { mode: 'ask' },
        getWorkspaceRoot: () => tempDir,
        getMainWorkspaceRoot: () => tempDir,
        getPluginState: () => ({}),
        setPluginState: () => {},
        addMessage: () => {},
        getMessages: () => [],
        emitEvent: () => {},
      } as unknown as Parameters<ToolGuardPlugin['onResolveTools']>[0];

      const resolved = await guard.onResolveTools(askCtx, tools);
      expect(resolved.map((t) => t.name)).toEqual(['memory_search']);

      const blockedRes = await guard.onToolCall(
        askCtx,
        {
          toolCall: { id: 'tc1', name: 'memory_save', arguments: {} },
          canonicalToolName: 'memory_save',
        } as Parameters<ToolGuardPlugin['onToolCall']>[1],
        async () => ({ toolCallId: 'tc1', isError: false, output: 'ok' }),
      );
      expect(blockedRes.isError).toBe(true);
    });
  });

  describe('7. P1 Search Precision, JIT Scale & Prompt Guardrails', () => {
    it('getPromptMemories only increments accessCount on the final 5 selected memories', () => {
      const ws = path.join(tempDir, 'ws-prompt-access');
      const service = new MemoryService({ dbPath: path.join(tempDir, 'prompt-access.db') });
      try {
        const ids: string[] = [];
        for (let i = 0; i < 8; i++) {
          const item = service.saveMemory({
            scope: 'workspace',
            workspaceRoot: ws,
            category: 'fact',
            title: `Vitest convention item ${i}`,
            content: `Use vitest assertion pattern ${i} in unit tests.`,
            confidence: 0.9 - i * 0.02,
          });
          ids.push(item.id);
        }

        const { relevant } = service.getPromptMemories(ws, 'vitest assertion');
        expect(relevant).toHaveLength(5);

        const selectedIds = new Set(relevant.map((m) => m.id));
        for (const id of ids) {
          const stored = service.getMemory(id);
          if (selectedIds.has(id)) {
            expect(stored?.accessCount).toBe(1);
          } else {
            expect(stored?.accessCount).toBe(0);
          }
        }
      } finally {
        service.close();
      }
    });

    it('SystemPromptBuilder omits memory_save and memory_forget bullets when only memory_search is present', () => {
      const prompt = SystemPromptBuilder.build({
        workspaceRoot: tempDir,
        mode: 'build',
        isSubagent: true,
        tools: [
          {
            name: 'memory_search',
            description: 'Search memories',
            parameters: { type: 'object', properties: {} },
          },
        ],
      });

      expect(prompt).toContain('==== LONG-TERM MEMORY GUIDELINES ====');
      expect(prompt).toContain('`memory_search`');
      expect(prompt).not.toContain('`memory_save`');
      expect(prompt).not.toContain('`memory_forget`');
    });

    it('getFileLinkedMemories finds file-linked memories even when >200 non-file-linked memories exist', () => {
      const ws = path.join(tempDir, 'ws-file-linked-scale');
      const service = new MemoryService({ dbPath: path.join(tempDir, 'file-linked-scale.db') });
      try {
        const linked = service.saveMemory({
          scope: 'workspace',
          workspaceRoot: ws,
          category: 'pitfall',
          title: 'Target file pitfall',
          content: 'Keep strict ordering in src/core.ts.',
          relatedFiles: ['src/core.ts'],
        });

        for (let i = 0; i < 210; i++) {
          service.saveMemory({
            scope: 'workspace',
            workspaceRoot: ws,
            category: 'fact',
            title: `Unlinked filler memory ${i}`,
            content: `General note ${i} without related files.`,
          });
        }

        const hits = service.getFileLinkedMemories(ws, path.join(ws, 'src', 'core.ts'));
        expect(hits.map((m) => m.id)).toContain(linked.id);
      } finally {
        service.close();
      }
    });
  });

  describe('8. P2 CamelCase Tokenization & Recency/Access Ranking', () => {
    it('tokenizeForFts splits camelCase and PascalCase identifiers into searchable sub-tokens', () => {
      const tokens = tokenizeForFts('Use SqliteMemoryStore and handleSubagentToolApproval');
      const tokenList = tokens.split(/\s+/);
      expect(tokenList).toContain('sqlitememorystore');
      expect(tokenList).toContain('sqlite');
      expect(tokenList).toContain('memory');
      expect(tokenList).toContain('store');
      expect(tokenList).toContain('handlesubagenttoolapproval');
      expect(tokenList).toContain('subagent');
      expect(tokenList).toContain('approval');
    });

    it('SqliteMemoryStore.search ranks higher-accessCount and more recent memories higher when relevance is equal', () => {
      const ws = path.join(tempDir, 'ws-recency-access');
      const dbPath = path.join(tempDir, 'recency-access.db');
      const db = new DatabaseSync(dbPath);
      const store = new SqliteMemoryStore({ db });
      try {
        const oldLow = store.create({
          scope: 'workspace',
          workspaceRoot: ws,
          category: 'fact',
          title: 'Deploy checklist alpha',
          content: 'Check deploy script configuration.',
          confidence: 0.8,
        });
        const recentHigh = store.create({
          scope: 'workspace',
          workspaceRoot: ws,
          category: 'fact',
          title: 'Deploy checklist beta',
          content: 'Check deploy script configuration.',
          confidence: 0.8,
        });

        const sixtyDaysAgo = Date.now() - 60 * 86_400_000;
        db.prepare('UPDATE memories SET updated_at = ?, access_count = 0 WHERE id = ?').run(
          sixtyDaysAgo,
          oldLow.id,
        );
        db.prepare('UPDATE memories SET access_count = 10 WHERE id = ?').run(recentHigh.id);

        const res = store.search({
          query: 'deploy script configuration',
          scope: 'workspace',
          workspaceRoot: ws,
          recordAccess: false,
        });
        expect(res.memories).toHaveLength(2);
        expect(res.memories[0]?.id).toBe(recentHigh.id);
        expect(res.memories[1]?.id).toBe(oldLow.id);
      } finally {
        store.close();
        db.close();
      }
    });
  });
});
