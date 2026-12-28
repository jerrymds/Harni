import { describe, expect, it } from 'vitest';
import {
  CLI_VERSION,
  CliUsageError,
  detectOutputFormatFromArgv,
  formatHelpText,
  parseCliArgs,
} from '../src/index.js';

describe('CLI Argument Parsing', () => {
  it('returns root help when argv is empty on a TTY', () => {
    const parsed = parseCliArgs([], { defaultCwd: '/tmp/ws', isStdinTTY: true });
    expect(parsed).toEqual({ kind: 'help', topic: 'root' });
    expect(formatHelpText('root')).toContain(`v${CLI_VERSION}`);
    expect(formatHelpText('root')).toContain('exec');
    expect(formatHelpText('root')).toContain('verify');
  });

  it('reads prompt from stdin when argv is empty on a non-TTY pipe', () => {
    const parsed = parseCliArgs([], { defaultCwd: '/tmp/ws', isStdinTTY: false });
    expect(parsed.kind).toBe('exec');
    if (parsed.kind === 'exec') {
      expect(parsed.options.promptFromStdin).toBe(true);
      expect(parsed.options.cwd).toBe('/tmp/ws');
      expect(parsed.options.mode).toBe('code');
      expect(parsed.options.autoTest).toBe(false);
      expect(parsed.options.checkpoint).toBe(false);
      expect(parsed.options.worktree).toBe(false);
      expect(parsed.options.memory).toBe(false);
      expect(parsed.options.subagents).toBe(false);
    }
  });

  it('supports help topics and version flag', () => {
    expect(parseCliArgs(['-h'], { isStdinTTY: true })).toEqual({ kind: 'help', topic: 'root' });
    expect(parseCliArgs(['help', 'exec'], { isStdinTTY: true })).toEqual({
      kind: 'help',
      topic: 'exec',
    });
    expect(parseCliArgs(['help', 'verify'], { isStdinTTY: true })).toEqual({
      kind: 'help',
      topic: 'verify',
    });
    expect(parseCliArgs(['exec', '--help'], { isStdinTTY: true })).toEqual({
      kind: 'help',
      topic: 'exec',
    });
    expect(parseCliArgs(['verify', '--help'], { isStdinTTY: true })).toEqual({
      kind: 'help',
      topic: 'verify',
    });
    expect(parseCliArgs(['--version'], { isStdinTTY: true })).toEqual({ kind: 'version' });
    expect(parseCliArgs(['-v'], { isStdinTTY: true })).toEqual({ kind: 'version' });
    expect(formatHelpText('exec')).toContain('--auto-test');
    expect(formatHelpText('verify')).toContain('--stages');
  });

  it('parses shorthand -p and exec positional / stdin prompts with full flags', () => {
    const shorthand = parseCliArgs(
      [
        '-p',
        'fix tests',
        '--cwd',
        '/repo',
        '--mode',
        'ask',
        '--provider',
        'anthropic',
        '--model',
        'claude-sonnet-4-5',
        '--thinking',
        'high',
        '--locale',
        'zh-TW',
        '--local-only',
        '-y',
        '-f',
        'jsonl',
        '--writable',
        'packages/**',
        '--writable',
        'apps/server/**',
        '--readonly',
        '**/*.lock',
        '--max-turns',
        '15',
        '--timeout',
        '0',
        '--context-window',
        '64000',
        '--context-file',
        'README.md',
        '--max-test-retries',
        '0',
        '--no-db-credentials',
        '--no-dotenv',
        '-q',
        '--verbose',
      ],
      { defaultCwd: '/default', isStdinTTY: true },
    );
    expect(shorthand.kind).toBe('exec');
    if (shorthand.kind === 'exec') {
      expect(shorthand.options).toMatchObject({
        prompt: 'fix tests',
        promptFromStdin: false,
        cwd: '/repo',
        mode: 'ask',
        provider: 'anthropic',
        model: 'claude-sonnet-4-5',
        thinkingDepth: 'high',
        locale: 'zh-TW',
        localOnly: true,
        autoApprove: true,
        format: 'jsonl',
        writablePaths: ['packages/**', 'apps/server/**'],
        readonlyPaths: ['**/*.lock'],
        maxTurns: 15,
        timeoutSeconds: 0,
        contextWindow: 64000,
        contextFiles: ['README.md'],
        maxTestRetries: 0,
        noDbCredentials: true,
        noDotenv: true,
        quiet: true,
        verbose: true,
      });
    }

    const fromDash = parseCliArgs(['exec', '-', '--format', 'json'], { isStdinTTY: true });
    expect(fromDash.kind).toBe('exec');
    if (fromDash.kind === 'exec') {
      expect(fromDash.options.promptFromStdin).toBe(true);
      expect(fromDash.options.format).toBe('json');
    }

    const rootDash = parseCliArgs(['-'], { isStdinTTY: true });
    expect(rootDash.kind).toBe('exec');
    if (rootDash.kind === 'exec') {
      expect(rootDash.options.promptFromStdin).toBe(true);
    }
  });

  it('resolves negated boolean pairs using last-flag-wins precedence', () => {
    const parsed = parseCliArgs(
      [
        'exec',
        'run task',
        '--auto-test',
        '--no-auto-test',
        '--no-checkpoint',
        '--checkpoint',
        '--worktree',
        '--no-worktree',
        '--memory-db',
        '/tmp/mem.db',
      ],
      { isStdinTTY: true },
    );
    expect(parsed.kind).toBe('exec');
    if (parsed.kind === 'exec') {
      expect(parsed.options.autoTest).toBe(false);
      expect(parsed.options.checkpoint).toBe(true);
      expect(parsed.options.worktree).toBe(false);
      expect(parsed.options.memory).toBe(true);
      expect(parsed.options.memoryDbPath).toBe('/tmp/mem.db');
    }

    const disabledAfterDb = parseCliArgs(
      ['exec', 'run task', '--memory-db', '/tmp/mem.db', '--no-memory'],
      { isStdinTTY: true },
    );
    expect(disabledAfterDb.kind).toBe('exec');
    if (disabledAfterDb.kind === 'exec') {
      expect(disabledAfterDb.options.memory).toBe(false);
      expect(disabledAfterDb.options.memoryDbPath).toBe('/tmp/mem.db');
    }
  });

  it('handles --strict-orchestration with subagents properly', () => {
    const implied = parseCliArgs(['exec', 'plan', '--strict-orchestration'], {
      isStdinTTY: true,
    });
    expect(implied.kind).toBe('exec');
    if (implied.kind === 'exec') {
      expect(implied.options.strictOrchestration).toBe(true);
      expect(implied.options.subagents).toBe(true);
    }

    expect(() =>
      parseCliArgs(['exec', 'plan', '--strict-orchestration', '--no-subagents'], {
        isStdinTTY: true,
      }),
    ).toThrow(CliUsageError);
  });

  it('parses verify subcommand flags', () => {
    const parsed = parseCliArgs(
      [
        'verify',
        '--cwd',
        '/project',
        '--stages',
        'typecheck,test,typecheck',
        '--typecheck-cmd',
        'tsc --noEmit',
        '--lint-cmd',
        'eslint .',
        '--build-cmd',
        'npm run build',
        '--test-cmd',
        'vitest run',
        '--no-fail-fast',
        '--timeout',
        '90',
        '--format',
        'json',
      ],
      { isStdinTTY: true },
    );
    expect(parsed.kind).toBe('verify');
    if (parsed.kind === 'verify') {
      expect(parsed.options).toEqual({
        cwd: '/project',
        stages: ['typecheck', 'test'],
        commands: {
          typecheck: 'tsc --noEmit',
          lint: 'eslint .',
          build: 'npm run build',
          test: 'vitest run',
        },
        failFast: false,
        timeoutSeconds: 90,
        noDbCredentials: false,
        sandbox: {
          allowedDomains: [],
          additionalWritablePaths: [],
          deniedReadPaths: [],
        },
        format: 'json',
        quiet: false,
        verbose: false,
      });
    }
  });

  it('rejects invalid flags, values, bounds, and unknown subcommands', () => {
    expect(() => parseCliArgs(['verfy'], { isStdinTTY: true })).toThrow(CliUsageError);
    expect(() => parseCliArgs(['--unknown-flag'], { isStdinTTY: true })).toThrow(CliUsageError);
    expect(() => parseCliArgs(['exec', 'hi', '--mode', 'plan'], { isStdinTTY: true })).toThrow(
      CliUsageError,
    );
    expect(() => parseCliArgs(['exec', 'hi', '--format', 'yaml'], { isStdinTTY: true })).toThrow(
      CliUsageError,
    );
    expect(() => parseCliArgs(['exec', 'hi', '--thinking', 'max'], { isStdinTTY: true })).toThrow(
      CliUsageError,
    );
    expect(() => parseCliArgs(['exec', 'hi', '--max-turns', '0'], { isStdinTTY: true })).toThrow(
      CliUsageError,
    );
    expect(() =>
      parseCliArgs(['exec', 'hi', '--max-test-retries', '-1'], { isStdinTTY: true }),
    ).toThrow(CliUsageError);
    expect(() => parseCliArgs(['exec', 'hi', '--timeout', '-5'], { isStdinTTY: true })).toThrow(
      CliUsageError,
    );
    expect(() => parseCliArgs(['exec', 'hi', '--timeout', 'abc'], { isStdinTTY: true })).toThrow(
      CliUsageError,
    );
    expect(() =>
      parseCliArgs(['verify', '--stages', 'typecheck,deploy'], { isStdinTTY: true }),
    ).toThrow(CliUsageError);
    expect(() => parseCliArgs(['verify', '--timeout', '0'], { isStdinTTY: true })).toThrow(
      CliUsageError,
    );
    expect(() => parseCliArgs(['exec'], { isStdinTTY: true })).toThrow(CliUsageError);
    expect(() => parseCliArgs(['exec', '-p', 'a', 'extra'], { isStdinTTY: true })).toThrow(
      CliUsageError,
    );
  });

  it('detects output format from raw argv for error reporting', () => {
    expect(detectOutputFormatFromArgv(['exec', '-f', 'json', '--bad'])).toBe('json');
    expect(detectOutputFormatFromArgv(['exec', '--format=jsonl', '--bad'])).toBe('jsonl');
    expect(detectOutputFormatFromArgv(['exec', '--bad'])).toBe('text');
  });

  it('parses OS sandbox flags and sandbox status subcommand', () => {
    const execParsed = parseCliArgs(
      [
        'exec',
        'run build',
        '--sandbox',
        '--sandbox-backend',
        'bubblewrap',
        '--sandbox-allow-domain',
        'registry.npmjs.org',
        '--sandbox-allow-domain',
        '*.github.com',
        '--sandbox-allow-localhost',
        '--sandbox-rw-path',
        '/tmp/cache',
        '--sandbox-deny-read',
        '/home/dev/.env',
        '--sandbox-on-unavailable',
        'unsandboxed',
        '--no-sandbox',
        '--sandbox',
      ],
      { isStdinTTY: true },
    );
    expect(execParsed.kind).toBe('exec');
    if (execParsed.kind === 'exec') {
      expect(execParsed.options.sandbox).toEqual({
        enabled: true,
        backend: 'bubblewrap',
        networkMode: 'allowlist',
        allowedDomains: ['registry.npmjs.org', '*.github.com'],
        allowLocalhostNetwork: true,
        additionalWritablePaths: ['/tmp/cache'],
        deniedReadPaths: ['/home/dev/.env'],
        onUnavailable: 'unsandboxed',
        binaryPath: undefined,
      });
    }

    const disabledParsed = parseCliArgs(
      ['exec', 'hi', '--sandbox', '--no-sandbox'],
      { isStdinTTY: true },
    );
    expect(disabledParsed.kind).toBe('exec');
    if (disabledParsed.kind === 'exec') {
      expect(disabledParsed.options.sandbox.enabled).toBe(false);
    }

    const statusParsed = parseCliArgs(
      ['sandbox', 'status', '--format', 'json', '--sandbox-backend', 'seatbelt', '--no-db-credentials'],
      { isStdinTTY: true },
    );
    expect(statusParsed.kind).toBe('sandbox-status');
    if (statusParsed.kind === 'sandbox-status') {
      expect(statusParsed.options.format).toBe('json');
      expect(statusParsed.options.sandbox.backend).toBe('seatbelt');
      expect(statusParsed.options.noDbCredentials).toBe(true);
    }

    expect(parseCliArgs(['help', 'sandbox'], { isStdinTTY: true })).toEqual({
      kind: 'help',
      topic: 'sandbox',
    });
    expect(parseCliArgs(['sandbox'], { isStdinTTY: true })).toEqual({
      kind: 'help',
      topic: 'sandbox',
    });
    expect(() => parseCliArgs(['sandbox', 'unknown'], { isStdinTTY: true })).toThrow(CliUsageError);
    expect(() =>
      parseCliArgs(['exec', 'hi', '--sandbox-network', 'invalid'], { isStdinTTY: true }),
    ).toThrow(CliUsageError);
    expect(() =>
      parseCliArgs(['exec', 'hi', '--sandbox-allow-domain', '*.com'], { isStdinTTY: true }),
    ).toThrow(CliUsageError);
    expect(() =>
      parseCliArgs(['exec', 'hi', '--sandbox-allow-domain', '169.254.169.254'], {
        isStdinTTY: true,
      }),
    ).toThrow(CliUsageError);
    expect(() =>
      parseCliArgs(['exec', 'hi', '--sandbox-on-unavailable', 'ignore'], { isStdinTTY: true }),
    ).toThrow(CliUsageError);
  });

  it('parses hooks flags and hooks status subcommand', () => {
    const execParsed = parseCliArgs(
      [
        'exec',
        'run task',
        '--hooks',
        '--hooks-config',
        './my-hooks.json',
        '--allow-workspace-hooks',
      ],
      { isStdinTTY: true },
    );
    expect(execParsed.kind).toBe('exec');
    if (execParsed.kind === 'exec') {
      expect(execParsed.options.hooks).toEqual({
        enabled: true,
        hooksConfigPath: './my-hooks.json',
        allowWorkspaceHooks: true,
      });
    }

    const disabledParsed = parseCliArgs(
      ['exec', 'hi', '--hooks', '--no-hooks'],
      { isStdinTTY: true },
    );
    expect(disabledParsed.kind).toBe('exec');
    if (disabledParsed.kind === 'exec') {
      expect(disabledParsed.options.hooks.enabled).toBe(false);
    }

    const statusParsed = parseCliArgs(
      ['hooks', 'status', '--cwd', '/repo', '--format', 'json', '--allow-workspace-hooks'],
      { isStdinTTY: true },
    );
    expect(statusParsed.kind).toBe('hooks-status');
    if (statusParsed.kind === 'hooks-status') {
      expect(statusParsed.options.cwd).toBe('/repo');
      expect(statusParsed.options.format).toBe('json');
      expect(statusParsed.options.hooks.allowWorkspaceHooks).toBe(true);
    }

    expect(parseCliArgs(['help', 'hooks'], { isStdinTTY: true })).toEqual({
      kind: 'help',
      topic: 'hooks',
    });
    expect(parseCliArgs(['hooks'], { isStdinTTY: true })).toEqual({
      kind: 'help',
      topic: 'hooks',
    });
    expect(() => parseCliArgs(['hooks', 'invalid'], { isStdinTTY: true })).toThrow(CliUsageError);
  });
});
