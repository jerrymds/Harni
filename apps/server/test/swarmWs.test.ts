import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { WebSocket } from 'ws';
import type { ClientMessage, ServerMessage, SwarmPlanOverview } from '@harni/types';
import { createApp } from '../src/server.js';
import type { AppInstance } from '../src/types/server.js';

describe('Server Swarm WebSocket & REST Routes', () => {
  const tempDir = path.resolve('temp_server_test_swarm_ws');
  let app: AppInstance;
  let port: number;

  beforeAll(async () => {
    await fs.mkdir(tempDir, { recursive: true });
    app = createApp({
      port: 0,
      workspaceRoot: tempDir,
      dbPath: path.join(tempDir, 'harni-swarm-test.db'),
    });
    port = await app.start();
  });

  afterAll(async () => {
    if (app) await app.stop();
    await new Promise((r) => setTimeout(r, 200));
    try {
      await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
    } catch {}
  });

  async function connectAndSubscribe(sessionId: string): Promise<{
    ws: WebSocket;
    messages: ServerMessage[];
  }> {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    await new Promise<void>((resolve, reject) => {
      ws.on('open', () => resolve());
      ws.on('error', (err) => reject(err));
    });
    const messages: ServerMessage[] = [];
    ws.on('message', (raw) => {
      try {
        messages.push(JSON.parse(raw.toString()) as ServerMessage);
      } catch {}
    });
    ws.send(JSON.stringify({ type: 'session:subscribe', payload: { sessionId } } satisfies ClientMessage));
    await new Promise((r) => setTimeout(r, 80));
    return { ws, messages };
  }

  it('activates Swarm Coordinator mode for leading /swarm prompts and leaves other prompts unchanged', async () => {
    const { ws } = await connectAndSubscribe('sess_slash_swarm');
    const startTaskSpy = vi.spyOn(app.engine, 'startTask').mockImplementation(async () => {});

    try {
      // 1. Case-insensitive /SWARM with task and subagentsEnabled explicitly false -> forced true + directive
      ws.send(
        JSON.stringify({
          type: 'user:prompt',
          payload: {
            sessionId: 'sess_slash_swarm',
            prompt: '  /SWARM build real-time dashboard  ',
            subagentsEnabled: false,
          },
        } satisfies ClientMessage),
      );

      await vi.waitFor(() => {
        expect(startTaskSpy).toHaveBeenCalledTimes(1);
      });

      const [firstPrompt, firstOpts] = startTaskSpy.mock.calls[0]!;
      expect(firstOpts?.subagentsEnabled).toBe(true);
      expect(firstPrompt).toContain('[SWARM COORDINATOR MODE]');
      expect(firstPrompt).toContain('build real-time dashboard');

      // 2. Bare /swarm without task body -> still activates Swarm Coordinator mode
      startTaskSpy.mockClear();
      ws.send(
        JSON.stringify({
          type: 'user:prompt',
          payload: {
            sessionId: 'sess_slash_swarm',
            prompt: '/swarm',
          },
        } satisfies ClientMessage),
      );

      await vi.waitFor(() => {
        expect(startTaskSpy).toHaveBeenCalledTimes(1);
      });
      const [secondPrompt, secondOpts] = startTaskSpy.mock.calls[0]!;
      expect(secondOpts?.subagentsEnabled).toBe(true);
      expect(secondPrompt).toContain('[SWARM COORDINATOR MODE]');

      // 3. Similar prefix (/swarms) or mid-prompt /swarm should NOT trigger /swarm override
      startTaskSpy.mockClear();
      ws.send(
        JSON.stringify({
          type: 'user:prompt',
          payload: {
            sessionId: 'sess_slash_swarm',
            prompt: '/swarms should not trigger',
            subagentsEnabled: false,
          },
        } satisfies ClientMessage),
      );

      await vi.waitFor(() => {
        expect(startTaskSpy).toHaveBeenCalledTimes(1);
      });
      const [thirdPrompt, thirdOpts] = startTaskSpy.mock.calls[0]!;
      expect(thirdOpts?.subagentsEnabled).toBe(false);
      expect(thirdPrompt).toBe('/swarms should not trigger');
    } finally {
      startTaskSpy.mockRestore();
      ws.close();
    }
  });

  it('forwards swarm:quota and swarm:stall engine events only to subscribed session clients', async () => {
    const sessA = await connectAndSubscribe('sess_swarm_a');
    const sessB = await connectAndSubscribe('sess_swarm_b');

    try {
      app.engine.emitEvent('swarm:quota', {
        sessionId: 'sess_swarm_a',
        memberName: 'worker-1',
        subagentId: 'sub_w1',
        model: 'gemini-3.7-pro',
        message: '429 rate limit exceeded',
        timestamp: 1000,
      });

      app.engine.emitEvent('swarm:stall', {
        sessionId: 'sess_swarm_a',
        idleMs: 120_000,
        headSeq: 4,
        message: 'No worker activity detected',
        timestamp: 2000,
      });

      await vi.waitFor(() => {
        expect(sessA.messages.some((m) => m.type === 'swarm:quota')).toBe(true);
        expect(sessA.messages.some((m) => m.type === 'swarm:stall')).toBe(true);
      });

      const quotaMsg = sessA.messages.find((m) => m.type === 'swarm:quota');
      const stallMsg = sessA.messages.find((m) => m.type === 'swarm:stall');
      expect((quotaMsg?.payload as any).memberName).toBe('worker-1');
      expect((stallMsg?.payload as any).headSeq).toBe(4);

      expect(sessB.messages.some((m) => m.type === 'swarm:quota')).toBe(false);
      expect(sessB.messages.some((m) => m.type === 'swarm:stall')).toBe(false);
    } finally {
      sessA.ws.close();
      sessB.ws.close();
    }
  });

  it('handles swarm:post, swarm:model, swarm:worktree, and swarm:plan WebSocket client events', async () => {
    const sessionId = 'sess_swarm_ws_actions';
    const { ws, messages } = await connectAndSubscribe(sessionId);

    const switchSpy = vi
      .spyOn(app.engine, 'switchSwarmMemberModel')
      .mockResolvedValue({
        success: true,
        subagentId: 'sub_1',
        model: 'claude-3-7-sonnet',
        message: 'Model switched',
      });
    const worktreeSpy = vi
      .spyOn(app.engine, 'manageSwarmWorktree')
      .mockResolvedValue({
        success: true,
        message: 'Merged cleanly',
      });

    try {
      // 1. swarm:post -> posts user swarm message and emits swarm:message / swarm:updated
      ws.send(
        JSON.stringify({
          type: 'swarm:post',
          payload: {
            sessionId,
            content: '@worker-1 please check logs',
            channel: 'ops',
          },
        } satisfies ClientMessage),
      );

      await vi.waitFor(() => {
        expect(
          messages.some(
            (m) =>
              m.type === 'swarm:message' &&
              (m.payload as any).sessionId === sessionId &&
              (m.payload as any).channel === 'ops',
          ),
        ).toBe(true);
      });

      // 2. swarm:model -> invokes switchSwarmMemberModel
      ws.send(
        JSON.stringify({
          type: 'swarm:model',
          payload: {
            sessionId,
            name: 'worker-1',
            model: 'claude-3-7-sonnet',
          },
        } satisfies ClientMessage),
      );

      await vi.waitFor(() => {
        expect(switchSpy).toHaveBeenCalledWith(sessionId, 'worker-1', 'claude-3-7-sonnet');
      });

      // 3. swarm:worktree -> invokes manageSwarmWorktree and refreshes tree on merge
      ws.send(
        JSON.stringify({
          type: 'swarm:worktree',
          payload: {
            sessionId,
            subagentId: 'sub_1',
            action: 'merge',
            commitMessage: 'Land worker-1 changes',
          },
        } satisfies ClientMessage),
      );

      await vi.waitFor(() => {
        expect(worktreeSpy).toHaveBeenCalledWith(
          sessionId,
          'sub_1',
          'merge',
          'Land worker-1 changes',
        );
      });

      // 4. swarm:plan -> invokes setSwarmPlan and broadcasts swarm:updated
      const plan: SwarmPlanOverview = {
        goal: { title: 'Ship Wave 3', line: 'Complete backend & tests' },
        tasks: { api: 'REST & WS' },
        threads: [{ id: 'backend', title: 'Backend', goal: 'Server', tasks: ['api'] }],
        updatedAt: Date.now(),
      };
      ws.send(
        JSON.stringify({
          type: 'swarm:plan',
          payload: { sessionId, plan },
        } satisfies ClientMessage),
      );

      await vi.waitFor(() => {
        const board = app.engine.getSwarmBoardService().getBoardState(sessionId);
        expect(board.plan?.goal.title).toBe('Ship Wave 3');
      });
    } finally {
      switchSpy.mockRestore();
      worktreeSpy.mockRestore();
      ws.close();
    }
  });

  it('serves /api/swarm/:sessionId GET and POST endpoints', async () => {
    const sessionId = 'sess_swarm_rest';

    // 1. POST /api/swarm/:sessionId/messages
    const postMsgRes = await fetch(`http://127.0.0.1:${port}/api/swarm/${sessionId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'Hello from REST', channel: 'backend' }),
    });
    expect(postMsgRes.status).toBe(200);
    const postMsgJson = (await postMsgRes.json()) as any;
    expect(postMsgJson.success).toBe(true);
    expect(postMsgJson.message.content).toBe('Hello from REST');
    expect(postMsgJson.message.channel).toBe('backend');

    // Validation failure for empty message
    const badMsgRes = await fetch(`http://127.0.0.1:${port}/api/swarm/${sessionId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: '   ' }),
    });
    expect(badMsgRes.status).toBe(400);

    // 2. GET /api/swarm/:sessionId
    const getRes = await fetch(`http://127.0.0.1:${port}/api/swarm/${sessionId}`);
    expect(getRes.status).toBe(200);
    const boardJson = (await getRes.json()) as any;
    expect(boardJson.sessionId).toBe(sessionId);
    expect(boardJson.messages.some((m: any) => m.content === 'Hello from REST')).toBe(true);

    // Verify DB persistence adapter was wired in createApp()
    const persisted = app.dbService.loadSwarmBoard(sessionId);
    expect(persisted).not.toBeNull();
    expect(persisted?.messages.some((m) => m.content === 'Hello from REST')).toBe(true);

    // 3. POST /api/swarm/:sessionId/model
    const switchSpy = vi
      .spyOn(app.engine, 'switchSwarmMemberModel')
      .mockResolvedValue({
        success: true,
        subagentId: 'sub_rest_1',
        model: 'gpt-5',
        message: 'Switched',
      });
    const modelRes = await fetch(`http://127.0.0.1:${port}/api/swarm/${sessionId}/model`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'worker-rest', model: 'gpt-5' }),
    });
    expect(modelRes.status).toBe(200);
    expect(switchSpy).toHaveBeenCalledWith(sessionId, 'worker-rest', 'gpt-5');
    switchSpy.mockRestore();

    // 4. POST /api/swarm/:sessionId/worktree
    const worktreeSpy = vi
      .spyOn(app.engine, 'manageSwarmWorktree')
      .mockResolvedValue({
        success: true,
        message: 'Discarded',
      });
    const wtRes = await fetch(`http://127.0.0.1:${port}/api/swarm/${sessionId}/worktree`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ subagentId: 'sub_rest_1', action: 'discard' }),
    });
    expect(wtRes.status).toBe(200);
    expect(worktreeSpy).toHaveBeenCalledWith(sessionId, 'sub_rest_1', 'discard', undefined);

    const badWtRes = await fetch(`http://127.0.0.1:${port}/api/swarm/${sessionId}/worktree`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ subagentId: 'sub_rest_1', action: 'invalid' }),
    });
    expect(badWtRes.status).toBe(400);
    worktreeSpy.mockRestore();
  });

  it('handles /api/swarm/:sessionId containing literal % characters without throwing URIError 500', async () => {
    const rawSessionId = 'sess%100_percent_test';
    const encodedSessionId = encodeURIComponent(rawSessionId);

    const postRes = await fetch(`http://127.0.0.1:${port}/api/swarm/${encodedSessionId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'Percent session message' }),
    });
    expect(postRes.status).toBe(200);

    const getRes = await fetch(`http://127.0.0.1:${port}/api/swarm/${encodedSessionId}`);
    expect(getRes.status).toBe(200);
    const boardJson = (await getRes.json()) as { sessionId: string; messages: Array<{ content: string }> };
    expect(boardJson.sessionId).toBe(rawSessionId);
    expect(boardJson.messages.some((m) => m.content === 'Percent session message')).toBe(true);
  });
});
