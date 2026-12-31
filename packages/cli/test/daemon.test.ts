import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MockProvider, SqliteAutomationStore } from '@harni/agent-core';
import {
  CLI_EXIT_CODES,
  CliUsageError,
  formatHelpText,
  parseCliArgs,
  runCli,
  type WritableLike,
} from '../src/index.js';

const execFileAsync = promisify(execFile);

class MemoryWriter implements WritableLike {
  public chunks: string[] = [];
  public write(chunk: string): boolean {
    this.chunks.push(chunk);
    return true;
  }
  public text(): string {
    return this.chunks.join('');
  }
}

async function initTempGitRepo(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'harni-cli-daemon-'));
  await execFileAsync('git', ['init', '-b', 'main'], { cwd: dir, windowsHide: true });
  await execFileAsync('git', ['config', 'user.email', 'cli-daemon@example.com'], {
    cwd: dir,
    windowsHide: true,
  });
  await execFileAsync('git', ['config', 'user.name', 'CLI Daemon'], {
    cwd: dir,
    windowsHide: true,
  });
  await fs.mkdir(path.join(dir, 'src'), { recursive: true });
  await fs.writeFile(path.join(dir, 'src', 'app.ts'), 'export const ok = true;\n', 'utf-8');
  await fs.writeFile(path.join(dir, 'README.md'), '# CLI Daemon Test\n', 'utf-8');
  await execFileAsync('git', ['add', '.'], { cwd: dir, windowsHide: true });
  await execFileAsync('git', ['commit', '-m', 'init'], { cwd: dir, windowsHide: true });
  return dir;
}

describe('CLI daemon & trigger commands', () => {
  let repoDir = '';
  let tempDir = '';

  beforeEach(async () => {
    repoDir = await initTempGitRepo();
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'harni-cli-daemon-db-'));
  });

  afterEach(async () => {
    await fs.rm(repoDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 }).catch(() => {});
    await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 }).catch(() => {});
  });

  it('parses daemon start|stop|status|logs and trigger flags and help topics', () => {
    expect(parseCliArgs(['help', 'daemon'], { isStdinTTY: true })).toEqual({
      kind: 'help',
      topic: 'daemon',
    });
    expect(parseCliArgs(['help', 'trigger'], { isStdinTTY: true })).toEqual({
      kind: 'help',
      topic: 'trigger',
    });
    expect(formatHelpText('daemon')).toContain('self-hosted');
    expect(formatHelpText('trigger')).toContain('--kind');

    const startCmd = parseCliArgs(
      [
        'daemon',
        'start',
        '--cwd',
        '/repo',
        '--db-path',
        '/tmp/harni.db',
        '--port',
        '4899',
        '--host',
        '127.0.0.1',
        '--foreground',
        '--pid-file',
        '/tmp/daemon.json',
        '--log-file',
        '/tmp/daemon.log',
        '--poll-git-ms',
        '5000',
        '--no-watch-files',
        '--format',
        'json',
      ],
      { defaultCwd: '/default', isStdinTTY: true },
    );
    expect(startCmd.kind).toBe('daemon-start');
    if (startCmd.kind === 'daemon-start') {
      expect(startCmd.options).toMatchObject({
        cwd: '/repo',
        dbPath: '/tmp/harni.db',
        port: 4899,
        host: '127.0.0.1',
        foreground: true,
        pidFile: '/tmp/daemon.json',
        logFile: '/tmp/daemon.log',
        pollGitMs: 5000,
        watchFiles: false,
        format: 'json',
      });
    }

    const stopCmd = parseCliArgs(
      ['daemon', 'stop', '--pid-file', '/tmp/daemon.json', '--format', 'json'],
      { isStdinTTY: true },
    );
    expect(stopCmd).toEqual({
      kind: 'daemon-stop',
      options: { pidFile: '/tmp/daemon.json', format: 'json' },
    });

    const statusCmd = parseCliArgs(
      ['daemon', 'status', '--pid-file', '/tmp/daemon.json', '--format', 'json'],
      { isStdinTTY: true },
    );
    expect(statusCmd).toEqual({
      kind: 'daemon-status',
      options: { pidFile: '/tmp/daemon.json', format: 'json' },
    });

    const logsCmd = parseCliArgs(
      ['daemon', 'logs', '--log-file', '/tmp/daemon.log', '--lines', '25', '--format', 'json'],
      { isStdinTTY: true },
    );
    expect(logsCmd).toEqual({
      kind: 'daemon-logs',
      options: { logFile: '/tmp/daemon.log', lines: 25, format: 'json' },
    });

    const triggerCmd = parseCliArgs(
      [
        'trigger',
        '--kind',
        'git_push',
        '--automation-id',
        'auto_123',
        '--cwd',
        '/repo',
        '--db-path',
        '/tmp/harni.db',
        '--branch',
        'main',
        '--commit',
        'abc123',
        '--files',
        'src/a.ts,src/b.ts',
        '--event-id',
        'evt-1',
        '--format',
        'json',
      ],
      { isStdinTTY: true },
    );
    expect(triggerCmd.kind).toBe('trigger');
    if (triggerCmd.kind === 'trigger') {
      expect(triggerCmd.options).toMatchObject({
        kind: 'git_push',
        automationId: 'auto_123',
        cwd: '/repo',
        dbPath: '/tmp/harni.db',
        branch: 'main',
        commit: 'abc123',
        files: ['src/a.ts', 'src/b.ts'],
        eventId: 'evt-1',
        format: 'json',
      });
    }

    expect(() => parseCliArgs(['daemon', 'unknown'], { isStdinTTY: true })).toThrow(CliUsageError);
    expect(() => parseCliArgs(['trigger', '--kind', 'bogus'], { isStdinTTY: true })).toThrow(
      CliUsageError,
    );
  });

  it('runs daemon start --foreground, status, logs, stop, and trigger end-to-end with temp workspace & DB', async () => {
    const dbPath = path.join(tempDir, 'harni.db');
    const stateFile = path.join(tempDir, 'daemon.json');
    const logFile = path.join(tempDir, 'logs', 'daemon.log');

    const seedStore = new SqliteAutomationStore({ dbPath, autoExportJson: false });
    const created = seedStore.create({
      name: 'CLI Trigger Auto',
      prompt: 'Inspect git push.',
      cronExpression: '0 9 * * *',
      timezone: 'UTC',
      workspaceRoot: repoDir,
      verificationEnabled: false,
      triggers: {
        enabled: true,
        kinds: ['git_push', 'file_change'],
        cooldownMs: 0,
        dedupeWindowMs: 300_000,
        branchPatterns: ['main'],
      },
    });
    seedStore.update(created.id, { enabled: true, pausedReason: null });
    seedStore.close();

    // 1. Run `harni trigger` via runCli with MockProvider
    const trigOut = new MemoryWriter();
    const trigErr = new MemoryWriter();
    const trigCode = await runCli(
      [
        'trigger',
        '--kind',
        'git_push',
        '--automation-id',
        created.id,
        '--cwd',
        repoDir,
        '--db-path',
        dbPath,
        '--branch',
        'main',
        '--commit',
        'deadbeef1234',
        '--files',
        'src/app.ts',
        '--event-id',
        'cli-evt-1',
        '--format',
        'json',
      ],
      {
        stdout: trigOut,
        stderr: trigErr,
        isStdinTTY: true,
        isStderrTTY: true,
        customProvider: new MockProvider({
          script: [
            {
              text: 'CLI trigger completed cleanly.',
              usage: { promptTokens: 30, completionTokens: 10, totalTokens: 40 },
            },
          ],
        }),
      },
    );
    expect(trigCode).toBe(CLI_EXIT_CODES.SUCCESS);
    const trigJson = JSON.parse(trigOut.text()) as {
      ok: boolean;
      dispatchedCount: number;
      results: Array<{ automationId: string; outcome: string; runStatus: string }>;
    };
    expect(trigJson.ok).toBe(true);
    expect(trigJson.dispatchedCount).toBe(1);
    expect(trigJson.results[0]).toMatchObject({
      automationId: created.id,
      outcome: 'triggered',
      runStatus: 'succeeded',
    });

    // 2. Run `harni daemon start --foreground` and inspect status while running, then stop via AbortController
    const fgController = new AbortController();
    const fgOut = new MemoryWriter();
    const fgErr = new MemoryWriter();
    const fgPromise = runCli(
      [
        'daemon',
        'start',
        '--foreground',
        '--cwd',
        repoDir,
        '--db-path',
        dbPath,
        '--pid-file',
        stateFile,
        '--log-file',
        logFile,
        '--no-http',
        '--poll-git-ms',
        '0',
        '--format',
        'json',
      ],
      {
        stdout: fgOut,
        stderr: fgErr,
        isStdinTTY: true,
        isStderrTTY: true,
        signal: fgController.signal,
      },
    );

    // Wait briefly for daemon.json to be written
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const exists = await fs
        .access(stateFile)
        .then(() => true)
        .catch(() => false);
      if (exists) {
        const raw = await fs.readFile(stateFile, 'utf-8').catch(() => '');
        if (raw.includes('"running": true')) break;
      }
      await new Promise((r) => setTimeout(r, 50));
    }

    // 3. Check `harni daemon status`
    const statusOut = new MemoryWriter();
    const statusCode = await runCli(
      ['daemon', 'status', '--pid-file', stateFile, '--format', 'json'],
      { stdout: statusOut, stderr: new MemoryWriter(), isStdinTTY: true, isStderrTTY: true },
    );
    expect(statusCode).toBe(CLI_EXIT_CODES.SUCCESS);
    const statusJson = JSON.parse(statusOut.text()) as {
      running: boolean;
      pid?: number;
      armedAutomations: number;
      selfHostedNote: string;
    };
    expect(statusJson.running).toBe(true);
    expect(statusJson.pid).toBe(process.pid);
    expect(statusJson.armedAutomations).toBe(1);
    expect(statusJson.selfHostedNote.toLowerCase()).toContain('self-hosted');

    // Abort foreground daemon cleanly
    fgController.abort();
    const fgExitCode = await fgPromise;
    expect(fgExitCode).toBe(CLI_EXIT_CODES.SUCCESS);

    // 4. Check `harni daemon status` after stop -> running: false
    const postStatusOut = new MemoryWriter();
    await runCli(
      ['daemon', 'status', '--pid-file', stateFile, '--format', 'json'],
      { stdout: postStatusOut, stderr: new MemoryWriter(), isStdinTTY: true, isStderrTTY: true },
    );
    const postStatusJson = JSON.parse(postStatusOut.text()) as { running: boolean };
    expect(postStatusJson.running).toBe(false);

    // 5. Check `harni daemon logs`
    const logsOut = new MemoryWriter();
    const logsCode = await runCli(
      ['daemon', 'logs', '--log-file', logFile, '--lines', '20', '--format', 'json'],
      { stdout: logsOut, stderr: new MemoryWriter(), isStdinTTY: true, isStderrTTY: true },
    );
    expect(logsCode).toBe(CLI_EXIT_CODES.SUCCESS);
    const logsJson = JSON.parse(logsOut.text()) as { exists: boolean; lines: string[] };
    expect(logsJson.exists).toBe(true);
    expect(logsJson.lines.some((l) => l.includes('AutomationDaemon started'))).toBe(true);

    // 6. Check `harni daemon stop` when already stopped
    const stopOut = new MemoryWriter();
    const stopCode = await runCli(
      ['daemon', 'stop', '--pid-file', stateFile, '--format', 'json'],
      { stdout: stopOut, stderr: new MemoryWriter(), isStdinTTY: true, isStderrTTY: true },
    );
    expect(stopCode).toBe(CLI_EXIT_CODES.SUCCESS);
    const stopJson = JSON.parse(stopOut.text()) as { alreadyStopped: boolean };
    expect(stopJson.alreadyStopped).toBe(true);
  }, 30_000);
});
