import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { WorkflowPlugin } from '@harni/types';
import { AgentCoreEngine, MockProvider, GitWorkspacePlugin } from '../src/index.js';

const execFileAsync = promisify(execFile);

describe('AgentCoreEngine Multi-turn Loop', () => {
  const tempTestDir = path.resolve('temp_test_engine_workspace');

  beforeAll(async () => {
    await fs.mkdir(tempTestDir, { recursive: true });
  });

  afterAll(async () => {
    await fs.rm(tempTestDir, { recursive: true, force: true });
  });

  it('runs multi-turn task loop and emits stream events', async () => {
    const engine = new AgentCoreEngine({
      workspaceRoot: tempTestDir,
    });

    const mockProvider = new MockProvider({
      script: [
        // Turn 1: Assistant decides to inspect and create a file
        {
          thought: 'I will write a greeting file.',
          text: 'Creating hello.txt now.',
          toolCalls: [
            {
              id: 'call_1',
              name: 'write_to_file',
              arguments: { path: 'hello.txt', content: 'Hello from Harni Agent!' },
            },
          ],
        },
        // Turn 2: Assistant finishes the task
        {
          thought: 'The file has been created. I am done.',
          text: 'I have finished creating hello.txt successfully.',
        },
      ],
    });

    let tokenEventsReceived = 0;
    let thinkingEventsReceived = 0;
    let toolResultEventsReceived = 0;
    let completedEventReceived = false;

    engine.on('chat:token', () => { tokenEventsReceived++; });
    engine.on('chat:thinking', () => { thinkingEventsReceived++; });
    engine.on('tool:result', () => { toolResultEventsReceived++; });
    engine.on('task:status', (ev) => {
      if (ev.status === 'completed') completedEventReceived = true;
    });

    await engine.startTask('Create a greeting file in workspace', {
      customProvider: mockProvider,
    });

    expect(tokenEventsReceived).toBeGreaterThan(0);
    expect(thinkingEventsReceived).toBeGreaterThan(0);
    expect(toolResultEventsReceived).toBe(1);
    expect(completedEventReceived).toBe(true);

    const createdHello = await fs.readFile(path.join(tempTestDir, 'hello.txt'), 'utf-8');
    expect(createdHello).toBe('Hello from Harni Agent!');
  });

  it('filters out subagent tools and orchestration prompt when subagentsEnabled is false', async () => {
    let capturedTools: string[] = [];
    let capturedSystemPrompt = '';

    const mockProvider = new MockProvider({
      script: [
        {
          thought: 'Done directly.',
          text: 'Finished without subagents.',
        },
      ],
    });

    const originalStream = mockProvider.streamCompletion.bind(mockProvider);
    mockProvider.streamCompletion = async (messages, systemPrompt, tools, onChunk) => {
      capturedTools = tools.map((t) => t.name);
      capturedSystemPrompt = systemPrompt;
      return originalStream(messages, systemPrompt, tools, onChunk);
    };

    const engine = new AgentCoreEngine({
      workspaceRoot: tempTestDir,
    });

    await engine.startTask('A task without subagents', {
      customProvider: mockProvider,
      subagentsEnabled: false,
    });

    expect(capturedTools).not.toContain('invoke_subagent');
    expect(capturedTools).not.toContain('send_message');
    expect(capturedTools).not.toContain('manage_subagents');
    expect(capturedTools).not.toContain('define_subagent');
    expect(capturedSystemPrompt).not.toContain('HIERARCHICAL MULTI-AGENT ORCHESTRATION');
  });

  it('includes subagent tools and orchestration prompt when subagentsEnabled is true', async () => {
    let capturedTools: string[] = [];
    let capturedSystemPrompt = '';

    const mockProvider = new MockProvider({
      script: [
        {
          thought: 'I can use subagents.',
          text: 'Multi-agent orchestration available.',
        },
      ],
    });

    const originalStream = mockProvider.streamCompletion.bind(mockProvider);
    mockProvider.streamCompletion = async (messages, systemPrompt, tools, onChunk) => {
      capturedTools = tools.map((t) => t.name);
      capturedSystemPrompt = systemPrompt;
      return originalStream(messages, systemPrompt, tools, onChunk);
    };

    const engine = new AgentCoreEngine({
      workspaceRoot: tempTestDir,
    });

    await engine.startTask('A task with subagents', {
      customProvider: mockProvider,
      subagentsEnabled: true,
    });

    expect(capturedTools).toContain('invoke_subagent');
    expect(capturedTools).toContain('send_message');
    expect(capturedTools).toContain('manage_subagents');
    expect(capturedTools).toContain('define_subagent');
    expect(capturedSystemPrompt).toContain('HIERARCHICAL MULTI-AGENT ORCHESTRATION');
  });

  it('intercepts tool call if model attempts invoke_subagent while subagents are disabled', async () => {
    let toolResultReceived: any = null;

    const mockProvider = new MockProvider({
      script: [
        {
          thought: 'I want to call a subagent anyway.',
          text: 'Spawning subagent.',
          toolCalls: [
            {
              id: 'call_sub_1',
              name: 'invoke_subagent',
              arguments: {
                subagents: [{ typeName: 'researcher', role: 'test', prompt: 'test' }],
              },
            },
          ],
        },
        {
          thought: 'Understood, subagents are disabled.',
          text: 'I will solve it directly myself.',
        },
      ],
    });

    const engine = new AgentCoreEngine({
      workspaceRoot: tempTestDir,
    });

    engine.on('tool:result', (ev) => {
      if (ev.toolCallId === 'call_sub_1') {
        toolResultReceived = ev;
      }
    });

    await engine.startTask('Test disabled subagent intercept', {
      customProvider: mockProvider,
      subagentsEnabled: false,
    });

    expect(toolResultReceived).toBeDefined();
    expect(toolResultReceived.isError).toBe(true);
    expect(toolResultReceived.output).toContain('disabled in settings');
  });

  it('startTask supersedes pendingQuestion and late old loop abort does not overwrite new task status', async () => {
    const engine = new AgentCoreEngine({
      workspaceRoot: tempTestDir,
      autoApprove: true,
      autoTestEnabled: false,
      gitCheckpointEnabled: false,
      experienceLearningEnabled: false,
    });

    const statuses: string[] = [];
    engine.on('task:status', (ev) => {
      if (ev.sessionId === 'sess_supersede_q') {
        statuses.push(ev.status);
      }
    });

    let questionAsked = false;
    engine.on('question:ask', (ev) => {
      if (ev.sessionId === 'sess_supersede_q') {
        questionAsked = true;
      }
    });

    const provider1 = new MockProvider({
      script: [
        {
          thought: 'Need user input.',
          text: 'Asking question...',
          toolCalls: [
            {
              id: 'call_q_old',
              name: 'ask_question',
              arguments: { question: 'Proceed?' },
            },
          ],
        },
        {
          text: 'Old task should never complete after supersede.',
        },
      ],
    });

    const p1 = engine.startTask('Old task', {
      sessionId: 'sess_supersede_q',
      customProvider: provider1,
    });

    // Wait until ask_question is active and waiting_user_input
    await vi.waitFor(() => {
      expect(questionAsked).toBe(true);
      expect(engine.getTaskState('sess_supersede_q')?.status).toBe('waiting_user_input');
    });

    // Simulate a slow/late provider2 or a superseded old loop that settles slightly later
    const statusesAfterSupersedeStart: string[] = [];
    const listener = (ev: { sessionId?: string; status: string }) => {
      if (ev.sessionId === 'sess_supersede_q') {
        statusesAfterSupersedeStart.push(ev.status);
      }
    };
    engine.on('task:status', listener);

    const provider2 = new MockProvider({
      script: [
        {
          thought: 'New task runs cleanly.',
          text: 'Completed new task.',
          latencyMs: 30,
        },
      ],
    });

    const p2 = engine.startTask('New task', {
      sessionId: 'sess_supersede_q',
      customProvider: provider2,
    });

    await Promise.all([p1, p2]);
    engine.off('task:status', listener);

    expect(engine.getTaskState('sess_supersede_q')?.status).toBe('completed');
    expect(statusesAfterSupersedeStart).not.toContain('cancelled');
  });

  it('prevents late rejection of superseded loop from overwriting new task completed status', async () => {
    const engine = new AgentCoreEngine({
      workspaceRoot: tempTestDir,
      autoApprove: true,
      autoTestEnabled: false,
      gitCheckpointEnabled: false,
      experienceLearningEnabled: false,
    });

    let rejectOldStream!: (err: Error) => void;
    let oldStreamStarted = false;
    const oldProvider = new MockProvider();
    oldProvider.streamCompletion = () => {
      oldStreamStarted = true;
      return new Promise((_, reject) => {
        rejectOldStream = reject;
      });
    };

    const p1 = engine.startTask('Slow old task', {
      sessionId: 'sess_late_abort',
      customProvider: oldProvider,
    });

    await vi.waitFor(() => {
      expect(oldStreamStarted).toBe(true);
    });

    const newEvents: string[] = [];
    engine.on('task:status', (ev) => {
      if (ev.sessionId === 'sess_late_abort') {
        newEvents.push(ev.status);
      }
    });

    const newProvider = new MockProvider({
      script: [{ text: 'Fast new task completed.' }],
    });

    await engine.startTask('Fast new task', {
      sessionId: 'sess_late_abort',
      customProvider: newProvider,
    });

    expect(engine.getTaskState('sess_late_abort')?.status).toBe('completed');

    // Now simulate old loop throwing an abort error AFTER the new task has already completed
    rejectOldStream(new Error('Late abort from old stream'));
    await p1;

    expect(engine.getTaskState('sess_late_abort')?.status).toBe('completed');
    expect(newEvents).not.toContain('cancelled');
    expect(newEvents).not.toContain('error');
  });

  it('askQuestion and requestToolApproval resolve immediately when AbortSignal aborts', async () => {
    const engine = new AgentCoreEngine({
      workspaceRoot: tempTestDir,
      autoApprove: false,
      autoTestEnabled: false,
      gitCheckpointEnabled: false,
      experienceLearningEnabled: false,
    });

    let capturedApprovalPromise: Promise<{ approved: boolean; feedback?: string }> | null = null;
    const probePlugin: WorkflowPlugin = {
      id: 'test.abort-probe',
      name: 'Abort Probe',
      description: 'Probes requestToolApproval abort handling',
      enabled: true,
      onTaskStart: (ctx) => {
        if (ctx.taskState?.prompt === 'test-approval-abort') {
          capturedApprovalPromise = ctx.requestToolApproval!({
            id: 'call_approval_abort',
            name: 'write_file',
            arguments: { path: 'x.txt', content: 'x' },
          });
        }
      },
    };
    engine.registerPlugin(probePlugin);

    const provider = new MockProvider({
      script: [
        {
          text: 'Waiting...',
          toolCalls: [
            {
              id: 'call_q_abort',
              name: 'ask_question',
              arguments: { question: 'Wait forever?' },
            },
          ],
        },
      ],
    });

    let qAsked = false;
    engine.on('question:ask', () => {
      qAsked = true;
    });

    const taskPromise = engine.startTask('test-approval-abort', {
      sessionId: 'sess_abort_signals',
      customProvider: provider,
    });

    await vi.waitFor(() => {
      expect(qAsked).toBe(true);
      expect(capturedApprovalPromise).not.toBeNull();
    });

    engine.cancelTask('sess_abort_signals');
    await taskPromise;

    const approvalRes = await capturedApprovalPromise!;
    expect(approvalRes.approved).toBe(false);
    expect(engine.getTaskState('sess_abort_signals')?.status).toBe('cancelled');
  });

  it('updates taskState.mode before GitWorkspacePlugin.onTaskStart and reuses existing worktree across turns', async () => {
    const repoDir = await fs.mkdtemp(path.join(os.tmpdir(), 'harni_wt_reuse_'));
    try {
      await execFileAsync('git', ['init'], { cwd: repoDir });
      await execFileAsync('git', ['config', 'user.email', 'harni-test@example.com'], { cwd: repoDir });
      await execFileAsync('git', ['config', 'user.name', 'Harni Test'], { cwd: repoDir });
      await fs.writeFile(path.join(repoDir, 'base.txt'), 'base', 'utf-8');
      await execFileAsync('git', ['add', 'base.txt'], { cwd: repoDir });
      await execFileAsync('git', ['commit', '-m', 'init'], { cwd: repoDir });

      const engine = new AgentCoreEngine({
        workspaceRoot: repoDir,
        autoApprove: true,
        autoTestEnabled: false,
        gitCheckpointEnabled: true,
        worktreeIsolationEnabled: false,
        experienceLearningEnabled: false,
      });

      const observedModesInPlugin: Array<{ mode?: string; prompt?: string }> = [];
      engine.registerPlugin({
        id: 'test.mode-observer',
        name: 'Mode Observer',
        description: 'Records taskState mode during onTaskStart',
        priority: 1,
        enabled: true,
        onTaskStart: (ctx) => {
          observedModesInPlugin.push({
            mode: ctx.taskState?.mode,
            prompt: ctx.taskState?.prompt,
          });
        },
      });

      const gitPlugin = engine
        .getPluginManager()
        .getPlugin<GitWorkspacePlugin>('harni.git-workspace')!;
      const gitCheckpointService = (engine as any).gitCheckpointService;
      const createWorktreeSpy = vi.spyOn(gitCheckpointService, 'createWorktree');

      // Turn 1: ask mode (GitWorkspacePlugin should skip creating checkpoint & worktree)
      await engine.startTask('Ask turn', {
        sessionId: 'sess_mode_wt',
        mode: 'ask',
        enableWorktree: true,
        enableCheckpoint: true,
        customProvider: new MockProvider({ script: [{ text: 'Answered.' }] }),
      });

      expect(observedModesInPlugin[0]).toEqual({ mode: 'ask', prompt: 'Ask turn' });
      expect(createWorktreeSpy).not.toHaveBeenCalled();
      expect(engine.getTaskState('sess_mode_wt')?.isWorktree).toBe(false);

      // Turn 2: switch to code mode with enableWorktree: true -> GitWorkspacePlugin sees mode === 'code' and creates worktree
      await engine.startTask('Code turn 1', {
        sessionId: 'sess_mode_wt',
        mode: 'code',
        enableWorktree: true,
        enableCheckpoint: true,
        customProvider: new MockProvider({
          script: [
            {
              text: 'Writing dirty.txt in worktree',
              toolCalls: [
                {
                  id: 'call_wt_1',
                  name: 'write_file',
                  arguments: { path: 'dirty.txt', content: 'unmerged turn 1 edit' },
                },
              ],
            },
            { text: 'Turn 2 done.' },
          ],
        }),
      });

      expect(observedModesInPlugin[1]).toEqual({ mode: 'code', prompt: 'Code turn 1' });
      expect(createWorktreeSpy).toHaveBeenCalledTimes(1);
      const stateAfterTurn2 = engine.getTaskState('sess_mode_wt');
      expect(stateAfterTurn2?.isWorktree).toBe(true);
      expect(stateAfterTurn2?.worktreePath).toBeTruthy();
      expect(stateAfterTurn2?.checkpointId).toBeTruthy();
      const wtPath = stateAfterTurn2!.worktreePath!;
      expect(await fs.readFile(path.join(wtPath, 'dirty.txt'), 'utf-8')).toBe('unmerged turn 1 edit');

      // Turn 3: another code turn with enableWorktree: true -> MUST reuse existing worktree and preserve dirty.txt
      await engine.startTask('Code turn 2', {
        sessionId: 'sess_mode_wt',
        mode: 'code',
        enableWorktree: true,
        enableCheckpoint: true,
        customProvider: new MockProvider({ script: [{ text: 'Turn 3 done.' }] }),
      });

      expect(createWorktreeSpy).toHaveBeenCalledTimes(1);
      expect(engine.getTaskState('sess_mode_wt')?.isWorktree).toBe(true);
      expect(engine.getTaskState('sess_mode_wt')?.worktreePath).toBe(wtPath);
      expect(await fs.readFile(path.join(wtPath, 'dirty.txt'), 'utf-8')).toBe('unmerged turn 1 edit');

      // Ensure gitPlugin reference stays valid
      expect(gitPlugin).toBeDefined();
      await engine.dispose();
    } finally {
      try {
        await execFileAsync('git', ['worktree', 'prune'], { cwd: repoDir });
      } catch {
        // ignore
      }
      await fs.rm(repoDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  it('compactSession compacts provided history on a cold session and emits task:state', async () => {
    const engine = new AgentCoreEngine({
      workspaceRoot: tempTestDir,
    });

    const emittedStates: Array<{ sessionId?: string; count: number; totalTokens: number }> = [];
    engine.on('task:state', (state) => {
      emittedStates.push({
        sessionId: state.sessionId,
        count: state.messages.length,
        totalTokens: state.tokenUsage.totalTokens,
      });
    });

    const history = Array.from({ length: 10 }, (_, idx) => ({
      id: `msg_${idx}`,
      role: (idx % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
      content: `Message content ${idx} ${'x'.repeat(80)}`,
      timestamp: idx + 1,
    }));

    const stats = engine.compactSession('sess_compact_cold', history);
    expect(stats.beforeCount).toBe(10);
    expect(stats.afterCount).toBe(7); // initial + 6 recent
    expect(stats.prunedCount).toBe(3);
    expect(stats.afterTokens).toBeLessThan(stats.beforeTokens);

    expect(emittedStates.length).toBe(1);
    expect(emittedStates[0]).toMatchObject({
      sessionId: 'sess_compact_cold',
      count: 7,
    });
    expect(emittedStates[0]!.totalTokens).toBe(stats.afterTokens);

    await engine.dispose();
  });

  it('compactSession is a safe no-op while isLoopRunning is true on the session', async () => {
    const engine = new AgentCoreEngine({
      workspaceRoot: tempTestDir,
      autoApprove: true,
      autoTestEnabled: false,
      gitCheckpointEnabled: false,
      experienceLearningEnabled: false,
    });

    let questionAsked = false;
    engine.on('question:ask', (ev) => {
      if (ev.sessionId === 'sess_compact_busy') {
        questionAsked = true;
      }
    });

    const history = Array.from({ length: 10 }, (_, idx) => ({
      id: `hist_busy_${idx}`,
      role: (idx % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
      content: `Busy history message ${idx} ${'x'.repeat(80)}`,
      timestamp: idx + 1,
    }));

    const provider = new MockProvider({
      script: [
        {
          thought: 'Waiting for user answer while loop is active.',
          text: 'Asking question...',
          toolCalls: [
            {
              id: 'call_q_compact_busy',
              name: 'ask_question',
              arguments: { question: 'Hold loop?' },
            },
          ],
        },
        {
          text: 'Finished.',
        },
      ],
    });

    const taskPromise = engine.startTask('Current busy task', {
      sessionId: 'sess_compact_busy',
      customProvider: provider,
      history,
    });

    await vi.waitFor(() => {
      expect(questionAsked).toBe(true);
      expect(engine.getTaskState('sess_compact_busy')?.status).toBe('waiting_user_input');
    });

    const messagesBefore = [...(engine.getTaskState('sess_compact_busy')?.messages ?? [])];
    expect(messagesBefore.length).toBeGreaterThan(7);

    let emittedDuringCompact = 0;
    const stateListener = (state: { sessionId?: string }) => {
      if (state.sessionId === 'sess_compact_busy') {
        emittedDuringCompact += 1;
      }
    };
    engine.on('task:state', stateListener);

    const stats = engine.compactSession('sess_compact_busy', history);

    engine.off('task:state', stateListener);

    expect(stats.prunedCount).toBe(0);
    expect(stats.beforeCount).toBe(messagesBefore.length);
    expect(stats.afterCount).toBe(messagesBefore.length);
    expect(stats.afterTokens).toBe(stats.beforeTokens);
    expect(emittedDuringCompact).toBe(0);
    expect(engine.getTaskState('sess_compact_busy')?.messages).toEqual(messagesBefore);

    engine.cancelTask('sess_compact_busy');
    await taskPromise;
    await engine.dispose();
  });
});
