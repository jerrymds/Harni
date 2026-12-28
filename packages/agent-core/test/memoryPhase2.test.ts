import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, ServerToClientEvents } from '@harni/types';
import {
  AgentCoreEngine,
  ContextManager,
  MemoryCompactionFlusher,
  MemoryEmbeddingClient,
  MemoryReflector,
  MemoryService,
  MockProvider,
  SqliteMemoryStore,
  parseJsonObjectFromLlm,
  type ReflectionCandidate,
} from '../src/index.js';

const execFileAsync = promisify(execFile);

async function runGit(args: string[], cwd: string): Promise<void> {
  await execFileAsync('git', args, { cwd, windowsHide: true });
}

describe('Phase 2 Core Memory Reflection, SQLite Migration & Pre-Compaction Flush', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'harni-memory-p2-'));
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  describe('1. Legacy Phase 1 SQLite Schema Migration', () => {
    it('auto-migrates legacy Phase 1 table DDL, preserves rows & FTS5 search, and accepts Phase 2 sources', () => {
      const dbPath = path.join(tempDir, 'legacy-phase1.db');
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
            source TEXT NOT NULL CHECK (source IN ('explicit_tool', 'user_ui', 'auto_experience', 'migrated')),
            source_session_id TEXT,
            access_count INTEGER NOT NULL DEFAULT 0,
            last_accessed_at INTEGER,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
          );

          CREATE INDEX idx_memories_scope_ws ON memories(scope, workspace_key);
          CREATE INDEX idx_memories_category ON memories(category);
          CREATE INDEX idx_memories_updated_at ON memories(updated_at DESC);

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
            'legacy_mem_1',
            'global',
            'preference',
            'Strict TypeScript Rule',
            'Never use any in TypeScript modules.',
            JSON.stringify(['ts', 'lint']),
            JSON.stringify([]),
            1,
            0.95,
            'explicit_tool',
            2,
            now - 1000,
            now - 1000,
          );

        legacyDb
          .prepare(
            `INSERT INTO memories_fts (memory_id, title_tokens, content_tokens, tags_tokens, files_tokens)
             VALUES (?, ?, ?, ?, ?)`,
          )
          .run(
            'legacy_mem_1',
            'strict typescript rule',
            'never use any typescript modules',
            'ts lint',
            '',
          );
      } finally {
        legacyDb.close();
      }

      const store = new SqliteMemoryStore({ dbPath });
      try {
        // Legacy row preserved and still searchable via FTS5
        const preserved = store.getById('legacy_mem_1');
        expect(preserved).not.toBeNull();
        expect(preserved?.title).toBe('Strict TypeScript Rule');
        expect(preserved?.pinned).toBe(true);
        expect(preserved?.accessCount).toBe(2);

        const ftsSearch = store.search({ query: 'typescript', scope: 'global' });
        expect(ftsSearch.memories.map((m) => m.id)).toContain('legacy_mem_1');

        // Phase 2 sources now allowed by CHECK constraint
        const reflectionItem = store.create({
          scope: 'global',
          category: 'fact',
          title: 'Reflection Source Item',
          content: 'Learned via reflection.',
          source: 'reflection',
        });
        const feedbackItem = store.create({
          scope: 'global',
          category: 'pitfall',
          title: 'User Feedback Source Item',
          content: 'Learned via user feedback.',
          source: 'user_feedback',
        });
        const flushItem = store.create({
          scope: 'global',
          category: 'decision',
          title: 'Compaction Flush Source Item',
          content: 'Learned via compaction flush.',
          source: 'compaction_flush',
        });

        expect(reflectionItem.source).toBe('reflection');
        expect(feedbackItem.source).toBe('user_feedback');
        expect(flushItem.source).toBe('compaction_flush');
      } finally {
        store.close();
      }
    });
  });

  describe('2. MemoryReflector Extract, Consolidate, Pinned Guardrail & Fallbacks', () => {
    it('parses markdown-fenced and prefixed/suffixed JSON objects resiliently', () => {
      const fenced = [
        'Here is the extracted JSON:',
        '```json',
        '{"candidates": [{"title": "Use Vitest", "content": "Run vitest run {fast}"}]}',
        '```',
        'Hope that helps!',
      ].join('\n');

      const parsed = parseJsonObjectFromLlm(fenced);
      expect(parsed).not.toBeNull();
      expect(Array.isArray(parsed?.candidates)).toBe(true);
      expect(parseJsonObjectFromLlm('not valid json at all')).toBeNull();
    });

    it('supports Extract + Compare decisions: ADD, NOOP, UPDATE, MERGE, SUPERSEDE and protects pinned memories', async () => {
      const memoryService = new MemoryService();
      const reflector = new MemoryReflector(memoryService);
      const ws = path.join(tempDir, 'reflect-ws');

      try {
        const existingForNoop = memoryService.saveMemory({
          scope: 'workspace',
          workspaceRoot: ws,
          category: 'fact',
          title: 'Build command uses pnpm',
          content: 'Always build with pnpm build.',
          tags: ['pnpm'],
        });

        const existingForUpdate = memoryService.saveMemory({
          scope: 'workspace',
          workspaceRoot: ws,
          category: 'procedural',
          title: 'Run vitest tests',
          content: 'Run pnpm test:core for agent-core.',
          tags: ['vitest'],
          pinned: false,
        });

        const existingPinnedForUpdate = memoryService.saveMemory({
          scope: 'workspace',
          workspaceRoot: ws,
          category: 'procedural',
          title: 'Pinned Vitest Policy',
          content: 'Always run full suite before release.',
          tags: ['release'],
          pinned: true,
        });

        const existingForMerge = memoryService.saveMemory({
          scope: 'workspace',
          workspaceRoot: ws,
          category: 'pitfall',
          title: 'ESM relative imports',
          content: 'Use .js extension on relative imports.',
          tags: ['esm'],
        });

        const existingPinnedForMerge = memoryService.saveMemory({
          scope: 'workspace',
          workspaceRoot: ws,
          category: 'pitfall',
          title: 'Pinned Import Rule',
          content: 'Never omit .js extensions.',
          tags: ['esm-pinned'],
          pinned: true,
        });

        const existingUnpinnedSupersede = memoryService.saveMemory({
          scope: 'workspace',
          workspaceRoot: ws,
          category: 'decision',
          title: 'Legacy State Library',
          content: 'Use Redux for state.',
          tags: ['state'],
          pinned: false,
        });

        const existingPinnedSupersede = memoryService.saveMemory({
          scope: 'workspace',
          workspaceRoot: ws,
          category: 'decision',
          title: 'Pinned Auth Strategy',
          content: 'Always keep pinned OAuth flow intact.',
          tags: ['auth'],
          pinned: true,
        });

        // 1. Test reflectAndConsolidate with Extract + NOOP + ADD
        const llmCalls: string[] = [];
        const extractAddNoopCaller = async (prompt: string): Promise<string> => {
          llmCalls.push(prompt);
          if (llmCalls.length === 1) {
            return [
              '```json',
              JSON.stringify({
                candidates: [
                  {
                    scope: 'workspace',
                    category: 'fact',
                    title: 'Build command uses pnpm',
                    content: 'Use pnpm build in monorepo.',
                    tags: ['pnpm'],
                    relatedFiles: [],
                    confidence: 0.9,
                  },
                  {
                    scope: 'global',
                    category: 'preference',
                    title: 'Concise PR summaries',
                    content: 'Keep PR summaries concise with bullet points.',
                    tags: ['style'],
                    relatedFiles: [],
                    confidence: 0.88,
                  },
                ],
              }),
              '```',
            ].join('\n');
          }
          // Stage 2 compare for candidate 1 (existing matches exist)
          return JSON.stringify({
            decision: 'NOOP',
            targetId: existingForNoop.id,
          });
        };

        const run1 = await reflector.reflectAndConsolidate(
          {
            workspaceRoot: ws,
            sessionId: 's_1',
            taskDescription: 'Configure pnpm build and summarize changes',
            modifiedFiles: ['package.json'],
            successfulActions: ['Edited package.json'],
            encounteredErrors: [],
            approvalRejections: [],
            questionDecisions: [],
          },
          { mode: 'auto', llmCaller: extractAddNoopCaller },
        );

        expect(run1.summary.extractedCount).toBe(2);
        expect(run1.summary.noopCount).toBe(1);
        expect(run1.summary.addedCount).toBe(1);
        expect(run1.summary.usedFallback).toBe(false);
        expect(run1.learnedMemories).toHaveLength(1);
        expect(run1.learnedMemories[0]?.scope).toBe('global');
        expect(run1.learnedMemories[0]?.source).toBe('reflection');

        // 2. Test consolidateCandidates directly for UPDATE, MERGE (with empty mergedTags fallback), SUPERSEDE, and pinned guardrails
        const candidates: ReflectionCandidate[] = [
          {
            scope: 'workspace',
            category: 'procedural',
            title: 'Run vitest tests',
            content: 'Run pnpm test:core and pnpm typecheck.',
            tags: ['typecheck'],
            relatedFiles: ['package.json'],
            confidence: 0.92,
          },
          {
            scope: 'workspace',
            category: 'procedural',
            title: 'Pinned Vitest Policy',
            content: 'Also run lint checks.',
            tags: ['lint'],
            relatedFiles: [],
            confidence: 0.9,
          },
          {
            scope: 'workspace',
            category: 'pitfall',
            title: 'ESM relative imports in tests',
            content: 'Use .js extensions on relative TS imports in packages.',
            tags: ['typescript'],
            relatedFiles: ['tsconfig.base.json'],
            confidence: 0.91,
          },
          {
            scope: 'workspace',
            category: 'pitfall',
            title: 'Pinned Import Rule',
            content: 'Use .js in tests too.',
            tags: ['tests'],
            relatedFiles: [],
            confidence: 0.9,
          },
          {
            scope: 'workspace',
            category: 'decision',
            title: 'Modern State Library',
            content: 'Use Zustand instead of Redux.',
            tags: ['zustand'],
            relatedFiles: [],
            confidence: 0.95,
          },
          {
            scope: 'workspace',
            category: 'decision',
            title: 'Pinned Auth Strategy',
            content: 'Switch auth to session cookies.',
            tags: ['auth'],
            relatedFiles: [],
            confidence: 0.85,
          },
        ];

        const decisions = [
          JSON.stringify({
            decision: 'UPDATE',
            targetId: existingForUpdate.id,
            mergedTitle: 'Run vitest tests & typecheck',
            mergedContent: 'Run pnpm test:core and pnpm typecheck before finishing.',
            mergedTags: [],
            mergedRelatedFiles: [],
          }),
          JSON.stringify({
            decision: 'UPDATE',
            targetId: existingPinnedForUpdate.id,
            mergedTitle: 'Pinned Vitest Policy',
            mergedContent: 'Attempted update on pinned memory.',
          }),
          JSON.stringify({
            decision: 'MERGE',
            targetId: existingForMerge.id,
            mergedTitle: 'ESM relative imports rule',
            mergedContent: 'Always use .js extensions on relative imports across packages.',
            mergedTags: ['esm', 'typescript'],
            mergedRelatedFiles: ['tsconfig.base.json'],
          }),
          JSON.stringify({
            decision: 'MERGE',
            targetId: existingPinnedForMerge.id,
            mergedTitle: 'Pinned Import Rule',
            mergedContent: 'Attempted merge on pinned memory.',
          }),
          JSON.stringify({
            decision: 'SUPERSEDE',
            targetId: existingUnpinnedSupersede.id,
          }),
          JSON.stringify({
            decision: 'SUPERSEDE',
            targetId: existingPinnedSupersede.id,
          }),
        ];

        let compareIdx = 0;
        const consolidated = await reflector.consolidateCandidates(
          candidates,
          { workspaceRoot: ws, sessionId: 's_2', defaultSource: 'reflection' },
          async () => decisions[compareIdx++] ?? JSON.stringify({ decision: 'ADD' }),
        );

        expect(consolidated.summary.updatedCount).toBe(1);
        expect(consolidated.summary.mergedCount).toBe(1);
        expect(consolidated.summary.supersededCount).toBe(1);
        expect(consolidated.summary.addedCount).toBe(3); // pinned UPDATE, MERGE, SUPERSEDE converted to ADD!

        // Unpinned UPDATE updated title and preserved target+candidate tags/files when LLM returned []
        const updatedItem = memoryService.getMemory(existingForUpdate.id);
        expect(updatedItem?.title).toBe('Run vitest tests & typecheck');
        expect(updatedItem?.tags).toEqual(['vitest', 'typecheck']);
        expect(updatedItem?.relatedFiles).toEqual(['package.json']);

        // Pinned UPDATE & MERGE left pinned memories completely untouched and added independent rows
        expect(memoryService.getMemory(existingPinnedForUpdate.id)?.content).toBe(
          'Always run full suite before release.',
        );
        expect(memoryService.getMemory(existingPinnedForMerge.id)?.content).toBe(
          'Never omit .js extensions.',
        );

        // MERGE merged content & tags
        const mergedItem = memoryService.getMemory(existingForMerge.id);
        expect(mergedItem?.title).toBe('ESM relative imports rule');
        expect(mergedItem?.tags).toEqual(['esm', 'typescript']);

        // Unpinned SUPERSEDE replaced existing row
        const supersededItem = memoryService.getMemory(existingUnpinnedSupersede.id);
        expect(supersededItem?.title).toBe('Modern State Library');
        expect(supersededItem?.content).toBe('Use Zustand instead of Redux.');

        // Pinned SUPERSEDE left pinned memory completely untouched even with identical title and added a new row
        const untouchedPinned = memoryService.getMemory(existingPinnedSupersede.id);
        expect(untouchedPinned?.title).toBe('Pinned Auth Strategy');
        expect(untouchedPinned?.content).toBe('Always keep pinned OAuth flow intact.');
        const newCookieMem = memoryService.searchMemories({
          query: 'session cookies',
          scope: 'workspace',
          workspaceRoot: ws,
        });
        expect(newCookieMem.memories.some((m) => m.id !== existingPinnedSupersede.id)).toBe(true);
      } finally {
        memoryService.close();
      }
    });

    it('does NOT fallback when LLM returns valid empty candidates [], and DOES fallback when LLM throws or returns malformed JSON', async () => {
      const memoryService = new MemoryService();
      const reflector = new MemoryReflector(memoryService);
      const ws = path.join(tempDir, 'fallback-ws');

      try {
        const baseInput = {
          workspaceRoot: ws,
          sessionId: 's_fb',
          taskDescription: 'Fix config loader bug',
          modifiedFiles: ['src/config.ts'],
          successfulActions: ['Updated config.ts'],
          encounteredErrors: ['Missing env key'],
          approvalRejections: [],
          questionDecisions: [],
        };

        // Valid empty candidates -> no fallback, 0 saved
        const emptyRes = await reflector.reflectAndConsolidate(baseInput, {
          mode: 'auto',
          llmCaller: async () => '{"candidates": []}',
        });
        expect(emptyRes.summary.usedFallback).toBe(false);
        expect(emptyRes.learnedMemories).toHaveLength(0);

        // Malformed JSON -> graceful fallback
        const malformedRes = await reflector.reflectAndConsolidate(baseInput, {
          mode: 'auto',
          llmCaller: async () => 'Sorry I cannot produce JSON',
        });
        expect(malformedRes.summary.usedFallback).toBe(true);
        expect(malformedRes.learnedMemories.length).toBeGreaterThan(0);
        expect(malformedRes.learnedMemories[0]?.source).toBe('auto_experience');

        // LLM throws -> graceful fallback
        const throwRes = await reflector.reflectAndConsolidate(
          {
            ...baseInput,
            taskDescription: 'Fix second config bug',
          },
          {
            mode: 'auto',
            llmCaller: async () => {
              throw new Error('Network timeout');
            },
          },
        );
        expect(throwRes.summary.usedFallback).toBe(true);
        expect(throwRes.learnedMemories.length).toBeGreaterThan(0);
      } finally {
        memoryService.close();
      }
    });
  });

  describe('3. Engine & ExperienceLearningPlugin Phase 2 Integration', () => {
    it('learns user_feedback memory and emits memory:learned on approval rejection with feedback (zero file edits)', async () => {
      const dbPath = path.join(tempDir, 'reject-mem.db');
      const ws = path.join(tempDir, 'reject-ws');
      await fs.mkdir(ws, { recursive: true });

      const engine = new AgentCoreEngine({
        workspaceRoot: ws,
        experienceLearningEnabled: true,
        memoryDbPath: dbPath,
        memoryLearningMode: 'light',
        autoApprove: false,
        autoTestEnabled: false,
      });

      const learnedEvents: Array<ServerToClientEvents['memory:learned']> = [];
      engine.on('memory:learned', (payload) => {
        learnedEvents.push(payload);
      });

      let pendingToolCallId = '';
      engine.on('tool:request', (req) => {
        pendingToolCallId = req.id;
      });
      engine.on('task:status', (ev) => {
        if (ev.status === 'waiting_approval' && pendingToolCallId) {
          const id = pendingToolCallId;
          pendingToolCallId = '';
          queueMicrotask(() => {
            engine.handleApproval(
              id,
              false,
              'Never run rm -rf in workspace; use fs.rm in tests instead.',
              ev.sessionId,
            );
          });
        }
      });

      const mockProvider = new MockProvider({
        script: [
          {
            thought: 'Run destructive command',
            text: 'Attempting command',
            toolCalls: [
              {
                id: 'tc_reject_1',
                name: 'run_command',
                arguments: { command: 'echo test' },
              },
            ],
          },
          {
            thought: 'User rejected',
            text: 'Understood, I will not run that command.',
          },
        ],
      });

      try {
        await engine.startTask('Clean up temp artifacts', {
          sessionId: 'sess_reject',
          customProvider: mockProvider,
        });

        expect(learnedEvents).toHaveLength(1);
        expect(
          learnedEvents[0]?.memories.some((m) => m.source === 'user_feedback'),
        ).toBe(true);

        const memService = engine.getMemoryService()!;
        const stored = memService.searchMemories({
          scope: 'workspace',
          workspaceRoot: ws,
        });
        const feedbackMem = stored.memories.find((m) => m.source === 'user_feedback');
        expect(feedbackMem).toBeDefined();
        expect(feedbackMem?.category).toBe('pitfall');
        expect(feedbackMem?.content).toContain('Never run rm -rf in workspace');
      } finally {
        engine.getMemoryService()?.close();
        await engine.dispose();
      }
    });

    it('learns user_feedback decision memory when user answers ask_question', async () => {
      const dbPath = path.join(tempDir, 'question-mem.db');
      const ws = path.join(tempDir, 'question-ws');
      await fs.mkdir(ws, { recursive: true });

      const engine = new AgentCoreEngine({
        workspaceRoot: ws,
        experienceLearningEnabled: true,
        memoryDbPath: dbPath,
        memoryLearningMode: 'light',
        autoApprove: true,
        autoTestEnabled: false,
      });

      engine.on('question:ask', (req) => {
        queueMicrotask(() => {
          engine.handleAnswerQuestion(
            req.toolCallId,
            ['PostgreSQL'],
            'Use Prisma ORM',
            req.sessionId,
          );
        });
      });

      const mockProvider = new MockProvider({
        script: [
          {
            thought: 'Ask DB preference',
            text: 'Let me confirm your database choice.',
            toolCalls: [
              {
                id: 'tc_ask_1',
                name: 'ask_question',
                arguments: {
                  question: 'Which database should we use for persistence?',
                  options: ['SQLite', 'PostgreSQL'],
                },
              },
            ],
          },
          {
            thought: 'Got answer',
            text: 'Proceeding with PostgreSQL and Prisma ORM.',
          },
        ],
      });

      try {
        await engine.startTask('Set up database layer', {
          sessionId: 'sess_question',
          customProvider: mockProvider,
        });

        const memService = engine.getMemoryService()!;
        const stored = memService.searchMemories({
          scope: 'workspace',
          workspaceRoot: ws,
        });
        const decisionMem = stored.memories.find(
          (m) => m.source === 'user_feedback' && m.category === 'decision',
        );
        expect(decisionMem).toBeDefined();
        expect(decisionMem?.content).toContain('PostgreSQL');
        expect(decisionMem?.content).toContain('Use Prisma ORM');
      } finally {
        engine.getMemoryService()?.close();
        await engine.dispose();
      }
    });

    it('detects git edits in a real temp Git repo without write_file tool calls (ACP simulation)', async () => {
      const dbPath = path.join(tempDir, 'git-acp-mem.db');
      const repoDir = path.join(tempDir, 'git-acp-repo');
      await fs.mkdir(repoDir, { recursive: true });

      await runGit(['init'], repoDir);
      await runGit(['config', 'user.email', 'test@example.com'], repoDir);
      await runGit(['config', 'user.name', 'Test User'], repoDir);
      await fs.writeFile(path.join(repoDir, 'app.ts'), 'export const v = 1;\n', 'utf-8');
      await runGit(['add', '.'], repoDir);
      await runGit(['commit', '-m', 'init'], repoDir);

      // Modify tracked file AND add untracked file externally (without calling write_file tool)
      await fs.writeFile(path.join(repoDir, 'app.ts'), 'export const v = 2;\n', 'utf-8');
      await fs.writeFile(path.join(repoDir, 'helper.ts'), 'export const h = 1;\n', 'utf-8');

      let capturedExtractPrompt = '';
      const reflectionLlmCaller = vi.fn(async (prompt: string) => {
        if (!capturedExtractPrompt) {
          capturedExtractPrompt = prompt;
          return JSON.stringify({
            candidates: [
              {
                scope: 'workspace',
                category: 'fact',
                title: 'App version bumped via ACP edit',
                content: 'app.ts exports v = 2 and helper.ts was added.',
                tags: ['acp', 'git'],
                relatedFiles: ['app.ts', 'helper.ts'],
                confidence: 0.9,
              },
            ],
          });
        }
        return JSON.stringify({ decision: 'ADD' });
      });

      const engine = new AgentCoreEngine({
        workspaceRoot: repoDir,
        experienceLearningEnabled: true,
        memoryDbPath: dbPath,
        memoryLearningMode: 'auto',
        reflectionLlmCaller,
        autoTestEnabled: false,
      });

      const mockProvider = new MockProvider({
        script: [{ thought: 'ACP edited directly', text: 'Updated app.ts and helper.ts.' }],
      });

      try {
        await engine.startTask('Update app version and add helper', {
          sessionId: 'sess_acp',
          customProvider: mockProvider,
        });

        expect(reflectionLlmCaller).toHaveBeenCalled();
        expect(capturedExtractPrompt).toContain('app.ts');
        expect(capturedExtractPrompt).toContain('helper.ts');
        expect(capturedExtractPrompt).toContain('export const v = 2');

        const memService = engine.getMemoryService()!;
        const stored = memService.searchMemories({
          scope: 'workspace',
          workspaceRoot: repoDir,
        });
        expect(stored.memories.some((m) => m.source === 'reflection')).toBe(true);
      } finally {
        engine.getMemoryService()?.close();
        await engine.dispose();
      }
    });

    it('respects manual mode (skips learning) and light mode (skips reflectionLlmCaller)', async () => {
      const ws = path.join(tempDir, 'modes-ws');
      await fs.mkdir(ws, { recursive: true });

      const spyCaller = vi.fn(async () => '{"candidates": []}');

      // 1. manual mode
      const manualDb = path.join(tempDir, 'manual.db');
      const manualEngine = new AgentCoreEngine({
        workspaceRoot: ws,
        experienceLearningEnabled: true,
        memoryDbPath: manualDb,
        memoryLearningMode: 'manual',
        reflectionLlmCaller: spyCaller,
        autoTestEnabled: false,
      });

      try {
        expect(manualEngine.getMemoryLearningMode()).toBe('manual');
        await manualEngine.startTask('Write manual file', {
          sessionId: 's_man',
          customProvider: new MockProvider({
            script: [
              {
                thought: 'write',
                text: 'writing',
                toolCalls: [
                  {
                    id: 'tc_m1',
                    name: 'write_file',
                    arguments: { path: 'manual.ts', content: 'export const x = 1;\n' },
                  },
                ],
              },
              { thought: 'done', text: 'done' },
            ],
          }),
        });

        expect(spyCaller).not.toHaveBeenCalled();
        expect(
          manualEngine.getMemoryService()!.searchMemories({ workspaceRoot: ws }).total,
        ).toBe(0);
      } finally {
        manualEngine.getMemoryService()?.close();
        await manualEngine.dispose();
      }

      // 2. light mode
      const lightDb = path.join(tempDir, 'light.db');
      const lightEngine = new AgentCoreEngine({
        workspaceRoot: ws,
        experienceLearningEnabled: true,
        memoryDbPath: lightDb,
        memoryLearningMode: 'light',
        reflectionLlmCaller: spyCaller,
        autoTestEnabled: false,
      });

      try {
        lightEngine.setMemoryLearningMode('light');
        expect(lightEngine.getMemoryLearningMode()).toBe('light');
        await lightEngine.startTask('Write light file', {
          sessionId: 's_light',
          customProvider: new MockProvider({
            script: [
              {
                thought: 'write',
                text: 'writing',
                toolCalls: [
                  {
                    id: 'tc_l1',
                    name: 'write_file',
                    arguments: { path: 'light.ts', content: 'export const y = 2;\n' },
                  },
                ],
              },
              { thought: 'done', text: 'done' },
            ],
          }),
        });

        expect(spyCaller).not.toHaveBeenCalled();
        const stored = lightEngine.getMemoryService()!.searchMemories({
          scope: 'workspace',
          workspaceRoot: ws,
        });
        expect(stored.memories.some((m) => m.source === 'auto_experience')).toBe(true);
      } finally {
        lightEngine.getMemoryService()?.close();
        await lightEngine.dispose();
      }
    });
  });

  describe('4. ContextManager & MemoryCompactionFlusher Integration', () => {
    it('flushes pruned messages asynchronously and saves compaction_flush memories', async () => {
      const memoryService = new MemoryService();
      const reflector = new MemoryReflector(memoryService);
      const flusher = new MemoryCompactionFlusher(memoryService, reflector, {
        minMessages: 2,
        minChars: 100,
      });
      const ws = path.join(tempDir, 'compact-ws');

      const learnedBatches: number[] = [];
      const llmCaller = vi.fn(async () =>
        JSON.stringify({
          candidates: [
            {
              scope: 'workspace',
              category: 'decision',
              title: 'Use SQLite WAL mode for compaction test',
              content: 'Keep WAL mode enabled for concurrent reads during flush.',
              tags: ['sqlite', 'wal'],
              relatedFiles: [],
              confidence: 0.9,
            },
          ],
        }),
      );

      const ctxManager = new ContextManager({
        maxContextTokens: 45,
        slidingWindowTurnLimit: 2,
        onMessagesPruned: (prunedMessages: ChatMessage[]) => {
          flusher.enqueue({
            sessionId: 'sess_compact',
            workspaceRoot: ws,
            prunedMessages,
            mode: 'auto',
            llmCaller,
            onLearned: (res) => {
              learnedBatches.push(res.learnedMemories.length);
            },
          });
        },
      });

      try {
        ctxManager.addMessage({
          id: 'm1',
          role: 'user',
          content: 'Initial prompt establishing requirements.',
          timestamp: Date.now(),
        });
        ctxManager.addMessage({
          id: 'm2',
          role: 'assistant',
          content:
            'Decision 1: We enabled SQLite WAL mode for memory storage so concurrent reads never block background writes.',
          timestamp: Date.now(),
        });
        ctxManager.addMessage({
          id: 'm3',
          role: 'user',
          content:
            'Decision 2: Confirmed, keep SQLite WAL mode enabled and document transaction boundaries for schema migrations.',
          timestamp: Date.now(),
        });
        ctxManager.addMessage({
          id: 'm4',
          role: 'assistant',
          content: 'Continuing with final verification across packages.',
          timestamp: Date.now(),
        });
        ctxManager.addMessage({
          id: 'm5',
          role: 'user',
          content: 'Please wrap up the compaction flush test now.',
          timestamp: Date.now(),
        });

        await flusher.awaitPending('sess_compact');

        expect(llmCaller).toHaveBeenCalled();
        expect(learnedBatches).toEqual([1]);

        const stored = memoryService.searchMemories({
          scope: 'workspace',
          workspaceRoot: ws,
        });
        const flushed = stored.memories.find((m) => m.source === 'compaction_flush');
        expect(flushed).toBeDefined();
        expect(flushed?.title).toBe('Use SQLite WAL mode for compaction test');
      } finally {
        flusher.clearSession('sess_compact');
        memoryService.close();
      }
    });

    it('wires ContextManager pruning in AgentCoreEngine to emit memory:learned with compaction_flush', async () => {
      const dbPath = path.join(tempDir, 'engine-compact.db');
      const ws = path.join(tempDir, 'engine-compact-ws');
      await fs.mkdir(ws, { recursive: true });

      const reflectionLlmCaller = vi.fn(async () =>
        JSON.stringify({
          candidates: [
            {
              scope: 'workspace',
              category: 'fact',
              title: 'Engine compaction preserved architecture note',
              content: 'Event bus uses EventEmitter for typed server events.',
              tags: ['architecture'],
              relatedFiles: [],
              confidence: 0.9,
            },
          ],
        }),
      );

      const engine = new AgentCoreEngine({
        workspaceRoot: ws,
        experienceLearningEnabled: true,
        memoryDbPath: dbPath,
        memoryLearningMode: 'auto',
        reflectionLlmCaller,
        autoTestEnabled: false,
      });

      const learnedEvents: Array<ServerToClientEvents['memory:learned']> = [];
      engine.on('memory:learned', (payload) => {
        learnedEvents.push(payload);
      });

      const history: ChatMessage[] = [
        {
          id: 'h1',
          role: 'user',
          content: 'Initial task: design Harni event bus.',
          timestamp: 1,
        },
        {
          id: 'h2',
          role: 'assistant',
          content:
            'Decision recorded: Event bus uses Node EventEmitter with typed ServerToClientEvents payloads for all events in the server and core engine.',
          timestamp: 2,
        },
        {
          id: 'h3',
          role: 'user',
          content:
            'Confirmed: make sure every new event in ServerToClientEvents is exported from @harni/types and covered by integration tests.',
          timestamp: 3,
        },
        {
          id: 'h4',
          role: 'assistant',
          content:
            'Decision recorded: Keep all relative imports in packages/types using explicit .js extensions for NodeNext ESM resolution.',
          timestamp: 4,
        },
        {
          id: 'h5',
          role: 'assistant',
          content: 'Acknowledged, continuing with summary.',
          timestamp: 5,
        },
      ];

      try {
        await engine.startTask('Continue with summary', {
          sessionId: 'sess_eng_compact',
          contextWindow: 50,
          history,
          customProvider: new MockProvider({
            script: [{ thought: 'Done', text: 'Summary complete.' }],
          }),
        });

        const flushedEvent = learnedEvents.find((ev) =>
          ev.memories.some((m) => m.source === 'compaction_flush'),
        );
        expect(flushedEvent).toBeDefined();

        const stored = engine.getMemoryService()!.searchMemories({
          scope: 'workspace',
          workspaceRoot: ws,
        });
        expect(stored.memories.some((m) => m.source === 'compaction_flush')).toBe(true);
      } finally {
        engine.getMemoryService()?.close();
        await engine.dispose();
      }
    });

    it('blocks non-local redirects in MemoryEmbeddingClient when localOnlyModeGetter returns true', async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: false,
        status: 302,
        headers: new Headers({ location: 'https://evil.example.com/steal-embedding' }),
        body: { cancel: vi.fn().mockResolvedValue(undefined) },
      } as unknown as Response);

      const client = new MemoryEmbeddingClient(
        {
          enabled: true,
          provider: 'ollama',
          baseURL: 'http://localhost:11434/v1',
          model: 'nomic-embed-text',
        },
        fetchMock,
        () => true,
      );

      const vec = await client.embedText('confidential workspace memory');
      expect(vec).toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });
});
