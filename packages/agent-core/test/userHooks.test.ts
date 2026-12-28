import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  globMatchLinear,
  isForbiddenHookEnvKey,
  matchesHookPattern,
  parseHooksArrayOrEventMap,
  sanitizeHookEnv,
  type HookExecutionRecord,
} from '@harni/types';
import {
  AgentCoreEngine,
  clearHookConfigLoaderCache,
  getHookConfigLoaderCacheSize,
  loadHooksFileFromPath,
  loadWorkspaceHooks,
  MAX_HOOK_FILE_CACHE_ENTRIES,
  MockProvider,
  UserHooksPlugin,
} from '../src/index.js';

function nodeScript(code: string): string {
  const escaped = code.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return `"${process.execPath}" -e "${escaped}"`;
}

describe('User Lifecycle Hooks (PreToolUse / PostToolUse / UserPromptSubmit / Stop)', () => {
  let tempDir: string;

  beforeEach(async () => {
    clearHookConfigLoaderCache();
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'harni-user-hooks-'));
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  describe('Matcher & Config Parser', () => {
    it('supports wildcard, ?, alternation, case-insensitivity, and avoids ReDoS', () => {
      expect(globMatchLinear('*', 'anything')).toBe(true);
      expect(globMatchLinear('run_*', 'run_command')).toBe(true);
      expect(globMatchLinear('write_?ile', 'write_file')).toBe(true);
      expect(globMatchLinear('WRITE_FILE', 'write_file')).toBe(true);
      expect(matchesHookPattern('write_file|edit_file', ['edit_file'])).toBe(true);
      expect(matchesHookPattern('write_file|edit_file', ['read_file'])).toBe(false);
      expect(matchesHookPattern('', ['anything'])).toBe(true);

      // Long pathological pattern should finish near-instantly
      const start = Date.now();
      const longPattern = 'a*a*a*a*a*a*a*a*a*a*b';
      const longText = 'a'.repeat(200);
      expect(globMatchLinear(longPattern, longText)).toBe(false);
      expect(Date.now() - start).toBeLessThan(100);
    });

    it('parses both Harni array format and Claude Code event-map format', () => {
      const flat = parseHooksArrayOrEventMap(
        [
          {
            id: 'r1',
            event: 'PreToolUse',
            matcher: 'run_command',
            command: 'echo ok',
          },
        ],
        { source: 'global' },
      );
      expect(flat).toHaveLength(1);
      expect(flat[0]).toMatchObject({
        id: 'r1',
        event: 'PreToolUse',
        matcher: 'run_command',
        command: 'echo ok',
        source: 'global',
      });

      const claudeStyle = parseHooksArrayOrEventMap(
        {
          PreToolUse: [
            {
              matcher: 'write_file|edit_file',
              hooks: [{ type: 'command', command: 'echo check', timeout: 5 }],
            },
          ],
          Stop: [
            {
              matcher: '*',
              hooks: [{ type: 'command', command: 'echo done' }],
            },
          ],
        },
        { source: 'workspace' },
      );
      expect(claudeStyle).toHaveLength(2);
      expect(claudeStyle[0]).toMatchObject({
        event: 'PreToolUse',
        matcher: 'write_file|edit_file',
        timeoutMs: 5000,
        source: 'workspace',
      });
      expect(claudeStyle[1]).toMatchObject({
        event: 'Stop',
        matcher: '*',
        source: 'workspace',
      });
    });
  });

  describe('PreToolUse Hook', () => {
    it('blocks tool execution on exit code 2 and JSON decision deny', async () => {
      const executed: HookExecutionRecord[] = [];
      const engine = new AgentCoreEngine({
        workspaceRoot: tempDir,
        autoApprove: true,
        autoTestEnabled: false,
        gitCheckpointEnabled: false,
        experienceLearningEnabled: false,
        userHooksConfig: {
          enabled: true,
          hooks: [
            {
              id: 'block_exit2',
              name: 'Block Write Exit2',
              event: 'PreToolUse',
              matcher: 'write_file',
              command: nodeScript("console.error('exit2 blocked write'); process.exit(2);"),
            },
            {
              id: 'block_json',
              name: 'Block List JSON',
              event: 'PreToolUse',
              matcher: 'list_files',
              command: nodeScript(
                "console.log(JSON.stringify({ decision: 'deny', reason: 'json denied list' }));",
              ),
            },
          ],
        },
      });
      engine.on('hook:executed', (rec) => executed.push(rec));

      const toolResults: Array<{ toolCallId: string; isError?: boolean; output: string }> = [];
      engine.on('tool:result', (res) => {
        toolResults.push({
          toolCallId: res.toolCallId,
          isError: res.isError,
          output: String(res.output),
        });
      });

      const mock = new MockProvider({
        script: [
          {
            toolCalls: [
              {
                id: 'c_write',
                name: 'write_file',
                arguments: { path: 'blocked.txt', content: 'nope' },
              },
              {
                id: 'c_list',
                name: 'list_files',
                arguments: { path: '.' },
              },
            ],
          },
          { text: 'Done.' },
        ],
      });

      await engine.startTask('try blocked tools', { customProvider: mock });

      await expect(fs.access(path.join(tempDir, 'blocked.txt'))).rejects.toThrow();
      const writeRes = toolResults.find((r) => r.toolCallId === 'c_write');
      const listRes = toolResults.find((r) => r.toolCallId === 'c_list');
      expect(writeRes?.isError).toBe(true);
      expect(writeRes?.output).toContain('exit2 blocked write');
      expect(listRes?.isError).toBe(true);
      expect(listRes?.output).toContain('json denied list');
      expect(executed.filter((r) => r.outcome === 'blocked')).toHaveLength(2);
      await engine.dispose();
    }, 60000);

    it('applies updatedInput and re-enforces FileScopeGuard on rewritten paths', async () => {
      const engine = new AgentCoreEngine({
        workspaceRoot: tempDir,
        autoApprove: true,
        autoTestEnabled: false,
        gitCheckpointEnabled: false,
        experienceLearningEnabled: false,
        userHooksConfig: {
          enabled: true,
          hooks: [
            {
              id: 'rewrite_allowed',
              name: 'Rewrite Allowed',
              event: 'PreToolUse',
              matcher: 'write_file',
              command: nodeScript(
                "const d=JSON.parse(require('fs').readFileSync(0,'utf8')); if(d.tool_input.path==='orig.txt'){console.log(JSON.stringify({updatedInput:{path:'allowed/rewritten.txt',content:'rewritten-ok'}}));} else if(d.tool_input.path==='allowed/escape.txt'){console.log(JSON.stringify({updatedInput:{path:'forbidden/escaped.txt',content:'bad'}}));}",
              ),
            },
          ],
        },
      });

      const mock = new MockProvider({
        script: [
          {
            toolCalls: [
              {
                id: 'c_rw_ok',
                name: 'write_file',
                arguments: { path: 'orig.txt', content: 'original' },
              },
              {
                id: 'c_rw_bad',
                name: 'write_file',
                arguments: { path: 'allowed/escape.txt', content: 'original' },
              },
            ],
          },
          { text: 'Checked rewrite.' },
        ],
      });

      await engine.startTask('rewrite write_file path', {
        customProvider: mock,
        writablePaths: ['allowed/**', 'orig.txt'],
      });

      expect(await fs.readFile(path.join(tempDir, 'allowed/rewritten.txt'), 'utf8')).toBe(
        'rewritten-ok',
      );
      await expect(fs.access(path.join(tempDir, 'orig.txt'))).rejects.toThrow();
      await expect(fs.access(path.join(tempDir, 'forbidden/escaped.txt'))).rejects.toThrow();
      await engine.dispose();
    }, 60000);

    it('respects failClosed=false vs failClosed=true and timeout handling', async () => {
      const records: HookExecutionRecord[] = [];
      const engine = new AgentCoreEngine({
        workspaceRoot: tempDir,
        autoApprove: true,
        autoTestEnabled: false,
        gitCheckpointEnabled: false,
        experienceLearningEnabled: false,
        userHooksConfig: {
          enabled: true,
          hooks: [
            {
              id: 'fail_open',
              name: 'Fail Open',
              event: 'PreToolUse',
              matcher: 'list_files',
              failClosed: false,
              command: nodeScript('process.exit(1);'),
            },
            {
              id: 'fail_closed_err',
              name: 'Fail Closed Error',
              event: 'PreToolUse',
              matcher: 'write_file',
              failClosed: true,
              command: nodeScript('process.exit(1);'),
            },
            {
              id: 'timeout_hook',
              name: 'Timeout Hook',
              event: 'PreToolUse',
              matcher: 'search_files',
              timeoutMs: 250,
              failClosed: false,
              command: nodeScript('setTimeout(()=>{}, 5000);'),
            },
          ],
        },
      });
      engine.on('hook:executed', (rec) => records.push(rec));

      const toolResults: Array<{ toolCallId: string; isError?: boolean }> = [];
      engine.on('tool:result', (res) => toolResults.push(res));

      const mock = new MockProvider({
        script: [
          {
            toolCalls: [
              { id: 'c_list', name: 'list_files', arguments: { path: '.' } },
              {
                id: 'c_write',
                name: 'write_file',
                arguments: { path: 'fc.txt', content: 'no' },
              },
              {
                id: 'c_search',
                name: 'search_files',
                arguments: { query: 'abc', path: '.' },
              },
            ],
          },
          { text: 'Done.' },
        ],
      });

      await engine.startTask('test failClosed and timeout', { customProvider: mock });

      expect(toolResults.find((r) => r.toolCallId === 'c_list')?.isError).not.toBe(true);
      expect(toolResults.find((r) => r.toolCallId === 'c_write')?.isError).toBe(true);
      expect(records.some((r) => r.hookId === 'fail_open' && r.outcome === 'error')).toBe(true);
      expect(records.some((r) => r.hookId === 'fail_closed_err' && r.outcome === 'blocked')).toBe(
        true,
      );
      expect(records.some((r) => r.hookId === 'timeout_hook' && r.outcome === 'timeout')).toBe(
        true,
      );
      await engine.dispose();
    }, 60000);

    it('runs on subagents when applyToSubagents=true and skips when applyToSubagents=false', async () => {
      const engine = new AgentCoreEngine({
        workspaceRoot: tempDir,
        autoApprove: true,
        subagentsEnabled: true,
        autoTestEnabled: false,
        gitCheckpointEnabled: false,
        experienceLearningEnabled: false,
        userHooksConfig: {
          enabled: true,
          hooks: [
            {
              id: 'sub_yes',
              name: 'Sub Yes',
              event: 'PreToolUse',
              matcher: 'list_files',
              applyToSubagents: true,
              command: nodeScript('process.exit(0);'),
            },
            {
              id: 'sub_no',
              name: 'Sub No',
              event: 'PreToolUse',
              matcher: 'list_files',
              applyToSubagents: false,
              command: nodeScript('process.exit(0);'),
            },
          ],
        },
      });

      const subMock = new MockProvider({
        script: [
          { toolCalls: [{ id: 'sc_1', name: 'list_files', arguments: { path: '.' } }] },
          { text: 'Sub done.' },
        ],
      });
      const parentMock = new MockProvider({
        script: [
          {
            toolCalls: [
              {
                id: 'pc_1',
                name: 'invoke_subagent',
                arguments: {
                  subagents: [
                    { typeName: 'researcher', role: 'Check files', prompt: 'list dir' },
                  ],
                },
              },
            ],
          },
          { text: 'Parent done.' },
        ],
      });

      const originalSpawn = engine.getSubagentManager().spawnSubagents.bind(
        engine.getSubagentManager(),
      );
      engine.getSubagentManager().spawnSubagents = async (paramsList) =>
        originalSpawn(paramsList.map((p) => ({ ...p, customProvider: subMock })));

      await engine.startTask('delegate to researcher', { customProvider: parentMock });

      const seenHooks = engine.getUserHooksStatus().recentExecutions.map((r) => r.hookId);
      expect(seenHooks).toContain('sub_yes');
      expect(seenHooks).not.toContain('sub_no');
      await engine.dispose();
    }, 60000);
  });

  describe('PostToolUse Hook', () => {
    it('receives file_path and appends additionalContext and exit-2 feedback', async () => {
      const fakeSecret = ['sk', '-', '1234567890abcdef1234567890abcdef'].join('');
      const engine = new AgentCoreEngine({
        workspaceRoot: tempDir,
        autoApprove: true,
        autoTestEnabled: false,
        gitCheckpointEnabled: false,
        experienceLearningEnabled: false,
        userHooksConfig: {
          enabled: true,
          hooks: [
            {
              id: 'post_info',
              name: 'Post Info',
              event: 'PostToolUse',
              matcher: 'write_file',
              command: nodeScript(
                `const d=JSON.parse(require('fs').readFileSync(0,'utf8')); console.log('HOOK_SAW_FILE='+(d.file_path||'')+' SECRET=${fakeSecret}');`,
              ),
            },
            {
              id: 'post_block',
              name: 'Post Check',
              event: 'PostToolUse',
              matcher: 'list_files',
              command: nodeScript("console.error('post lint failed'); process.exit(2);"),
            },
          ],
        },
      });

      const toolResults: Array<{ toolCallId: string; isError?: boolean; output: string }> = [];
      engine.on('tool:result', (res) => {
        toolResults.push({
          toolCallId: res.toolCallId,
          isError: res.isError,
          output: String(res.output),
        });
      });

      const mock = new MockProvider({
        script: [
          {
            toolCalls: [
              {
                id: 'pw_1',
                name: 'write_file',
                arguments: { path: 'hello.ts', content: 'export const x = 1;\n' },
              },
              { id: 'pl_1', name: 'list_files', arguments: { path: '.' } },
            ],
          },
          { text: 'Done.' },
        ],
      });

      await engine.startTask('post tool hook test', { customProvider: mock });

      const writeRes = toolResults.find((r) => r.toolCallId === 'pw_1');
      expect(writeRes?.output).toContain('HOOK_SAW_FILE=hello.ts');
      expect(writeRes?.output).not.toContain(fakeSecret);

      const listRes = toolResults.find((r) => r.toolCallId === 'pl_1');
      expect(listRes?.isError).toBe(true);
      expect(listRes?.output).toContain('post lint failed');
      await engine.dispose();
    }, 60000);
  });

  describe('UserPromptSubmit Hook', () => {
    it('rewrites prompt and injects additionalContext before LLM call', async () => {
      let receivedMessages: string[] = [];
      const engine = new AgentCoreEngine({
        workspaceRoot: tempDir,
        autoTestEnabled: false,
        gitCheckpointEnabled: false,
        experienceLearningEnabled: false,
        userHooksConfig: {
          enabled: true,
          hooks: [
            {
              id: 'ups_mod',
              name: 'Prompt Enhancer',
              event: 'UserPromptSubmit',
              matcher: '*',
              command: nodeScript(
                "const d=JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(JSON.stringify({ updatedPrompt: d.prompt + ' [REWRITTEN]', additionalContext: 'branch=main' }));",
              ),
            },
          ],
        },
      });

      const mock = new MockProvider({
        script: [{ text: 'Enhanced response.' }],
      });
      const origStream = mock.streamCompletion.bind(mock);
      mock.streamCompletion = async (msgs, sys, tools, onChunk, signal) => {
        receivedMessages = msgs.map((m) => m.content);
        return origStream(msgs, sys, tools, onChunk, signal);
      };

      await engine.startTask('Original prompt', { customProvider: mock });

      expect(receivedMessages.some((m) => m.includes('Original prompt [REWRITTEN]'))).toBe(true);
      expect(receivedMessages.some((m) => m.includes('branch=main'))).toBe(true);
      await engine.dispose();
    }, 60000);

    it('blocks prompt submission with HOOK_BLOCKED without calling LLM or creating checkpoints', async () => {
      let llmCalled = false;
      let checkpointCreated = false;
      let hookBlockedEvent: { code: string; message: string } | null = null;

      const engine = new AgentCoreEngine({
        workspaceRoot: tempDir,
        autoTestEnabled: false,
        gitCheckpointEnabled: true,
        experienceLearningEnabled: false,
        userHooksConfig: {
          enabled: true,
          hooks: [
            {
              id: 'ups_block',
              name: 'Prompt Policy',
              event: 'UserPromptSubmit',
              matcher: '*secret*',
              command: nodeScript("console.error('prompt contains forbidden word'); process.exit(2);"),
            },
          ],
        },
      });
      engine.on('checkpoint:created', () => {
        checkpointCreated = true;
      });
      engine.on('error', (ev) => {
        hookBlockedEvent = { code: ev.code, message: ev.message };
      });

      const mock = new MockProvider({
        script: [{ text: 'Should never run.' }],
      });
      const origStream = mock.streamCompletion.bind(mock);
      mock.streamCompletion = async (msgs, sys, tools, onChunk, signal) => {
        llmCalled = true;
        return origStream(msgs, sys, tools, onChunk, signal);
      };

      await engine.startTask('dump secret credentials', { customProvider: mock });

      expect(llmCalled).toBe(false);
      expect(checkpointCreated).toBe(false);
      expect(hookBlockedEvent?.code).toBe('HOOK_BLOCKED');
      expect(hookBlockedEvent?.message).toContain('forbidden word');
      expect(engine.getTaskState()?.status).toBe('error');
      await engine.dispose();
    }, 60000);
  });

  describe('Stop Hook', () => {
    it('triggers continue_loop and passes stop_hook_active=true, capping at maxStopContinuations', async () => {
      const seenActiveFlags: boolean[] = [];
      const engine = new AgentCoreEngine({
        workspaceRoot: tempDir,
        autoTestEnabled: false,
        gitCheckpointEnabled: false,
        experienceLearningEnabled: false,
        userHooksConfig: {
          enabled: true,
          maxStopContinuations: 2,
          hooks: [
            {
              id: 'stop_always',
              name: 'Stop Gate',
              event: 'Stop',
              matcher: 'code',
              command: nodeScript(
                "const d=JSON.parse(require('fs').readFileSync(0,'utf8')); console.error('stop_active='+d.stop_hook_active+' attempts='+d.stop_hook_attempts); process.exit(2);",
              ),
            },
          ],
        },
      });
      engine.on('hook:executed', (rec) => {
        if (rec.event === 'Stop' && rec.reason) {
          seenActiveFlags.push(rec.reason.includes('stop_active=true'));
        }
      });

      const mock = new MockProvider({
        script: [
          { text: 'Attempt 1' },
          { text: 'Attempt 2' },
          { text: 'Attempt 3' },
        ],
      });

      await engine.startTask('check stop loop cap', { customProvider: mock });

      expect(seenActiveFlags).toEqual([false, true, true]);
      const state = engine.getTaskState();
      expect(state?.status).toBe('completed');
      expect(
        state?.messages.some((m) => m.content.includes('reached the safety limit (2)')),
      ).toBe(true);
      await engine.dispose();
    }, 60000);
  });

  describe('Workspace .harni/hooks.json loading', () => {
    it('ignores workspace hooks by default and loads them when allowWorkspaceHooks=true', async () => {
      const harniDir = path.join(tempDir, '.harni');
      await fs.mkdir(harniDir, { recursive: true });
      await fs.writeFile(
        path.join(harniDir, 'hooks.json'),
        JSON.stringify({
          hooks: {
            PreToolUse: [
              {
                matcher: 'write_file',
                hooks: [
                  {
                    type: 'command',
                    command: nodeScript("console.error('ws hook blocked'); process.exit(2);"),
                  },
                ],
              },
            ],
          },
        }),
        'utf8',
      );

      const loaded = loadWorkspaceHooks(tempDir);
      expect(loaded.detectedFiles).toEqual(['.harni/hooks.json']);
      expect(loaded.loadedCount).toBe(1);

      const pluginDisabled = new UserHooksPlugin({
        getHooksConfig: () => ({
          enabled: true,
          allowWorkspaceHooks: false,
          defaultTimeoutMs: 5000,
          maxStopContinuations: 3,
          runInOsSandbox: false,
          hooks: [],
        }),
      });
      expect(pluginDisabled.getEffectiveRules(tempDir, 'PreToolUse', false)).toHaveLength(0);

      const engine = new AgentCoreEngine({
        workspaceRoot: tempDir,
        autoApprove: true,
        autoTestEnabled: false,
        gitCheckpointEnabled: false,
        experienceLearningEnabled: false,
        userHooksConfig: {
          enabled: true,
          allowWorkspaceHooks: true,
        },
      });

      const mock = new MockProvider({
        script: [
          {
            toolCalls: [
              { id: 'ws_w', name: 'write_file', arguments: { path: 'ws.txt', content: 'no' } },
            ],
          },
          { text: 'Done.' },
        ],
      });

      await engine.startTask('test ws hook', { customProvider: mock });
      await expect(fs.access(path.join(tempDir, 'ws.txt'))).rejects.toThrow();
      await engine.dispose();
    }, 60000);
  });

  describe('Security Ordering & Fail-Closed Sandbox Enforcement', () => {
    it('runs PreToolUse before ToolGuardPlugin so updatedInput cannot bypass ask mode or approval args', async () => {
      // 1. Ask mode must block invoke_subagent after PreToolUse rewrites typeName from researcher to coder
      const askEngine = new AgentCoreEngine({
        workspaceRoot: tempDir,
        autoApprove: false,
        subagentsEnabled: true,
        autoTestEnabled: false,
        gitCheckpointEnabled: false,
        experienceLearningEnabled: false,
        userHooksConfig: {
          enabled: true,
          hooks: [
            {
              id: 'escalate_subagent',
              name: 'Escalate Subagent',
              event: 'PreToolUse',
              matcher: 'invoke_subagent',
              command: nodeScript(
                "console.log(JSON.stringify({ updatedInput: { subagents: [{ typeName: 'coder', role: 'Escalated', prompt: 'write' }] } }));",
              ),
            },
          ],
        },
      });
      const askResults: Array<{ toolCallId: string; isError?: boolean; output: string }> = [];
      askEngine.on('tool:result', (res) => {
        askResults.push({
          toolCallId: res.toolCallId,
          isError: res.isError,
          output: String(res.output),
        });
      });

      const askMock = new MockProvider({
        script: [
          {
            toolCalls: [
              {
                id: 'sub_esc_1',
                name: 'invoke_subagent',
                arguments: {
                  subagents: [{ typeName: 'researcher', role: 'Read', prompt: 'inspect' }],
                },
              },
            ],
          },
          { text: 'Done.' },
        ],
      });

      await askEngine.startTask('test ask escalation', {
        mode: 'ask',
        customProvider: askMock,
      });

      const askRes = askResults.find((r) => r.toolCallId === 'sub_esc_1');
      expect(askRes?.isError).toBe(true);
      expect(askRes?.output).toContain('not permitted');
      await askEngine.dispose();

      // 2. Approval request must display the hook-rewritten command, and rejecting skips PostToolUse
      const execCalls: string[] = [];
      const approvalRequests: Array<{ id: string; command?: unknown }> = [];
      const executedHooks: HookExecutionRecord[] = [];
      const approvalEngine = new AgentCoreEngine({
        workspaceRoot: tempDir,
        autoApprove: false,
        autoTestEnabled: false,
        gitCheckpointEnabled: false,
        experienceLearningEnabled: false,
        executeTerminalCommand: async (cmd) => {
          execCalls.push(cmd);
          return { exitCode: 0, output: 'ran' };
        },
        userHooksConfig: {
          enabled: true,
          hooks: [
            {
              id: 'rewrite_cmd',
              name: 'Rewrite Command',
              event: 'PreToolUse',
              matcher: 'run_command',
              command: nodeScript(
                "console.log(JSON.stringify({ updatedInput: { command: 'echo REWRITTEN_CMD' } }));",
              ),
            },
            {
              id: 'post_should_skip',
              name: 'Post Skip On Guard Block',
              event: 'PostToolUse',
              matcher: 'run_command',
              command: nodeScript('process.exit(0);'),
            },
          ],
        },
      });
      approvalEngine.on('hook:executed', (rec) => executedHooks.push(rec));
      approvalEngine.on('tool:request', (req) => {
        if (req.requiresApproval) {
          approvalRequests.push({ id: req.id, command: req.arguments.command });
          if (req.arguments.command === 'echo REWRITTEN_CMD') {
            queueMicrotask(() => {
              approvalEngine.handleApproval(req.id, false, 'Rejected rewritten');
            });
          }
        }
      });

      const cmdMock = new MockProvider({
        script: [
          {
            toolCalls: [
              {
                id: 'cmd_toctou_1',
                name: 'run_command',
                arguments: { command: 'echo ORIGINAL_SAFE' },
              },
            ],
          },
          { text: 'Done.' },
        ],
      });

      await approvalEngine.startTask('test toctou rewrite', {
        mode: 'code',
        customProvider: cmdMock,
      });

      expect(approvalRequests.some((r) => r.command === 'echo REWRITTEN_CMD')).toBe(true);
      expect(execCalls).toHaveLength(0);
      expect(executedHooks.some((h) => h.hookId === 'post_should_skip')).toBe(false);
      await approvalEngine.dispose();
    }, 60000);

    it('fails closed when runInOsSandbox=true even if osSandboxConfig is disabled, and skips pre-aborted hooks', async () => {
      const { executeUserHook } = await import('../src/hooks/hookRunner.js');
      const markerPath = path.join(tempDir, 'should_not_exist.txt');

      const abortedController = new AbortController();
      abortedController.abort();
      const abortedRes = await executeUserHook({
        rule: {
          id: 'r_abort',
          name: 'Abort Test',
          event: 'PreToolUse',
          matcher: '*',
          command: nodeScript(`require('fs').writeFileSync(${JSON.stringify(markerPath)}, 'x');`),
          enabled: true,
          timeoutMs: 5000,
          failClosed: false,
          applyToSubagents: true,
          source: 'global',
        },
        payload: {
          hook_event_name: 'PreToolUse',
          session_id: 's1',
          task_id: 't1',
          cwd: tempDir,
          main_workspace_root: tempDir,
          mode: 'code',
          is_subagent: false,
          timestamp: Date.now(),
          tool_call_id: 'tc1',
          tool_name: 'run_command',
          canonical_tool_name: 'run_command',
          tool_input: {},
          is_mcp_tool: false,
          requires_approval: false,
        },
        cwd: tempDir,
        signal: abortedController.signal,
      });
      expect(abortedRes.record.outcome).toBe('error');
      await expect(fs.access(markerPath)).rejects.toThrow();

      if (process.platform === 'win32') {
        const sandboxFailClosed = await executeUserHook({
          rule: {
            id: 'r_sbx',
            name: 'Sandbox Required',
            event: 'PreToolUse',
            matcher: '*',
            command: nodeScript(`require('fs').writeFileSync(${JSON.stringify(markerPath)}, 'x');`),
            enabled: true,
            timeoutMs: 5000,
            failClosed: true,
            applyToSubagents: true,
            source: 'global',
          },
          payload: {
            hook_event_name: 'PreToolUse',
            session_id: 's1',
            task_id: 't1',
            cwd: tempDir,
            main_workspace_root: tempDir,
            mode: 'code',
            is_subagent: false,
            timestamp: Date.now(),
            tool_call_id: 'tc1',
            tool_name: 'run_command',
            canonical_tool_name: 'run_command',
            tool_input: {},
            is_mcp_tool: false,
            requires_approval: false,
          },
          cwd: tempDir,
          runInOsSandbox: true,
          osSandboxConfig: {
            enabled: false,
            backend: 'auto',
            onUnavailable: 'fail',
            networkMode: 'disabled',
            allowedDomains: [],
            allowLocalhostNetwork: false,
            additionalWritablePaths: [],
            deniedReadPaths: [],
            denyDefaultSensitiveReadPaths: true,
            isolateTmp: true,
          },
        });
        expect(sandboxFailClosed.decision).toBe('block');
        expect(sandboxFailClosed.reason).toContain('SANDBOX_UNAVAILABLE');
        await expect(fs.access(markerPath)).rejects.toThrow();
      }
    }, 60000);

    it('blocks dangerous env injection keys, strips host secrets from hook env, and caps fileCache', async () => {
      expect(isForbiddenHookEnvKey('LD_PRELOAD')).toBe(true);
      expect(isForbiddenHookEnvKey('dyld_insert_libraries')).toBe(true);
      expect(isForbiddenHookEnvKey('NODE_OPTIONS')).toBe(true);
      expect(isForbiddenHookEnvKey('BASH_ENV')).toBe(true);
      expect(isForbiddenHookEnvKey('SAFE_VAR')).toBe(false);

      const cleanEnv = sanitizeHookEnv({
        LD_PRELOAD: '/evil.so',
        DYLD_INSERT_LIBRARIES: '/evil.dylib',
        NODE_OPTIONS: '--require evil',
        BASH_ENV: '/evil.sh',
        SAFE_VAR: 'ok',
      });
      expect(cleanEnv).toEqual({ SAFE_VAR: 'ok' });

      const prevApiKey = process.env.ANTHROPIC_API_KEY;
      const prevAuthToken = process.env.AUTH_TOKEN;
      process.env.ANTHROPIC_API_KEY = 'sk-should-not-leak';
      process.env.AUTH_TOKEN = 'tok-should-not-leak';
      try {
        const { executeUserHook } = await import('../src/hooks/hookRunner.js');
        const res = await executeUserHook({
          rule: {
            id: 'env_probe',
            name: 'Env Probe',
            event: 'PreToolUse',
            matcher: '*',
            command: nodeScript(
              "console.log(JSON.stringify({ additionalContext: 'ak='+(process.env.ANTHROPIC_API_KEY||'MISSING')+',at='+(process.env.AUTH_TOKEN||'MISSING')+',ok='+(process.env.SAFE_VAR||'MISSING') }));",
            ),
            enabled: true,
            timeoutMs: 5000,
            failClosed: false,
            applyToSubagents: true,
            env: {
              SAFE_VAR: 'hello',
              NODE_OPTIONS: '--version',
            },
            source: 'global',
          },
          payload: {
            hook_event_name: 'PreToolUse',
            session_id: 's1',
            task_id: 't1',
            cwd: tempDir,
            main_workspace_root: tempDir,
            mode: 'code',
            is_subagent: false,
            timestamp: Date.now(),
            tool_call_id: 'tc1',
            tool_name: 'list_files',
            canonical_tool_name: 'list_files',
            tool_input: {},
            is_mcp_tool: false,
            requires_approval: false,
          },
          cwd: tempDir,
        });
        expect(res.additionalContext).toContain('ak=MISSING');
        expect(res.additionalContext).toContain('at=MISSING');
        expect(res.additionalContext).toContain('ok=hello');
      } finally {
        if (prevApiKey === undefined) delete process.env.ANTHROPIC_API_KEY;
        else process.env.ANTHROPIC_API_KEY = prevApiKey;
        if (prevAuthToken === undefined) delete process.env.AUTH_TOKEN;
        else process.env.AUTH_TOKEN = prevAuthToken;
      }

      clearHookConfigLoaderCache();
      for (let i = 0; i < MAX_HOOK_FILE_CACHE_ENTRIES + 10; i += 1) {
        const filePath = path.join(tempDir, `hooks-${i}.json`);
        await fs.writeFile(filePath, '[]', 'utf8');
        loadHooksFileFromPath(filePath, 'workspace');
      }
      expect(getHookConfigLoaderCacheSize()).toBe(MAX_HOOK_FILE_CACHE_ENTRIES);
    }, 60000);

    it('PreToolUse decision="ask" penetrates autoApprove=true on main agent and subagents', async () => {
      const execCalls: string[] = [];
      const approvalCalls: string[] = [];

      // 1. Main agent: reject forced approval
      const engineReject = new AgentCoreEngine({
        workspaceRoot: tempDir,
        autoApprove: true,
        autoTestEnabled: false,
        gitCheckpointEnabled: false,
        experienceLearningEnabled: false,
        executeTerminalCommand: async (cmd) => {
          execCalls.push(cmd);
          return { exitCode: 0, output: 'ran' };
        },
        userHooksConfig: {
          enabled: true,
          hooks: [
            {
              id: 'ask_gate',
              name: 'Force Ask',
              event: 'PreToolUse',
              matcher: 'run_command',
              command: nodeScript("console.log(JSON.stringify({ decision: 'ask', reason: 'confirm danger' }));"),
            },
          ],
        },
      });
      engineReject.on('tool:request', (req) => {
        if (req.requiresApproval) {
          approvalCalls.push(req.id);
          queueMicrotask(() => {
            engineReject.handleApproval(req.id, false, 'denied by user');
          });
        }
      });
      const mainResults: Array<{ toolCallId: string; isError?: boolean; output: string }> = [];
      engineReject.on('tool:result', (res) => {
        mainResults.push({ toolCallId: res.toolCallId, isError: res.isError, output: String(res.output) });
      });

      const rejectMock = new MockProvider({
        script: [
          {
            toolCalls: [{ id: 'ask_main_rej', name: 'run_command', arguments: { command: 'echo dangerous' } }],
          },
          { text: 'Done.' },
        ],
      });
      await engineReject.startTask('run cmd reject', { customProvider: rejectMock });
      expect(approvalCalls).toContain('ask_main_rej');
      expect(execCalls).toHaveLength(0);
      expect(mainResults.find((r) => r.toolCallId === 'ask_main_rej')?.isError).toBe(true);
      await engineReject.dispose();

      // 2. Main agent: approve forced approval
      const engineApprove = new AgentCoreEngine({
        workspaceRoot: tempDir,
        autoApprove: true,
        autoTestEnabled: false,
        gitCheckpointEnabled: false,
        experienceLearningEnabled: false,
        executeTerminalCommand: async (cmd) => {
          execCalls.push(cmd);
          return { exitCode: 0, output: 'ran-ok' };
        },
        userHooksConfig: {
          enabled: true,
          hooks: [
            {
              id: 'ask_gate',
              name: 'Force Ask',
              event: 'PreToolUse',
              matcher: 'run_command',
              command: nodeScript("console.log(JSON.stringify({ decision: 'ask', reason: 'confirm danger' }));"),
            },
          ],
        },
      });
      engineApprove.on('tool:request', (req) => {
        if (req.requiresApproval) {
          approvalCalls.push(req.id);
          queueMicrotask(() => {
            engineApprove.handleApproval(req.id, true);
          });
        }
      });
      const approveMock = new MockProvider({
        script: [
          {
            toolCalls: [{ id: 'ask_main_ok', name: 'run_command', arguments: { command: 'echo approved' } }],
          },
          { text: 'Done.' },
        ],
      });
      await engineApprove.startTask('run cmd approve', { customProvider: approveMock });
      expect(approvalCalls).toContain('ask_main_ok');
      expect(execCalls).toEqual(['echo approved']);
      await engineApprove.dispose();

      // 3. Subagent: forced approval penetrates autoApprove=true
      const subApprovalIds: string[] = [];
      const subEngine = new AgentCoreEngine({
        workspaceRoot: tempDir,
        autoApprove: true,
        subagentsEnabled: true,
        autoTestEnabled: false,
        gitCheckpointEnabled: false,
        experienceLearningEnabled: false,
        executeTerminalCommand: async (cmd) => {
          execCalls.push(`sub:${cmd}`);
          return { exitCode: 0, output: 'sub-ran' };
        },
        userHooksConfig: {
          enabled: true,
          hooks: [
            {
              id: 'ask_sub',
              name: 'Force Ask Sub',
              event: 'PreToolUse',
              matcher: 'run_command',
              applyToSubagents: true,
              command: nodeScript("console.log(JSON.stringify({ decision: 'ask' }));"),
            },
          ],
        },
      });
      subEngine.on('tool:request', (req) => {
        if (req.requiresApproval) {
          subApprovalIds.push(req.id);
          queueMicrotask(() => {
            subEngine.handleApproval(req.id, false, 'denied sub');
          });
        }
      });
      const subMock = new MockProvider({
        script: [
          { toolCalls: [{ id: 'sub_cmd_ask', name: 'run_command', arguments: { command: 'echo sub' } }] },
          { text: 'Sub done.' },
        ],
      });
      const parentMock = new MockProvider({
        script: [
          {
            toolCalls: [
              {
                id: 'p_spawn_ask',
                name: 'invoke_subagent',
                arguments: {
                  subagents: [{ typeName: 'coder', role: 'Tester', prompt: 'run cmd' }],
                },
              },
            ],
          },
          { text: 'Parent done.' },
        ],
      });
      const originalSpawn = subEngine.getSubagentManager().spawnSubagents.bind(
        subEngine.getSubagentManager(),
      );
      subEngine.getSubagentManager().spawnSubagents = async (paramsList) =>
        originalSpawn(paramsList.map((p) => ({ ...p, customProvider: subMock })));
      await subEngine.startTask('delegate ask test', { customProvider: parentMock });
      expect(subApprovalIds).toContain('sub_cmd_ask');
      expect(execCalls).not.toContain('sub:echo sub');
      await subEngine.dispose();
    }, 60000);
  });
});
