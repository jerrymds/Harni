import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  AgentCoreEngine,
  MockProvider,
  VerificationRunner,
} from '../src/index.js';

const execFileAsync = promisify(execFile);

describe('VerificationRunner Unit & Integration Tests', () => {
  const tempDir = path.resolve(`temp_test_verification_runner_${Date.now()}`);

  beforeAll(async () => {
    await fs.mkdir(tempDir, { recursive: true });
  });

  afterAll(async () => {
    await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 }).catch(() => {});
  });

  describe('1. detectCommands across ecosystems', () => {
    it('detects pnpm typecheck, lint, build, test commands and supports typecheck aliases', async () => {
      const pnpmDir = path.join(tempDir, 'node_pnpm');
      await fs.mkdir(pnpmDir, { recursive: true });
      await fs.writeFile(path.join(pnpmDir, 'pnpm-lock.yaml'), '');
      await fs.writeFile(
        path.join(pnpmDir, 'package.json'),
        JSON.stringify({
          scripts: {
            'check-types': 'tsc --noEmit',
            lint: 'eslint .',
            build: 'tsup',
            test: 'vitest run',
          },
        }),
      );

      const cmds = await VerificationRunner.detectCommands(pnpmDir);
      expect(cmds).toEqual({
        typecheck: 'pnpm check-types',
        lint: 'pnpm lint',
        build: 'pnpm build',
        test: 'pnpm test',
      });
    });

    it('detects npm run scripts when no lockfile exists and filters placeholder scripts', async () => {
      const npmDir = path.join(tempDir, 'node_npm');
      await fs.mkdir(npmDir, { recursive: true });
      await fs.writeFile(
        path.join(npmDir, 'package.json'),
        JSON.stringify({
          scripts: {
            typecheck: 'tsc --noEmit',
            lint: 'echo "Error: no lint specified" && exit 1',
            build: '   ',
            test: 'echo "Error: no test specified" && exit 1',
          },
        }),
      );

      const cmds = await VerificationRunner.detectCommands(npmDir);
      expect(cmds).toEqual({
        typecheck: 'npm run typecheck',
      });
    });

    it('detects Rust (Cargo.toml) and Go (go.mod) verification commands', async () => {
      const rustDir = path.join(tempDir, 'rust_proj');
      await fs.mkdir(rustDir, { recursive: true });
      await fs.writeFile(path.join(rustDir, 'Cargo.toml'), '[package]\nname = "demo"\n');

      const rustCmds = await VerificationRunner.detectCommands(rustDir);
      expect(rustCmds).toEqual({
        typecheck: 'cargo check',
        build: 'cargo build',
        test: 'cargo test',
      });

      const goDir = path.join(tempDir, 'go_proj');
      await fs.mkdir(goDir, { recursive: true });
      await fs.writeFile(path.join(goDir, 'go.mod'), 'module example.com/demo\n');

      const goCmds = await VerificationRunner.detectCommands(goDir);
      expect(goCmds).toEqual({
        typecheck: 'go vet ./...',
        build: 'go build ./...',
        test: 'go test ./...',
      });
    });

    it('respects explicit command overrides', async () => {
      const emptyDir = path.join(tempDir, 'empty_override');
      await fs.mkdir(emptyDir, { recursive: true });

      const cmds = await VerificationRunner.detectCommands(emptyDir, {
        typecheck: 'custom-tsc',
        test: 'custom-test',
      });
      expect(cmds).toEqual({
        typecheck: 'custom-tsc',
        test: 'custom-test',
      });
    });
  });

  describe('2. runPipeline execution, failFast, and secret redaction', () => {
    it('stops at first failure when failFast is true and marks remaining stages as skipped', async () => {
      const projDir = path.join(tempDir, 'pipeline_failfast');
      await fs.mkdir(projDir, { recursive: true });

      const executed: string[] = [];
      const report = await VerificationRunner.runPipeline({
        workspaceRoot: projDir,
        commands: {
          typecheck: 'cmd-typecheck',
          lint: 'cmd-lint',
          build: 'cmd-build',
          test: 'cmd-test',
        },
        failFast: true,
        executeTerminalCommand: async (command) => {
          executed.push(command);
          if (command === 'cmd-lint') {
            return {
              exitCode: 1,
              output: 'ERROR src/app.ts:10:5 Unexpected any',
            };
          }
          return { exitCode: 0, output: 'ok' };
        },
      });

      expect(executed).toEqual(['cmd-typecheck', 'cmd-lint']);
      expect(report.passed).toBe(false);
      expect(report.failedStage).toBe('lint');
      expect(report.stages.map((s) => [s.stage, s.status])).toEqual([
        ['typecheck', 'passed'],
        ['lint', 'failed'],
        ['build', 'skipped'],
        ['test', 'skipped'],
      ]);
      expect(report.stages[2]!.durationMs).toBe(0);
      expect(report.stages[3]!.durationMs).toBe(0);
      expect(report.stages[1]!.errorSummary).toContain('Unexpected any');
    });

    it('runs all stages when failFast is false even after an earlier failure', async () => {
      const projDir = path.join(tempDir, 'pipeline_full');
      await fs.mkdir(projDir, { recursive: true });

      const executed: string[] = [];
      const report = await VerificationRunner.runPipeline({
        workspaceRoot: projDir,
        commands: {
          typecheck: 'cmd-typecheck',
          lint: 'cmd-lint',
          build: 'cmd-build',
          test: 'cmd-test',
        },
        failFast: false,
        executeTerminalCommand: async (command) => {
          executed.push(command);
          if (command === 'cmd-typecheck' || command === 'cmd-test') {
            return { exitCode: 1, output: `FAIL ${command}` };
          }
          return { exitCode: 0, output: 'ok' };
        },
      });

      expect(executed).toEqual(['cmd-typecheck', 'cmd-lint', 'cmd-build', 'cmd-test']);
      expect(report.passed).toBe(false);
      expect(report.failedStage).toBe('typecheck');
      expect(report.stages.map((s) => [s.stage, s.status])).toEqual([
        ['typecheck', 'failed'],
        ['lint', 'passed'],
        ['build', 'passed'],
        ['test', 'failed'],
      ]);
    });

    it('returns passed: true when all stages are skipped', async () => {
      const bareDir = path.join(tempDir, 'bare_repo');
      await fs.mkdir(bareDir, { recursive: true });

      const report = await VerificationRunner.runPipeline({
        workspaceRoot: bareDir,
      });

      expect(report.passed).toBe(true);
      expect(report.failedStage).toBeUndefined();
      expect(report.stages.every((s) => s.status === 'skipped' && s.durationMs === 0)).toBe(true);
    });

    it('redacts high-risk secrets in stage output and errorSummary', async () => {
      const projDir = path.join(tempDir, 'pipeline_redact');
      await fs.mkdir(projDir, { recursive: true });

      const leakedToken = 'ghp_1234567890abcdefghij1234567890abcd';
      const leakedAnthropic = 'sk-ant-api03-secretvalue1234567890abcdef';

      const report = await VerificationRunner.runPipeline({
        workspaceRoot: projDir,
        stages: ['typecheck'],
        commands: { typecheck: 'cmd-typecheck' },
        executeTerminalCommand: async () => ({
          exitCode: 1,
          output: `ERROR token=${leakedToken} key=${leakedAnthropic}`,
        }),
      });

      const stage = report.stages[0]!;
      expect(stage.status).toBe('failed');
      expect(stage.output).not.toContain(leakedToken);
      expect(stage.output).not.toContain(leakedAnthropic);
      expect(stage.output).toContain('[REDACTED:github-token]');
      expect(stage.output).toContain('[REDACTED:anthropic-key]');
      expect(stage.errorSummary).not.toContain(leakedToken);
      expect(stage.errorSummary).not.toContain(leakedAnthropic);
    });
  });

  describe('3. AutoTestRepairPlugin multi-stage integration', () => {
    it('triggers self-correction when typecheck fails before test and records verificationReport', async () => {
      const pluginDir = path.join(tempDir, 'plugin_multistage');
      await fs.mkdir(pluginDir, { recursive: true });
      await fs.writeFile(path.join(pluginDir, 'pnpm-lock.yaml'), '');
      await fs.writeFile(
        path.join(pluginDir, 'package.json'),
        JSON.stringify({
          scripts: {
            typecheck: 'tsc --noEmit',
            build: 'tsup',
            test: 'vitest run',
          },
        }),
      );

      const executedCommands: string[] = [];
      let typecheckAttempt = 0;

      const engine = new AgentCoreEngine({
        workspaceRoot: pluginDir,
        executeTerminalCommand: async (command) => {
          executedCommands.push(command);
          if (command === 'pnpm typecheck') {
            typecheckAttempt++;
            if (typecheckAttempt === 1) {
              return {
                exitCode: 2,
                output: "ERROR app.ts(1,15): error TS2322: Type 'string' is not assignable to type 'number'.",
              };
            }
          }
          return { exitCode: 0, output: 'ok' };
        },
      });

      const observedPrompts: string[] = [];
      const mockProvider = new MockProvider({
        script: [
          {
            thought: 'Write initial app.ts',
            text: 'Writing app.ts',
            toolCalls: [
              {
                id: 'c_write',
                name: 'write_to_file',
                arguments: { path: 'app.ts', content: 'export const x: number = "bad";' },
              },
            ],
          },
          { text: 'Done initial write' },
          {
            thought: 'Fix type error in app.ts',
            text: 'Fixing app.ts',
            toolCalls: [
              {
                id: 'c_fix',
                name: 'replace_file_content',
                arguments: {
                  path: 'app.ts',
                  targetContent: '"bad"',
                  replacementContent: '42',
                },
              },
            ],
          },
          { text: 'Fixed and verified.' },
        ],
      });

      const origStream = mockProvider.streamCompletion.bind(mockProvider);
      mockProvider.streamCompletion = async (messages, systemPrompt, tools, onChunk, signal) => {
        const lastUser = [...messages].reverse().find((m) => m.role === 'user');
        if (lastUser) observedPrompts.push(lastUser.content);
        return origStream(messages, systemPrompt, tools, onChunk, signal);
      };

      await engine.startTask('Create app.ts cleanly', {
        customProvider: mockProvider,
        autoTest: true,
      });

      // Turn 1 stopped at typecheck; Turn 2 passed typecheck -> build -> test
      expect(executedCommands).toEqual([
        'pnpm typecheck',
        'pnpm typecheck',
        'pnpm build',
        'pnpm test',
      ]);

      expect(observedPrompts.some((p) => p.includes('失敗階段: typecheck') && p.includes('TS2322'))).toBe(true);

      const taskState = engine.getTaskState();
      expect(taskState?.status).toBe('completed');
      expect(taskState?.autoTestStatus?.passed).toBe(true);
      expect(taskState?.autoTestStatus?.verificationReport?.passed).toBe(true);
      expect(taskState?.autoTestStatus?.verificationReport?.stages.map((s) => [s.stage, s.status])).toEqual([
        ['typecheck', 'passed'],
        ['lint', 'skipped'],
        ['build', 'passed'],
        ['test', 'passed'],
      ]);
      expect(engine.getLatestVerificationReport(pluginDir)?.passed).toBe(true);
    });
  });

  describe('4. AgentCoreEngine.mergeWorktree verification gate & force override', () => {
    it('blocks worktree merge when verification fails and allows merge when force: true', async () => {
      const repoDir = path.join(tempDir, 'git_worktree_gate');
      await fs.mkdir(repoDir, { recursive: true });
      await execFileAsync('git', ['init'], { cwd: repoDir });
      await execFileAsync('git', ['config', 'core.autocrlf', 'false'], { cwd: repoDir });
      await execFileAsync('git', ['config', 'user.email', 'test@harni.local'], { cwd: repoDir });
      await execFileAsync('git', ['config', 'user.name', 'Harni Test'], { cwd: repoDir });

      await fs.writeFile(
        path.join(repoDir, 'package.json'),
        JSON.stringify({ scripts: { typecheck: 'tsc --noEmit', test: 'vitest run' } }),
        'utf-8',
      );
      await fs.writeFile(path.join(repoDir, 'pnpm-lock.yaml'), '', 'utf-8');
      await fs.writeFile(path.join(repoDir, 'index.ts'), 'export const a = 1;\n', 'utf-8');
      await execFileAsync('git', ['add', '.'], { cwd: repoDir });
      await execFileAsync('git', ['commit', '-m', 'init'], { cwd: repoDir });

      let shouldFailVerification = true;
      const engine = new AgentCoreEngine({
        workspaceRoot: repoDir,
        executeTerminalCommand: async (command) => {
          if (shouldFailVerification && command === 'pnpm typecheck') {
            return { exitCode: 1, output: 'ERROR index.ts(1,1): error TS1005: ; expected' };
          }
          return { exitCode: 0, output: 'ok' };
        },
      });

      const sessionId = 'sess_wt_gate';
      const wt = await engine.getGitCheckpointService().createWorktree(repoDir, sessionId);
      await fs.writeFile(path.join(wt.worktreePath, 'feature.ts'), 'export const feat = 2;\n', 'utf-8');

      // 1. Blocked by verification gate
      const blockedRes = await engine.mergeWorktree(sessionId, 'feat: blocked');
      expect(blockedRes.success).toBe(false);
      expect(blockedRes.blockedByVerification).toBe(true);
      expect(blockedRes.verificationReport?.passed).toBe(false);
      expect(blockedRes.verificationReport?.failedStage).toBe('typecheck');

      // Worktree still exists and feature.ts is NOT in main repo yet
      await expect(fs.access(path.join(repoDir, 'feature.ts'))).rejects.toThrow();
      expect(engine.getActiveWorktree(sessionId)).not.toBeNull();

      // 2. Manual force override merges successfully
      const forcedRes = await engine.mergeWorktree(sessionId, 'feat: force merge', {
        force: true,
      });
      expect(forcedRes.success).toBe(true);
      expect(forcedRes.blockedByVerification).toBeUndefined();
      expect(await fs.readFile(path.join(repoDir, 'feature.ts'), 'utf-8')).toContain('feat = 2');
      expect(engine.getActiveWorktree(sessionId)).toBeNull();

      // Ensure variable used cleanly
      shouldFailVerification = false;
    });
  });
});
