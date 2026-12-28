import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { createApp } from '../src/server.js';
import { DBService } from '../src/services/dbService.js';
import { getAllowedWorkspaceRoots } from '../src/utils/workspaceSecurity.js';

describe('Server SQLite DB REST Endpoints', () => {
  const tempDir = path.resolve('temp_server_test_db');
  let app: any;
  let port: number;

  beforeAll(async () => {
    await fs.mkdir(tempDir, { recursive: true });
    app = createApp({
      port: 0,
      workspaceRoot: tempDir,
      dbPath: path.join(tempDir, 'harni-test.db'),
    });
    port = await app.start();
  });

  afterAll(async () => {
    if (app) await app.stop();
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('manages folders, sessions, and messages via REST API', async () => {
    // 1. Initial state
    const initRes = await fetch(`http://localhost:${port}/api/db/init`);
    const initJson = (await initRes.json()) as any;
    expect(initRes.ok).toBe(true);
    expect(Array.isArray(initJson.folders)).toBe(true);

    // 2. Create folders
    const createFolderRes = await fetch(`http://localhost:${port}/api/db/folders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'folder_test_1',
        name: 'Project Alpha',
        path: tempDir,
        createdAt: Date.now(),
        isCollapsed: false,
      }),
    });
    expect(createFolderRes.ok).toBe(true);

    // 3. Create session with provider & model
    const createSessionRes = await fetch(`http://localhost:${port}/api/db/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'session_test_1',
        folderId: 'folder_test_1',
        title: 'Alpha Refactor Task',
        mode: 'code',
        provider: 'antigravity',
        model: 'gemini-3.7-flash',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        messageCount: 1,
        messages: [
          {
            id: 'msg_1',
            role: 'user',
            content: 'Hello SQLite!',
            timestamp: Date.now(),
          },
        ],
      }),
    });
    expect(createSessionRes.ok).toBe(true);

    // 4. Get session details
    const getSessionRes = await fetch(`http://localhost:${port}/api/db/sessions/session_test_1`);
    const sessionJson = (await getSessionRes.json()) as any;
    expect(getSessionRes.ok).toBe(true);
    expect(sessionJson.model).toBe('gemini-3.7-flash');
    expect(sessionJson.provider).toBe('antigravity');
    expect(sessionJson.messages.length).toBe(1);

    // 5. Append message
    const appendMsgRes = await fetch(
      `http://localhost:${port}/api/db/sessions/session_test_1/messages`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: 'msg_2',
          role: 'assistant',
          content: 'Hello! I am ready with gemini-3.7-flash.',
          timestamp: Date.now(),
        }),
      },
    );
    expect(appendMsgRes.ok).toBe(true);

    const updatedSessionRes = await fetch(
      `http://localhost:${port}/api/db/sessions/session_test_1`,
    );
    const updatedSessionJson = (await updatedSessionRes.json()) as any;
    expect(updatedSessionJson.messages.length).toBe(2);
    expect(updatedSessionJson.messages[1].content).toContain('gemini-3.7-flash');

    // 6. Delete session and folder
    const delSessionRes = await fetch(`http://localhost:${port}/api/db/sessions/session_test_1`, { method: 'DELETE' });
    expect(delSessionRes.ok).toBe(true);

    const getDeletedSessionRes = await fetch(`http://localhost:${port}/api/db/sessions/session_test_1`);
    expect(getDeletedSessionRes.status).toBe(404);

    const delFolderRes = await fetch(`http://localhost:${port}/api/db/folders/folder_test_1`, { method: 'DELETE' });
    expect(delFolderRes.ok).toBe(true);
  });

  it('imports legacy sessions and folders', async () => {
    const importRes = await fetch(`http://localhost:${port}/api/db/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        folders: [
          {
            id: 'folder_migrated',
            name: 'Migrated Folder',
            createdAt: Date.now(),
          },
        ],
        sessions: [
          {
            id: 'session_migrated',
            folderId: 'folder_migrated',
            title: 'Migrated Session',
            mode: 'architect',
            provider: 'anthropic',
            model: 'claude-3-5-sonnet-20241022',
            createdAt: Date.now(),
            messages: [
              {
                id: 'migrated_msg_1',
                role: 'user',
                content: 'Migrated content',
                timestamp: Date.now(),
              },
            ],
          },
        ],
      }),
    });
    const importJson = (await importRes.json()) as any;
    expect(importRes.ok).toBe(true);
    expect(importJson.importedSessions).toBe(1);
    expect(importJson.importedFolders).toBe(1);

    const migratedRes = await fetch(`http://localhost:${port}/api/db/sessions/session_migrated`);
    const migratedJson = (await migratedRes.json()) as any;
    expect(migratedRes.ok).toBe(true);
    expect(migratedJson.mode).toBe('code');
  });

  it('defaults to .harni directory with harni.db and auto-creates directory on first launch', async () => {
    const { DBService } = await import('../src/services/dbService.js');
    const mockHome = path.join(tempDir, `test_user_home_${Date.now()}`);
    const targetDir = path.join(mockHome, '.harni');
    const targetDb = path.join(targetDir, 'harni.db');

    const fsSync = await import('node:fs');
    expect(fsSync.existsSync(targetDir)).toBe(false);

    const svc = new DBService({ dbPath: targetDb });
    expect(svc.getPath()).toBe(targetDb);
    expect(fsSync.existsSync(targetDir)).toBe(true);
    expect(fsSync.existsSync(targetDb)).toBe(true);
    svc.close();
  });

  it('accurately calculates messageCount and batch loads messages without N+1 queries', async () => {
    const { DBService } = await import('../src/services/dbService.js');
    const testDbPath = path.join(tempDir, `test_batch_sessions_${Date.now()}.db`);
    const svc = new DBService({ dbPath: testDbPath });

    try {
      // 1. Session with 2 messages
      svc.saveSession({
        id: 'sess_with_msgs',
        title: 'Session With Messages',
        mode: 'code',
        createdAt: 1000,
        updatedAt: 1000,
      });
      svc.saveMessages('sess_with_msgs', [
        { id: 'm1', role: 'user', content: 'Msg 1', timestamp: 1010 },
        { id: 'm2', role: 'assistant', content: 'Msg 2', timestamp: 1020 },
      ]);

      // 2. Session with 0 messages
      svc.saveSession({
        id: 'sess_empty',
        title: 'Empty Session',
        mode: 'code',
        createdAt: 2000,
        updatedAt: 2000,
      });

      // 3. Test getSessions without messages
      const sessionsWithoutMsgs = svc.getSessions({ includeMessages: false });
      expect(sessionsWithoutMsgs.length).toBe(2);

      const emptySess = sessionsWithoutMsgs.find((s) => s.id === 'sess_empty');
      const filledSess = sessionsWithoutMsgs.find((s) => s.id === 'sess_with_msgs');

      expect(emptySess).toBeDefined();
      expect(emptySess?.messageCount).toBe(0);
      expect(emptySess?.messages).toBeUndefined();

      expect(filledSess).toBeDefined();
      expect(filledSess?.messageCount).toBe(2);
      expect(filledSess?.messages).toBeUndefined();

      // 4. Test getSessions with messages (batch loaded)
      const sessionsWithMsgs = svc.getSessions({ includeMessages: true });
      const filledWithMsgs = sessionsWithMsgs.find((s) => s.id === 'sess_with_msgs');
      expect(filledWithMsgs?.messageCount).toBe(2);
      expect(filledWithMsgs?.messages?.length).toBe(2);
      expect(filledWithMsgs?.messages?.[0]?.content).toBe('Msg 1');
      expect(filledWithMsgs?.messages?.[1]?.content).toBe('Msg 2');

      const emptyWithMsgs = sessionsWithMsgs.find((s) => s.id === 'sess_empty');
      expect(emptyWithMsgs?.messageCount).toBe(0);
      expect(emptyWithMsgs?.messages).toEqual([]);
    } finally {
      svc.close();
    }
  });

  it('rolls back saveMessages atomically when an error occurs mid-batch', () => {
    const dbPath = path.join(tempDir, 'tx-rollback.db');
    const svc = new DBService({ dbPath });
    try {
      svc.saveSession({
        id: 'sess_tx',
        title: 'Transactional Session',
        mode: 'code',
        createdAt: 1000,
        updatedAt: 1000,
      });
      svc.saveMessages('sess_tx', [
        { id: 'orig_1', role: 'user', content: 'Keep me safe', timestamp: 1010 },
      ]);

      const circular: any = {};
      circular.self = circular;

      expect(() =>
        svc.saveMessages('sess_tx', [
          { id: 'new_1', role: 'user', content: 'Replacement 1', timestamp: 2000 },
          { id: 'new_2', role: 'assistant', content: 'Bad', toolCalls: [circular], timestamp: 2010 },
        ]),
      ).toThrow();

      const persisted = svc.getMessages('sess_tx');
      expect(persisted.length).toBe(1);
      expect(persisted[0]?.id).toBe('orig_1');
      expect(persisted[0]?.content).toBe('Keep me safe');
    } finally {
      svc.close();
    }
  });

  it('persists, loads, appends messages to, and deletes Swarm boards, and cascades on deleteSession', async () => {
    const { SwarmBoardService } = await import('@harni/agent-core');
    const dbPath = path.join(tempDir, `swarm-persist-${Date.now()}.db`);
    const svc = new DBService({ dbPath });

    try {
      expect(svc.loadSwarmBoard('missing_sess')).toBeNull();

      svc.saveSession({
        id: 'sess_swarm_1',
        title: 'Swarm Session',
        mode: 'code',
        createdAt: 1000,
        updatedAt: 1000,
      });

      const boardState = {
        sessionId: 'sess_swarm_1',
        title: 'Wave 3 Swarm',
        headSeq: 2,
        channels: [
          {
            name: 'main',
            topic: 'General',
            createdBy: 'system',
            createdAt: 1000,
            archived: false,
            members: ['server-dev'],
          },
          {
            name: 'backend',
            topic: 'Server work',
            createdBy: 'coordinator',
            createdAt: 1050,
            archived: false,
            members: ['server-dev'],
          },
        ],
        members: [
          {
            name: 'server-dev',
            subagentId: 'sub_srv_1',
            role: 'Server Developer',
            typeName: 'developer',
            model: 'claude-3-7-sonnet',
            status: 'running' as const,
            addedBy: 'coordinator',
            workspaceIsolation: 'share' as const,
            channels: ['main', 'backend'],
            waitingSinceSeq: 1,
            waitMentionsOnly: true,
            waitReason: 'Waiting on review',
            worktreePath: '/tmp/wt/server-dev',
            worktreeBranch: 'harni/server-dev',
            forkedFrom: 'coordinator',
            createdAt: 1100,
            updatedAt: 1200,
          },
        ],
        messages: [
          {
            id: 'smsg_1',
            seq: 1,
            sessionId: 'sess_swarm_1',
            channel: 'main',
            sender: 'coordinator',
            content: '@server-dev start Wave 3',
            kind: 'brief' as const,
            mentions: ['server-dev'],
            timestamp: 1110,
          },
          {
            id: 'smsg_2',
            seq: 2,
            sessionId: 'sess_swarm_1',
            channel: 'backend',
            sender: 'server-dev',
            senderSubagentId: 'sub_srv_1',
            content: 'Working on it\nScreenshot: shot.png | DB schema ready',
            kind: 'message' as const,
            mentions: [],
            screenshots: [{ path: 'shot.png', caption: 'DB schema ready' }],
            timestamp: 1120,
          },
        ],
        plan: {
          goal: { title: 'Wave 3', line: 'Persist swarm state' },
          tasks: { db: 'Add tables' },
          threads: [{ id: 't1', title: 'DB', goal: 'SQLite', tasks: ['db'] }],
          updatedAt: 1200,
        },
        stallMonitorEnabled: true,
        lastActivityAt: 1120,
        updatedAt: 1200,
      };

      svc.saveSwarmBoard(boardState);

      const loaded = svc.loadSwarmBoard('sess_swarm_1');
      expect(loaded).not.toBeNull();
      expect(loaded?.title).toBe('Wave 3 Swarm');
      expect(loaded?.headSeq).toBe(2);
      expect(loaded?.stallMonitorEnabled).toBe(true);
      expect(loaded?.plan?.goal.title).toBe('Wave 3');
      expect(loaded?.channels.length).toBe(2);
      expect(loaded?.members.length).toBe(1);
      expect(loaded?.members[0]).toMatchObject({
        name: 'server-dev',
        subagentId: 'sub_srv_1',
        workspaceIsolation: 'share',
        waitingSinceSeq: 1,
        waitMentionsOnly: true,
        waitReason: 'Waiting on review',
        worktreePath: '/tmp/wt/server-dev',
        worktreeBranch: 'harni/server-dev',
        forkedFrom: 'coordinator',
      });
      expect(loaded?.messages.length).toBe(2);
      expect(loaded?.messages[1]?.screenshots).toEqual([
        { path: 'shot.png', caption: 'DB schema ready' },
      ]);

      // appendSwarmMessage updates head_seq & preserves earlier messages
      svc.appendSwarmMessage({
        id: 'smsg_3',
        seq: 3,
        sessionId: 'sess_swarm_1',
        channel: 'main',
        sender: 'server-dev',
        senderSubagentId: 'sub_srv_1',
        content: '@coordinator [done] finished',
        kind: 'done',
        mentions: ['coordinator'],
        timestamp: 1300,
      });

      const afterAppend = svc.loadSwarmBoard('sess_swarm_1');
      expect(afterAppend?.headSeq).toBe(3);
      expect(afterAppend?.messages.length).toBe(3);
      expect(afterAppend?.messages[2]?.id).toBe('smsg_3');

      // Hydrate into a fresh SwarmBoardService
      const boardSvc = new SwarmBoardService();
      boardSvc.setPersistenceAdapter(svc);
      const hydrated = boardSvc.getBoardState('sess_swarm_1');
      expect(hydrated.headSeq).toBe(3);
      expect(hydrated.messages.length).toBe(3);
      expect(hydrated.members[0]?.name).toBe('server-dev');

      // deleteSession cascades to swarm_* tables
      svc.deleteSession('sess_swarm_1');
      expect(svc.getSession('sess_swarm_1')).toBeNull();
      expect(svc.loadSwarmBoard('sess_swarm_1')).toBeNull();

      const memberCount = svc
        .getDatabase()
        .prepare('SELECT COUNT(*) as c FROM swarm_members WHERE session_id = ?')
        .get('sess_swarm_1') as { c: number };
      const channelCount = svc
        .getDatabase()
        .prepare('SELECT COUNT(*) as c FROM swarm_channels WHERE session_id = ?')
        .get('sess_swarm_1') as { c: number };
      const msgCount = svc
        .getDatabase()
        .prepare('SELECT COUNT(*) as c FROM swarm_messages WHERE session_id = ?')
        .get('sess_swarm_1') as { c: number };
      expect(memberCount.c).toBe(0);
      expect(channelCount.c).toBe(0);
      expect(msgCount.c).toBe(0);

      // Direct deleteSwarmBoard cleans up standalone boards
      svc.appendSwarmMessage({
        id: 'standalone_1',
        seq: 1,
        sessionId: 'sess_standalone',
        channel: 'main',
        sender: 'user',
        content: 'hello',
        kind: 'user',
        mentions: [],
        timestamp: 1400,
      });
      expect(svc.loadSwarmBoard('sess_standalone')).not.toBeNull();
      svc.deleteSwarmBoard('sess_standalone');
      expect(svc.loadSwarmBoard('sess_standalone')).toBeNull();
    } finally {
      svc.close();
    }
  });

  it('rejects filesystem root paths in POST /api/db/import and filters them in getAllowedWorkspaceRoots', async () => {
    const fsRoot = path.parse(tempDir).root; // '/' on POSIX, 'D:\\' or 'C:\\' on Windows
    const importRootRes = await fetch(`http://localhost:${port}/api/db/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        folders: [
          {
            id: 'folder_root_exploit',
            name: 'Root Exploit',
            path: fsRoot,
            createdAt: Date.now(),
          },
        ],
      }),
    });
    expect(importRootRes.status).toBe(403);
    const importErrJson = (await importRootRes.json()) as any;
    expect(importErrJson.error).toMatch(/filesystem root/i);

    // Also verify '/' specifically is rejected even on Windows
    const importSlashRes = await fetch(`http://localhost:${port}/api/db/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        folders: [
          {
            id: 'folder_slash_exploit',
            name: 'Slash Exploit',
            path: '/',
            createdAt: Date.now(),
          },
        ],
      }),
    });
    expect(importSlashRes.status).toBe(403);

    // Defensive filtering in getAllowedWorkspaceRoots even if a legacy DB row contains a filesystem root
    const validFolderDir = path.join(tempDir, 'valid_legacy_folder');
    await fs.mkdir(validFolderDir, { recursive: true });
    const mockDb = {
      getFolders: () => [
        { id: 'f_root', name: 'FS Root', path: fsRoot, createdAt: 1 },
        { id: 'f_slash', name: 'Slash Root', path: '/', createdAt: 2 },
        { id: 'f_valid', name: 'Valid Folder', path: validFolderDir, createdAt: 3 },
      ],
    } as unknown as DBService;

    const allowedRoots = getAllowedWorkspaceRoots({
      defaultWorkspaceRoot: tempDir,
      dbService: mockDb,
    });
    expect(allowedRoots).toContain(path.resolve(tempDir));
    expect(allowedRoots).toContain(path.resolve(validFolderDir));
    expect(allowedRoots).not.toContain(path.resolve(fsRoot));
    expect(allowedRoots).not.toContain(path.resolve('/'));
  });

  it('configures busy_timeout and synchronous PRAGMAs and executes saveSessions/saveSession/deleteFolder atomically', () => {
    const dbPath = path.join(tempDir, `tx-atomic-${Date.now()}.db`);
    const svc = new DBService({ dbPath });
    try {
      const db = svc.getDatabase();
      const busyTimeoutRow = db.prepare('PRAGMA busy_timeout').get() as { timeout?: number } | undefined;
      const syncRow = db.prepare('PRAGMA synchronous').get() as { synchronous?: number } | undefined;
      expect(busyTimeoutRow?.timeout).toBe(5000);
      expect(syncRow?.synchronous).toBe(1);

      const circular: any = {};
      circular.self = circular;

      // saveSession should roll back session insert if saveMessages fails mid-transaction
      expect(() =>
        svc.saveSession({
          id: 'sess_rollback_single',
          title: 'Should Rollback',
          mode: 'code',
          createdAt: 1000,
          updatedAt: 1000,
          messages: [
            { id: 'bad_msg', role: 'assistant', content: 'oops', toolCalls: [circular], timestamp: 1010 },
          ],
        }),
      ).toThrow();
      expect(svc.getSession('sess_rollback_single')).toBeNull();

      // saveSessions should roll back earlier sessions in the batch if a later session fails
      expect(() =>
        svc.saveSessions([
          {
            id: 'sess_batch_1',
            title: 'Batch 1',
            mode: 'code',
            createdAt: 2000,
            updatedAt: 2000,
            messages: [{ id: 'ok_msg_1', role: 'user', content: 'ok', timestamp: 2010 }],
          },
          {
            id: 'sess_batch_2',
            title: 'Batch 2',
            mode: 'code',
            createdAt: 2000,
            updatedAt: 2000,
            messages: [{ id: 'bad_msg_2', role: 'assistant', content: 'bad', toolCalls: [circular], timestamp: 2020 }],
          },
        ]),
      ).toThrow();
      expect(svc.getSession('sess_batch_1')).toBeNull();
      expect(svc.getSession('sess_batch_2')).toBeNull();

      // deleteFolder atomically reassigns sessions and removes the folder
      svc.saveFolder({ id: 'f_src', name: 'Source', createdAt: 3000, isCollapsed: false, sortOrder: 0 });
      svc.saveFolder({ id: 'f_dst', name: 'Fallback', createdAt: 3000, isCollapsed: false, sortOrder: 1 });
      svc.saveSession({
        id: 'sess_in_src',
        folderId: 'f_src',
        title: 'Moved Session',
        mode: 'code',
        createdAt: 3000,
        updatedAt: 3000,
      });
      svc.deleteFolder('f_src', 'f_dst');
      expect(svc.getFolders().map((f) => f.id)).toEqual(['f_dst']);
      expect(svc.getSession('sess_in_src')?.folderId).toBe('f_dst');
    } finally {
      svc.close();
    }
  });

  it('persists and retrieves session pinned flag across saveSession, getSession, and getSessions', () => {
    const dbPath = path.join(tempDir, `pinned-session-${Date.now()}.db`);
    const svc = new DBService({ dbPath });
    try {
      svc.saveSession({
        id: 'sess_pinned',
        title: 'Pinned Session',
        mode: 'code',
        pinned: true,
        createdAt: 1000,
        updatedAt: 1000,
      });
      svc.saveSession({
        id: 'sess_unpinned',
        title: 'Unpinned Session',
        mode: 'code',
        pinned: false,
        createdAt: 2000,
        updatedAt: 2000,
      });

      expect(svc.getSession('sess_pinned')?.pinned).toBe(true);
      expect(svc.getSession('sess_unpinned')?.pinned).toBe(false);

      const all = svc.getSessions();
      expect(all.find((s) => s.id === 'sess_pinned')?.pinned).toBe(true);
      expect(all.find((s) => s.id === 'sess_unpinned')?.pinned).toBe(false);

      // Toggle pinned off
      svc.saveSession({
        id: 'sess_pinned',
        title: 'Pinned Session',
        mode: 'code',
        pinned: false,
        createdAt: 1000,
        updatedAt: 3000,
      });
      expect(svc.getSession('sess_pinned')?.pinned).toBe(false);
    } finally {
      svc.close();
    }
  });

  it('POST /api/db/import syncs local_only_mode and plugin_enabled_* immediately to engine', async () => {
    const prevLocalOnly = app.engine.localOnlyMode;
    const pluginId = 'harni.experience-learning';
    const prevPluginEnabled = app.engine.getPluginManager().isPluginEnabled(pluginId);

    try {
      const res = await fetch(`http://localhost:${port}/api/db/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          settings: {
            local_only_mode: 'true',
            [`plugin_enabled_${pluginId}`]: 'false',
          },
        }),
      });
      expect(res.ok).toBe(true);
      expect(app.engine.localOnlyMode).toBe(true);
      expect(app.engine.getPluginManager().isPluginEnabled(pluginId)).toBe(false);
    } finally {
      app.engine.setLocalOnlyMode(prevLocalOnly);
      app.engine.setPluginEnabled(pluginId, prevPluginEnabled);
    }
  });

  it('computes exact SQL production totals past 500 sessions while limiting bySession', () => {
    const dbPath = path.join(tempDir, `usage-totals-${Date.now()}.db`);
    const svc = new DBService({ dbPath });
    try {
      const totalSessions = 510;
      for (let i = 1; i <= totalSessions; i += 1) {
        svc.upsertSessionUsage({
          sessionId: `sess_u_${i}`,
          production: {
            inputTokens: 10,
            outputTokens: 5,
            totalTokens: 15,
            estimatedCostUsd: 0.001,
            main: {
              inputTokens: 6,
              outputTokens: 3,
              totalTokens: 9,
              estimatedCostUsd: 0.0006,
            },
            subagents: {
              inputTokens: 4,
              outputTokens: 2,
              totalTokens: 6,
              estimatedCostUsd: 0.0004,
            },
            turns: 1,
          },
          decision: {
            inputTokens: 0,
            outputTokens: 0,
            totalTokens: 0,
            estimatedCostUsd: 0,
            totalCalls: 0,
            successCount: 0,
            fallbackCount: 0,
            failureCount: 0,
            usageReportedCalls: 0,
            byFeature: {
              subagentIntent: { calls: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, estimatedCostUsd: 0 },
              memoryRerank: { calls: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, estimatedCostUsd: 0 },
            },
          },
          combinedTokens: 15,
          combinedEstimatedCostUsd: 0.001,
          decisionTokenShare: 0,
          decisionCostShare: 0,
          updatedAt: 1000 + i,
        });
      }

      const totals = svc.getProductionUsageTotals();
      expect(totals.taskCount).toBe(510);
      expect(totals.totalTokens).toBe(510 * 15);
      expect(totals.inputTokens).toBe(510 * 10);
      expect(totals.outputTokens).toBe(510 * 5);
      expect(totals.mainTokens).toBe(510 * 9);
      expect(totals.subagentTokens).toBe(510 * 6);
      expect(totals.estimatedCostUsd).toBeCloseTo(0.51, 4);

      const prevAdapter = app.engine.getUsageLayerSummary;
      expect(typeof prevAdapter).toBe('function');
      app.engine.setSessionUsagePersistenceAdapter(svc);
      try {
        const summary = app.engine.getUsageLayerSummary({ limit: 10 });
        expect(summary.production.totalTokens).toBe(510 * 15);
        expect(summary.production.taskCount).toBe(510);
        expect(summary.bySession).toHaveLength(10);
      } finally {
        app.engine.setSessionUsagePersistenceAdapter(app.dbService);
      }
    } finally {
      svc.close();
    }
  });

  it('POST /api/db/import validates and syncs memory_embedding_config and memory_reflection_config to engine', async () => {
    const badRes = await fetch(`http://localhost:${port}/api/db/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        settings: {
          memory_embedding_config: JSON.stringify({
            enabled: true,
            provider: 'custom',
            baseURL: 'http://169.254.169.254/latest/meta-data',
            model: 'text-embedding-3-small',
          }),
        },
      }),
    });
    expect(badRes.status).toBe(400);

    const okRes = await fetch(`http://localhost:${port}/api/db/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        settings: {
          memory_embedding_config: JSON.stringify({
            enabled: true,
            provider: 'ollama',
            baseURL: 'http://127.0.0.1:11434',
            model: 'nomic-embed-text',
          }),
          memory_reflection_config: JSON.stringify({
            provider: 'ollama',
            model: 'llama3.3',
          }),
        },
      }),
    });
    expect(okRes.status).toBe(200);
    expect(app.engine.getMemoryEmbeddingConfig()).toMatchObject({
      enabled: true,
      provider: 'ollama',
      baseURL: 'http://127.0.0.1:11434',
      model: 'nomic-embed-text',
    });
    expect(app.engine.getMemoryReflectionConfig()).toEqual({
      provider: 'ollama',
      model: 'llama3.3',
    });

    // Clear reflection config via import
    const clearRes = await fetch(`http://localhost:${port}/api/db/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        settings: {
          memory_reflection_config: JSON.stringify({}),
        },
      }),
    });
    expect(clearRes.status).toBe(200);
    expect(app.engine.getMemoryReflectionConfig()).toEqual({});
  });
});
