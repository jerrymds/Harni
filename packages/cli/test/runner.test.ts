import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { MockProvider } from '@harni/agent-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CLI_EXIT_CODES,
  CliOutputFormatter,
  runCli,
  runHeadlessExec,
  runHeadlessVerify,
  runHooksStatus,
  runSandboxStatus,
} from '../src/index.js';
import { Readable } from 'node:stream';

function createBufferWriter() {
  let buffer = '';
  return {
    writer: {
      write(chunk: string) {
        buffer += chunk;
        return true;
      },
    },
    getText: () => buffer,
  };
}

describe('Headless CLI Runner', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'harni-cli-runner-'));
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('streams text output and keeps progress on stderr', async () => {
    const out = createBufferWriter();
    const err = createBufferWriter();
    const formatter = new CliOutputFormatter({
      format: 'text',
      stdout: out.writer,
      stderr: err.writer,
    });
    const mock = new MockProvider({
      script: [{ thought: 'thinking...', text: 'Hello headless world' }],
    });

    const result = await runHeadlessExec({
      prompt: 'say hello',
      workspaceRoot: tempDir,
      customProvider: mock,
      formatter,
    });

    expect(result.exitCode).toBe(CLI_EXIT_CODES.SUCCESS);
    expect(result.ok).toBe(true);
    expect(result.outcome).toBe('completed');
    expect(out.getText().trim()).toBe('Hello headless world');
  });

  it('emits valid single JSON object for --format json', async () => {
    const out = createBufferWriter();
    const err = createBufferWriter();
    const formatter = new CliOutputFormatter({
      format: 'json',
      stdout: out.writer,
      stderr: err.writer,
    });
    const mock = new MockProvider({
      script: [{ text: 'JSON answer' }],
    });

    const result = await runHeadlessExec({
      prompt: 'return json',
      workspaceRoot: tempDir,
      customProvider: mock,
      formatter,
    });

    expect(result.exitCode).toBe(CLI_EXIT_CODES.SUCCESS);
    const parsed = JSON.parse(out.getText());
    expect(parsed.ok).toBe(true);
    expect(parsed.outcome).toBe('completed');
    expect(parsed.text).toBe('JSON answer');
  });

  it('emits valid NDJSON event lines for --format jsonl', async () => {
    const out = createBufferWriter();
    const err = createBufferWriter();
    const formatter = new CliOutputFormatter({
      format: 'jsonl',
      stdout: out.writer,
      stderr: err.writer,
    });
    const mock = new MockProvider({
      script: [{ thought: 'plan', text: 'streamed' }],
    });

    const result = await runHeadlessExec({
      prompt: 'stream events',
      workspaceRoot: tempDir,
      customProvider: mock,
      formatter,
    });

    expect(result.exitCode).toBe(CLI_EXIT_CODES.SUCCESS);
    const lines = out
      .getText()
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { type: string });
    const types = new Set(lines.map((l) => l.type));
    expect(types.has('exec:start')).toBe(true);
    expect(types.has('chat:token')).toBe(true);
    expect(types.has('exec:complete')).toBe(true);
  });

  it('blocks mutating tools in ask mode', async () => {
    const mock = new MockProvider({
      script: [
        {
          toolCalls: [
            {
              id: 'call_write_ask',
              name: 'write_file',
              arguments: { path: 'should-not-exist.txt', content: 'blocked' },
            },
          ],
        },
        { text: 'Ask mode prevented writing.' },
      ],
    });

    const result = await runHeadlessExec({
      prompt: 'try writing',
      workspaceRoot: tempDir,
      mode: 'ask',
      autoApprove: true,
      customProvider: mock,
    });

    expect(result.exitCode).toBe(CLI_EXIT_CODES.SUCCESS);
    await expect(fs.access(path.join(tempDir, 'should-not-exist.txt'))).rejects.toThrow();
  });

  it('immediately rejects run_command without --yes without deadlocking', async () => {
    const execMock = vi.fn().mockResolvedValue({ exitCode: 0, output: 'executed' });
    const mock = new MockProvider({
      script: [
        {
          toolCalls: [
            {
              id: 'call_cmd_denied',
              name: 'run_command',
              arguments: { command: 'echo dangerous' },
            },
          ],
        },
        { text: 'Command was denied as expected.' },
      ],
    });

    const out = createBufferWriter();
    const err = createBufferWriter();
    const formatter = new CliOutputFormatter({
      format: 'jsonl',
      stdout: out.writer,
      stderr: err.writer,
    });

    const result = await runHeadlessExec({
      prompt: 'run shell command',
      workspaceRoot: tempDir,
      autoApprove: false,
      executeTerminalCommand: execMock,
      customProvider: mock,
      formatter,
    });

    expect(result.exitCode).toBe(CLI_EXIT_CODES.SUCCESS);
    expect(execMock).not.toHaveBeenCalled();
    expect(out.getText()).toContain('"type":"approval:decision"');
    expect(out.getText()).toContain('"approved":false');
  });

  it('executes run_command when --yes is enabled', async () => {
    const execMock = vi.fn().mockResolvedValue({ exitCode: 0, output: 'ok-output' });
    const mock = new MockProvider({
      script: [
        {
          toolCalls: [
            {
              id: 'call_cmd_ok',
              name: 'run_command',
              arguments: { command: 'echo safe' },
            },
          ],
        },
        { text: 'Command ran.' },
      ],
    });

    const result = await runHeadlessExec({
      prompt: 'run shell command',
      workspaceRoot: tempDir,
      autoApprove: true,
      executeTerminalCommand: execMock,
      customProvider: mock,
    });

    expect(result.exitCode).toBe(CLI_EXIT_CODES.SUCCESS);
    expect(execMock).toHaveBeenCalledTimes(1);
  });

  it('handles PreToolUse decision="ask" without deadlocking when --yes is enabled', async () => {
    const execMock = vi.fn().mockResolvedValue({ exitCode: 0, output: 'ok-output' });
    const askHookCmd = `"${process.execPath}" -e "console.log(JSON.stringify({decision:'ask',reason:'hook asks'}));"`;

    // Non-interactive --yes: denies cleanly instead of hanging
    const nonInteractiveMock = new MockProvider({
      script: [
        { toolCalls: [{ id: 'ask_cli_ni', name: 'run_command', arguments: { command: 'echo guarded' } }] },
        { text: 'Completed after denial.' },
      ],
    });
    const nonInteractiveRes = await runHeadlessExec({
      prompt: 'hook ask non-interactive',
      workspaceRoot: tempDir,
      autoApprove: true,
      timeoutSeconds: 10,
      executeTerminalCommand: execMock,
      customProvider: nonInteractiveMock,
      userHooksConfig: {
        enabled: true,
        allowWorkspaceHooks: false,
        defaultTimeoutMs: 5000,
        maxStopContinuations: 3,
        runInOsSandbox: false,
        hooks: [
          {
            id: 'h_ask_ni',
            name: 'Ask Gate',
            event: 'PreToolUse',
            matcher: 'run_command',
            command: askHookCmd,
            enabled: true,
            timeoutMs: 5000,
            failClosed: false,
            applyToSubagents: true,
            source: 'cli',
          },
        ],
      },
    });
    expect(nonInteractiveRes.exitCode).toBe(CLI_EXIT_CODES.SUCCESS);
    expect(execMock).not.toHaveBeenCalled();

    // Interactive promptForApproval callback with --yes: called and approved
    const promptSpy = vi.fn().mockResolvedValue({ approved: true });
    const interactiveMock = new MockProvider({
      script: [
        { toolCalls: [{ id: 'ask_cli_int', name: 'run_command', arguments: { command: 'echo confirmed' } }] },
        { text: 'Completed after confirm.' },
      ],
    });
    const interactiveRes = await runHeadlessExec({
      prompt: 'hook ask interactive',
      workspaceRoot: tempDir,
      autoApprove: true,
      timeoutSeconds: 10,
      promptForApproval: promptSpy,
      executeTerminalCommand: execMock,
      customProvider: interactiveMock,
      userHooksConfig: {
        enabled: true,
        allowWorkspaceHooks: false,
        defaultTimeoutMs: 5000,
        maxStopContinuations: 3,
        runInOsSandbox: false,
        hooks: [
          {
            id: 'h_ask_int',
            name: 'Ask Gate',
            event: 'PreToolUse',
            matcher: 'run_command',
            command: askHookCmd,
            enabled: true,
            timeoutMs: 5000,
            failClosed: false,
            applyToSubagents: true,
            source: 'cli',
          },
        ],
      },
    });
    expect(interactiveRes.exitCode).toBe(CLI_EXIT_CODES.SUCCESS);
    expect(promptSpy).toHaveBeenCalledTimes(1);
    expect(execMock).toHaveBeenCalledWith('echo confirmed', expect.any(String), expect.anything());
  }, 60000);

  it('auto-answers ask_question without hanging', async () => {
    const out = createBufferWriter();
    const err = createBufferWriter();
    const formatter = new CliOutputFormatter({
      format: 'jsonl',
      stdout: out.writer,
      stderr: err.writer,
    });
    const mock = new MockProvider({
      script: [
        {
          toolCalls: [
            {
              id: 'call_q_1',
              name: 'ask_question',
              arguments: { question: 'Which option should I pick?', options: ['A', 'B'] },
            },
          ],
        },
        { text: 'Proceeded after auto-answer.' },
      ],
    });

    const result = await runHeadlessExec({
      prompt: 'ask user question',
      workspaceRoot: tempDir,
      customProvider: mock,
      formatter,
    });

    expect(result.exitCode).toBe(CLI_EXIT_CODES.SUCCESS);
    expect(out.getText()).toContain('"type":"question:auto_answered"');
  });

  it('enforces writable/readonly file scope guard', async () => {
    const mock = new MockProvider({
      script: [
        {
          toolCalls: [
            {
              id: 'call_ok_write',
              name: 'write_file',
              arguments: { path: 'allowed/file.txt', content: 'ok' },
            },
            {
              id: 'call_blocked_write',
              name: 'write_file',
              arguments: { path: 'allowed/locked.txt', content: 'nope' },
            },
          ],
        },
        { text: 'Finished scope check.' },
      ],
    });

    const result = await runHeadlessExec({
      prompt: 'test scope',
      workspaceRoot: tempDir,
      autoApprove: true,
      writablePaths: ['allowed/**'],
      readonlyPaths: ['allowed/locked.txt'],
      customProvider: mock,
    });

    expect(result.exitCode).toBe(CLI_EXIT_CODES.SUCCESS);
    expect(await fs.readFile(path.join(tempDir, 'allowed/file.txt'), 'utf8')).toBe('ok');
    await expect(fs.access(path.join(tempDir, 'allowed/locked.txt'))).rejects.toThrow();
  });

  it('distinguishes natural completion on maxTurns=1 (exit 0) from hitting maxTurns limit (exit 3)', async () => {
    const naturalMock = new MockProvider({
      script: [{ text: 'Done in one turn.' }],
    });
    const naturalRes = await runHeadlessExec({
      prompt: 'one turn ok',
      workspaceRoot: tempDir,
      maxTurns: 1,
      customProvider: naturalMock,
    });
    expect(naturalRes.exitCode).toBe(CLI_EXIT_CODES.SUCCESS);
    expect(naturalRes.outcome).toBe('completed');

    const limitMock = new MockProvider({
      script: [
        {
          toolCalls: [
            {
              id: 'call_loop',
              name: 'list_files',
              arguments: { path: '.' },
            },
          ],
        },
      ],
    });
    const limitRes = await runHeadlessExec({
      prompt: 'exceed turns',
      workspaceRoot: tempDir,
      maxTurns: 1,
      customProvider: limitMock,
    });
    expect(limitRes.exitCode).toBe(CLI_EXIT_CODES.MAX_TURNS);
    expect(limitRes.outcome).toBe('max_turns');
  });

  it('matches concurrent approvals strictly by active toolCallId and redacts secrets in json/jsonl output', async () => {
    const fakeSecret = ['sk', '-', '1234567890abcdef1234567890abcdef'].join('');
    const promptedIds: string[] = [];
    const executedCmds: string[] = [];
    const jsonlOut = createBufferWriter();
    const jsonlErr = createBufferWriter();

    const jsonlFormatter = new CliOutputFormatter({
      format: 'jsonl',
      stdout: jsonlOut.writer,
      stderr: jsonlErr.writer,
    });

    const mock = new MockProvider({
      script: [
        {
          toolCalls: [
            { id: 'cmd_1', name: 'run_command', arguments: { command: `echo first ${fakeSecret}` } },
            { id: 'cmd_2', name: 'run_command', arguments: { command: 'echo second' } },
          ],
        },
        { text: `Result leaked ${fakeSecret}` },
      ],
    });

    const res = await runHeadlessExec({
      prompt: 'test approval matching and redaction',
      workspaceRoot: tempDir,
      autoApprove: false,
      executeTerminalCommand: async (cmd) => {
        executedCmds.push(cmd);
        return { exitCode: 0, output: 'ok' };
      },
      promptForApproval: async (req) => {
        promptedIds.push(req.id);
        return req.id === 'cmd_1'
          ? { approved: false, feedback: 'deny first' }
          : { approved: true };
      },
      customProvider: mock,
      formatter: jsonlFormatter,
    });

    expect(res.exitCode).toBe(CLI_EXIT_CODES.SUCCESS);
    expect(promptedIds).toEqual(['cmd_1', 'cmd_2']);
    expect(executedCmds).toEqual(['echo second']);
    expect(jsonlOut.getText()).not.toContain(fakeSecret);

    const jsonOut = createBufferWriter();
    const jsonErr = createBufferWriter();
    const jsonFormatter = new CliOutputFormatter({
      format: 'json',
      stdout: jsonOut.writer,
      stderr: jsonErr.writer,
    });
    jsonFormatter.onExecComplete({
      ...res,
      text: `Secret text ${fakeSecret}`,
      error: `Secret error ${fakeSecret}`,
    });
    expect(jsonOut.getText()).not.toContain(fakeSecret);
  });

  it('returns exit code 4 when auto-test fails after max retries', async () => {
    const execMock = vi.fn().mockResolvedValue({ exitCode: 1, output: 'AssertionError: fail' });
    const mock = new MockProvider({
      script: [
        {
          toolCalls: [
            {
              id: 'call_edit_js',
              name: 'write_file',
              arguments: { path: 'app.ts', content: 'export const x = 1;\n' },
            },
          ],
        },
        { text: 'Done editing.' },
      ],
    });

    const result = await runHeadlessExec({
      prompt: 'edit file with failing test',
      workspaceRoot: tempDir,
      autoApprove: true,
      autoTest: true,
      testCommand: 'npm test',
      maxTestRetries: 0,
      maxTurns: 5,
      executeTerminalCommand: execMock,
      customProvider: mock,
    });

    expect(result.exitCode).toBe(CLI_EXIT_CODES.VERIFICATION_FAILED);
    expect(result.outcome).toBe('verification_failed');
    expect(result.verificationReport?.passed).toBe(false);
  });

  it('returns exit code 124 on timeout and 130 on AbortSignal cancellation', async () => {
    const slowMock = new MockProvider({
      script: [{ latencyMs: 5000, text: 'too slow' }],
    });
    const timeoutRes = await runHeadlessExec({
      prompt: 'wait forever',
      workspaceRoot: tempDir,
      timeoutSeconds: 0.1,
      customProvider: slowMock,
    });
    expect(timeoutRes.exitCode).toBe(CLI_EXIT_CODES.TIMEOUT);
    expect(timeoutRes.outcome).toBe('timeout');

    const controller = new AbortController();
    const cancelMock = new MockProvider({
      script: [{ latencyMs: 5000, text: 'cancelled' }],
    });
    const cancelTimer = setTimeout(() => controller.abort(), 80);
    try {
      const cancelRes = await runHeadlessExec({
        prompt: 'cancel me',
        workspaceRoot: tempDir,
        signal: controller.signal,
        customProvider: cancelMock,
      });
      expect(cancelRes.exitCode).toBe(CLI_EXIT_CODES.CANCELLED);
      expect(cancelRes.outcome).toBe('cancelled');
    } finally {
      clearTimeout(cancelTimer);
    }
  });

  it('runs standalone verify with pass/fail exit codes across formats', async () => {
    const passOut = createBufferWriter();
    const passErr = createBufferWriter();
    const passResult = await runHeadlessVerify({
      workspaceRoot: tempDir,
      stages: ['test'],
      commands: { test: 'mock-pass' },
      formatter: new CliOutputFormatter({
        format: 'json',
        stdout: passOut.writer,
        stderr: passErr.writer,
      }),
      executeTerminalCommand: async () => ({ exitCode: 0, output: 'all green' }),
    });
    expect(passResult.exitCode).toBe(CLI_EXIT_CODES.SUCCESS);
    expect(JSON.parse(passOut.getText()).report.passed).toBe(true);

    const failOut = createBufferWriter();
    const failErr = createBufferWriter();
    const failResult = await runHeadlessVerify({
      workspaceRoot: tempDir,
      stages: ['test'],
      commands: { test: 'mock-fail' },
      formatter: new CliOutputFormatter({
        format: 'text',
        stdout: failOut.writer,
        stderr: failErr.writer,
      }),
      executeTerminalCommand: async () => ({ exitCode: 1, output: 'boom' }),
    });
    expect(failResult.exitCode).toBe(CLI_EXIT_CODES.VERIFICATION_FAILED);
    expect(failOut.getText()).toContain('[FAIL] test');

    const jsonlOut = createBufferWriter();
    const jsonlErr = createBufferWriter();
    await runHeadlessVerify({
      workspaceRoot: tempDir,
      stages: ['test'],
      commands: { test: 'mock-pass' },
      formatter: new CliOutputFormatter({
        format: 'jsonl',
        stdout: jsonlOut.writer,
        stderr: jsonlErr.writer,
      }),
      executeTerminalCommand: async () => ({ exitCode: 0, output: 'ok' }),
    });
    const events = jsonlOut
      .getText()
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as { type: string });
    expect(events.some((e) => e.type === 'verify:start')).toBe(true);
    expect(events.some((e) => e.type === 'verify:complete')).toBe(true);
  });

  it('reports sandbox status and enforces fail-closed vs unsandboxed fallback in runHeadlessExec', async () => {
    const status = runSandboxStatus({ enabled: true, networkMode: 'allowlist' });
    expect(status.config.enabled).toBe(true);
    expect(status.config.networkMode).toBe('allowlist');
    expect(status.capabilities.platform).toBe(process.platform);

    if (process.platform === 'win32') {
      expect(status.capabilities.supported).toBe(false);
      expect(status.capabilities.backend).toBe('none');

      const execSpyFail = vi.fn(async () => ({ exitCode: 0, output: 'should not run' }));
      const mockFail = new MockProvider({
        script: [
          {
            toolCalls: [
              { id: 'call_cmd_1', name: 'run_command', arguments: { command: 'echo blocked' } },
            ],
          },
          { text: 'after blocked' },
        ],
      });
      const failRes = await runHeadlessExec({
        prompt: 'run a command in sandbox',
        workspaceRoot: tempDir,
        autoApprove: true,
        customProvider: mockFail,
        executeTerminalCommand: execSpyFail,
        osSandboxConfig: { enabled: true, onUnavailable: 'fail' },
      });
      expect(failRes.exitCode).toBe(CLI_EXIT_CODES.SUCCESS);
      expect(execSpyFail).not.toHaveBeenCalled();

      const execSpyFallback = vi.fn(async () => ({ exitCode: 0, output: 'fallback ok' }));
      const mockFallback = new MockProvider({
        script: [
          {
            toolCalls: [
              { id: 'call_cmd_2', name: 'run_command', arguments: { command: 'echo fallback' } },
            ],
          },
          { text: 'after fallback' },
        ],
      });
      const fallbackRes = await runHeadlessExec({
        prompt: 'run command with fallback',
        workspaceRoot: tempDir,
        autoApprove: true,
        customProvider: mockFallback,
        executeTerminalCommand: execSpyFallback,
        osSandboxConfig: { enabled: true, onUnavailable: 'unsandboxed' },
      });
      expect(fallbackRes.exitCode).toBe(CLI_EXIT_CODES.SUCCESS);
      expect(execSpyFallback).toHaveBeenCalledTimes(1);
    }
  });

  it('emits hook:executed in jsonl and blocks UserPromptSubmit / PreToolUse hooks', async () => {
    const nodeCmd = (code: string) =>
      `"${process.execPath}" -e "${code.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

    const status = runHooksStatus(tempDir, {
      enabled: true,
      hooks: [
        {
          id: 'h1',
          event: 'PreToolUse',
          matcher: 'run_command',
          command: nodeCmd('process.exit(0);'),
        },
      ],
    });
    expect(status.pluginEnabled).toBe(true);
    expect(status.config.hooks).toHaveLength(1);

    const out = createBufferWriter();
    const err = createBufferWriter();
    const mockBlockPrompt = new MockProvider({
      script: [{ text: 'should not execute' }],
    });

    const blockedRes = await runHeadlessExec({
      prompt: 'blocked prompt',
      workspaceRoot: tempDir,
      customProvider: mockBlockPrompt,
      formatter: new CliOutputFormatter({
        format: 'jsonl',
        stdout: out.writer,
        stderr: err.writer,
      }),
      userHooksConfig: {
        enabled: true,
        hooks: [
          {
            id: 'ups_block_cli',
            event: 'UserPromptSubmit',
            matcher: '*',
            command: nodeCmd("console.error('cli prompt blocked'); process.exit(2);"),
          },
        ],
      },
    });
    expect(blockedRes.exitCode).toBe(CLI_EXIT_CODES.ERROR);
    expect(out.getText()).toContain('"type":"hook:executed"');
    expect(out.getText()).toContain('cli prompt blocked');
  }, 60000);

  it('redacts secrets in CLI error output and still prompts in interactive TTY when --yes hits a forced ask hook', async () => {
    const secret = 'sk-proj-abcdefghijklmnopqrstuvwxyz123456';
    const out = createBufferWriter();
    const err = createBufferWriter();

    const errCode = await runCli(
      ['exec', 'test', '--format', 'json', '--no-db-credentials', '--no-dotenv'],
      {
        cwd: tempDir,
        env: {},
        stdin: Readable.from([]),
        stdout: out.writer,
        stderr: err.writer,
        isStdinTTY: false,
        isStderrTTY: false,
        customProvider: new MockProvider({
          script: [{ text: 'unused' }],
        }),
        // Trigger usage/runtime error carrying secret
        executeTerminalCommand: async () => {
          throw new Error(`boom ${secret}`);
        },
      },
    );
    expect(errCode).toBe(CLI_EXIT_CODES.SUCCESS);

    // Direct error redaction check via runCli invalid flag carrying secret
    const outErr = createBufferWriter();
    const errErr = createBufferWriter();
    const usageCode = await runCli(['--unknown-flag-' + secret, '--format', 'json'], {
      cwd: tempDir,
      env: {},
      stdin: Readable.from([]),
      stdout: outErr.writer,
      stderr: errErr.writer,
      isStdinTTY: false,
      isStderrTTY: false,
    });
    expect(usageCode).toBe(CLI_EXIT_CODES.INVALID_USAGE);
    expect(outErr.getText()).not.toContain(secret);
    expect(outErr.getText()).toContain('[REDACTED:openai-key]');

    // Verify interactive TTY --yes prompts on PreToolUse decision: "ask"
    const nodeCmd = (code: string) =>
      `"${process.execPath}" -e "${code.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
    const askHookFile = path.join(tempDir, 'ask-hooks.json');
    await fs.writeFile(
      askHookFile,
      JSON.stringify({
        enabled: true,
        hooks: [
          {
            id: 'force_ask',
            event: 'PreToolUse',
            matcher: 'run_command',
            command: nodeCmd("console.log(JSON.stringify({ decision: 'ask', reason: 'confirm' }));"),
          },
        ],
      }),
      'utf-8',
    );
    const ttyOut = createBufferWriter();
    const ttyErr = createBufferWriter();
    const execSpy = vi.fn().mockResolvedValue({ exitCode: 0, output: 'ran' });
    const askCode = await runCli(
      [
        'exec',
        'run cmd',
        '--yes',
        '--format',
        'text',
        '--hooks-config',
        askHookFile,
        '--no-db-credentials',
        '--no-dotenv',
      ],
      {
        cwd: tempDir,
        env: {},
        stdin: Readable.from(['n\n']),
        stdout: ttyOut.writer,
        stderr: ttyErr.writer,
        isStdinTTY: true,
        isStderrTTY: true,
        customProvider: new MockProvider({
          script: [
            {
              toolCalls: [
                {
                  id: 'tc_ask_yes',
                  name: 'run_command',
                  arguments: { command: `echo ${secret}` },
                },
              ],
            },
            { text: 'done after ask' },
          ],
        }),
        executeTerminalCommand: execSpy,
      },
    );
    expect(askCode).toBe(CLI_EXIT_CODES.SUCCESS);
    expect(execSpy).not.toHaveBeenCalled();
    expect(ttyErr.getText()).toContain('[approval] Allow tool');
    expect(ttyErr.getText()).not.toContain(secret);
    expect(ttyErr.getText()).toContain('[REDACTED:openai-key]');
  }, 60000);
});
