import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { SkillRegistry } from '../src/index.js';

const execFileAsync = promisify(execFile);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const MONOREPO_ROOT = path.resolve(__dirname, '../../..');
const SKILL_DIR = path.join(MONOREPO_ROOT, '.agents', 'skills', 'agent-path-guard');
const SKILL_MD_PATH = path.join(SKILL_DIR, 'SKILL.md');
const README_MD_PATH = path.join(SKILL_DIR, 'README.md');
const CLI_REF_PATH = path.join(SKILL_DIR, 'references', 'cli-reference.md');
const LOGO_PNG_PATH = path.join(SKILL_DIR, 'assets', 'logo.png');
const SMOKE_TEST_PATH = path.join(SKILL_DIR, 'tests', 'smoke.test.js');
const SKILL_ZIP_PATH = path.join(MONOREPO_ROOT, '.agents', 'skills', 'agent-path-guard.zip');
const SCRIPT_PATH = path.join(SKILL_DIR, 'scripts', 'agent-path-guard.js');

interface CliRunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

function runCliRaw(args: string[], options: { cwd?: string; stdin?: string } = {}): Promise<CliRunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SCRIPT_PATH, ...args], {
      cwd: options.cwd ?? MONOREPO_ROOT,
      windowsHide: true,
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];

    child.stdout.on('data', (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => stderrChunks.push(chunk));
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({
        exitCode: code ?? 1,
        stdout: Buffer.concat(stdoutChunks).toString('utf-8'),
        stderr: Buffer.concat(stderrChunks).toString('utf-8'),
      });
    });

    if (options.stdin !== undefined) {
      child.stdin.write(options.stdin);
    }
    child.stdin.end();
  });
}

async function runCliJson<T = Record<string, unknown>>(
  args: string[],
  options: { cwd?: string; stdin?: string } = {},
): Promise<{ exitCode: number; payload: T; stderr: string }> {
  const res = await runCliRaw([...args, '--json'], options);
  const trimmed = res.stdout.trim();
  if (!trimmed) {
    throw new Error(`CLI emitted empty stdout (exit=${res.exitCode}): ${res.stderr}`);
  }
  return {
    exitCode: res.exitCode,
    payload: JSON.parse(trimmed) as T,
    stderr: res.stderr,
  };
}

function readZipEntryNames(buf: Buffer): string[] {
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      const commentLen = buf.readUInt16LE(i + 20);
      if (i + 22 + commentLen === buf.length) {
        eocdOffset = i;
        break;
      }
    }
  }
  if (eocdOffset < 0) {
    throw new Error('Invalid ZIP file: End of Central Directory not found');
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  let pos = buf.readUInt32LE(eocdOffset + 16);
  const names: string[] = [];

  for (let i = 0; i < totalEntries; i++) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) {
      throw new Error(`Invalid ZIP central directory signature at offset ${pos}`);
    }
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    names.push(buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf-8'));
    pos += 46 + nameLen + extraLen + commentLen;
  }

  return names;
}

async function initTempGitRepo(dir: string): Promise<void> {
  await fs.mkdir(dir, { recursive: true });
  await execFileAsync('git', ['init'], { cwd: dir, windowsHide: true });
  await execFileAsync('git', ['config', 'core.autocrlf', 'false'], {
    cwd: dir,
    windowsHide: true,
  });
  await execFileAsync('git', ['config', 'user.email', 'test@harni.dev'], {
    cwd: dir,
    windowsHide: true,
  });
  await execFileAsync('git', ['config', 'user.name', 'Harni Test'], {
    cwd: dir,
    windowsHide: true,
  });
}

// Construct synthetic credentials dynamically so static secret scanners do not trigger on test code
function buildSyntheticSecrets() {
  const openai = ['sk-proj-', '1234567890abcdefghijklmnop'].join('');
  const anthropic = ['sk-ant-', 'api03-1234567890abcdefghijklmnop'].join('');
  const google = ['AIza', 'SyDaGmWKa4JsXZ-HjGw7ISLn_3namBGt9z1'].join('');
  const github = ['ghp_', '1234567890abcdefghijklmnopqrstuv'].join('');
  const githubPat = ['github_pat_', '11ABCDEFG0123456789_abcdefghijklmnop'].join('');
  const aws = ['AKIA', 'IOSFODNN7EXAMPLE'].join('');
  const slack = ['xoxb-', '1234567890-1234567890-abcdef'].join('');
  const stripe = ['sk_live_', '51N1234567890abcdefghij'].join('');
  const npm = ['npm_', '1234567890abcdefghijklmnopqrstuv'].join('');
  const pypi = ['pypi-', 'AgEIcHlwaS5vcmcCJDEyMzQ1Njc4OTA'].join('');
  const bearer = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.' + 'payload.sig';
  const dbPass = ['S3cr3t', 'Pass!'].join('');
  const dbUrl = `postgres://admin:${dbPass}@db.internal:5432/prod`;
  const redisPass = ['redis_secret_', 'pass_99'].join('');
  const redisUrl = `redis://:${redisPass}@127.0.0.1:6379`;
  const envApi = ['my_actual_secret_', 'value_12345'].join('');
  const envDbPass = ['super_secret_', 'db_password'].join('');
  const pemBlock = [
    '-----BEGIN ' + 'RSA PRIVATE KEY-----',
    'MIIEowIBAAKCAQEAtestkeymaterial',
    '-----END ' + 'RSA PRIVATE KEY-----',
  ].join('\n');

  return {
    openai,
    anthropic,
    google,
    github,
    githubPat,
    aws,
    slack,
    stripe,
    npm,
    pypi,
    bearer,
    dbPass,
    dbUrl,
    redisPass,
    redisUrl,
    envApi,
    envDbPass,
    pemBlock,
  };
}

describe('agent-path-guard Skill & CLI Integration Tests', () => {
  const testRoot = path.join(os.tmpdir(), `harni_agent_path_guard_skill_${Date.now()}`);

  beforeAll(async () => {
    await fs.mkdir(testRoot, { recursive: true });
  });

  afterAll(async () => {
    await fs.rm(testRoot, { recursive: true, force: true });
  });

  describe('1. Skill Discovery & Agensi Package Hygiene', () => {
    it('discovers agent-path-guard skill via SkillRegistry.discoverWorkspaceSkills', async () => {
      const registry = new SkillRegistry(false);
      const discovered = await registry.discoverWorkspaceSkills(MONOREPO_ROOT);

      const skill = discovered.find((s) => s.name === 'agent-path-guard');
      expect(skill).toBeDefined();
      expect(skill?.name).toBe('agent-path-guard');
      expect(skill?.category).toBe('custom');
      expect(skill?.description).toContain('pre-flight path guard');
      expect(skill?.requiredTools).toEqual([]);
      expect(skill?.instructions).toContain('agent-path-guard.js');
      expect(skill?.instructions).toContain('cli-reference.md');
    });

    it('contains valid Agensi SKILL.md frontmatter and documentation without external website URLs', async () => {
      const [md, readme, cliRef, smoke] = await Promise.all([
        fs.readFile(SKILL_MD_PATH, 'utf-8'),
        fs.readFile(README_MD_PATH, 'utf-8'),
        fs.readFile(CLI_REF_PATH, 'utf-8'),
        fs.readFile(SMOKE_TEST_PATH, 'utf-8'),
      ]);

      const fmMatch = md.match(/^---\r?\n([\s\S]*?)\r?\n---/);
      expect(fmMatch).not.toBeNull();
      const fm = fmMatch![1];

      expect(fm).toMatch(/^name:\s*agent-path-guard$/m);
      expect(fm).toMatch(/^version:\s*1\.0\.0$/m);
      const summaryMatch = fm.match(/^summary:\s*(.+)$/m);
      expect(summaryMatch).not.toBeNull();
      expect(summaryMatch![1].trim().length).toBeLessThanOrEqual(160);
      expect(fm).toMatch(/^description:\s*.+/m);
      expect(fm).toMatch(/^tags:\s*\r?\n\s+-\s+security/m);
      expect(fm).toMatch(/^keywords:[\s\S]*?\r?\n\s+-\s+path-guard/m);
      expect(fm).toMatch(/^keywords:[\s\S]*?\r?\n\s+-\s+pre-flight-guard/m);
      expect(fm).toMatch(/^keywords:[\s\S]*?\r?\n\s+-\s+agent-path-guard/m);
      expect(fm).toMatch(/^keywords:[\s\S]*?\r?\n\s+-\s+staged-gate/m);
      expect(fm).not.toMatch(/^\s+-\s+secret-guard$/m);
      expect(fm).not.toContain('secret-scanner');
      expect(fm).toMatch(/^use_cases:\s*\r?\n\s+-\s+/m);
      expect(fm).not.toMatch(/^category:/m);
      expect(fm).not.toMatch(/^tools:/m);

      expect(md).toContain('# Agent Path Guard: Pre-Flight Secret & Staged Gate');
      expect(md).toContain('os.tmpdir()');
      expect(md).not.toContain('short-lived temporary');

      for (const doc of [md, readme, cliRef, smoke]) {
        expect(doc).not.toMatch(/https?:\/\//i);
      }
      expect(readme).toContain('Agent Path Guard');
      expect(readme).toContain('Node.js 18+');
      expect(readme).toContain('assets/');
      expect(readme).toContain('logo.png');
      expect(readme).toContain('smoke.test.js');
      expect(readme).toContain('os.tmpdir()');
      expect(smoke).toContain('os.tmpdir()');
    });

    it('includes a valid 512x512 PNG logo within Agensi size limits', async () => {
      const logoBuf = await fs.readFile(LOGO_PNG_PATH);
      expect(logoBuf.length).toBeGreaterThan(0);
      expect(logoBuf.length).toBeLessThanOrEqual(2 * 1024 * 1024);
      expect(logoBuf.subarray(0, 8)).toEqual(
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      );
      expect(logoBuf.subarray(12, 16).toString('ascii')).toBe('IHDR');
      expect(logoBuf.readUInt32BE(16)).toBe(512);
      expect(logoBuf.readUInt32BE(20)).toBe(512);
    });

    it('packages agent-path-guard.zip with POSIX forward-slash entries', async () => {
      const zipBuf = await fs.readFile(SKILL_ZIP_PATH);
      const entries = readZipEntryNames(zipBuf).sort();
      expect(entries).toEqual([
        'agent-path-guard/README.md',
        'agent-path-guard/SKILL.md',
        'agent-path-guard/assets/logo.png',
        'agent-path-guard/package.json',
        'agent-path-guard/references/cli-reference.md',
        'agent-path-guard/scripts/agent-path-guard.js',
        'agent-path-guard/tests/smoke.test.js',
      ]);
      for (const entry of entries) {
        expect(entry).not.toContain('\\');
      }
    });

    it('passes self-dogfooding scan with zero findings on .agents/skills/agent-path-guard', async () => {
      const res = await runCliJson<{
        success: boolean;
        scannedFilesCount: number;
        skippedBinaryOrLargeCount: number;
        hasFindings: boolean;
        exposedProtectedFiles: unknown[];
        contentFindings: unknown[];
      }>(['scan', '.agents/skills/agent-path-guard', '--workspace', MONOREPO_ROOT, '--fail-on-findings']);

      expect(res.exitCode).toBe(0);
      expect(res.payload.success).toBe(true);
      expect(res.payload.scannedFilesCount).toBe(6);
      expect(res.payload.skippedBinaryOrLargeCount).toBe(1);
      expect(res.payload.hasFindings).toBe(false);
      expect(res.payload.exposedProtectedFiles).toEqual([]);
      expect(res.payload.contentFindings).toEqual([]);
    });

    it('passes bundled standalone Node.js smoke tests', async () => {
      const { stdout } = await execFileAsync(process.execPath, [SMOKE_TEST_PATH], {
        cwd: MONOREPO_ROOT,
        windowsHide: true,
      });
      expect(stdout).toContain('pass 7');
      expect(stdout).toContain('fail 0');
    });
  });

  describe('2. check Command (Path Protection, Ignore Precedence, Symlinks & Traversal)', () => {
    let wsCheck: string;

    beforeAll(async () => {
      wsCheck = path.join(testRoot, 'ws_check');
      await fs.mkdir(path.join(wsCheck, 'certs'), { recursive: true });
      await fs.mkdir(path.join(wsCheck, 'src', 'ignored-sub'), { recursive: true });
      await fs.mkdir(path.join(wsCheck, 'private-vault'), { recursive: true });
      await fs.mkdir(path.join(wsCheck, 'logs'), { recursive: true });

      await fs.writeFile(path.join(wsCheck, '.env'), 'SECRET=val123456\n', 'utf-8');
      await fs.writeFile(path.join(wsCheck, '.env.local'), 'SECRET=val123456\n', 'utf-8');
      await fs.writeFile(path.join(wsCheck, '.env.test'), 'TEST_FLAG=allowed\n', 'utf-8');
      await fs.writeFile(path.join(wsCheck, '.env.override'), 'OVERRIDE=1\n', 'utf-8');
      await fs.writeFile(path.join(wsCheck, '.env.example'), 'API_KEY=your_key_here\n', 'utf-8');
      await fs.writeFile(path.join(wsCheck, '.env.sample'), 'PORT=3000\n', 'utf-8');
      await fs.writeFile(path.join(wsCheck, '.env.template'), 'PORT=3000\n', 'utf-8');
      await fs.writeFile(path.join(wsCheck, '.env.dist'), 'PORT=3000\n', 'utf-8');
      await fs.writeFile(path.join(wsCheck, 'app.env.example'), 'PORT=3000\n', 'utf-8');
      await fs.writeFile(path.join(wsCheck, 'certs', 'server.key'), 'KEY\n', 'utf-8');
      await fs.writeFile(path.join(wsCheck, 'certs', 'cert.p12'), 'P12\n', 'utf-8');
      await fs.writeFile(path.join(wsCheck, 'id_rsa'), 'SSH\n', 'utf-8');
      await fs.writeFile(path.join(wsCheck, 'secrets.json'), '{}\n', 'utf-8');
      await fs.writeFile(path.join(wsCheck, 'service-account-prod.json'), '{}\n', 'utf-8');
      await fs.writeFile(path.join(wsCheck, '.npmrc'), 'auth\n', 'utf-8');
      await fs.writeFile(path.join(wsCheck, 'private-vault', 'notes.txt'), 'vault\n', 'utf-8');
      await fs.writeFile(path.join(wsCheck, 'private-vault', 'public.txt'), 'public\n', 'utf-8');
      await fs.writeFile(path.join(wsCheck, 'src', 'index.ts'), 'export const ok = 1;\n', 'utf-8');
      await fs.writeFile(path.join(wsCheck, 'src', 'secret.txt'), 'secret\n', 'utf-8');
      await fs.writeFile(path.join(wsCheck, 'logs', 'build.log'), 'log\n', 'utf-8');

      await fs.writeFile(
        path.join(wsCheck, '.harniignore'),
        [
          'private-vault/',
          '!private-vault/public.txt',
          'src/secret.txt',
          '!.env.test',
          '.env.override',
        ].join('\n'),
        'utf-8',
      );
      await fs.writeFile(
        path.join(wsCheck, '.secretguardignore'),
        ['!.env.override', 'extra-guarded.txt', '!config/prod.internal'].join('\n'),
        'utf-8',
      );
      await fs.writeFile(
        path.join(wsCheck, '.gitignore'),
        ['*.log', '!logs/important.log', 'src/ignored-sub/'].join('\n'),
        'utf-8',
      );

      // Directory junction on Windows / symlink on POSIX pointing to private-vault
      const aliasPath = path.join(wsCheck, 'public-link');
      const targetVault = path.join(wsCheck, 'private-vault');
      await fs.symlink(targetVault, aliasPath, process.platform === 'win32' ? 'junction' : 'dir');
    });

    it('blocks default secret files and allows template files', async () => {
      const blockedTargets = [
        '.env',
        '.env.local',
        'certs/server.key',
        'certs/cert.p12',
        'id_rsa',
        'secrets.json',
        'service-account-prod.json',
        '.npmrc',
      ];

      const blockedRes = await runCliJson<{
        allAllowed: boolean;
        blockedCount: number;
        results: Array<{ path: string; blocked: boolean; reason?: string }>;
      }>(['check', ...blockedTargets, '--workspace', wsCheck, '--fail-on-blocked']);

      expect(blockedRes.exitCode).toBe(2);
      expect(blockedRes.payload.allAllowed).toBe(false);
      expect(blockedRes.payload.blockedCount).toBe(blockedTargets.length);
      for (const r of blockedRes.payload.results) {
        expect(r.blocked).toBe(true);
        expect(r.reason).toBe('default-secret');
      }

      const allowedTargets = [
        '.env.example',
        '.env.sample',
        '.env.template',
        '.env.dist',
        'app.env.example',
        'src/index.ts',
      ];

      const allowedRes = await runCliJson<{
        allAllowed: boolean;
        blockedCount: number;
        results: Array<{ path: string; blocked: boolean }>;
      }>(['check', ...allowedTargets, '--workspace', wsCheck, '--fail-on-blocked']);

      expect(allowedRes.exitCode).toBe(0);
      expect(allowedRes.payload.allAllowed).toBe(true);
      expect(allowedRes.payload.blockedCount).toBe(0);
    });

    it('applies .harniignore, .secretguardignore, negations, and .gitignore mode rules', async () => {
      const res = await runCliJson<{
        results: Array<{
          path: string;
          blocked: boolean;
          reason?: string;
          ruleSource?: string;
          ignoreNegationBlocked?: boolean;
          ignoredNegationPattern?: string;
          ignoredNegationSource?: string;
        }>;
      }>([
        'check',
        'private-vault/notes.txt',
        'private-vault/public.txt',
        'src/secret.txt',
        '.env.test',
        '.env.override',
        'extra-guarded.txt',
        'logs/build.log',
        '--workspace',
        wsCheck,
        '--mode',
        'read',
      ]);

      const byPath = new Map(res.payload.results.map((r) => [r.path, r]));
      expect(byPath.get('private-vault/notes.txt')?.blocked).toBe(true);
      expect(byPath.get('private-vault/notes.txt')?.reason).toBe('harniignore');
      // Non-built-in negation in ignore file works by default
      expect(byPath.get('private-vault/public.txt')?.blocked).toBe(false);
      expect(byPath.get('private-vault/public.txt')?.ruleSource).toBe('negated-harniignore');
      expect(byPath.get('src/secret.txt')?.blocked).toBe(true);

      // Repo !negation cannot bypass built-in secret files by default
      expect(byPath.get('.env.test')?.blocked).toBe(true);
      expect(byPath.get('.env.test')?.reason).toBe('default-secret');
      expect(byPath.get('.env.test')?.ignoreNegationBlocked).toBe(true);
      expect(byPath.get('.env.test')?.ignoredNegationPattern).toBe('!.env.test');
      expect(byPath.get('.env.test')?.ignoredNegationSource).toBe('harniignore');

      expect(byPath.get('.env.override')?.blocked).toBe(true);
      expect(byPath.get('.env.override')?.reason).toBe('default-secret');
      expect(byPath.get('.env.override')?.ignoreNegationBlocked).toBe(true);
      expect(byPath.get('.env.override')?.ignoredNegationPattern).toBe('!.env.override');
      expect(byPath.get('.env.override')?.ignoredNegationSource).toBe('secretguardignore');

      expect(byPath.get('extra-guarded.txt')?.blocked).toBe(true);
      expect(byPath.get('extra-guarded.txt')?.reason).toBe('secretguardignore');
      // .gitignore allowed in read mode unless --block-gitignored
      expect(byPath.get('logs/build.log')?.blocked).toBe(false);

      // Explicit --allow authorizes reading a built-in secret file
      const allowCliRes = await runCliJson<{
        results: Array<{ path: string; blocked: boolean; ruleSource?: string }>;
      }>(['check', '.env.test', '--workspace', wsCheck, '--allow', '.env.test']);
      expect(allowCliRes.payload.results[0]?.blocked).toBe(false);
      expect(allowCliRes.payload.results[0]?.ruleSource).toBe('extra-allow');

      // Explicit --allow-ignore-negation-override honors repo negations for built-in secrets
      const negOverrideRes = await runCliJson<{
        results: Array<{ path: string; blocked: boolean; ruleSource?: string }>;
      }>([
        'check',
        '.env.test',
        '.env.override',
        '--workspace',
        wsCheck,
        '--allow-ignore-negation-override',
      ]);
      const negByPath = new Map(negOverrideRes.payload.results.map((r) => [r.path, r]));
      expect(negByPath.get('.env.test')?.blocked).toBe(false);
      expect(negByPath.get('.env.test')?.ruleSource).toBe('negated-harniignore');
      expect(negByPath.get('.env.override')?.blocked).toBe(false);
      expect(negByPath.get('.env.override')?.ruleSource).toBe('negated-secretguardignore');

      const discoverRes = await runCliJson<{
        results: Array<{ path: string; blocked: boolean; reason?: string }>;
      }>(['check', 'logs/build.log', '--workspace', wsCheck, '--mode', 'discover']);
      expect(discoverRes.payload.results[0]?.blocked).toBe(true);
      expect(discoverRes.payload.results[0]?.reason).toBe('gitignore');

      const strictGitRes = await runCliJson<{
        results: Array<{ path: string; blocked: boolean; reason?: string }>;
      }>(['check', 'logs/build.log', '--workspace', wsCheck, '--mode', 'read', '--block-gitignored']);
      expect(strictGitRes.payload.results[0]?.blocked).toBe(true);
      expect(strictGitRes.payload.results[0]?.reason).toBe('gitignore');
    });

    it('supports --deny, --allow, --no-default-secrets, Windows backslashes, traversal, and symlink/junction defense', async () => {
      const customRes = await runCliJson<{
        results: Array<{ path: string; blocked: boolean; reason?: string }>;
      }>([
        'check',
        'config/prod.internal',
        './certs\\server.key',
        'certs\\public-allow.key',
        '--workspace',
        wsCheck,
        '--deny',
        '*.internal',
        '--allow',
        'certs/public-allow.key',
        '--allow-ignore-negation-override',
      ]);

      const byPath = new Map(customRes.payload.results.map((r) => [r.path, r]));
      // --deny cannot be weakened by repo !config/prod.internal even with --allow-ignore-negation-override
      expect(byPath.get('config/prod.internal')?.blocked).toBe(true);
      expect(byPath.get('config/prod.internal')?.reason).toBe('custom-deny');
      expect(byPath.get('./certs\\server.key')?.blocked).toBe(true);
      expect(byPath.get('certs\\public-allow.key')?.blocked).toBe(false);

      const noDefaultRes = await runCliJson<{
        results: Array<{ blocked: boolean }>;
      }>(['check', '.env', '--workspace', wsCheck, '--no-default-secrets']);
      expect(noDefaultRes.payload.results[0]?.blocked).toBe(false);

      const traversalRes = await runCliJson<{
        results: Array<{ blocked: boolean; reason?: string }>;
      }>(['check', '../outside.txt', '--workspace', wsCheck]);
      expect(traversalRes.payload.results[0]?.blocked).toBe(true);
      expect(traversalRes.payload.results[0]?.reason).toBe('path-traversal');

      const symlinkRes = await runCliJson<{
        results: Array<{
          blocked: boolean;
          reason?: string;
          resolvedViaSymlink?: boolean;
          resolvedTarget?: string;
        }>;
      }>(['check', 'public-link/notes.txt', '--workspace', wsCheck]);
      expect(symlinkRes.payload.results[0]?.blocked).toBe(true);
      expect(symlinkRes.payload.results[0]?.reason).toBe('harniignore');
      expect(symlinkRes.payload.results[0]?.resolvedViaSymlink).toBe(true);
      expect(symlinkRes.payload.results[0]?.resolvedTarget).toBe('private-vault/notes.txt');
    });
  });

  describe('3. redact Command (13 Detectors, Idempotency, Placeholders & Protected --file Guard)', () => {
    let wsRedact: string;
    const secrets = buildSyntheticSecrets();

    beforeAll(async () => {
      wsRedact = path.join(testRoot, 'ws_redact');
      await fs.mkdir(wsRedact, { recursive: true });
      await fs.writeFile(path.join(wsRedact, '.env'), `OPENAI_API_KEY=${secrets.openai}\n`, 'utf-8');
      await fs.writeFile(
        path.join(wsRedact, 'app.log'),
        `Connecting with ${secrets.dbUrl} and token ${secrets.github}\n`,
        'utf-8',
      );
    });

    it('redacts all 13 credential classes cleanly and is idempotent on second pass', async () => {
      const raw = [
        `OPENAI=${secrets.openai}`,
        `ANTHROPIC=${secrets.anthropic}`,
        `GOOGLE=${secrets.google}`,
        `GITHUB=${secrets.github}`,
        `GITHUB_PAT=${secrets.githubPat}`,
        `AWS=${secrets.aws}`,
        `SLACK=${secrets.slack}`,
        `STRIPE=${secrets.stripe}`,
        `NPM=${secrets.npm}`,
        `PYPI=${secrets.pypi}`,
        `Authorization: Bearer ${secrets.bearer}`,
        `DB=${secrets.dbUrl}`,
        `REDIS=${secrets.redisUrl}`,
        `API_KEY=${secrets.envApi}`,
        `DB_PASSWORD="${secrets.envDbPass}"`,
        secrets.pemBlock,
      ].join('\n');

      const firstPass = await runCliJson<{
        success: boolean;
        redactionCount: number;
        matchedTypes: string[];
        text: string;
      }>(['redact', '--stdin', '--fail-on-findings'], { stdin: raw });

      expect(firstPass.exitCode).toBe(2);
      expect(firstPass.payload.success).toBe(true);
      expect(firstPass.payload.redactionCount).toBeGreaterThanOrEqual(15);
      expect(firstPass.payload.matchedTypes).toEqual(
        expect.arrayContaining([
          'openai-key',
          'anthropic-key',
          'google-api-key',
          'github-token',
          'aws-access-key',
          'slack-token',
          'stripe-key',
          'npm-token',
          'pypi-token',
          'bearer-token',
          'db-url',
          'env-secret',
          'private-key',
        ]),
      );

      expect(firstPass.payload.text).not.toContain(secrets.openai);
      expect(firstPass.payload.text).not.toContain(secrets.dbPass);
      expect(firstPass.payload.text).not.toContain('MIIEowIBAAKCAQEAtestkeymaterial');
      expect(firstPass.payload.text).toContain('OPENAI=[REDACTED:openai-key]');
      expect(firstPass.payload.text).toContain('Authorization: Bearer [REDACTED:bearer-token]');
      expect(firstPass.payload.text).toContain('DB_PASSWORD="[REDACTED:env-secret]"');
      expect(firstPass.payload.text).toContain('[REDACTED:private-key]');

      // Second pass must be idempotent
      const secondPass = await runCliJson<{
        redactionCount: number;
        text: string;
      }>(['redact', '--stdin', '--fail-on-findings'], { stdin: firstPass.payload.text });

      expect(secondPass.exitCode).toBe(0);
      expect(secondPass.payload.redactionCount).toBe(0);
      expect(secondPass.payload.text).toBe(firstPass.payload.text);
      expect(secondPass.payload.text).not.toContain('[REDACTED:[REDACTED:');

      // Plain stdin pipe mode (without --json)
      const pipePass = await runCliRaw(['redact', '--stdin'], {
        stdin: `GITHUB=${secrets.github}\n`,
      });
      expect(pipePass.exitCode).toBe(0);
      expect(pipePass.stdout).toBe('GITHUB=[REDACTED:github-token]\n');
    });

    it('preserves placeholders and normal TypeScript code without false positives', async () => {
      const safeText = [
        'API_KEY=your_key_here',
        'SECRET_KEY=example_secret_value',
        'PASSWORD=changeme123',
        'AUTH_TOKEN=placeholder_token',
        'API_KEY=<your-api-key>',
        'API_KEY=************',
        'SECRET_KEY=REDACTED',
        'Authorization: Bearer your_token_placeholder',
        'const MAX_TOKENS = 4096;',
        'const API_KEY = process.env.API_KEY;',
        'const PASSWORD = getPassword();',
      ].join('\n');

      const res = await runCliJson<{
        redactionCount: number;
        text: string;
      }>(['redact', '--stdin'], { stdin: safeText });

      expect(res.exitCode).toBe(0);
      expect(res.payload.redactionCount).toBe(0);
      expect(res.payload.text).toBe(safeText);
    });

    it('redacts --text and permitted --file while refusing protected secret files', async () => {
      const textRes = await runCliJson<{
        source: string;
        redactionCount: number;
        text: string;
      }>(['redact', '--text', `TOKEN=${secrets.npm}`]);
      expect(textRes.exitCode).toBe(0);
      expect(textRes.payload.source).toBe('text');
      expect(textRes.payload.redactionCount).toBe(1);
      expect(textRes.payload.text).toBe('TOKEN=[REDACTED:npm-token]');

      const allowedFileRes = await runCliJson<{
        source: string;
        file: string;
        redactionCount: number;
        text: string;
      }>(['redact', '--file', 'app.log', '--workspace', wsRedact]);
      expect(allowedFileRes.exitCode).toBe(0);
      expect(allowedFileRes.payload.source).toBe('file');
      expect(allowedFileRes.payload.file).toBe('app.log');
      expect(allowedFileRes.payload.redactionCount).toBe(2);
      expect(allowedFileRes.payload.text).not.toContain(secrets.dbPass);
      expect(allowedFileRes.payload.text).not.toContain(secrets.github);

      const blockedFileRes = await runCliJson<{
        success: boolean;
        error: string;
      }>(['redact', '--file', '.env', '--workspace', wsRedact]);
      expect(blockedFileRes.exitCode).toBe(1);
      expect(blockedFileRes.payload.success).toBe(false);
      expect(blockedFileRes.payload.error).toContain('SecretGuard');
      expect(blockedFileRes.payload.error).not.toContain(secrets.openai);
    });
  });

  describe('4. filter Command (Directory Discovery & Stdin Path Filtering)', () => {
    let wsFilter: string;

    beforeAll(async () => {
      wsFilter = path.join(testRoot, 'ws_filter');
      await fs.mkdir(path.join(wsFilter, 'src', 'ignored-sub'), { recursive: true });
      await fs.mkdir(path.join(wsFilter, 'private-vault'), { recursive: true });
      await fs.mkdir(path.join(wsFilter, 'logs'), { recursive: true });

      await fs.writeFile(path.join(wsFilter, '.env'), 'SECRET=1\n', 'utf-8');
      await fs.writeFile(path.join(wsFilter, '.env.test'), 'TEST=1\n', 'utf-8');
      await fs.writeFile(path.join(wsFilter, '.env.example'), 'PORT=3000\n', 'utf-8');
      await fs.writeFile(path.join(wsFilter, 'src', 'index.ts'), 'export {};\n', 'utf-8');
      await fs.writeFile(path.join(wsFilter, 'src', 'secret.txt'), 'secret\n', 'utf-8');
      await fs.writeFile(path.join(wsFilter, 'src', 'ignored-sub', 'data.ts'), 'export {};\n', 'utf-8');
      await fs.writeFile(path.join(wsFilter, 'private-vault', 'notes.txt'), 'secret\n', 'utf-8');
      await fs.writeFile(path.join(wsFilter, 'private-vault', 'public.txt'), 'public\n', 'utf-8');
      await fs.writeFile(path.join(wsFilter, 'logs', 'build.log'), 'log\n', 'utf-8');
      await fs.writeFile(path.join(wsFilter, 'logs', 'important.log'), 'keep\n', 'utf-8');

      await fs.writeFile(
        path.join(wsFilter, '.harniignore'),
        ['private-vault/*', '!private-vault/public.txt', 'src/secret.txt', '!.env.test'].join('\n'),
        'utf-8',
      );
      await fs.writeFile(
        path.join(wsFilter, '.gitignore'),
        ['*.log', '!logs/important.log', 'src/ignored-sub/'].join('\n'),
        'utf-8',
      );
    });

    it('hides secret and ignored entries while preserving safe negations and --dir scoping', async () => {
      const rootRes = await runCliJson<{
        files: string[];
        blockedCount: number;
      }>(['filter', '--workspace', wsFilter]);

      expect(rootRes.exitCode).toBe(0);
      expect(rootRes.payload.files).toContain('.env.example');
      expect(rootRes.payload.files).toContain('private-vault/public.txt');
      expect(rootRes.payload.files).toContain('src/index.ts');
      expect(rootRes.payload.files).toContain('logs/important.log');

      expect(rootRes.payload.files).not.toContain('.env');
      // !.env.test must NOT expose .env.test without explicit override
      expect(rootRes.payload.files).not.toContain('.env.test');
      expect(rootRes.payload.files).not.toContain('private-vault/notes.txt');
      expect(rootRes.payload.files).not.toContain('src/secret.txt');
      expect(rootRes.payload.files).not.toContain('logs/build.log');
      expect(rootRes.payload.files).not.toContain('src/ignored-sub/data.ts');
      expect(rootRes.payload.blockedCount).toBeGreaterThanOrEqual(5);

      const overrideRes = await runCliJson<{
        files: string[];
      }>(['filter', '--workspace', wsFilter, '--allow-ignore-negation-override']);
      expect(overrideRes.exitCode).toBe(0);
      expect(overrideRes.payload.files).toContain('.env.test');

      const subRes = await runCliJson<{
        files: string[];
      }>(['filter', '--dir', 'src', '--workspace', wsFilter]);

      expect(subRes.exitCode).toBe(0);
      expect(subRes.payload.files).toEqual(['src/index.ts']);
    });

    it('filters newline-delimited candidate paths via --stdin', async () => {
      const candidates = [
        '.env',
        '.env.example',
        'src/index.ts',
        'logs/build.log',
        '../outside.txt',
      ].join('\n');

      const res = await runCliJson<{
        files: string[];
        blockedCount: number;
      }>(['filter', '--stdin', '--workspace', wsFilter], { stdin: candidates });

      expect(res.exitCode).toBe(0);
      expect(res.payload.files).toEqual(['.env.example', 'src/index.ts']);
      expect(res.payload.blockedCount).toBe(3);
    });
  });

  describe('5. scan & rules Commands (Workspace Audit & Git --staged)', () => {
    const secrets = buildSyntheticSecrets();

    it('audits workspace files distinguishing ignored local secrets, exposed tracked/untracked secrets, and line-level code leaks', async () => {
      const repo = path.join(testRoot, 'repo_scan_ws');
      await initTempGitRepo(repo);

      const opaqueCustom = ['opaque_custom_secret_', '987654321'].join('');

      await fs.mkdir(path.join(repo, 'src'), { recursive: true });
      await fs.mkdir(path.join(repo, 'assets'), { recursive: true });
      await fs.writeFile(path.join(repo, '.gitignore'), '.env\n*.log\n', 'utf-8');
      await fs.writeFile(path.join(repo, '.env'), `LOCAL_KEY=${secrets.openai}\n`, 'utf-8');
      await fs.writeFile(path.join(repo, '.env.local'), `EXPOSED_LOCAL=${secrets.github}\n`, 'utf-8');
      await fs.writeFile(path.join(repo, 'secrets.json'), `{"key":"${secrets.stripe}"}\n`, 'utf-8');
      await fs.writeFile(
        path.join(repo, 'src', 'leak.ts'),
        [
          'export const safe = "ok";',
          `export const leaked = { aws: "${secrets.aws}", custom: "${opaqueCustom}" };`,
          secrets.pemBlock,
          'export const tail = true;',
        ].join('\n'),
        'utf-8',
      );
      await fs.writeFile(path.join(repo, 'assets', 'data.bin'), Buffer.from([0, 1, 2, 3, 4]));

      await execFileAsync('git', ['add', '.gitignore', 'secrets.json', 'src/leak.ts', 'assets/data.bin'], {
        cwd: repo,
        windowsHide: true,
      });
      await execFileAsync('git', ['commit', '-m', 'init scan repo'], {
        cwd: repo,
        windowsHide: true,
      });

      const res = await runCliJson<{
        mode: string;
        isGitRepo: boolean;
        hasFindings: boolean;
        skippedBinaryOrLargeCount: number;
        exposedProtectedFiles: Array<{
          file: string;
          status: string;
          severity: string;
          reason: string;
        }>;
        contentFindings: Array<{
          file: string;
          line: number;
          endLine?: number;
          matchedTypes: string[];
          preview: string;
          redactedLine?: string;
        }>;
        protectedLocalFiles: string[];
      }>(['scan', '--workspace', repo, '--fail-on-findings']);

      expect(res.exitCode).toBe(2);
      expect(res.payload.mode).toBe('workspace');
      expect(res.payload.isGitRepo).toBe(true);
      expect(res.payload.hasFindings).toBe(true);
      expect(res.payload.skippedBinaryOrLargeCount).toBeGreaterThanOrEqual(1);

      // Properly gitignored .env goes to protectedLocalFiles only
      expect(res.payload.protectedLocalFiles).toContain('.env');

      // Exposed protected files: Git-tracked secrets.json (critical) & unignored untracked .env.local (warning)
      const trackedSecret = res.payload.exposedProtectedFiles.find((f) => f.file === 'secrets.json');
      expect(trackedSecret?.status).toBe('git-tracked');
      expect(trackedSecret?.severity).toBe('critical');

      const untrackedSecret = res.payload.exposedProtectedFiles.find((f) => f.file === '.env.local');
      expect(untrackedSecret?.status).toBe('untracked-not-ignored');
      expect(untrackedSecret?.severity).toBe('warning');

      // Default scan emits marker-only preview and omits surrounding line text (protecting same-line custom tokens)
      const awsFinding = res.payload.contentFindings.find(
        (f) => f.file === 'src/leak.ts' && f.matchedTypes.includes('aws-access-key'),
      );
      expect(awsFinding?.line).toBe(2);
      expect(awsFinding?.preview).toBe('[REDACTED:aws-access-key]');
      expect(awsFinding?.redactedLine).toBeUndefined();

      const pemFinding = res.payload.contentFindings.find(
        (f) => f.file === 'src/leak.ts' && f.matchedTypes.includes('private-key'),
      );
      expect(pemFinding?.line).toBe(3);
      expect(pemFinding?.endLine).toBe(5);
      expect(pemFinding?.preview).toBe('[REDACTED:private-key]');
      expect(pemFinding?.redactedLine).toBeUndefined();

      // Raw secrets and same-line unrecognized custom strings must NEVER appear anywhere in default stdout
      const rawJson = JSON.stringify(res.payload);
      expect(rawJson).not.toContain(secrets.openai);
      expect(rawJson).not.toContain(secrets.github);
      expect(rawJson).not.toContain(secrets.stripe);
      expect(rawJson).not.toContain(secrets.aws);
      expect(rawJson).not.toContain(opaqueCustom);
      expect(rawJson).not.toContain('MIIEowIBAAKCAQEAtestkeymaterial');

      // Opt-in --include-redacted-line attaches truncated redactedLine while masking known credentials
      const withLineRes = await runCliJson<{
        contentFindings: Array<{
          file: string;
          matchedTypes: string[];
          preview: string;
          redactedLine?: string;
        }>;
      }>(['scan', '--workspace', repo, '--include-redacted-line']);
      const awsWithLine = withLineRes.payload.contentFindings.find(
        (f) => f.file === 'src/leak.ts' && f.matchedTypes.includes('aws-access-key'),
      );
      expect(awsWithLine?.preview).toBe('[REDACTED:aws-access-key]');
      expect(awsWithLine?.redactedLine).toContain('[REDACTED:aws-access-key]');
      expect(awsWithLine?.redactedLine).not.toContain(secrets.aws);
    });

    it('audits Git --staged changes including spaces/Unicode filenames and returns exit 2 until cleaned', async () => {
      const repo = path.join(testRoot, 'repo_scan_staged');
      await initTempGitRepo(repo);

      await fs.writeFile(path.join(repo, 'base.ts'), 'export const base = 1;\n', 'utf-8');
      await execFileAsync('git', ['add', 'base.ts'], { cwd: repo, windowsHide: true });
      await execFileAsync('git', ['commit', '-m', 'init'], { cwd: repo, windowsHide: true });

      const unicodeFile = 'dir with space/設定 中文.ts';
      await fs.mkdir(path.join(repo, 'dir with space'), { recursive: true });
      await fs.writeFile(path.join(repo, '.env'), `K=${secrets.anthropic}\n`, 'utf-8');
      await fs.writeFile(
        path.join(repo, unicodeFile),
        `export const key = "${secrets.google}";\n`,
        'utf-8',
      );
      await execFileAsync('git', ['add', '.env', unicodeFile], {
        cwd: repo,
        windowsHide: true,
      });

      const stagedFail = await runCliJson<{
        mode: string;
        hasFindings: boolean;
        exposedProtectedFiles: Array<{ file: string; status: string; severity: string }>;
        contentFindings: Array<{
          file: string;
          line: number;
          matchedTypes: string[];
          preview: string;
          redactedLine?: string;
        }>;
      }>(['scan', '--staged', '--workspace', repo, '--fail-on-findings']);

      expect(stagedFail.exitCode).toBe(2);
      expect(stagedFail.payload.mode).toBe('staged');
      expect(stagedFail.payload.hasFindings).toBe(true);
      expect(stagedFail.payload.exposedProtectedFiles).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            file: '.env',
            status: 'staged',
            severity: 'critical',
          }),
        ]),
      );
      expect(stagedFail.payload.contentFindings).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            file: unicodeFile,
            line: 1,
            matchedTypes: ['google-api-key'],
            preview: '[REDACTED:google-api-key]',
          }),
        ]),
      );
      expect(stagedFail.payload.contentFindings[0]?.redactedLine).toBeUndefined();
      expect(JSON.stringify(stagedFail.payload)).not.toContain(secrets.google);
      expect(JSON.stringify(stagedFail.payload)).not.toContain(secrets.anthropic);

      // Clean staged violations and re-verify exit code 0
      await execFileAsync('git', ['reset', 'HEAD', '--', '.env'], {
        cwd: repo,
        windowsHide: true,
      });
      await fs.writeFile(
        path.join(repo, unicodeFile),
        'export const key = process.env.GOOGLE_API_KEY;\n',
        'utf-8',
      );
      await execFileAsync('git', ['add', unicodeFile], { cwd: repo, windowsHide: true });

      const stagedClean = await runCliJson<{
        hasFindings: boolean;
        exposedProtectedFiles: unknown[];
        contentFindings: unknown[];
      }>(['scan', '--staged', '--workspace', repo, '--fail-on-findings']);

      expect(stagedClean.exitCode).toBe(0);
      expect(stagedClean.payload.hasFindings).toBe(false);
      expect(stagedClean.payload.exposedProtectedFiles).toEqual([]);
      expect(stagedClean.payload.contentFindings).toEqual([]);
    });

    it('reports loaded ignore files, options, defaults, and all 13 detectors via rules command', async () => {
      const wsRules = path.join(testRoot, 'ws_rules');
      await fs.mkdir(wsRules, { recursive: true });
      await fs.writeFile(path.join(wsRules, '.harniignore'), 'vault/\n', 'utf-8');
      await fs.writeFile(path.join(wsRules, '.secretguardignore'), 'secret-notes.md\n!.env.test\n', 'utf-8');

      const res = await runCliJson<{
        success: boolean;
        options: {
          allowIgnoreNegationOverride: boolean;
        };
        ignoreFiles: {
          harniignore: { exists: boolean; ruleCount: number };
          secretguardignore: { exists: boolean; ruleCount: number };
          gitignore: { exists: boolean; ruleCount: number };
        };
        defaultProtectedExtensions: string[];
        defaultProtectedExactNames: string[];
        defaultAllowTemplates: string[];
        redactionDetectors: string[];
      }>(['rules', '--workspace', wsRules]);

      expect(res.exitCode).toBe(0);
      expect(res.payload.success).toBe(true);
      expect(res.payload.options.allowIgnoreNegationOverride).toBe(false);
      expect(res.payload.ignoreFiles.harniignore).toMatchObject({ exists: true, ruleCount: 1 });
      expect(res.payload.ignoreFiles.secretguardignore).toMatchObject({ exists: true, ruleCount: 2 });
      expect(res.payload.ignoreFiles.gitignore.exists).toBe(false);
      expect(res.payload.defaultProtectedExtensions).toContain('.pem');
      expect(res.payload.defaultProtectedExactNames).toContain('.env');
      expect(res.payload.defaultAllowTemplates).toContain('.env.example');
      expect(res.payload.redactionDetectors).toHaveLength(13);
    });
  });
});
