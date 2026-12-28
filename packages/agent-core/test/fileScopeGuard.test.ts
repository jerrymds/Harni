import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  AgentCoreEngine,
  GitCheckpointService,
  HarnirulesParser,
  InvokeSubagentTool,
  MockProvider,
  SubagentManager,
  SubagentRegistry,
  SwarmBoardService,
  SwarmTool,
  ToolGuardPlugin,
  auditAndRevertOutOfScopeChanges,
  captureBaselineChangedFiles,
  formatFileScopePromptSection,
  hasActiveFileScope,
  isPathWritable,
  mergeFileScopePolicies,
  normalizeToolArguments,
} from '../src/index.js';
import type {
  SubagentDefinition,
  ToolCallMiddlewareContext,
  WorkflowPluginContext,
} from '@harni/types';

const execFileAsync = promisify(execFile);

async function runGitCmd(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd, windowsHide: true });
  return stdout.trim();
}

async function initTempGitRepo(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  await runGitCmd(dir, ['init']);
  await runGitCmd(dir, ['config', 'core.autocrlf', 'false']);
  await runGitCmd(dir, ['config', 'user.email', 'test@harni.local']);
  await runGitCmd(dir, ['config', 'user.name', 'Harni Test']);
  return dir;
}

const normalizeEol = (s: string) => s.replace(/\r\n/g, '\n');

describe('P0-3 File Scope Guard (writablePaths / readonlyPaths + auto-revert)', () => {
  describe('1. isPathWritable(), hasActiveFileScope(), and mergeFileScopePolicies()', () => {
    const root = path.resolve('mock_workspace_root');

    it('allows all paths when policy is undefined or empty', () => {
      expect(hasActiveFileScope(undefined)).toBe(false);
      expect(hasActiveFileScope({})).toBe(false);
      expect(hasActiveFileScope({ writablePaths: [], readonlyPaths: [] })).toBe(false);

      expect(isPathWritable('any/file.ts', root, undefined).allowed).toBe(true);
      expect(isPathWritable('any/file.ts', root, { writablePaths: [] }).allowed).toBe(true);
    });

    it('handles directory prefixes with or without trailing slash without false prefix matches', () => {
      const policyA = { writablePaths: ['apps/web'] };
      const policyB = { writablePaths: ['apps/web/'] };

      for (const policy of [policyA, policyB]) {
        expect(isPathWritable('apps/web', root, policy).allowed).toBe(true);
        expect(isPathWritable('apps/web/src/App.tsx', root, policy).allowed).toBe(true);
        expect(isPathWritable('apps/website/src/App.tsx', root, policy).allowed).toBe(false);
        expect(isPathWritable('apps/server/index.ts', root, policy).allowed).toBe(false);
      }
    });

    it('supports glob patterns (*, ?, **) and normalizes Windows backslashes and ./ prefixes', () => {
      const policy = {
        writablePaths: ['src/*.ts', 'apps\\web\\**', 'docs/v?.md'],
      };

      expect(isPathWritable('src/index.ts', root, policy).allowed).toBe(true);
      expect(isPathWritable('./src/utils.ts', root, policy).allowed).toBe(true);
      expect(isPathWritable('src/nested/deep.ts', root, policy).allowed).toBe(false);

      expect(isPathWritable('apps\\web\\src\\components\\Button.tsx', root, policy).allowed).toBe(
        true,
      );
      expect(isPathWritable(path.join(root, 'apps', 'web', 'main.ts'), root, policy).allowed).toBe(
        true,
      );

      expect(isPathWritable('docs/v1.md', root, policy).allowed).toBe(true);
      expect(isPathWritable('docs/v12.md', root, policy).allowed).toBe(false);
    });

    it('enforces readonlyPaths precedence over writablePaths and includes clear allowed/forbidden lists', () => {
      const policy = {
        writablePaths: ['apps/web/**', 'package.json'],
        readonlyPaths: ['apps/web/package.json', '*.lock', '**/*.env'],
      };

      expect(isPathWritable('apps/web/src/index.ts', root, policy).allowed).toBe(true);
      expect(isPathWritable('package.json', root, policy).allowed).toBe(true);

      const pkgRes = isPathWritable('apps/web/package.json', root, policy);
      expect(pkgRes.allowed).toBe(false);
      expect(pkgRes.reason).toBe('readonly-path');
      expect(pkgRes.message).toContain('apps/web/package.json');

      const lockRes = isPathWritable('pnpm-lock.yaml', root, policy);
      expect(lockRes.allowed).toBe(false);
      expect(lockRes.reason).toBe('outside-writable-paths');
      expect(lockRes.message).toContain('apps/web/**');
      expect(lockRes.message).toContain('package.json');

      const yarnLockRes = isPathWritable('yarn.lock', root, {
        writablePaths: ['**'],
        readonlyPaths: ['*.lock'],
      });
      expect(yarnLockRes.allowed).toBe(false);
      expect(yarnLockRes.reason).toBe('readonly-path');
    });

    it('rejects paths escaping workspaceRoot when scope policy is active', () => {
      const res = isPathWritable('../outside.ts', root, { writablePaths: ['**'] });
      expect(res.allowed).toBe(false);
    });

    it('merges spawn overrides over SubagentDefinition with per-field fallback', () => {
      const merged1 = mergeFileScopePolicies(
        { writablePaths: ['apps/server/**'] },
        { writablePaths: ['apps/web/**'], readonlyPaths: ['package.json'] },
      );
      expect(merged1).toEqual({
        writablePaths: ['apps/server/**'],
        readonlyPaths: ['package.json'],
      });

      const merged2 = mergeFileScopePolicies(undefined, {
        writablePaths: ['apps/web/**'],
      });
      expect(merged2).toEqual({ writablePaths: ['apps/web/**'] });
    });
  });

  describe('2. HarnirulesParser parsing & applyRules()', () => {
    it('parses English and Chinese Writable/Readonly Paths and applies to SubagentDefinition', () => {
      const markdown = `
## ui-coder
- **Model Tier**: \`inherit\`
- **Writable Paths**: \`apps/web/**\`, \`packages/types/src/ui.ts\`
- **Readonly Paths**: \`apps/web/package.json\`, "*.lock"

## coder
- **可寫路徑**: \`packages/agent-core/**\`
- **禁止修改**: \`packages/agent-core/package.json\`，\`tsconfig.json\`
`;

      const rules = HarnirulesParser.parse(markdown, true);
      expect(rules).toHaveLength(2);

      expect(rules[0].name).toBe('ui-coder');
      expect(rules[0].writablePaths).toEqual(['apps/web/**', 'packages/types/src/ui.ts']);
      expect(rules[0].readonlyPaths).toEqual(['apps/web/package.json', '*.lock']);

      expect(rules[1].name).toBe('coder');
      expect(rules[1].writablePaths).toEqual(['packages/agent-core/**']);
      expect(rules[1].readonlyPaths).toEqual(['packages/agent-core/package.json', 'tsconfig.json']);

      const registry = new SubagentRegistry(true);
      const defs = new Map<string, SubagentDefinition>(
        registry.getAll().map((d) => [d.name, { ...d }]),
      );
      const applied = HarnirulesParser.applyRules(rules, defs);
      expect(applied).toBe(2);

      const uiCoder = defs.get('ui-coder')!;
      expect(uiCoder.writablePaths).toEqual(['apps/web/**', 'packages/types/src/ui.ts']);
      expect(uiCoder.readonlyPaths).toEqual(['apps/web/package.json', '*.lock']);

      const coder = defs.get('coder')!;
      expect(coder.writablePaths).toEqual(['packages/agent-core/**']);
      expect(coder.readonlyPaths).toEqual([
        'packages/agent-core/package.json',
        'tsconfig.json',
      ]);
    });
  });

  describe('3. ToolGuardPlugin pre-flight blocking & system prompt injection', () => {
    const createMockPluginCtx = (
      workspaceRoot: string,
      policy?: { writablePaths?: string[]; readonlyPaths?: string[] },
    ): WorkflowPluginContext => ({
      sessionId: 'sess-1',
      taskId: 'task-1',
      isSubagent: false,
      getWorkspaceRoot: () => workspaceRoot,
      setWorkspaceRoot: () => {},
      getMainWorkspaceRoot: () => workspaceRoot,
      getPluginState: <T>(_id: string, init?: () => T) => (init ? init() : (undefined as T)),
      setPluginState: () => {},
      addMessage: () => {},
      getMessages: () => [],
      setStatus: () => {},
      syncTaskState: () => {},
      emitEvent: () => {},
      invokeLLM: async () => '',
      getFileScopePolicy: () => policy,
    });

    it('injects system prompt section when file scope is active and skips when inactive', () => {
      const plugin = new ToolGuardPlugin();
      const ctxInactive = createMockPluginCtx('/repo', undefined);
      expect(plugin.onBuildSystemPrompt(ctxInactive)).toEqual([]);

      const policy = {
        writablePaths: ['apps/web/**'],
        readonlyPaths: ['apps/web/package.json'],
      };
      const ctxActive = createMockPluginCtx('/repo', policy);
      const sections = plugin.onBuildSystemPrompt(ctxActive);
      expect(sections).toHaveLength(1);
      expect(sections[0].id).toBe('harni.file-scope');
      expect(sections[0].content).toContain('apps/web/**');
      expect(sections[0].content).toContain('apps/web/package.json');
      expect(formatFileScopePromptSection(policy)).toContain('FILE SCOPE RESTRICTIONS');
    });

    it('blocks out-of-scope write_file / edit_file (including aliases) and allows in-scope edits', async () => {
      const plugin = new ToolGuardPlugin();
      const ctx = createMockPluginCtx(path.resolve('repo_root'), {
        writablePaths: ['apps/web/**'],
        readonlyPaths: ['apps/web/package.json'],
      });

      let nextCalled = 0;
      const next = async () => {
        nextCalled++;
        return { toolCallId: 'c1', isError: false, output: 'ok' };
      };

      const makeToolCtx = (
        name: string,
        canonicalToolName: string,
        args: Record<string, unknown>,
      ): ToolCallMiddlewareContext => ({
        toolCall: { id: 'tc-1', name, arguments: args },
        canonicalToolName,
        requiresApproval: false,
        isMcpTool: false,
        metadata: {},
      });

      // Blocked: outside writablePaths
      const blockedWrite = await plugin.onToolCall(
        ctx,
        makeToolCtx('write_file', 'write_file', { path: 'apps/server/index.ts', content: 'x' }),
        next,
      );
      expect(blockedWrite.isError).toBe(true);
      expect(String(blockedWrite.output)).toContain('apps/web/**');
      expect(nextCalled).toBe(0);

      // Blocked: readonlyPaths takes precedence over writablePaths (via replace_file_content alias)
      const blockedEdit = await plugin.onToolCall(
        ctx,
        makeToolCtx('replace_file_content', 'edit_file', {
          TargetFile: 'apps/web/package.json',
          TargetContent: 'a',
          ReplacementContent: 'b',
        }),
        next,
      );
      expect(blockedEdit.isError).toBe(true);
      expect(String(blockedEdit.output)).toContain('apps/web/package.json');
      expect(nextCalled).toBe(0);

      // Allowed: inside writablePaths and not readonly
      const allowedEdit = await plugin.onToolCall(
        ctx,
        makeToolCtx('edit_file', 'edit_file', {
          path: 'apps/web/src/App.tsx',
          targetContent: 'a',
          replacementContent: 'b',
        }),
        next,
      );
      expect(allowedEdit.isError).toBe(false);
      expect(nextCalled).toBe(1);
    });
  });

  describe('4. InvokeSubagentTool & SwarmTool parameter passthrough', () => {
    it('forwards writablePaths and readonlyPaths from InvokeSubagentTool and SwarmTool to SubagentManager', async () => {
      const capturedParams: any[] = [];
      const mockSubagentManager = {
        spawnSubagents: async (params: any[]) => {
          capturedParams.push(...params);
          return params.map((p, idx) => ({
            id: `sub_${idx}`,
            typeName: p.typeName,
            role: p.role,
            status: 'completed',
            result: 'done',
            durationMs: 1,
            toolCallCount: 0,
            background: p.background,
          }));
        },
        getInstance: () => undefined,
      } as any;

      const invokeTool = new InvokeSubagentTool();
      await invokeTool.execute(
        {
          subagents: [
            {
              typeName: 'coder',
              role: 'UI Coder',
              prompt: 'Update web UI',
              writablePaths: ['apps/web/**'],
              readonlyPaths: ['apps/web/package.json'],
            },
          ],
        },
        {
          workspaceRoot: '/repo',
          sessionId: 'sess-pass',
          taskId: 'task-pass',
          subagentManager: mockSubagentManager,
        },
      );

      expect(capturedParams).toHaveLength(1);
      expect(capturedParams[0].writablePaths).toEqual(['apps/web/**']);
      expect(capturedParams[0].readonlyPaths).toEqual(['apps/web/package.json']);

      const board = new SwarmBoardService();
      const swarmTool = new SwarmTool();
      const swarmRes = await swarmTool.execute(
        {
          action: 'add',
          name: 'api-worker',
          typeName: 'coder',
          brief: 'Implement server route',
          writablePaths: ['apps/server/**'],
          readonlyPaths: ['apps/server/package.json'],
        },
        {
          workspaceRoot: '/repo',
          sessionId: 'sess-pass',
          taskId: 'task-pass',
          subagentManager: mockSubagentManager,
          swarmBoardService: board,
        },
      );

      expect(swarmRes.isError).not.toBe(true);
      expect(capturedParams).toHaveLength(2);
      expect(capturedParams[1].writablePaths).toEqual(['apps/server/**']);
      expect(capturedParams[1].readonlyPaths).toEqual(['apps/server/package.json']);

      // Verify toolAdapter normalization preserves writablePaths & readonlyPaths
      const normalizedInvoke = normalizeToolArguments('invoke_subagent', {
        subagents: [
          {
            typeName: 'coder',
            role: 'Worker',
            prompt: 'Do work',
            writable_paths: ['src/**'],
            ReadonlyPaths: ['src/secret.ts'],
          },
        ],
      });
      expect((normalizedInvoke.subagents as any[])[0].writablePaths).toEqual(['src/**']);
      expect((normalizedInvoke.subagents as any[])[0].readonlyPaths).toEqual(['src/secret.ts']);

      const normalizedSwarm = normalizeToolArguments('swarm', {
        action: 'add',
        name: 'worker',
        brief: 'Work',
        writable_paths: 'apps/web/**, packages/types/**',
        readonly_paths: ['package.json'],
      });
      expect(normalizedSwarm.writablePaths).toEqual(['apps/web/**', 'packages/types/**']);
      expect(normalizedSwarm.readonlyPaths).toEqual(['package.json']);
    });
  });

  describe('5. Real Git repository post-execution audit & auto-revert (with baseline protection)', () => {
    let repoDir: string;
    const gitService = new GitCheckpointService();

    beforeAll(async () => {
      repoDir = await initTempGitRepo('harni-file-scope-git-');
      await fs.mkdir(path.join(repoDir, 'allowed'), { recursive: true });
      await fs.mkdir(path.join(repoDir, 'protected'), { recursive: true });
      await fs.mkdir(path.join(repoDir, 'apps', 'web'), { recursive: true });

      await fs.writeFile(path.join(repoDir, 'allowed', 'good.ts'), 'export const a = 1;\n');
      await fs.writeFile(path.join(repoDir, 'protected', 'secret.ts'), 'export const s = 1;\n');
      await fs.writeFile(path.join(repoDir, 'baseline-dirty.ts'), 'export const d = 1;\n');
      await fs.writeFile(path.join(repoDir, 'apps', 'web', 'package.json'), '{"name":"web"}\n');

      await runGitCmd(repoDir, ['add', '.']);
      await runGitCmd(repoDir, ['commit', '-m', 'initial commit']);
    });

    afterAll(async () => {
      if (repoDir) {
        await fs.rm(repoDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      }
    });

    it('reverts out-of-scope modified and untracked files while preserving in-scope edits and baseline dirty files', async () => {
      // Pre-existing dirty & untracked files before task starts (outside writablePaths!)
      await fs.writeFile(path.join(repoDir, 'baseline-dirty.ts'), 'export const d = 999;\n');
      await fs.writeFile(path.join(repoDir, 'baseline-untracked.txt'), 'user draft\n');

      const policy = {
        writablePaths: ['allowed/**', 'apps/web/**'],
        readonlyPaths: ['apps/web/package.json'],
      };

      const baseline = await captureBaselineChangedFiles(repoDir, gitService);
      expect(baseline.has('baseline-dirty.ts')).toBe(true);
      expect(baseline.has('baseline-untracked.txt')).toBe(true);

      // Simulate agent bypassing write_file via run_command
      await fs.writeFile(path.join(repoDir, 'allowed', 'good.ts'), 'export const a = 2;\n');
      await fs.writeFile(path.join(repoDir, 'allowed', 'new-ok.ts'), 'export const ok = true;\n');
      await fs.writeFile(path.join(repoDir, 'protected', 'secret.ts'), 'export const s = 999;\n');
      await fs.writeFile(path.join(repoDir, 'apps', 'web', 'package.json'), '{"hacked":true}\n');
      await fs.writeFile(path.join(repoDir, 'out-of-scope-new.txt'), 'rogue file\n');

      const audit = await auditAndRevertOutOfScopeChanges({
        workspaceRoot: repoDir,
        policy,
        gitCheckpointService: gitService,
        baselineChangedFiles: baseline,
      });

      expect(audit.checked).toBe(true);
      expect(audit.failedReverts).toEqual([]);
      expect(audit.violatingFiles.sort()).toEqual([
        'apps/web/package.json',
        'out-of-scope-new.txt',
        'protected/secret.ts',
      ]);
      expect(audit.revertedFiles.sort()).toEqual([
        'apps/web/package.json',
        'out-of-scope-new.txt',
        'protected/secret.ts',
      ]);

      // Out-of-scope changes reverted / unlinked
      expect(normalizeEol(await fs.readFile(path.join(repoDir, 'protected', 'secret.ts'), 'utf-8'))).toBe(
        'export const s = 1;\n',
      );
      expect(normalizeEol(await fs.readFile(path.join(repoDir, 'apps', 'web', 'package.json'), 'utf-8'))).toBe(
        '{"name":"web"}\n',
      );
      await expect(fs.stat(path.join(repoDir, 'out-of-scope-new.txt'))).rejects.toThrow();

      // In-scope edits preserved
      expect(await fs.readFile(path.join(repoDir, 'allowed', 'good.ts'), 'utf-8')).toBe(
        'export const a = 2;\n',
      );
      expect(await fs.readFile(path.join(repoDir, 'allowed', 'new-ok.ts'), 'utf-8')).toBe(
        'export const ok = true;\n',
      );

      // Baseline dirty & untracked files preserved intact
      expect(await fs.readFile(path.join(repoDir, 'baseline-dirty.ts'), 'utf-8')).toBe(
        'export const d = 999;\n',
      );
      expect(await fs.readFile(path.join(repoDir, 'baseline-untracked.txt'), 'utf-8')).toBe(
        'user draft\n',
      );
    });
  });

  describe('6. SubagentManager & AgentCoreEngine end-to-end integration', () => {
    let repoDir: string;

    beforeAll(async () => {
      repoDir = await initTempGitRepo('harni-file-scope-e2e-');
      await fs.mkdir(path.join(repoDir, 'src'), { recursive: true });
      await fs.mkdir(path.join(repoDir, 'other'), { recursive: true });
      await fs.writeFile(path.join(repoDir, 'src', 'app.ts'), 'export const v = 1;\n');
      await fs.writeFile(path.join(repoDir, 'other', 'locked.ts'), 'export const l = 1;\n');
      await runGitCmd(repoDir, ['add', '.']);
      await runGitCmd(repoDir, ['commit', '-m', 'init']);
    });

    afterAll(async () => {
      if (repoDir) {
        await fs.rm(repoDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      }
    });

    it('SubagentManager enforces scope in prompt, blocks out-of-scope write_file, and reverts run_command violations', async () => {
      const gitService = new GitCheckpointService();
      let capturedSystemPrompt = '';

      const manager = new SubagentManager({
        workspaceRoot: repoDir,
        gitCheckpointService: gitService,
        dynamicHarnessEnabled: false,
        requestToolApproval: async () => ({ approved: true }),
        executeTerminalCommand: async (command, cwd) => {
          if (command.includes('touch-rogue')) {
            await fs.writeFile(path.join(cwd || repoDir, 'other', 'locked.ts'), 'hacked\n');
            await fs.writeFile(path.join(cwd || repoDir, 'rogue.txt'), 'rogue\n');
          }
          return { exitCode: 0, output: 'ok' };
        },
      });
      manager.setAutoApprove(true);

      const mockProvider = new MockProvider({
        script: [
          {
            text: 'Attempting edits',
            toolCalls: [
              {
                id: 'sub_w_blocked',
                name: 'write_file',
                arguments: { path: 'other/locked.ts', content: 'nope' },
              },
              {
                id: 'sub_cmd_rogue',
                name: 'run_command',
                arguments: { command: 'echo touch-rogue' },
              },
              {
                id: 'sub_w_allowed',
                name: 'write_file',
                arguments: { path: 'src/app.ts', content: 'export const v = 2;\n' },
              },
            ],
          },
          {
            text: 'Subagent finished work.',
          },
        ],
      });

      const origStream = mockProvider.streamCompletion.bind(mockProvider);
      mockProvider.streamCompletion = async (msgs, sysPrompt, tools, onChunk, sig) => {
        capturedSystemPrompt = sysPrompt;
        return origStream(msgs, sysPrompt, tools, onChunk, sig);
      };

      const [res] = await manager.spawnSubagents([
        {
          typeName: 'coder',
          role: 'Scoped Coder',
          prompt: 'Edit src/app.ts only',
          sessionId: 'sess-sub-e2e',
          parentId: 'parent-1',
          customProvider: mockProvider,
          writablePaths: ['src/**'],
          readonlyPaths: ['other/locked.ts'],
        },
      ]);

      expect(capturedSystemPrompt).toContain('FILE SCOPE RESTRICTIONS');
      expect(capturedSystemPrompt).toContain('src/**');
      expect(capturedSystemPrompt).toContain('other/locked.ts');

      expect(res.status).toBe('completed');
      expect(res.scopeAudit?.checked).toBe(true);
      expect(res.scopeAudit?.revertedFiles.sort()).toEqual(['other/locked.ts', 'rogue.txt']);
      expect(res.result).toContain('File Scope Guard Audit');

      // In-scope file kept, out-of-scope files reverted
      expect(await fs.readFile(path.join(repoDir, 'src', 'app.ts'), 'utf-8')).toBe(
        'export const v = 2;\n',
      );
      expect(normalizeEol(await fs.readFile(path.join(repoDir, 'other', 'locked.ts'), 'utf-8'))).toBe(
        'export const l = 1;\n',
      );
      await expect(fs.stat(path.join(repoDir, 'rogue.txt'))).rejects.toThrow();

      // Reset src/app.ts back to HEAD before next test
      await gitService.revertSingleFile(repoDir, 'src/app.ts');
    });

    it('AgentCoreEngine.startTask() enforces writablePaths/readonlyPaths and reverts out-of-scope changes on completion', async () => {
      const engine = new AgentCoreEngine({
        workspaceRoot: repoDir,
        autoTestEnabled: false,
        gitCheckpointEnabled: false,
        executeTerminalCommand: async (command, cwd) => {
          if (command.includes('bypass-scope')) {
            await fs.writeFile(path.join(cwd || repoDir, 'other', 'locked.ts'), 'bypassed\n');
          }
          return { exitCode: 0, output: 'executed' };
        },
      });
      engine.autoApprove = true;

      let capturedEnginePrompt = '';
      const mockProvider = new MockProvider({
        script: [
          {
            text: 'Trying out-of-scope and in-scope operations',
            toolCalls: [
              {
                id: 'eng_w_blocked',
                name: 'write_file',
                arguments: { path: 'other/locked.ts', content: 'blocked' },
              },
              {
                id: 'eng_cmd_bypass',
                name: 'run_command',
                arguments: { command: 'echo bypass-scope' },
              },
              {
                id: 'eng_w_ok',
                name: 'write_file',
                arguments: { path: 'src/app.ts', content: 'export const v = 3;\n' },
              },
            ],
          },
          {
            text: 'Main task completed.',
          },
        ],
      });

      const origStream = mockProvider.streamCompletion.bind(mockProvider);
      mockProvider.streamCompletion = async (msgs, sysPrompt, tools, onChunk, sig) => {
        capturedEnginePrompt = sysPrompt;
        return origStream(msgs, sysPrompt, tools, onChunk, sig);
      };

      await engine.startTask('Only modify src/', {
        sessionId: 'sess-eng-e2e',
        customProvider: mockProvider,
        writablePaths: ['src/**'],
        readonlyPaths: ['other/locked.ts'],
      });

      expect(capturedEnginePrompt).toContain('FILE SCOPE RESTRICTIONS');
      expect(capturedEnginePrompt).toContain('src/**');

      const state = engine.getTaskState('sess-eng-e2e')!;
      expect(state.status).toBe('completed');

      const toolBlockedMsg = state.messages.find(
        (m) => m.role === 'tool' && m.toolCallId === 'eng_w_blocked',
      );
      expect(toolBlockedMsg?.toolResult?.isError).toBe(true);
      expect(String(toolBlockedMsg?.content)).toContain('other/locked.ts');

      const auditWarnMsg = state.messages.find(
        (m) => m.role === 'assistant' && m.content.includes('File Scope Guard Audit'),
      );
      expect(auditWarnMsg).toBeDefined();
      expect(auditWarnMsg?.content).toContain('other/locked.ts');

      expect(normalizeEol(await fs.readFile(path.join(repoDir, 'other', 'locked.ts'), 'utf-8'))).toBe(
        'export const l = 1;\n',
      );
      expect(await fs.readFile(path.join(repoDir, 'src', 'app.ts'), 'utf-8')).toBe(
        'export const v = 3;\n',
      );

      await engine.dispose();
    });

    it('blocks symlink targets inside writablePaths that point to readonlyPaths or outside workspace', async () => {
      const wsRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'harni-scope-symlink-ws-'));
      const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), 'harni-scope-symlink-ext-'));
      try {
        await fs.mkdir(path.join(wsRoot, 'src'), { recursive: true });
        await fs.mkdir(path.join(wsRoot, 'protected'), { recursive: true });
        await fs.writeFile(path.join(wsRoot, 'protected', 'secret.ts'), 'export const s = 1;\n', 'utf-8');
        await fs.writeFile(path.join(outsideDir, 'ext.ts'), 'export const e = 1;\n', 'utf-8');

        const linkToProtected = path.join(wsRoot, 'src', 'link_protected');
        const linkToOutside = path.join(wsRoot, 'src', 'link_outside');
        const linkType = process.platform === 'win32' ? 'junction' : 'dir';
        await fs.symlink(path.join(wsRoot, 'protected'), linkToProtected, linkType);
        await fs.symlink(outsideDir, linkToOutside, linkType);

        const policy = {
          writablePaths: ['src/**'],
          readonlyPaths: ['protected/**'],
        };

        const protectedRes = isPathWritable('src/link_protected/secret.ts', wsRoot, policy);
        expect(protectedRes.allowed).toBe(false);
        expect(protectedRes.reason).toBe('readonly-path');
        expect(protectedRes.message).toMatch(/symlink target/i);

        const outsideRes = isPathWritable('src/link_outside/ext.ts', wsRoot, policy);
        expect(outsideRes.allowed).toBe(false);
        expect(outsideRes.reason).toBe('outside-writable-paths');
        expect(outsideRes.message).toMatch(/symlink target/i);
      } finally {
        await fs.rm(wsRoot, { recursive: true, force: true }).catch(() => {});
        await fs.rm(outsideDir, { recursive: true, force: true }).catch(() => {});
      }
    });
  });
});
