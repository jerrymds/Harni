import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import type {
  ModelQuotaResponse,
  SwarmBoardState,
  SwarmMessage,
  SwarmPersistenceAdapter,
  SwarmPlanOverview,
} from '@harni/types';
import {
  AgentCoreEngine,
  GitCheckpointService,
  MockProvider,
  SubagentManager,
  SwarmBoardService,
  SwarmStallMonitor,
  SwarmTool,
  SwarmWaitTool,
  extractChannelMentions,
  normalizeToolArguments,
} from '../src/index.js';

const execFileAsync = promisify(execFile);

describe('Wave 2 SwarmBoardService: Persistence, Seq, Channels, Mentions & Parsing', () => {
  it('supports SwarmPersistenceAdapter lazy-load, mutations, appendSwarmMessage, and deleteSwarmBoard', () => {
    const savedBoards = new Map<string, SwarmBoardState>();
    const appendedMessages: SwarmMessage[] = [];
    const deletedSessions: string[] = [];

    const adapter: SwarmPersistenceAdapter = {
      saveSwarmBoard(state) {
        savedBoards.set(state.sessionId, structuredClone(state));
      },
      loadSwarmBoard(sessionId) {
        const found = savedBoards.get(sessionId);
        return found ? structuredClone(found) : null;
      },
      appendSwarmMessage(message) {
        appendedMessages.push(structuredClone(message));
      },
      deleteSwarmBoard(sessionId) {
        deletedSessions.push(sessionId);
        savedBoards.delete(sessionId);
      },
    };

    const board1 = new SwarmBoardService();
    board1.setPersistenceAdapter(adapter);
    board1.setTitle('s_persist', 'Persisted Swarm');
    board1.registerMember('s_persist', {
      name: 'dev-1',
      subagentId: 'sub_dev_1',
      role: 'dev-1',
      typeName: 'coder',
      model: 'gpt-5',
      status: 'running',
      addedBy: 'coordinator',
      workspaceIsolation: 'share',
      channels: ['backend'],
    });

    const m1 = board1.postMessage({
      sessionId: 's_persist',
      sender: 'coordinator',
      content: '[Assigned to dev-1] Build API\nScreenshot: /tmp/spec.png | API diagram\nScreenshot: /tmp/err.png | Error state',
    });
    const m2 = board1.postMessage({
      sessionId: 's_persist',
      sender: 'dev-1',
      senderSubagentId: 'sub_dev_1',
      channel: 'backend',
      content: '@coordinator [done] Completed API',
    });

    expect(m1.seq).toBe(1);
    expect(m1.kind).toBe('brief');
    expect(m1.screenshots).toEqual([
      { path: '/tmp/spec.png', caption: 'API diagram' },
      { path: '/tmp/err.png', caption: 'Error state' },
    ]);
    expect(m2.seq).toBe(2);
    expect(m2.kind).toBe('done');
    expect(m2.channel).toBe('backend');
    expect(appendedMessages).toHaveLength(2);

    const plan: SwarmPlanOverview = {
      goal: { title: 'Ship API', line: 'Build and verify backend endpoints' },
      tasks: { 'T-1': 'done' },
      threads: [{ id: 'th-1', title: 'Backend', goal: 'API routes', tasks: ['T-1'] }],
      updatedAt: Date.now(),
    };
    board1.setPlan('s_persist', plan);
    board1.updateMemberModel('s_persist', 'sub_dev_1', 'claude-sonnet');
    board1.updateMemberWorktree('s_persist', 'sub_dev_1', '/wt/dev1', 'harni/task-sub_dev_1');
    board1.updateMemberWaitState('s_persist', 'sub_dev_1', {
      waitingSinceSeq: 2,
      waitMentionsOnly: false,
      waitReason: 'waiting for review',
    });

    // Hydrate into a brand-new SwarmBoardService instance
    const board2 = new SwarmBoardService();
    board2.setPersistenceAdapter(adapter);
    const loadedState = board2.getBoardState('s_persist');
    expect(loadedState.title).toBe('Persisted Swarm');
    expect(loadedState.headSeq).toBe(2);
    expect(loadedState.plan?.goal.title).toBe('Ship API');
    expect(loadedState.members[0]?.model).toBe('claude-sonnet');
    expect(loadedState.members[0]?.worktreeBranch).toBe('harni/task-sub_dev_1');
    expect(loadedState.members[0]?.waitingSinceSeq).toBe(2);
    expect(loadedState.members[0]?.channels).toEqual(['main', 'backend']);

    // Next message continues monotonic seq
    const m3 = board2.postMessage({
      sessionId: 's_persist',
      sender: 'user',
      content: 'Looks great!',
      kind: 'user',
    });
    expect(m3.seq).toBe(3);
    expect(m3.kind).toBe('user');

    // Query filters: sinceSeq, seqs, channel, wildcard '*'
    expect(board2.getMessages('s_persist', { sinceSeq: 1 }).map((m) => m.seq)).toEqual([2, 3]);
    expect(board2.getMessages('s_persist', { seqs: [1, 3] }).map((m) => m.seq)).toEqual([1, 3]);
    expect(board2.getMessages('s_persist', { channel: 'backend' }).map((m) => m.seq)).toEqual([2]);
    expect(board2.getMessages('s_persist', { channel: '*' }).map((m) => m.seq)).toEqual([1, 2, 3]);

    // Clear deletes persisted board
    board2.clearSession('s_persist');
    expect(deletedSessions).toEqual(['s_persist']);
    expect(board2.getBoardState('s_persist').headSeq).toBe(0);

    board1.dispose();
    board2.dispose();
  });

  it('manages channels, @#channel extraction, and exact + group-prefix resolveMembersByMention', () => {
    const board = new SwarmBoardService();
    expect(board.listChannels('s_ch').map((c) => c.name)).toEqual(['main']);

    board.createChannel('s_ch', { name: 'frontend', topic: 'UI tasks', createdBy: 'coordinator' });
    board.createChannel('s_ch', { name: 'qa', topic: 'Testing', createdBy: 'coordinator' });

    board.registerMember('s_ch', {
      name: 'worker-1',
      subagentId: 'sub_w1',
      role: 'worker-1',
      typeName: 'coder',
      status: 'running',
      addedBy: 'coordinator',
      channels: ['frontend'],
    });
    board.registerMember('s_ch', {
      name: 'worker-2',
      subagentId: 'sub_w2',
      role: 'worker-2',
      typeName: 'coder',
      status: 'running',
      addedBy: 'coordinator',
    });
    board.registerMember('s_ch', {
      name: 'workerother',
      subagentId: 'sub_wo',
      role: 'workerother',
      typeName: 'reviewer',
      status: 'running',
      addedBy: 'coordinator',
    });

    expect(board.resolveMember('s_ch', 'worker-1')?.channels).toEqual(['main', 'frontend']);
    board.subscribeChannel('s_ch', 'qa', 'worker-2');
    expect(board.resolveMember('s_ch', 'worker-2')?.channels).toEqual(['main', 'qa']);

    board.unsubscribeChannel('s_ch', 'qa', 'worker-2');
    expect(board.resolveMember('s_ch', 'worker-2')?.channels).toEqual(['main']);
    // Cannot unsubscribe or archive 'main'
    expect(board.unsubscribeChannel('s_ch', 'main', 'worker-2')).toBe(false);
    expect(board.archiveChannel('s_ch', 'main')).toBe(false);

    expect(board.archiveChannel('s_ch', 'qa')).toBe(true);
    expect(board.listChannels('s_ch').find((c) => c.name === 'qa')?.archived).toBe(true);

    // Group-prefix @mention matching
    expect(board.resolveMembersByMention('s_ch', 'worker').map((m) => m.name)).toEqual([
      'worker-1',
      'worker-2',
    ]);
    expect(board.resolveMembersByMention('s_ch', 'worker-1').map((m) => m.name)).toEqual([
      'worker-1',
    ]);

    expect(extractChannelMentions('Notify @#frontend and (@#qa) and @#frontend!')).toEqual([
      'frontend',
      'qa',
    ]);

    // Auto-classification of [stall] and [quota]
    const stallMsg = board.postMessage({
      sessionId: 's_ch',
      sender: 'stall-monitor',
      content: '[stall] Swarm idle',
    });
    const quotaMsg = board.postMessage({
      sessionId: 's_ch',
      sender: 'worker-1',
      content: '[quota] Rate limited',
    });
    expect(stallMsg.kind).toBe('stall');
    expect(quotaMsg.kind).toBe('quota');

    board.dispose();
  });
});

describe('Wave 2 SwarmWaitTool & SwarmTool Advanced Actions', () => {
  const tempDir = path.resolve('temp_test_swarm_adv_workspace');

  beforeAll(async () => {
    await fs.mkdir(tempDir, { recursive: true });
  });

  afterAll(async () => {
    await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('SwarmWaitTool returns unread matches immediately or parks with wait state', async () => {
    const board = new SwarmBoardService();
    const waitTool = new SwarmWaitTool();

    board.registerMember('s_wait', {
      name: 'ui-1',
      subagentId: 'sub_ui_1',
      role: 'ui-1',
      typeName: 'coder',
      status: 'running',
      addedBy: 'coordinator',
      channels: ['frontend'],
    });

    const uiCtx = {
      workspaceRoot: tempDir,
      sessionId: 's_wait',
      taskId: 'sub_ui_1',
      agentAlias: 'ui-1',
      swarmBoardService: board,
    };

    // Unmentioned message in #main when mentions_only=true -> should park
    const m1 = board.postMessage({
      sessionId: 's_wait',
      sender: 'coordinator',
      channel: 'main',
      content: 'General status update without mentions',
    });

    const parkRes = await waitTool.execute(
      { since: 0, mentions_only: true, reason: 'Waiting for @ui-1 or @#frontend' },
      uiCtx,
    );
    expect(parkRes.isError).toBeFalsy();
    const parkJson = JSON.parse(parkRes.output);
    expect(parkJson.status).toBe('parked');
    expect(board.resolveMember('s_wait', 'ui-1')?.waitingSinceSeq).toBe(0);
    expect(board.resolveMember('s_wait', 'ui-1')?.waitMentionsOnly).toBe(true);
    expect(board.resolveMember('s_wait', 'ui-1')?.waitReason).toBe(
      'Waiting for @ui-1 or @#frontend',
    );

    // Unmentioned message with mentions_only=false -> returns m1 immediately and clears wait state
    const unparkAllRes = await waitTool.execute({ since: 0, mentions_only: false }, uiCtx);
    const unparkAllJson = JSON.parse(unparkAllRes.output);
    expect(unparkAllJson.status).toBe('messages_available');
    expect(unparkAllJson.messages.map((m: SwarmMessage) => m.seq)).toEqual([m1.seq]);
    expect(board.resolveMember('s_wait', 'ui-1')?.waitingSinceSeq).toBeUndefined();

    // Group-prefix @ui or @#frontend wakes mentions_only=true
    const m2 = board.postMessage({
      sessionId: 's_wait',
      sender: 'coordinator',
      channel: 'frontend',
      content: 'Hey @#frontend please check layout',
    });
    const matchRes = await waitTool.execute({ since: m1.seq, mentions_only: true }, uiCtx);
    const matchJson = JSON.parse(matchRes.output);
    expect(matchJson.status).toBe('messages_available');
    expect(matchJson.messages.map((m: SwarmMessage) => m.seq)).toEqual([m2.seq]);

    board.dispose();
  });

  it('SwarmTool supports models, model switching, channel ops, plan, and autoMergeWorktree default false', async () => {
    const board = new SwarmBoardService();
    const mgr = new SubagentManager({ workspaceRoot: tempDir });
    const tool = new SwarmTool();

    const mockQuota: ModelQuotaResponse = {
      provider: 'antigravity',
      updatedAt: Date.now(),
      pools: [
        {
          id: 'gemini',
          name: 'Gemini Pool',
          isShared: true,
          items: [
            { name: 'gemini-3.8-flash', limitType: 'five_hour', remainingPercent: 95 },
            { name: 'gemini-3.8-pro', limitType: 'five_hour', remainingPercent: 0 },
          ],
        },
      ],
    };

    const coordCtx = {
      workspaceRoot: tempDir,
      sessionId: 's_swarm_tools',
      taskId: 'coord_1',
      subagentManager: mgr,
      swarmBoardService: board,
      getAvailableModelsWithQuota: async () => mockQuota,
    };

    // 1. models action
    const modelsRes = await tool.execute({ action: 'models' }, coordCtx);
    expect(modelsRes.isError).toBeFalsy();
    expect(modelsRes.output).toContain('gemini-3.8-flash');
    expect(modelsRes.output).toContain('95% remaining');

    // 2. channel action
    const chCreate = await tool.execute(
      { action: 'channel', op: 'create', channel: 'design', topic: 'UI specs' },
      coordCtx,
    );
    expect(chCreate.isError).toBeFalsy();
    const chList = await tool.execute({ action: 'channel', op: 'list' }, coordCtx);
    expect(JSON.parse(chList.output).map((c: { name: string }) => c.name)).toContain('design');

    // 3. plan action (coordinator allowed, worker rejected)
    const planPayload: SwarmPlanOverview = {
      goal: { title: 'Wave 2', line: 'Complete advanced swarm' },
      tasks: { w1: 'in_progress' },
      threads: [{ id: 't1', title: 'Core', goal: 'Build', tasks: ['w1'] }],
      updatedAt: 1000,
    };
    const badPlan = await tool.execute(
      { action: 'plan', plan: planPayload },
      { ...coordCtx, agentAlias: 'worker-1' },
    );
    expect(badPlan.isError).toBe(true);
    const okPlan = await tool.execute({ action: 'plan', plan: planPayload }, coordCtx);
    expect(okPlan.isError).toBeFalsy();
    expect(board.getBoardState('s_swarm_tools').plan?.goal.title).toBe('Wave 2');

    // 4. add defaults autoMergeWorktree to false & captures spawnParams
    let capturedAutoMerge: boolean | undefined;
    const origSpawn = mgr.spawnSubagents.bind(mgr);
    mgr.spawnSubagents = (list) => {
      capturedAutoMerge = list[0]?.autoMergeWorktree;
      return origSpawn(
        list.map((item) => ({
          ...item,
          customProvider: new MockProvider({
            script: [
              { text: 'Round 1 done.' },
              { text: 'Resumed on new model.' },
            ],
          }),
        })),
      );
    };

    const addRes = await tool.execute(
      {
        action: 'add',
        name: 'worker',
        brief: 'Run analysis',
        model: 'gemini-3.8-pro',
        channels: ['design'],
      },
      coordCtx,
    );
    expect(addRes.isError).toBeFalsy();
    expect(capturedAutoMerge).toBe(false);

    const added = JSON.parse(addRes.output) as Array<{ name: string; subagentId: string }>;
    const workerId = added[0]!.subagentId;
    await mgr.waitForSubagents([workerId], 's_swarm_tools');

    // Attach mock acpSession on instance to verify acpSession.setModel is called
    const inst = mgr.getInstance(workerId)!;
    const acpSetModelCalls: string[] = [];
    (inst as unknown as { acpSession: { setModel: (m: string) => void } }).acpSession = {
      setModel: (m: string) => acpSetModelCalls.push(m),
    };

    // 5. model switch action -> updates instance.model, acpSession, board, posts message, resumes
    const switchRes = await tool.execute(
      { action: 'model', name: 'worker', model: 'gemini-3.8-flash' },
      coordCtx,
    );
    expect(switchRes.isError).toBeFalsy();
    expect(inst.model).toBe('gemini-3.8-flash');
    expect(inst.getInfo().model).toBe('gemini-3.8-flash');
    expect(acpSetModelCalls).toEqual(['gemini-3.8-flash']);
    expect(board.resolveMember('s_swarm_tools', 'worker')?.model).toBe('gemini-3.8-flash');

    await mgr.waitForSubagents([workerId], 's_swarm_tools');
    expect(inst.getMessages().some((m) => m.content.includes('Resumed on new model.'))).toBe(true);

    mgr.clearSessionSubagents('s_swarm_tools');
    board.dispose();
  });
});

describe('Wave 2 Engine Routing, Quota Recovery & SwarmStallMonitor', () => {
  const tempDir = path.resolve('temp_test_swarm_engine_workspace');

  beforeAll(async () => {
    await fs.mkdir(tempDir, { recursive: true });
  });

  afterAll(async () => {
    await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('routes group-prefix @mention, @#channel, and mentions_only=false parked workers via Engine', async () => {
    const engine = new AgentCoreEngine({
      workspaceRoot: tempDir,
      autoApprove: true,
      autoTestEnabled: false,
      gitCheckpointEnabled: false,
      subagentsEnabled: true,
    });

    try {
      expect(engine.getSkillRegistry().getSkill('swarm')).toBeDefined();

      const coordProvider = new MockProvider({
        script: [
          { text: 'Coordinator ready.' },
          { text: 'Noted worker-1.' },
          { text: 'Noted worker-2.' },
          { text: 'Noted watcher.' },
        ],
      });
      await engine.startTask('Start swarm', {
        sessionId: 'sess_routing',
        customProvider: coordProvider,
      });

      const subMgr = (engine as unknown as { subagentManager: SubagentManager }).subagentManager;
      const board = engine.getSwarmBoardService();

      const w1Provider = new MockProvider({
        script: [
          { text: 'worker-1 init' },
          { text: 'worker-1 woke by group @worker' },
        ],
      });
      const w2Provider = new MockProvider({
        script: [
          { text: 'worker-2 init' },
          { text: 'worker-2 woke by group @worker' },
        ],
      });
      const watcherProvider = new MockProvider({
        script: [
          { text: 'watcher init' },
          { text: 'watcher woke on mentions_only=false' },
        ],
      });

      const spawned = await subMgr.spawnSubagents([
        {
          typeName: 'self',
          role: 'worker-1',
          alias: 'worker-1',
          prompt: 'Init 1',
          sessionId: 'sess_routing',
          parentId: 'root',
          background: true,
          swarmEnabled: true,
          swarmBoardService: board,
          customProvider: w1Provider,
        },
        {
          typeName: 'self',
          role: 'worker-2',
          alias: 'worker-2',
          prompt: 'Init 2',
          sessionId: 'sess_routing',
          parentId: 'root',
          background: true,
          swarmEnabled: true,
          swarmBoardService: board,
          customProvider: w2Provider,
        },
        {
          typeName: 'self',
          role: 'watcher',
          alias: 'watcher',
          prompt: 'Watch #alerts',
          sessionId: 'sess_routing',
          parentId: 'root',
          background: true,
          swarmEnabled: true,
          swarmBoardService: board,
          customProvider: watcherProvider,
        },
      ]);

      board.registerMember('sess_routing', {
        name: 'worker-1',
        subagentId: spawned[0]!.id,
        role: 'worker-1',
        typeName: 'self',
        status: spawned[0]!.status,
        addedBy: 'coordinator',
        channels: ['dev'],
      });
      board.registerMember('sess_routing', {
        name: 'worker-2',
        subagentId: spawned[1]!.id,
        role: 'worker-2',
        typeName: 'self',
        status: spawned[1]!.status,
        addedBy: 'coordinator',
      });
      board.registerMember('sess_routing', {
        name: 'watcher',
        subagentId: spawned[2]!.id,
        role: 'watcher',
        typeName: 'self',
        status: spawned[2]!.status,
        addedBy: 'coordinator',
        channels: ['alerts'],
      });

      await subMgr.waitForSubagents(
        spawned.map((s) => s.id),
        'sess_routing',
      );

      // Park watcher with mentions_only: false at current headSeq
      const currentHead = board.getBoardState('sess_routing').headSeq;
      board.updateMemberWaitState('sess_routing', spawned[2]!.id, {
        waitingSinceSeq: currentHead,
        waitMentionsOnly: false,
        waitReason: 'monitoring alerts',
      });

      // Group-prefix @worker in #main wakes worker-1 and worker-2 (NOT watcher since watcher isn't in #main... wait: watcher IS subscribed to 'main'!)
      // Wait: let's test #alerts first so watcher wakes cleanly, or verify both!
      // Post to #alerts without mentions -> only watcher (mentions_only: false, subscribed to 'alerts') should wake!
      board.postMessage({
        sessionId: 'sess_routing',
        sender: 'coordinator',
        channel: 'alerts',
        content: 'New alert event recorded.',
      });

      await new Promise<void>((resolve, reject) => {
        const deadline = Date.now() + 3000;
        const tick = () => {
          const wInst = subMgr.getInstance(spawned[2]!.id);
          const woke = wInst
            ?.getMessages()
            .some((m) => m.content.includes('watcher woke on mentions_only=false'));
          if (woke && wInst?.getStatus() === 'completed') resolve();
          else if (Date.now() > deadline) reject(new Error('Watcher did not wake'));
          else setTimeout(tick, 20);
        };
        setTimeout(tick, 20);
      });
      expect(board.resolveMember('sess_routing', 'watcher')?.waitingSinceSeq).toBeUndefined();

      // Now post @worker -> wakes BOTH worker-1 and worker-2!
      board.postMessage({
        sessionId: 'sess_routing',
        sender: 'coordinator',
        channel: 'main',
        content: '@worker Please sync status.',
      });

      await new Promise<void>((resolve, reject) => {
        const deadline = Date.now() + 3000;
        const tick = () => {
          const i1 = subMgr.getInstance(spawned[0]!.id);
          const i2 = subMgr.getInstance(spawned[1]!.id);
          const ok1 = i1
            ?.getMessages()
            .some((m) => m.content.includes('worker-1 woke by group @worker'));
          const ok2 = i2
            ?.getMessages()
            .some((m) => m.content.includes('worker-2 woke by group @worker'));
          if (ok1 && ok2 && i1?.getStatus() === 'completed' && i2?.getStatus() === 'completed') {
            resolve();
          } else if (Date.now() > deadline) {
            reject(new Error('Group @worker did not wake both worker-1 and worker-2'));
          } else {
            setTimeout(tick, 20);
          }
        };
        setTimeout(tick, 20);
      });
    } finally {
      await engine.dispose();
    }
  });

  it('emits swarm:quota and posts [quota] on 429, and recovers via switchSwarmMemberModel', async () => {
    const engine = new AgentCoreEngine({
      workspaceRoot: tempDir,
      autoApprove: true,
      autoTestEnabled: false,
      gitCheckpointEnabled: false,
      subagentsEnabled: true,
    });

    try {
      const quotaEvents: Array<{ sessionId: string; memberName?: string; model?: string }> = [];
      engine.on('swarm:quota', (ev) => quotaEvents.push(ev));

      const subMgr = (engine as unknown as { subagentManager: SubagentManager }).subagentManager;
      // Fast retry config for test
      (subMgr as unknown as { maxRateLimitRetries: number }).maxRateLimitRetries = 0;

      const board = engine.getSwarmBoardService();

      let callCount = 0;
      const flakyProvider = new MockProvider({ script: [] });
      flakyProvider.streamCompletion = async () => {
        callCount++;
        if (callCount === 1) {
          throw new Error('HTTP 429 RESOURCE_EXHAUSTED: Quota exceeded for gemini-pro');
        }
        return { text: 'Recovered on fallback model!' };
      };

      const [res] = await subMgr.spawnSubagents([
        {
          typeName: 'self',
          role: 'quota-worker',
          alias: 'quota-worker',
          model: 'gemini-pro',
          prompt: 'Do heavy work',
          sessionId: 'sess_quota',
          parentId: 'root',
          background: true,
          swarmEnabled: true,
          swarmBoardService: board,
          customProvider: flakyProvider,
        },
      ]);

      board.registerMember('sess_quota', {
        name: 'quota-worker',
        subagentId: res.id,
        role: 'quota-worker',
        typeName: 'self',
        model: 'gemini-pro',
        status: res.status,
        addedBy: 'coordinator',
      });

      await subMgr.waitForSubagents([res.id], 'sess_quota');
      expect(subMgr.getInstance(res.id)?.getStatus()).toBe('error');
      expect(quotaEvents).toHaveLength(1);
      expect(quotaEvents[0]?.memberName).toBe('quota-worker');
      expect(quotaEvents[0]?.model).toBe('gemini-pro');

      const quotaMsgs = board
        .getMessages('sess_quota')
        .filter((m) => m.kind === 'quota');
      expect(quotaMsgs).toHaveLength(1);
      expect(quotaMsgs[0]?.content).toContain('[quota]');

      // Switch model via engine helper and verify worker resumes & completes
      const switchRes = await engine.switchSwarmMemberModel(
        'sess_quota',
        'quota-worker',
        'gemini-flash',
      );
      expect(switchRes.success).toBe(true);

      await new Promise<void>((resolve, reject) => {
        const deadline = Date.now() + 3000;
        const tick = () => {
          const inst = subMgr.getInstance(res.id);
          if (inst?.getStatus() === 'completed') resolve();
          else if (Date.now() > deadline) reject(new Error('Worker did not recover after model switch'));
          else setTimeout(tick, 20);
        };
        setTimeout(tick, 20);
      });

      expect(board.resolveMember('sess_quota', 'quota-worker')?.model).toBe('gemini-flash');
      expect(
        subMgr
          .getInstance(res.id)
          ?.getMessages()
          .some((m) => m.content.includes('Recovered on fallback model!')),
      ).toBe(true);
    } finally {
      await engine.dispose();
    }
  });

  it('SwarmStallMonitor fires when idle with inactive workers and disarms on coordinator [done] without @', async () => {
    const board = new SwarmBoardService();
    const mgr = new SubagentManager({ workspaceRoot: tempDir });
    const stallEvents: Array<{ sessionId: string; headSeq: number }> = [];

    const monitor = new SwarmStallMonitor({
      boardService: board,
      subagentManager: mgr,
      idleTimeoutMs: 60,
      onStall: (p) => stallEvents.push({ sessionId: p.sessionId, headSeq: p.headSeq }),
    });

    // Empty swarm -> does not fire
    monitor.recordActivity('s_stall');
    await new Promise((r) => setTimeout(r, 90));
    expect(stallEvents).toHaveLength(0);

    // Active running member -> does not fire
    board.registerMember('s_stall', {
      name: 'worker-1',
      subagentId: 'sub_s1',
      role: 'worker-1',
      typeName: 'coder',
      status: 'running',
      addedBy: 'coordinator',
    });
    monitor.recordActivity('s_stall');
    await new Promise((r) => setTimeout(r, 90));
    expect(stallEvents).toHaveLength(0);

    // Member completes and swarm goes idle -> fires stall!
    board.updateMemberStatus('s_stall', 'sub_s1', 'completed');
    board.postMessage({
      sessionId: 's_stall',
      sender: 'worker-1',
      content: 'Finished slice, waiting.',
    });
    monitor.recordActivity('s_stall');
    await new Promise((r) => setTimeout(r, 100));

    expect(stallEvents).toHaveLength(1);
    const stallMsgs = board.getMessages('s_stall').filter((m) => m.kind === 'stall');
    expect(stallMsgs).toHaveLength(1);
    expect(stallMsgs[0]?.content).toContain('[stall]');
    expect(stallMsgs[0]?.content).toContain('@coordinator');

    // Disarm stops further triggers
    monitor.disarm('s_stall');
    monitor.recordActivity('s_stall');
    await new Promise((r) => setTimeout(r, 90));
    expect(stallEvents).toHaveLength(1);

    // Verify Engine disarms on coordinator [done] without @, and NOT when [done] has @
    const engine = new AgentCoreEngine({
      workspaceRoot: tempDir,
      autoApprove: true,
      autoTestEnabled: false,
      gitCheckpointEnabled: false,
      swarmStallIdleTimeoutMs: 60,
    });
    const engineStalls: unknown[] = [];
    engine.on('swarm:stall', (p) => engineStalls.push(p));
    const engBoard = engine.getSwarmBoardService();
    engBoard.registerMember('s_eng_stall', {
      name: 'w1',
      subagentId: 'sub_es1',
      role: 'w1',
      typeName: 'coder',
      status: 'completed',
      addedBy: 'coordinator',
    });

    // Coordinator [done] WITH @w1 does NOT disarm
    engBoard.postMessage({
      sessionId: 's_eng_stall',
      sender: 'coordinator',
      content: '[done] @w1 please double check',
    });
    await new Promise((r) => setTimeout(r, 100));
    expect(engineStalls).toHaveLength(1);

    // Coordinator [done] WITHOUT @ DOES disarm
    engBoard.postMessage({
      sessionId: 's_eng_stall',
      sender: 'coordinator',
      content: '[done] All tasks finished.',
    });
    await new Promise((r) => setTimeout(r, 100));
    expect(engineStalls).toHaveLength(1);

    monitor.dispose();
    board.dispose();
    await engine.dispose();
  });
});

describe('Wave 2 Git Worktree share vs branch & toolAdapter', () => {
  it('copies dirty changes, deletions, and untracked non-ignored files in share mode but not branch mode', async () => {
    const repoDir = path.join(os.tmpdir(), `harni_share_branch_${Date.now()}`);
    await fs.mkdir(repoDir, { recursive: true });

    try {
      await execFileAsync('git', ['init'], { cwd: repoDir });
      await execFileAsync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir });
      await execFileAsync('git', ['config', 'user.name', 'Test User'], { cwd: repoDir });

      await fs.writeFile(path.join(repoDir, '.gitignore'), 'ignored.log\n', 'utf-8');
      await fs.writeFile(path.join(repoDir, 'tracked.txt'), 'original', 'utf-8');
      await fs.writeFile(path.join(repoDir, 'to_delete.txt'), 'delete me', 'utf-8');
      await execFileAsync('git', ['add', '.'], { cwd: repoDir });
      await execFileAsync('git', ['commit', '-m', 'Initial'], { cwd: repoDir });

      // Create uncommitted dirty edit, deletion, untracked file, and ignored file
      await fs.writeFile(path.join(repoDir, 'tracked.txt'), 'modified dirty', 'utf-8');
      await fs.rm(path.join(repoDir, 'to_delete.txt'));
      await fs.mkdir(path.join(repoDir, 'nested'), { recursive: true });
      await fs.writeFile(path.join(repoDir, 'nested', 'untracked.txt'), 'brand new', 'utf-8');
      await fs.writeFile(path.join(repoDir, 'ignored.log'), 'should not copy', 'utf-8');

      const gitService = new GitCheckpointService();

      const shareWt = await gitService.createWorktree(repoDir, 'sess_share', undefined, {
        mode: 'share',
      });
      expect(await fs.readFile(path.join(shareWt.worktreePath, 'tracked.txt'), 'utf-8')).toBe(
        'modified dirty',
      );
      expect(
        await fs
          .access(path.join(shareWt.worktreePath, 'to_delete.txt'))
          .then(() => true)
          .catch(() => false),
      ).toBe(false);
      expect(
        await fs.readFile(path.join(shareWt.worktreePath, 'nested', 'untracked.txt'), 'utf-8'),
      ).toBe('brand new');
      expect(
        await fs
          .access(path.join(shareWt.worktreePath, 'ignored.log'))
          .then(() => true)
          .catch(() => false),
      ).toBe(false);

      const branchWt = await gitService.createWorktree(repoDir, 'sess_branch', undefined, {
        mode: 'branch',
      });
      expect(await fs.readFile(path.join(branchWt.worktreePath, 'tracked.txt'), 'utf-8')).toBe(
        'original',
      );
      expect(
        await fs
          .access(path.join(branchWt.worktreePath, 'to_delete.txt'))
          .then(() => true)
          .catch(() => false),
      ).toBe(true);
      expect(
        await fs
          .access(path.join(branchWt.worktreePath, 'nested', 'untracked.txt'))
          .then(() => true)
          .catch(() => false),
      ).toBe(false);

      await gitService.discardWorktree(repoDir, 'sess_share');
      await gitService.discardWorktree(repoDir, 'sess_branch');
    } finally {
      await new Promise((r) => setTimeout(r, 150));
      try {
        await execFileAsync('git', ['worktree', 'prune'], { cwd: repoDir });
      } catch {
        // ignore
      }
      await fs.rm(repoDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  it('preserves share and branch workspace isolation in toolAdapter', () => {
    const shareNorm = normalizeToolArguments('invoke_subagent', {
      TypeName: 'coder',
      Role: 'Worker',
      Prompt: 'Edit',
      Workspace: 'share',
    });
    expect((shareNorm.subagents as Array<{ isolation?: string }>)[0]?.isolation).toBe('share');

    const branchNorm = normalizeToolArguments('invoke_subagent', {
      TypeName: 'coder',
      Role: 'Worker',
      Prompt: 'Edit',
      Workspace: 'branch',
    });
    expect((branchNorm.subagents as Array<{ isolation?: string }>)[0]?.isolation).toBe('branch');

    const swarmNorm = normalizeToolArguments('swarm', {
      Action: 'ADD',
      Name: 'w1',
      Brief: 'Work',
      Workspace: 'share',
    });
    expect(swarmNorm.action).toBe('add');
    expect(swarmNorm.workspace).toBe('share');
  });
});

describe('Engine-layer Swarm Wakeup Trimming', () => {
  const tempDir = path.resolve('temp_test_swarm_trim_workspace');

  beforeAll(async () => {
    await fs.mkdir(tempDir, { recursive: true });
  });

  afterAll(async () => {
    await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('(a) skips coordinator wakeup and does not dump result when Swarm member completes', async () => {
    const engine = new AgentCoreEngine({
      workspaceRoot: tempDir,
      autoApprove: true,
      autoTestEnabled: false,
      gitCheckpointEnabled: false,
      subagentsEnabled: true,
    });

    try {
      const wakeupQueued: Array<{ sessionId: string; source: string; summary: string }> = [];
      engine.on('wakeup:queued', (ev) => wakeupQueued.push(ev));

      const coordProvider = new MockProvider({
        script: [{ text: 'Coordinator idle.' }],
      });
      await engine.startTask('Init swarm', {
        sessionId: 'sess_trim_ok',
        customProvider: coordProvider,
      });

      const subMgr = (engine as unknown as { subagentManager: SubagentManager }).subagentManager;
      const board = engine.getSwarmBoardService();

      const workerProvider = new MockProvider({
        script: [{ text: 'RAW_SWARM_SECRET_OUTPUT' }],
      });
      const [spawned] = await subMgr.spawnSubagents([
        {
          typeName: 'self',
          role: 'swarm-worker',
          alias: 'swarm-worker',
          prompt: 'Do work quietly',
          sessionId: 'sess_trim_ok',
          parentId: 'root',
          background: true,
          swarmEnabled: true,
          swarmBoardService: board,
          customProvider: workerProvider,
        },
      ]);

      board.registerMember('sess_trim_ok', {
        name: 'swarm-worker',
        subagentId: spawned.id,
        role: 'swarm-worker',
        typeName: 'self',
        status: spawned.status,
        addedBy: 'coordinator',
      });

      await subMgr.waitForSubagents([spawned.id], 'sess_trim_ok');
      await new Promise((r) => setTimeout(r, 80));

      expect(wakeupQueued).toHaveLength(0);
      const coordMessages = engine.getTaskState('sess_trim_ok')?.messages ?? [];
      expect(coordMessages.some((m) => m.content.includes('RAW_SWARM_SECRET_OUTPUT'))).toBe(false);
      expect(
        coordMessages.some((m) => m.content.includes('[SYSTEM_NOTIFICATION — Reactive Wakeup]')),
      ).toBe(false);
    } finally {
      await engine.dispose();
    }
  });

  it('(b) enqueues concise error wakeup when Swarm member fails with error', async () => {
    const engine = new AgentCoreEngine({
      workspaceRoot: tempDir,
      autoApprove: true,
      autoTestEnabled: false,
      gitCheckpointEnabled: false,
      subagentsEnabled: true,
    });

    try {
      const wakeupQueued: Array<{
        sessionId: string;
        source: string;
        sourceId?: string;
        summary: string;
      }> = [];
      engine.on('wakeup:queued', (ev) => wakeupQueued.push(ev));

      const coordProvider = new MockProvider({
        script: [
          { text: 'Coordinator ready.' },
          { text: 'Acknowledged worker error.' },
        ],
      });
      await engine.startTask('Init swarm error handling', {
        sessionId: 'sess_trim_err',
        customProvider: coordProvider,
      });

      const subMgr = (engine as unknown as { subagentManager: SubagentManager }).subagentManager;
      const board = engine.getSwarmBoardService();

      const failingProvider = new MockProvider({ script: [] });
      failingProvider.streamCompletion = async () => {
        throw new Error('Boom worker crash');
      };

      const [spawned] = await subMgr.spawnSubagents([
        {
          typeName: 'self',
          role: 'failing-worker',
          alias: 'failing-worker',
          prompt: 'Run failing task',
          sessionId: 'sess_trim_err',
          parentId: 'root',
          background: true,
          swarmEnabled: true,
          swarmBoardService: board,
          customProvider: failingProvider,
        },
      ]);

      board.registerMember('sess_trim_err', {
        name: 'failing-worker',
        subagentId: spawned.id,
        role: 'failing-worker',
        typeName: 'self',
        status: spawned.status,
        addedBy: 'coordinator',
      });

      await subMgr.waitForSubagents([spawned.id], 'sess_trim_err');
      await new Promise<void>((resolve, reject) => {
        const deadline = Date.now() + 3000;
        const tick = () => {
          const state = engine.getTaskState('sess_trim_err');
          const acked = state?.messages.some(
            (m) => m.role === 'assistant' && m.content.includes('Acknowledged worker error.'),
          );
          if (acked && state?.status === 'completed') resolve();
          else if (Date.now() > deadline) reject(new Error('Coordinator did not wake on swarm error'));
          else setTimeout(tick, 20);
        };
        setTimeout(tick, 20);
      });

      expect(wakeupQueued).toHaveLength(1);
      expect(wakeupQueued[0]).toMatchObject({
        sessionId: 'sess_trim_err',
        source: 'subagent',
        sourceId: spawned.id,
        summary: 'Swarm worker @failing-worker failed',
      });
      const coordMessages = engine.getTaskState('sess_trim_err')?.messages ?? [];
      expect(
        coordMessages.some(
          (m) =>
            m.role === 'user' &&
            m.content.includes('Swarm worker @failing-worker failed') &&
            m.content.includes('Boom worker crash'),
        ),
      ).toBe(true);
    } finally {
      await engine.dispose();
    }
  });

  it('(c) preserves non-Swarm background subagent completion wakeup with payload.result', async () => {
    const engine = new AgentCoreEngine({
      workspaceRoot: tempDir,
      autoApprove: true,
      autoTestEnabled: false,
      gitCheckpointEnabled: false,
      subagentsEnabled: true,
    });

    try {
      const wakeupQueued: Array<{
        sessionId: string;
        source: string;
        sourceId?: string;
        summary: string;
      }> = [];
      engine.on('wakeup:queued', (ev) => wakeupQueued.push(ev));

      const coordProvider = new MockProvider({
        script: [
          { text: 'Coordinator ready.' },
          { text: 'Synthesized non-swarm result.' },
        ],
      });
      await engine.startTask('Init non-swarm background task', {
        sessionId: 'sess_trim_nonswarm',
        customProvider: coordProvider,
      });

      const subMgr = (engine as unknown as { subagentManager: SubagentManager }).subagentManager;
      const bgProvider = new MockProvider({
        script: [{ text: 'NON_SWARM_BACKGROUND_RESULT' }],
      });

      const [spawned] = await subMgr.spawnSubagents([
        {
          typeName: 'self',
          role: 'researcher',
          prompt: 'Research topic',
          sessionId: 'sess_trim_nonswarm',
          parentId: 'root',
          background: true,
          customProvider: bgProvider,
        },
      ]);

      await subMgr.waitForSubagents([spawned.id], 'sess_trim_nonswarm');
      await new Promise<void>((resolve, reject) => {
        const deadline = Date.now() + 3000;
        const tick = () => {
          const state = engine.getTaskState('sess_trim_nonswarm');
          const acked = state?.messages.some(
            (m) => m.role === 'assistant' && m.content.includes('Synthesized non-swarm result.'),
          );
          if (acked && state?.status === 'completed') resolve();
          else if (Date.now() > deadline) reject(new Error('Coordinator did not wake on non-swarm subagent'));
          else setTimeout(tick, 20);
        };
        setTimeout(tick, 20);
      });

      expect(wakeupQueued).toHaveLength(1);
      expect(wakeupQueued[0]?.source).toBe('subagent');
      expect(wakeupQueued[0]?.summary).toContain(`Background subagent researcher (${spawned.id}) completed`);
      const coordMessages = engine.getTaskState('sess_trim_nonswarm')?.messages ?? [];
      expect(
        coordMessages.some(
          (m) => m.role === 'user' && m.content.includes('NON_SWARM_BACKGROUND_RESULT'),
        ),
      ).toBe(true);
    } finally {
      await engine.dispose();
    }
  });

  it('(d) truncates long (>600 chars) @coordinator Swarm board posts with seqs:[N] hint and channel/seq summary', async () => {
    const engine = new AgentCoreEngine({
      workspaceRoot: tempDir,
      autoApprove: true,
      autoTestEnabled: false,
      gitCheckpointEnabled: false,
      subagentsEnabled: true,
    });

    try {
      const wakeupQueued: Array<{
        sessionId: string;
        source: string;
        sourceId?: string;
        summary: string;
      }> = [];
      engine.on('wakeup:queued', (ev) => wakeupQueued.push(ev));

      const coordProvider = new MockProvider({
        script: [
          { text: 'Coordinator ready.' },
          { text: 'Read truncated notice.' },
        ],
      });
      await engine.startTask('Init swarm board truncation', {
        sessionId: 'sess_trim_trunc',
        customProvider: coordProvider,
      });

      const board = engine.getSwarmBoardService();
      board.createChannel('sess_trim_trunc', {
        name: 'backend',
        topic: 'API updates',
        createdBy: 'coordinator',
      });

      const longBody = `@coordinator ${'x'.repeat(700)} TAIL_MARKER_SHOULD_BE_TRUNCATED`;
      const posted = board.postMessage({
        sessionId: 'sess_trim_trunc',
        sender: 'worker-long',
        channel: 'backend',
        content: longBody,
      });

      await new Promise<void>((resolve, reject) => {
        const deadline = Date.now() + 3000;
        const tick = () => {
          const state = engine.getTaskState('sess_trim_trunc');
          const acked = state?.messages.some(
            (m) => m.role === 'assistant' && m.content.includes('Read truncated notice.'),
          );
          if (acked && state?.status === 'completed') resolve();
          else if (Date.now() > deadline) reject(new Error('Coordinator did not wake on long @coordinator post'));
          else setTimeout(tick, 20);
        };
        setTimeout(tick, 20);
      });

      expect(wakeupQueued).toHaveLength(1);
      expect(wakeupQueued[0]?.summary).toBe(
        `Swarm @coordinator mention #${posted.seq} in #backend from worker-long`,
      );

      const coordMessages = engine.getTaskState('sess_trim_trunc')?.messages ?? [];
      const wakeupMsg = coordMessages.find(
        (m) =>
          m.role === 'user' &&
          m.content.includes(`Swarm @coordinator mention #${posted.seq} in #backend from worker-long`),
      );
      expect(wakeupMsg).toBeDefined();
      expect(wakeupMsg!.content).toContain(
        `... (truncated; call swarm read with seqs:[${posted.seq}] for full content)`,
      );
      expect(wakeupMsg!.content).not.toContain('TAIL_MARKER_SHOULD_BE_TRUNCATED');
    } finally {
      await engine.dispose();
    }
  });
});

describe('Phase 3 Track A Swarm Deadlock, Channel Permissions & Cleanup', () => {
  let tempDir: string;

  beforeAll(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'harni-swarm-p3-'));
  });

  afterAll(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('enforces archived channel guards, member registration on subscribe, and SwarmTool channel permissions', async () => {
    const board = new SwarmBoardService();
    const tool = new SwarmTool();

    board.registerMember('s_perm', {
      name: 'worker-a',
      subagentId: 'sub_wa',
      role: 'worker-a',
      typeName: 'coder',
      status: 'running',
      addedBy: 'coordinator',
    });
    board.registerMember('s_perm', {
      name: 'worker-b',
      subagentId: 'sub_wb',
      role: 'worker-b',
      typeName: 'coder',
      status: 'running',
      addedBy: 'coordinator',
    });

    const coordCtx = {
      workspaceRoot: tempDir,
      sessionId: 's_perm',
      taskId: 'coord',
      swarmBoardService: board,
    };
    const workerACtx = { ...coordCtx, taskId: 'sub_wa', agentAlias: 'worker-a' };
    const workerBCtx = { ...coordCtx, taskId: 'sub_wb', agentAlias: 'worker-b' };

    // Unregistered member cannot subscribe
    expect(() => board.subscribeChannel('s_perm', 'api', 'ghost-member')).toThrow(/not registered/i);

    // Worker-a creates channel 'api'
    const createRes = await tool.execute(
      { action: 'channel', op: 'create', channel: 'api', topic: 'API work' },
      workerACtx,
    );
    expect(createRes.isError).toBeFalsy();

    // Worker-b cannot subscribe/unsubscribe worker-a, nor archive worker-a's channel
    const badSub = await tool.execute(
      { action: 'channel', op: 'subscribe', channel: 'api', name: 'worker-a' },
      workerBCtx,
    );
    expect(badSub.isError).toBe(true);

    const badUnsub = await tool.execute(
      { action: 'channel', op: 'unsubscribe', channel: 'api', name: 'worker-a' },
      workerBCtx,
    );
    expect(badUnsub.isError).toBe(true);

    const badArchive = await tool.execute(
      { action: 'channel', op: 'archive', channel: 'api' },
      workerBCtx,
    );
    expect(badArchive.isError).toBe(true);

    // Coordinator can subscribe worker-b and worker-a (creator) can archive
    const goodSub = await tool.execute(
      { action: 'channel', op: 'subscribe', channel: 'api', name: 'worker-b' },
      coordCtx,
    );
    expect(goodSub.isError).toBeFalsy();

    const goodArchive = await tool.execute(
      { action: 'channel', op: 'archive', channel: 'api' },
      workerACtx,
    );
    expect(goodArchive.isError).toBeFalsy();

    // Posting or subscribing to an archived channel throws on board and returns isError on SwarmTool
    expect(() =>
      board.postMessage({
        sessionId: 's_perm',
        sender: 'coordinator',
        channel: 'api',
        content: 'Should fail',
      }),
    ).toThrow(/archived/i);
    expect(() => board.subscribeChannel('s_perm', 'api', 'coordinator')).toThrow(/archived/i);

    const postArchivedRes = await tool.execute(
      { action: 'post', channel: 'api', message: 'Should fail via tool' },
      coordCtx,
    );
    expect(postArchivedRes.isError).toBe(true);

    const subArchivedRes = await tool.execute(
      { action: 'channel', op: 'subscribe', channel: 'api' },
      coordCtx,
    );
    expect(subArchivedRes.isError).toBe(true);

    board.dispose();
  });

  it('wakes Coordinator parked with swarm_wait(mentions_only=false), scopes @all to channel subscribers, and cleans up StallMonitor & Scheduler on resetSession', async () => {
    const engine = new AgentCoreEngine({
      workspaceRoot: tempDir,
      autoApprove: true,
      autoTestEnabled: false,
      gitCheckpointEnabled: false,
      subagentsEnabled: true,
    });

    try {
      const coordProvider = new MockProvider({
        script: [
          { text: 'Coordinator parked.' },
          { text: 'Coordinator woke without @mention.' },
        ],
      });
      await engine.startTask('Start swarm coordination', {
        sessionId: 'sess_coord_wait',
        customProvider: coordProvider,
      });

      const board = engine.getSwarmBoardService();
      const waitTool = new SwarmWaitTool();

      // Coordinator calls swarm_wait with mentions_only: false
      const parkRes = await waitTool.execute(
        { since: 0, mentions_only: false, reason: 'Waiting for any update' },
        {
          workspaceRoot: tempDir,
          sessionId: 'sess_coord_wait',
          taskId: 'coord_root',
          swarmBoardService: board,
        },
      );
      expect(JSON.parse(parkRes.output).status).toBe('parked');
      expect(board.getCoordinatorWaitState('sess_coord_wait')).toEqual({
        waitingSinceSeq: 0,
        mentionsOnly: false,
        channels: ['main'],
      });

      // Worker posts without @coordinator in #main -> Coordinator wakes and wait state clears
      board.postMessage({
        sessionId: 'sess_coord_wait',
        sender: 'worker-1',
        channel: 'main',
        content: 'Finished task A without explicit mention.',
      });

      await new Promise<void>((resolve, reject) => {
        const deadline = Date.now() + 3000;
        const tick = () => {
          const state = engine.getTaskState('sess_coord_wait');
          const woke = state?.messages.some(
            (m) => m.role === 'assistant' && m.content.includes('Coordinator woke without @mention.'),
          );
          if (woke && state?.status === 'completed') resolve();
          else if (Date.now() > deadline) reject(new Error('Coordinator did not wake on mentions_only=false'));
          else setTimeout(tick, 20);
        };
        setTimeout(tick, 20);
      });
      expect(board.getCoordinatorWaitState('sess_coord_wait')).toBeUndefined();

      // @all channel scoping: worker-backend is subscribed to #backend, worker-frontend is only on #main/#frontend
      const subMgr = (engine as unknown as { subagentManager: SubagentManager }).subagentManager;
      const backendProvider = new MockProvider({
        script: [{ text: 'backend init' }, { text: 'backend received @all' }],
      });
      const frontendProvider = new MockProvider({
        script: [{ text: 'frontend init' }, { text: 'frontend SHOULD NOT WAKE' }],
      });

      const spawned = await subMgr.spawnSubagents([
        {
          typeName: 'self',
          role: 'worker-backend',
          alias: 'worker-backend',
          prompt: 'Init backend',
          sessionId: 'sess_coord_wait',
          parentId: 'root',
          background: true,
          swarmEnabled: true,
          swarmBoardService: board,
          customProvider: backendProvider,
        },
        {
          typeName: 'self',
          role: 'worker-frontend',
          alias: 'worker-frontend',
          prompt: 'Init frontend',
          sessionId: 'sess_coord_wait',
          parentId: 'root',
          background: true,
          swarmEnabled: true,
          swarmBoardService: board,
          customProvider: frontendProvider,
        },
      ]);

      board.createChannel('sess_coord_wait', { name: 'backend', createdBy: 'coordinator' });
      board.createChannel('sess_coord_wait', { name: 'frontend', createdBy: 'coordinator' });
      board.registerMember('sess_coord_wait', {
        name: 'worker-backend',
        subagentId: spawned[0]!.id,
        role: 'worker-backend',
        typeName: 'self',
        status: spawned[0]!.status,
        addedBy: 'coordinator',
        channels: ['backend'],
      });
      board.registerMember('sess_coord_wait', {
        name: 'worker-frontend',
        subagentId: spawned[1]!.id,
        role: 'worker-frontend',
        typeName: 'self',
        status: spawned[1]!.status,
        addedBy: 'coordinator',
        channels: ['frontend'],
      });
      await subMgr.waitForSubagents(spawned.map((s) => s.id), 'sess_coord_wait');

      board.postMessage({
        sessionId: 'sess_coord_wait',
        sender: 'coordinator',
        channel: 'backend',
        content: '@all Please run backend checks.',
      });

      await new Promise<void>((resolve, reject) => {
        const deadline = Date.now() + 3000;
        const tick = () => {
          const bInst = subMgr.getInstance(spawned[0]!.id);
          const woke = bInst
            ?.getMessages()
            .some((m) => m.content.includes('backend received @all'));
          if (woke && bInst?.getStatus() === 'completed') resolve();
          else if (Date.now() > deadline) reject(new Error('worker-backend did not receive @all in #backend'));
          else setTimeout(tick, 20);
        };
        setTimeout(tick, 20);
      });
      // Give event loop a brief tick to verify worker-frontend stayed untouched
      await new Promise((r) => setTimeout(r, 80));
      const fInst = subMgr.getInstance(spawned[1]!.id);
      expect(fInst?.getMessages().some((m) => m.content.includes('frontend SHOULD NOT WAKE'))).toBe(false);

      // Verify SwarmStallMonitor clearSession & clearAll via resetSession
      const stallMonitor = (engine as unknown as { stallMonitor: SwarmStallMonitor }).stallMonitor;
      stallMonitor.disarm('sess_coord_wait');
      engine.resetSession('sess_coord_wait');
      // After clearSession, disarmedSessions entry is cleared so recordActivity arms again without needing rearm()
      expect(
        (stallMonitor as unknown as { disarmedSessions: Set<string> }).disarmedSessions.has('sess_coord_wait'),
      ).toBe(false);

      // Schedule a daemon cron on an orphan session, then call resetSession() with no args
      engine.getSchedulerService().createCron({
        sessionId: 'sess_orphan_daemon',
        cronExpression: '0 * * * *',
        prompt: 'Orphan daemon',
        isDaemon: true,
      });
      stallMonitor.recordActivity('sess_orphan_daemon');
      engine.resetSession();

      expect(engine.getSchedulerService().listSchedules()).toHaveLength(0);
      expect((stallMonitor as unknown as { timers: Map<string, NodeJS.Timeout> }).timers.size).toBe(0);
      expect(
        (stallMonitor as unknown as { lastActivityAt: Map<string, number> }).lastActivityAt.size,
      ).toBe(0);
    } finally {
      await engine.dispose();
    }
  });
});
