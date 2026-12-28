import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CLI_VERSION } from '../src/index.js';

const BIN_PATH = path.resolve(__dirname, '../dist/bin.js');

interface ExecCliResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

function runBin(
  args: string[],
  options: { input?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<ExecCliResult> {
  return new Promise((resolve) => {
    const child = execFile(
      process.execPath,
      [BIN_PATH, ...args],
      {
        env: options.env ?? process.env,
        timeout: 30_000,
      },
      (error, stdout, stderr) => {
        const code =
          error && typeof (error as { code?: unknown }).code === 'number'
            ? ((error as { code: number }).code)
            : error
              ? 1
              : 0;
        resolve({
          exitCode: code,
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? ''),
        });
      },
    );
    if (options.input !== undefined) {
      child.stdin?.end(options.input);
    } else {
      child.stdin?.end();
    }
  });
}

describe('CLI binary smoke tests', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'harni-cli-bin-'));
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('prints help and version with exit code 0', async () => {
    const helpRes = await runBin(['--help']);
    expect(helpRes.exitCode).toBe(0);
    expect(helpRes.stdout).toContain('harni exec');
    expect(helpRes.stdout).toContain('harni verify');

    const versionRes = await runBin(['--version']);
    expect(versionRes.exitCode).toBe(0);
    expect(versionRes.stdout.trim()).toBe(CLI_VERSION);
  }, 60000);

  it('exits with code 2 when prompt is empty on stdin or credentials are missing', async () => {
    const emptyPromptRes = await runBin(['exec'], { input: '   \n' });
    expect(emptyPromptRes.exitCode).toBe(2);
    expect(emptyPromptRes.stderr).toContain('Missing prompt');

    const minimalEnv: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      TEMP: process.env.TEMP,
      TMP: process.env.TMP,
      HOME: tempDir,
      USERPROFILE: tempDir,
    };
    const missingCredsRes = await runBin(
      ['exec', 'hello', '--provider', 'anthropic', '--no-db-credentials', '--no-dotenv'],
      { env: minimalEnv },
    );
    expect(missingCredsRes.exitCode).toBe(2);
    expect(missingCredsRes.stderr).toContain('ANTHROPIC_API_KEY');
  }, 60000);

  it('runs verify subcommand and reports pass (0) and fail (4) as JSON', async () => {
    const passRes = await runBin([
      'verify',
      '--cwd',
      tempDir,
      '--stages',
      'test',
      '--test-cmd',
      'node -e "process.exit(0)"',
      '--format',
      'json',
    ]);
    expect(passRes.exitCode).toBe(0);
    const passJson = JSON.parse(passRes.stdout) as { ok: boolean; report: { passed: boolean } };
    expect(passJson.ok).toBe(true);
    expect(passJson.report.passed).toBe(true);

    const failRes = await runBin([
      'verify',
      '--cwd',
      tempDir,
      '--stages',
      'test',
      '--test-cmd',
      'node -e "process.exit(1)"',
      '--format',
      'json',
    ]);
    expect(failRes.exitCode).toBe(4);
    const failJson = JSON.parse(failRes.stdout) as { ok: boolean; report: { passed: boolean } };
    expect(failJson.ok).toBe(false);
    expect(failJson.report.passed).toBe(false);
  }, 60000);

  it('runs sandbox status --format json and reports platform capabilities', async () => {
    const res = await runBin(['sandbox', 'status', '--format', 'json', '--no-db-credentials']);
    expect(res.exitCode).toBe(0);
    const json = JSON.parse(res.stdout) as {
      config: { enabled: boolean; networkMode: string; onUnavailable: string };
      capabilities: { platform: string; supported: boolean; backend: string; unavailableReason?: string };
    };
    expect(json.config.enabled).toBe(false);
    expect(json.capabilities.platform).toBe(process.platform);
    if (process.platform === 'win32') {
      expect(json.capabilities.supported).toBe(false);
      expect(json.capabilities.backend).toBe('none');
      expect(json.capabilities.unavailableReason).toBeTruthy();
    }
  }, 60000);

  it('runs hooks status --format json and hooks --help', async () => {
    const helpRes = await runBin(['hooks', '--help']);
    expect(helpRes.exitCode).toBe(0);
    expect(helpRes.stdout).toContain('harni hooks status');

    const res = await runBin([
      'hooks',
      'status',
      '--cwd',
      tempDir,
      '--format',
      'json',
      '--no-db-credentials',
    ]);
    expect(res.exitCode).toBe(0);
    const json = JSON.parse(res.stdout) as {
      pluginEnabled: boolean;
      config: { enabled: boolean; allowWorkspaceHooks: boolean };
      workspaceHooks: { detectedFiles: string[]; loadedCount: number };
    };
    expect(json.pluginEnabled).toBe(true);
    expect(json.config.enabled).toBe(true);
    expect(json.config.allowWorkspaceHooks).toBe(false);
    expect(json.workspaceHooks.detectedFiles).toEqual([]);
  }, 60000);
});
