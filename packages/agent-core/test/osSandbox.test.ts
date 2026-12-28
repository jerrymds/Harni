import * as http from 'node:http';
import * as net from 'node:net';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vm from 'node:vm';
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  matchesSandboxAllowedDomain,
  normalizeOsSandboxConfig,
  validateSandboxDomainPattern,
} from '@harni/types';
import {
  AgentCoreEngine,
  AutoTestRunner,
  buildBubblewrapCommandSpec,
  buildSeatbeltCommandSpec,
  buildSeatbeltProfile,
  clearOsSandboxCapabilitiesCache,
  detectOsSandboxCapabilities,
  escapeSbplString,
  ExecuteCommandTool,
  executeSandboxedCommand,
  formatOsSandboxPromptNote,
  getDefaultSensitiveReadPaths,
  getUdsProxyBridgeScript,
  OsSandboxError,
  resolveWorktreeGitDir,
  SandboxNetworkProxy,
  stripSensitiveChildEnv,
  SystemPromptBuilder,
  type OsSandboxDeps,
} from '../src/index.js';

function createFakeChildProcess(options: {
  stdout?: string;
  stderr?: string;
  exitCode?: number;
}) {
  const child = new EventEmitter() as EventEmitter & {
    pid: number;
    stdin: { end: ReturnType<typeof vi.fn> };
    stdout: EventEmitter;
    stderr: EventEmitter;
    kill: ReturnType<typeof vi.fn>;
  };
  child.pid = 4242;
  child.stdin = { end: vi.fn() };
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = vi.fn();

  queueMicrotask(() => {
    if (options.stdout) child.stdout.emit('data', Buffer.from(options.stdout));
    if (options.stderr) child.stderr.emit('data', Buffer.from(options.stderr));
    child.emit('close', options.exitCode ?? 0);
  });

  return child;
}

describe('OS Sandbox Domain Validation & Matching', () => {
  it('validates exact hosts, wildcards, ports, and IPv6 literals', () => {
    expect(validateSandboxDomainPattern('registry.npmjs.org')).toEqual({
      valid: true,
      normalized: 'registry.npmjs.org',
      host: 'registry.npmjs.org',
      wildcard: false,
    });
    expect(validateSandboxDomainPattern('  *.GitHub.COM.  ')).toEqual({
      valid: true,
      normalized: '*.github.com',
      host: '*.github.com',
      wildcard: true,
    });
    expect(validateSandboxDomainPattern('api.example.com:443')).toEqual({
      valid: true,
      normalized: 'api.example.com:443',
      host: 'api.example.com',
      port: 443,
      wildcard: false,
    });
    expect(validateSandboxDomainPattern('[::1]:8080')).toEqual({
      valid: true,
      normalized: '[::1]:8080',
      host: '::1',
      port: 8080,
      wildcard: false,
    });
  });

  it('rejects overly broad wildcards, schemes, paths, invalid ports, and metadata hosts', () => {
    expect(validateSandboxDomainPattern('*').valid).toBe(false);
    expect(validateSandboxDomainPattern('*.com').valid).toBe(false);
    expect(validateSandboxDomainPattern('*github.com').valid).toBe(false);
    expect(validateSandboxDomainPattern('a.*.github.com').valid).toBe(false);
    expect(validateSandboxDomainPattern('https://github.com').valid).toBe(false);
    expect(validateSandboxDomainPattern('github.com/path').valid).toBe(false);
    expect(validateSandboxDomainPattern('user@github.com').valid).toBe(false);
    expect(validateSandboxDomainPattern('example.com:99999').valid).toBe(false);
    expect(validateSandboxDomainPattern('169.254.169.254').valid).toBe(false);
    expect(validateSandboxDomainPattern('metadata.google.internal').valid).toBe(false);
    expect(validateSandboxDomainPattern('*.169.254.169.254').valid).toBe(false);
  });

  it('matches strict subdomains, exact hosts, ports, and localhost opt-in', () => {
    const allowed = ['*.github.com', 'registry.npmjs.org:443', 'exact.example.org'];
    expect(matchesSandboxAllowedDomain('api.github.com', 443, allowed)).toBe(true);
    expect(matchesSandboxAllowedDomain('sub.api.github.com', 80, allowed)).toBe(true);
    expect(matchesSandboxAllowedDomain('github.com', 443, allowed)).toBe(false);
    expect(matchesSandboxAllowedDomain('evil-github.com', 443, allowed)).toBe(false);
    expect(matchesSandboxAllowedDomain('registry.npmjs.org', 443, allowed)).toBe(true);
    expect(matchesSandboxAllowedDomain('registry.npmjs.org', 80, allowed)).toBe(false);
    expect(matchesSandboxAllowedDomain('exact.example.org', 80, allowed)).toBe(true);
    expect(matchesSandboxAllowedDomain('127.0.0.1', 3000, allowed, { allowLocalhost: false })).toBe(false);
    expect(matchesSandboxAllowedDomain('127.0.0.1', 3000, allowed, { allowLocalhost: true })).toBe(true);
    expect(matchesSandboxAllowedDomain('169.254.169.254', 80, ['169.254.169.254'], { allowLocalhost: true })).toBe(false);
  });
});

describe('OS Sandbox Capability Detection', () => {
  beforeEach(() => {
    clearOsSandboxCapabilitiesCache();
  });

  it('reports Windows explicitly as unsupported', () => {
    const caps = detectOsSandboxCapabilities(undefined, { platform: 'win32' });
    expect(caps.platform).toBe('win32');
    expect(caps.supported).toBe(false);
    expect(caps.backend).toBe('none');
    expect(caps.networkAllowlistSupported).toBe(false);
    expect(caps.unavailableReason).toContain('Windows');
  });

  it('detects Linux bubblewrap availability, missing binary, probe failure, and wrong backend', () => {
    const linuxOk = detectOsSandboxCapabilities(
      { backend: 'auto' },
      {
        platform: 'linux',
        env: { PATH: '/usr/bin:/bin' },
        pathExists: (p) => p === '/usr/bin/bwrap',
        execFileSync: vi.fn(() => Buffer.from('')) as unknown as OsSandboxDeps['execFileSync'],
      },
    );
    expect(linuxOk.supported).toBe(true);
    expect(linuxOk.backend).toBe('bubblewrap');
    expect(linuxOk.binaryPath).toBe('/usr/bin/bwrap');
    expect(linuxOk.networkAllowlistSupported).toBe(true);

    const linuxMissing = detectOsSandboxCapabilities(
      { backend: 'auto' },
      {
        platform: 'linux',
        env: { PATH: '/usr/bin' },
        pathExists: () => false,
      },
    );
    expect(linuxMissing.supported).toBe(false);
    expect(linuxMissing.unavailableReason).toContain('not found');

    const linuxProbeFail = detectOsSandboxCapabilities(
      { backend: 'bubblewrap' },
      {
        platform: 'linux',
        env: { PATH: '/usr/bin' },
        pathExists: (p) => p === '/usr/bin/bwrap',
        execFileSync: vi.fn(() => {
          throw new Error('setting up uid map: Permission denied');
        }) as unknown as OsSandboxDeps['execFileSync'],
      },
    );
    expect(linuxProbeFail.supported).toBe(false);
    expect(linuxProbeFail.unavailableReason).toContain('user namespaces');

    const linuxWrongBackend = detectOsSandboxCapabilities(
      { backend: 'seatbelt' },
      { platform: 'linux' },
    );
    expect(linuxWrongBackend.supported).toBe(false);
    expect(linuxWrongBackend.unavailableReason).toContain('Seatbelt');
  });

  it('detects macOS Seatbelt availability, missing binary, and unsupported platforms', () => {
    const darwinOk = detectOsSandboxCapabilities(
      { backend: 'auto' },
      {
        platform: 'darwin',
        pathExists: (p) => p === '/usr/bin/sandbox-exec',
        execFileSync: vi.fn(() => Buffer.from('')) as unknown as OsSandboxDeps['execFileSync'],
      },
    );
    expect(darwinOk.supported).toBe(true);
    expect(darwinOk.backend).toBe('seatbelt');
    expect(darwinOk.binaryPath).toBe('/usr/bin/sandbox-exec');

    const darwinWrong = detectOsSandboxCapabilities(
      { backend: 'bubblewrap' },
      { platform: 'darwin' },
    );
    expect(darwinWrong.supported).toBe(false);
    expect(darwinWrong.unavailableReason).toContain('bubblewrap');

    const darwinMissing = detectOsSandboxCapabilities(
      { backend: 'seatbelt' },
      { platform: 'darwin', pathExists: () => false },
    );
    expect(darwinMissing.supported).toBe(false);

    const freebsd = detectOsSandboxCapabilities(undefined, { platform: 'freebsd' });
    expect(freebsd.supported).toBe(false);
    expect(freebsd.unavailableReason).toContain('freebsd');
  });
});

describe('Linux bubblewrap Command Builder', () => {
  it('validates UDS proxy bridge script syntax via vm.Script', () => {
    const script = getUdsProxyBridgeScript();
    expect(() => new vm.Script(script)).not.toThrow();
    expect(script).toContain('HTTP_PROXY');
    expect(script).toContain('HARNI_SANDBOX_NO_PROXY');
  });

  it('builds bwrap args with strict mount ordering, worktree gitdir, sensitive masking, and UDS proxy', () => {
    const existingDirs = new Set([
      '/home/dev/project',
      '/home/dev/repo/.git/worktrees/feat',
      '/home/dev/repo/.git',
      '/home/dev/.ssh',
      '/home/dev/project/secrets',
      '/home/dev/cache',
    ]);
    const existingFiles = new Set([
      '/home/dev/.npmrc',
      '/home/dev/project/.git',
      '/home/dev/project/.env',
      '/bin/bash',
    ]);
    const deps: OsSandboxDeps = {
      platform: 'linux',
      homeDir: '/home/dev',
      nodeExecPath: '/usr/bin/node',
      pathExists: (p) => existingDirs.has(p) || existingFiles.has(p),
      isDirectory: (p) => existingDirs.has(p),
      realpath: (p) => p,
      readFileSync: (p) =>
        p === '/home/dev/project/.git'
          ? 'gitdir: /home/dev/repo/.git/worktrees/feat\n'
          : '',
    };

    const config = normalizeOsSandboxConfig({
      enabled: true,
      networkMode: 'allowlist',
      allowedDomains: ['registry.npmjs.org'],
      additionalWritablePaths: ['/home/dev/cache', '/nonexistent/skip'],
      deniedReadPaths: ['/home/dev/project/secrets', '/home/dev/project/.env', '/home/dev'],
      denyDefaultSensitiveReadPaths: true,
      isolateTmp: true,
    });

    const spec = buildBubblewrapCommandSpec({
      command: 'npm test',
      workspaceRoot: '/home/dev/project',
      mainWorkspaceRoot: '/home/dev/repo',
      config,
      binaryPath: '/usr/bin/bwrap',
      udsProxySocketPath: '/tmp/harni-sbx-1/proxy.sock',
      udsBridgeScriptPath: '/tmp/harni-sbx-1/bridge.cjs',
      deps,
    });

    expect(spec.command).toBe('/usr/bin/bwrap');
    const joined = spec.args.join(' ');
    expect(joined).toContain('--ro-bind / /');
    expect(joined).toContain('--dev /dev --proc /proc --tmpfs /tmp');
    expect(joined).toContain('--unshare-pid --unshare-ipc --unshare-uts --die-with-parent --new-session --unshare-net');
    expect(joined).toContain('--tmpfs /home/dev/.ssh');
    expect(joined).toContain('--ro-bind /dev/null /home/dev/.npmrc');
    expect(joined).toContain('--bind /home/dev/project /home/dev/project');
    expect(joined).toContain('--bind /home/dev/repo/.git/worktrees/feat /home/dev/repo/.git/worktrees/feat');
    expect(joined).toContain('--bind /home/dev/cache /home/dev/cache');
    expect(joined).not.toContain('/nonexistent/skip');

    // Workspace ancestor (/home/dev) must be skipped so workspace stays accessible
    expect(joined).not.toContain('--tmpfs /home/dev --');
    expect(spec.args.includes('--tmpfs') && spec.args[spec.args.indexOf('--tmpfs') + 1] === '/home/dev').toBe(false);

    // Sensitive masks MUST appear AFTER workspace --bind
    const wsBindIdx = spec.args.indexOf('/home/dev/project');
    const sshMaskIdx = spec.args.indexOf('/home/dev/.ssh');
    const secretsMaskIdx = spec.args.indexOf('/home/dev/project/secrets');
    const envMaskIdx = spec.args.indexOf('/home/dev/project/.env');
    expect(sshMaskIdx).toBeGreaterThan(wsBindIdx);
    expect(secretsMaskIdx).toBeGreaterThan(wsBindIdx);
    expect(envMaskIdx).toBeGreaterThan(wsBindIdx);

    // Proxy bridge wiring under isolated /tmp/.harni-sbx
    expect(joined).toContain('--tmpfs /tmp/.harni-sbx');
    expect(joined).toContain('--bind /tmp/harni-sbx-1/proxy.sock /tmp/.harni-sbx/proxy.sock');
    expect(joined).toContain('--ro-bind /tmp/harni-sbx-1/bridge.cjs /tmp/.harni-sbx/bridge.cjs');
    expect(spec.args.slice(-7)).toEqual([
      '--',
      '/usr/bin/node',
      '/tmp/.harni-sbx/bridge.cjs',
      '/tmp/.harni-sbx/proxy.sock',
      '/bin/bash',
      '-c',
      'npm test',
    ]);
    expect(spec.args).toContain('--clearenv');
    const tmpDirSetEnvIdx = spec.args.indexOf('TMPDIR');
    expect(tmpDirSetEnvIdx).toBeGreaterThan(-1);
    expect(spec.args[tmpDirSetEnvIdx + 1]).toBe('/tmp');
    const noProxySetEnvIdx = spec.args.indexOf('HARNI_SANDBOX_NO_PROXY');
    expect(noProxySetEnvIdx).toBeGreaterThan(-1);
    expect(spec.args[noProxySetEnvIdx + 1]).toBe('');
  });

  it('binds /tmp and direct UDS proxy paths when isolateTmp=false, locks .git hooks/config, and strips sensitive/dangerous env', () => {
    const existingDirs = new Set([
      '/tmp',
      '/home/dev/project',
      '/home/dev/repo/.git',
      '/home/dev/repo/.git/worktrees/feat',
      '/home/dev/repo/.git/objects',
      '/home/dev/repo/.git/refs',
      '/home/dev/repo/.git/hooks',
      '/home/dev/repo/.git/worktrees/feat/hooks',
    ]);
    const existingFiles = new Set([
      '/home/dev/project/.git',
      '/home/dev/repo/.git/config',
      '/home/dev/repo/.git/worktrees/feat/config',
      '/bin/bash',
    ]);
    const poisonedEnv: NodeJS.ProcessEnv = {
      PATH: '/usr/bin:/bin',
      HOME: '/home/dev',
      ANTHROPIC_API_KEY: 'sk-ant-secret',
      AUTH_TOKEN: 'secret-auth-token',
      APP_MASTER_KEY: 'secret-master-key',
      LD_PRELOAD: '/tmp/evil.so',
      NODE_OPTIONS: '--require /tmp/evil.js',
      SAFE_CUSTOM: 'keep-me',
    };

    const stripped = stripSensitiveChildEnv(poisonedEnv);
    expect(stripped.SAFE_CUSTOM).toBe('keep-me');
    expect(stripped.ANTHROPIC_API_KEY).toBeUndefined();
    expect(stripped.AUTH_TOKEN).toBeUndefined();
    expect(stripped.APP_MASTER_KEY).toBeUndefined();
    expect(stripped.LD_PRELOAD).toBeUndefined();
    expect(stripped.NODE_OPTIONS).toBeUndefined();

    const spec = buildBubblewrapCommandSpec({
      command: 'git status',
      workspaceRoot: '/home/dev/project',
      mainWorkspaceRoot: '/home/dev/repo',
      config: normalizeOsSandboxConfig({
        enabled: true,
        networkMode: 'allowlist',
        allowedDomains: ['registry.npmjs.org'],
        isolateTmp: false,
      }),
      binaryPath: '/usr/bin/bwrap',
      env: poisonedEnv,
      udsProxySocketPath: '/tmp/harni-sbx-9/proxy.sock',
      udsBridgeScriptPath: '/tmp/harni-sbx-9/bridge.cjs',
      deps: {
        platform: 'linux',
        homeDir: '/home/dev',
        env: poisonedEnv,
        nodeExecPath: '/usr/bin/node',
        pathExists: (p) => existingDirs.has(p) || existingFiles.has(p),
        isDirectory: (p) => existingDirs.has(p),
        realpath: (p) => p,
        readFileSync: (p) =>
          p === '/home/dev/project/.git'
            ? 'gitdir: /home/dev/repo/.git/worktrees/feat\n'
            : '',
      },
    });

    const joined = spec.args.join(' ');
    expect(joined).toContain('--bind /tmp /tmp');
    expect(joined).toContain('--bind /tmp/harni-sbx-9/proxy.sock /tmp/harni-sbx-9/proxy.sock');
    expect(joined).toContain('--ro-bind /tmp/harni-sbx-9/bridge.cjs /tmp/harni-sbx-9/bridge.cjs');
    // Worktree only binds safe git data dirs, not the entire main .git dir
    expect(joined).not.toContain('--bind /home/dev/repo/.git /home/dev/repo/.git');
    expect(joined).toContain('--bind /home/dev/repo/.git/objects /home/dev/repo/.git/objects');
    expect(joined).toContain('--bind /home/dev/repo/.git/refs /home/dev/repo/.git/refs');
    // Protected git files and hooks dirs are locked read-only
    expect(joined).toContain('--ro-bind /home/dev/project/.git /home/dev/project/.git');
    expect(joined).toContain('--ro-bind /home/dev/repo/.git/hooks /home/dev/repo/.git/hooks');
    expect(joined).toContain('--ro-bind /home/dev/repo/.git/config /home/dev/repo/.git/config');
    expect(joined).toContain('--ro-bind /home/dev/repo/.git/worktrees/feat/hooks /home/dev/repo/.git/worktrees/feat/hooks');
    expect(joined).toContain('--ro-bind /home/dev/repo/.git/worktrees/feat/config /home/dev/repo/.git/worktrees/feat/config');

    // Host launcher env and sandbox --setenv must not contain secrets or loader injection keys
    expect(spec.env.PATH).toBe('/usr/bin:/bin');
    expect(spec.env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(spec.env.AUTH_TOKEN).toBeUndefined();
    expect(spec.env.LD_PRELOAD).toBeUndefined();
    expect(spec.env.NODE_OPTIONS).toBeUndefined();
    expect(spec.env.SAFE_CUSTOM).toBeUndefined();
    expect(spec.args).toContain('SAFE_CUSTOM');
    expect(spec.args).not.toContain('ANTHROPIC_API_KEY');
    expect(spec.args).not.toContain('AUTH_TOKEN');
    expect(spec.args).not.toContain('APP_MASTER_KEY');
    expect(spec.args).not.toContain('LD_PRELOAD');
    expect(spec.args).not.toContain('NODE_OPTIONS');
  });

  it('omits --unshare-net when networkMode is unrestricted', () => {
    const spec = buildBubblewrapCommandSpec({
      command: 'echo ok',
      workspaceRoot: '/ws',
      config: normalizeOsSandboxConfig({ enabled: true, networkMode: 'unrestricted' }),
      binaryPath: '/usr/bin/bwrap',
      deps: {
        platform: 'linux',
        pathExists: (p) => p === '/ws' || p === '/bin/sh',
        isDirectory: (p) => p === '/ws',
        realpath: (p) => p,
      },
    });
    expect(spec.args).not.toContain('--unshare-net');
  });

  it('resolves validated worktree gitdir and rejects untrusted .git redirects', () => {
    const gitdir = resolveWorktreeGitDir('/work/wt', '/work/main', {
      platform: 'linux',
      pathExists: (p) => p === '/work/wt/.git' || p === '/work/main/.git/worktrees/wt',
      isDirectory: () => false,
      realpath: (p) => p,
      readFileSync: () => 'gitdir: ../main/.git/worktrees/wt\n',
    });
    expect(gitdir).toBe('/work/main/.git/worktrees/wt');

    // Missing mainWorkspaceRoot must fail closed
    expect(
      resolveWorktreeGitDir('/work/wt', undefined, {
        platform: 'linux',
        pathExists: () => true,
        isDirectory: () => false,
        realpath: (p) => p,
        readFileSync: () => 'gitdir: /home/victim\n',
      }),
    ).toBeNull();

    // Malicious gitdir pointing outside mainWorkspaceRoot/.git/worktrees must be rejected
    expect(
      resolveWorktreeGitDir('/work/wt', '/work/main', {
        platform: 'linux',
        pathExists: () => true,
        isDirectory: () => false,
        realpath: (p) => p,
        readFileSync: () => 'gitdir: /home/victim\n',
      }),
    ).toBeNull();

    // Non-worktree gitdir inside .git root (not .git/worktrees/) must be rejected
    expect(
      resolveWorktreeGitDir('/work/wt', '/work/main', {
        platform: 'linux',
        pathExists: () => true,
        isDirectory: () => false,
        realpath: (p) => p,
        readFileSync: () => 'gitdir: /work/main/.git\n',
      }),
    ).toBeNull();

    const sensitive = getDefaultSensitiveReadPaths('/home/dev', '/home/dev/.harni/work', {
      platform: 'linux',
    });
    expect(sensitive.some((p) => p.endsWith('.ssh'))).toBe(true);
    expect(sensitive.some((p) => p.endsWith('.harni/.master.key'))).toBe(true);
    expect(sensitive.some((p) => p.endsWith('.config/gh'))).toBe(true);
    expect(sensitive.some((p) => p.endsWith('.config/gcloud'))).toBe(true);
    expect(sensitive.some((p) => p.endsWith('.azure'))).toBe(true);
    expect(sensitive.some((p) => p.endsWith('Library/Keychains'))).toBe(true);
  });

  it('places bubblewrap sensitive masks after outer writable binds such as home directory', () => {
    const existingDirs = new Set(['/home/dev', '/home/dev/project', '/home/dev/.ssh']);
    const existingFiles = new Set(['/home/dev/.npmrc', '/bin/bash']);
    const spec = buildBubblewrapCommandSpec({
      command: 'echo test',
      workspaceRoot: '/home/dev/project',
      config: normalizeOsSandboxConfig({
        enabled: true,
        additionalWritablePaths: ['/home/dev'],
        denyDefaultSensitiveReadPaths: true,
      }),
      binaryPath: '/usr/bin/bwrap',
      deps: {
        platform: 'linux',
        homeDir: '/home/dev',
        pathExists: (p) => existingDirs.has(p) || existingFiles.has(p),
        isDirectory: (p) => existingDirs.has(p),
        realpath: (p) => p,
      },
    });
    const homeBindIdx = spec.args.indexOf('/home/dev');
    const sshMaskIdx = spec.args.indexOf('/home/dev/.ssh');
    const npmrcMaskIdx = spec.args.indexOf('/home/dev/.npmrc');
    expect(homeBindIdx).toBeGreaterThan(-1);
    expect(sshMaskIdx).toBeGreaterThan(homeBindIdx);
    expect(npmrcMaskIdx).toBeGreaterThan(homeBindIdx);
  });
});

describe('macOS Seatbelt Profile & Command Builder', () => {
  it('escapes SBPL strings and rejects NUL/newline injection', () => {
    expect(escapeSbplString('/path/with "quotes" and \\slash')).toBe(
      '/path/with \\"quotes\\" and \\\\slash',
    );
    expect(() => escapeSbplString('/bad\npath')).toThrow(OsSandboxError);
    expect(() => escapeSbplString('/bad\rpath')).toThrow(OsSandboxError);
    expect(() => escapeSbplString('/bad\0path')).toThrow(OsSandboxError);
  });

  it('builds (deny default) SBPL with /private mirrors, post-allow denials, and scoped proxy network', () => {
    const profile = buildSeatbeltProfile({
      workspaceRoot: '/var/work/app',
      config: normalizeOsSandboxConfig({
        enabled: true,
        networkMode: 'allowlist',
        allowedDomains: ['api.github.com'],
        allowLocalhostNetwork: false,
        additionalWritablePaths: ['/tmp/shared-cache'],
        deniedReadPaths: ['/var/work/app/.env'],
        isolateTmp: true,
      }),
      sandboxTmpDir: '/var/folders/harni-tmp',
      proxyPort: 45678,
      deps: {
        platform: 'darwin',
        homeDir: '/Users/dev',
        realpath: (p) => (p.startsWith('/var/') ? `/private${p}` : p),
        pathExists: () => false,
      },
    });

    expect(profile).toContain('(version 1)');
    expect(profile).toContain('(deny default)');
    expect(profile).toContain('(allow file-write* (subpath "/var/work/app"))');
    expect(profile).toContain('(allow file-write* (subpath "/private/var/work/app"))');
    expect(profile).toContain('(allow file-write* (subpath "/tmp/shared-cache"))');
    expect(profile).toContain('(allow file-write* (subpath "/private/tmp/shared-cache"))');
    expect(profile).toContain('(allow file-write* (subpath "/var/folders/harni-tmp"))');
    expect(profile).toContain('(allow network-outbound (remote tcp "localhost:45678"))');
    expect(profile).not.toContain('(allow network*)');

    // Sensitive deny rules must appear AFTER allow file-write* workspace rule
    const allowWsIdx = profile.indexOf('(allow file-write* (subpath "/var/work/app"))');
    const denyEnvIdx = profile.indexOf('(deny file-read-data (subpath "/var/work/app/.env"))');
    const denySshIdx = profile.indexOf('(deny file-read-data (subpath "/Users/dev/.ssh"))');
    expect(denyEnvIdx).toBeGreaterThan(allowWsIdx);
    expect(denySshIdx).toBeGreaterThan(allowWsIdx);

    const spec = buildSeatbeltCommandSpec({
      command: 'ls -la',
      profilePath: '/tmp/harni-sbx/sandbox.sb',
      binaryPath: '/usr/bin/sandbox-exec',
      cwd: '/var/work/app',
      config: normalizeOsSandboxConfig({ enabled: true, networkMode: 'allowlist' }),
      sandboxTmpDir: '/var/folders/harni-tmp',
      proxyPort: 45678,
      deps: { platform: 'darwin' },
    });
    expect(spec.command).toBe('/usr/bin/sandbox-exec');
    expect(spec.args).toEqual(['-f', '/tmp/harni-sbx/sandbox.sb', '--', '/bin/bash', '-c', 'ls -la']);
    expect(spec.env.HTTP_PROXY).toBe('http://127.0.0.1:45678');
    expect(spec.env.HTTPS_PROXY).toBe('http://127.0.0.1:45678');
    expect(spec.env.TMPDIR).toBe('/var/folders/harni-tmp');
  });

  it('supports disabled, localhost-only, and unrestricted network SBPL modes', () => {
    const disabledProfile = buildSeatbeltProfile({
      workspaceRoot: '/Users/dev/app',
      config: normalizeOsSandboxConfig({ enabled: true, networkMode: 'disabled' }),
      deps: { platform: 'darwin', homeDir: '/Users/dev', realpath: (p) => p, pathExists: () => false },
    });
    expect(disabledProfile).toContain('(deny network*)');

    const localProfile = buildSeatbeltProfile({
      workspaceRoot: '/Users/dev/app',
      config: normalizeOsSandboxConfig({
        enabled: true,
        networkMode: 'disabled',
        allowLocalhostNetwork: true,
      }),
      deps: { platform: 'darwin', homeDir: '/Users/dev', realpath: (p) => p, pathExists: () => false },
    });
    expect(localProfile).toContain('(allow network-outbound (remote ip "localhost:*"))');

    const openProfile = buildSeatbeltProfile({
      workspaceRoot: '/Users/dev/app',
      config: normalizeOsSandboxConfig({ enabled: true, networkMode: 'unrestricted' }),
      deps: { platform: 'darwin', homeDir: '/Users/dev', realpath: (p) => p, pathExists: () => false },
    });
    expect(openProfile).toContain('(allow network*)');
  });

  it('locks .git hooks, config, and worktree pointer read-only and avoids full main .git write in Seatbelt', () => {
    const existingDirs = new Set([
      '/Users/dev/repo/.git',
      '/Users/dev/repo/.git/objects',
      '/Users/dev/repo/.git/refs',
      '/Users/dev/repo/.git/hooks',
      '/Users/dev/repo/.git/worktrees/wt1',
      '/Users/dev/repo/.git/worktrees/wt1/hooks',
    ]);
    const existingFiles = new Set([
      '/Users/dev/wt1/.git',
      '/Users/dev/repo/.git/config',
      '/Users/dev/repo/.git/worktrees/wt1/config',
    ]);
    const profile = buildSeatbeltProfile({
      workspaceRoot: '/Users/dev/wt1',
      mainWorkspaceRoot: '/Users/dev/repo',
      config: normalizeOsSandboxConfig({ enabled: true, networkMode: 'disabled' }),
      deps: {
        platform: 'darwin',
        homeDir: '/Users/dev',
        realpath: (p) => p,
        pathExists: (p) => existingDirs.has(p) || existingFiles.has(p),
        isDirectory: (p) => existingDirs.has(p),
        readFileSync: (p) =>
          p === '/Users/dev/wt1/.git'
            ? 'gitdir: /Users/dev/repo/.git/worktrees/wt1\n'
            : '',
      },
    });
    expect(profile).not.toContain('(allow file-write* (subpath "/Users/dev/repo/.git"))');
    expect(profile).toContain('(allow file-write* (subpath "/Users/dev/repo/.git/objects"))');
    expect(profile).toContain('(allow file-write* (subpath "/Users/dev/repo/.git/refs"))');
    expect(profile).toContain('(deny file-write* (subpath "/Users/dev/repo/.git/hooks"))');
    expect(profile).toContain('(deny file-write* (literal "/Users/dev/repo/.git/config"))');
    expect(profile).toContain('(deny file-write* (literal "/Users/dev/repo/.git/config.worktree"))');
    expect(profile).toContain('(deny file-write* (subpath "/Users/dev/repo/.git/worktrees/wt1/hooks"))');
    expect(profile).toContain('(deny file-write* (literal "/Users/dev/repo/.git/worktrees/wt1/config"))');
    expect(profile).toContain('(deny file-write* (literal "/Users/dev/repo/.git/worktrees/wt1/config.worktree"))');
    expect(profile).toContain('(deny file-write* (literal "/Users/dev/wt1/.git"))');
  });
});

describe('SandboxNetworkProxy Live Integration', () => {
  let targetServer: http.Server;
  let targetPort: number;
  const openProxies: SandboxNetworkProxy[] = [];

  beforeEach(async () => {
    targetServer = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end(`ok:${req.url}`);
    });
    await new Promise<void>((resolve) => targetServer.listen(0, '127.0.0.1', resolve));
    const addr = targetServer.address();
    targetPort = typeof addr === 'object' && addr ? addr.port : 0;
  });

  afterEach(async () => {
    for (const p of openProxies.splice(0, openProxies.length)) {
      await p.close();
    }
    await new Promise<void>((resolve) => targetServer.close(() => resolve()));
  });

  function proxyHttpGet(proxyPort: number, targetUrl: string): Promise<{ status: number; body: string }> {
    return new Promise((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port: proxyPort,
          method: 'GET',
          path: targetUrl,
        },
        (res) => {
          let body = '';
          res.on('data', (chunk) => { body += chunk.toString(); });
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
        },
      );
      req.on('error', reject);
      req.end();
    });
  }

  function proxyConnect(proxyPort: number, authority: string): Promise<{ statusLine: string; body: string }> {
    return new Promise((resolve, reject) => {
      const socket = net.connect(proxyPort, '127.0.0.1', () => {
        socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`);
      });
      let buffer = '';
      socket.once('data', (chunk) => {
        buffer += chunk.toString();
        const statusLine = buffer.split('\r\n')[0] ?? '';
        if (statusLine.includes('200')) {
          socket.write(`GET /tunnel HTTP/1.1\r\nHost: ${authority}\r\nConnection: close\r\n\r\n`);
          let tunnelBody = '';
          socket.on('data', (c) => { tunnelBody += c.toString(); });
          socket.on('end', () => resolve({ statusLine, body: tunnelBody }));
        } else {
          socket.end();
          resolve({ statusLine, body: buffer });
        }
      });
      socket.on('error', reject);
    });
  }

  it('allows matching HTTP and CONNECT targets and blocks disallowed targets with 403', async () => {
    const proxy = new SandboxNetworkProxy({
      transport: 'tcp',
      allowedDomains: [`127.0.0.1:${targetPort}`],
      allowLocalhost: false,
    });
    openProxies.push(proxy);
    const started = await proxy.start();
    expect(started.port).toBeGreaterThan(0);

    const allowedHttp = await proxyHttpGet(started.port!, `http://127.0.0.1:${targetPort}/hello`);
    expect(allowedHttp.status).toBe(200);
    expect(allowedHttp.body).toBe('ok:/hello');

    const blockedWrongPort = await proxyHttpGet(started.port!, `http://127.0.0.1:${targetPort + 1}/blocked`);
    expect(blockedWrongPort.status).toBe(403);

    const blockedDomain = await proxyHttpGet(started.port!, 'http://evil.example.com/blocked');
    expect(blockedDomain.status).toBe(403);

    const allowedConnect = await proxyConnect(started.port!, `127.0.0.1:${targetPort}`);
    expect(allowedConnect.statusLine).toContain('200');
    expect(allowedConnect.body).toContain('ok:/tunnel');

    const blockedConnect = await proxyConnect(started.port!, 'evil.example.com:443');
    expect(blockedConnect.statusLine).toContain('403');

    const blockedMetadata = await proxyHttpGet(started.port!, 'http://169.254.169.254/latest/meta-data/');
    expect(blockedMetadata.status).toBe(403);

    const stats = proxy.getStats();
    expect(stats.allowedCount).toBe(2);
    expect(stats.blockedCount).toBe(4);
  });

  it('blocks DNS rebinding to loopback and metadata addresses', async () => {
    const proxy = new SandboxNetworkProxy({
      transport: 'tcp',
      allowedDomains: ['*.github.com'],
      allowLocalhost: false,
      lookup: async (hostname) => {
        if (hostname === 'rebind.github.com') {
          return [{ address: '127.0.0.1', family: 4 }];
        }
        if (hostname === 'meta.github.com') {
          return [{ address: '169.254.169.254', family: 4 }];
        }
        return [{ address: '127.0.0.1', family: 4 }];
      },
    });
    openProxies.push(proxy);
    const started = await proxy.start();

    const rebindRes = await proxyHttpGet(started.port!, 'http://rebind.github.com/secret');
    expect(rebindRes.status).toBe(403);
    expect(rebindRes.body).toContain('loopback');

    const metaRes = await proxyHttpGet(started.port!, 'http://meta.github.com/secret');
    expect(metaRes.status).toBe(403);
    expect(metaRes.body).toContain('metadata');
  });

  it('blocks DNS rebinding to RFC1918, CGNAT, and IPv6 ULA and survives client disconnect during DNS lookup', async () => {
    let releaseLookup!: () => void;
    const lookupStarted = new Promise<void>((resolve) => {
      releaseLookup = resolve;
    });
    let resolveDelayed!: (value: Array<{ address: string; family: number }>) => void;

    const proxy = new SandboxNetworkProxy({
      transport: 'tcp',
      allowedDomains: ['*.corp.example'],
      allowLocalhost: false,
      lookup: async (hostname) => {
        if (hostname === 'ten.corp.example') return [{ address: '10.0.0.1', family: 4 }];
        if (hostname === 'lan.corp.example') return [{ address: '192.168.1.1', family: 4 }];
        if (hostname === 'cgnat.corp.example') return [{ address: '100.64.0.1', family: 4 }];
        if (hostname === 'ula.corp.example') return [{ address: 'fc00::1', family: 6 }];
        if (hostname === 'slow.corp.example') {
          releaseLookup();
          return new Promise((resolve) => {
            resolveDelayed = resolve;
          });
        }
        return [{ address: '93.184.216.34', family: 4 }];
      },
    });
    openProxies.push(proxy);
    const started = await proxy.start();

    for (const host of ['ten.corp.example', 'lan.corp.example', 'cgnat.corp.example', 'ula.corp.example']) {
      const res = await proxyHttpGet(started.port!, `http://${host}/internal`);
      expect(res.status).toBe(403);
      expect(res.body).toContain('private network');
    }

    // Abort client TCP socket while CONNECT DNS lookup is still pending
    const client = net.connect(started.port!, '127.0.0.1', () => {
      client.write('CONNECT slow.corp.example:443 HTTP/1.1\r\nHost: slow.corp.example:443\r\n\r\n');
    });
    client.on('error', () => {
      // Expected on client side when simulating an abrupt disconnect
    });
    await lookupStarted;
    client.destroy(new Error('Simulated ECONNRESET'));
    resolveDelayed([{ address: '93.184.216.34', family: 4 }]);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(proxy.getStats().blockedCount).toBe(4);
  });

  it('allows localhost targets when allowLocalhost is true and closes idempotently', async () => {
    const proxy = new SandboxNetworkProxy({
      transport: 'tcp',
      allowedDomains: [],
      allowLocalhost: true,
    });
    openProxies.push(proxy);
    const started = await proxy.start();

    const res = await proxyHttpGet(started.port!, `http://127.0.0.1:${targetPort}/local`);
    expect(res.status).toBe(200);
    expect(res.body).toBe('ok:/local');

    await proxy.close();
    await proxy.close();
  });
});

describe('Sandbox Execution, Tools, AutoTestRunner & Engine Integration', () => {
  let tempDir: string;

  beforeEach(async () => {
    clearOsSandboxCapabilitiesCache();
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'harni-sandbox-int-'));
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('fails closed on unsupported platform when onUnavailable is fail', async () => {
    await expect(
      executeSandboxedCommand({
        command: 'echo should-not-run',
        workspaceRoot: tempDir,
        config: { enabled: true, onUnavailable: 'fail' },
        deps: { platform: 'win32' },
      }),
    ).rejects.toThrow(OsSandboxError);

    const execSpy = vi.fn(async () => ({ exitCode: 0, output: 'must not run' }));
    const tool = new ExecuteCommandTool();
    const res = await tool.execute(
      { command: 'echo blocked' },
      {
        workspaceRoot: tempDir,
        osSandboxConfig: { enabled: true, onUnavailable: 'fail' },
        executeTerminalCommand: execSpy,
      },
    );
    if (process.platform === 'win32') {
      expect(res.isError).toBe(true);
      expect(String(res.output)).toContain('SANDBOX_UNAVAILABLE');
      expect(execSpy).not.toHaveBeenCalled();
    }
  });

  it('warns and falls back when onUnavailable is unsandboxed', async () => {
    const fallbackRes = await executeSandboxedCommand({
      command: 'echo fallback',
      workspaceRoot: tempDir,
      config: { enabled: true, onUnavailable: 'unsandboxed' },
      deps: { platform: 'win32' },
    });
    expect(fallbackRes.sandboxed).toBe(false);
    expect(fallbackRes.backend).toBe('none');
    expect(fallbackRes.warning).toContain('unsandboxed');

    if (process.platform === 'win32') {
      const execSpy = vi.fn(async () => ({ exitCode: 0, output: 'ran fallback' }));
      const tool = new ExecuteCommandTool();
      const res = await tool.execute(
        { command: 'echo ok' },
        {
          workspaceRoot: tempDir,
          osSandboxConfig: { enabled: true, onUnavailable: 'unsandboxed' },
          executeTerminalCommand: execSpy,
        },
      );
      expect(res.isError).toBe(false);
      expect(execSpy).toHaveBeenCalledTimes(1);
      expect(String(res.output)).toContain('[OS Sandbox Warning]');
      expect(String(res.output)).toContain('ran fallback');

      const testRes = await AutoTestRunner.runTest({
        command: 'echo test',
        workspaceRoot: tempDir,
        osSandboxConfig: { enabled: true, onUnavailable: 'unsandboxed' },
        executeTerminalCommand: execSpy,
      });
      expect(testRes.passed).toBe(true);
      expect(testRes.output).toContain('[OS Sandbox Warning]');
    }
  });

  it('executes mocked macOS Seatbelt spawn and cleans up temp profile directory', async () => {
    const captured: { command?: string; args?: string[] } = {};
    const mockSpawn = vi.fn((cmd: string, args: string[]) => {
      captured.command = cmd;
      captured.args = args;
      return createFakeChildProcess({ stdout: 'sandboxed output', exitCode: 0 });
    });

    const result = await executeSandboxedCommand({
      command: 'echo hi',
      workspaceRoot: '/Users/dev/project',
      config: { enabled: true, networkMode: 'disabled', isolateTmp: true },
      deps: {
        platform: 'darwin',
        homeDir: '/Users/dev',
        pathExists: (p) => p === '/usr/bin/sandbox-exec',
        isDirectory: () => false,
        realpath: (p) => p,
        execFileSync: vi.fn(() => Buffer.from('')) as unknown as OsSandboxDeps['execFileSync'],
        spawn: mockSpawn as unknown as OsSandboxDeps['spawn'],
      },
    });

    expect(result.sandboxed).toBe(true);
    expect(result.backend).toBe('seatbelt');
    expect(result.exitCode).toBe(0);
    expect(result.output).toBe('sandboxed output');
    expect(captured.command).toBe('/usr/bin/sandbox-exec');
    const profilePath = captured.args?.[1];
    expect(profilePath).toBeTruthy();
    // Temp dir & profile must be deleted after execution
    const existsAfter = await fs.access(profilePath!).then(() => true).catch(() => false);
    expect(existsAfter).toBe(false);
  });

  it('skips spawn when signal is already aborted and decodes split multibyte UTF-8 chunks cleanly', async () => {
    const abortController = new AbortController();
    abortController.abort();
    const abortedSpawn = vi.fn(() => createFakeChildProcess({ stdout: 'nope', exitCode: 0 }));

    const abortedRes = await executeSandboxedCommand({
      command: 'echo aborted',
      workspaceRoot: '/Users/dev/project',
      config: { enabled: true },
      signal: abortController.signal,
      deps: {
        platform: 'darwin',
        spawn: abortedSpawn as unknown as OsSandboxDeps['spawn'],
      },
    });
    expect(abortedRes.exitCode).toBe(130);
    expect(abortedSpawn).not.toHaveBeenCalled();

    const chineseBytes = Buffer.from('繁體中文測試成功', 'utf8');
    const splitSpawn = vi.fn(() => {
      const child = new EventEmitter() as EventEmitter & {
        pid: number;
        stdin: { on: ReturnType<typeof vi.fn>; end: ReturnType<typeof vi.fn> };
        stdout: EventEmitter;
        stderr: EventEmitter;
        kill: ReturnType<typeof vi.fn>;
      };
      child.pid = 5151;
      child.stdin = { on: vi.fn(), end: vi.fn() };
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = vi.fn();
      queueMicrotask(() => {
        child.stdout.emit('data', chineseBytes.subarray(0, 4));
        child.stdout.emit('data', chineseBytes.subarray(4));
        child.emit('close', 0);
      });
      return child;
    });

    const utf8Res = await executeSandboxedCommand({
      command: 'echo zh',
      workspaceRoot: '/Users/dev/project',
      config: { enabled: true },
      deps: {
        platform: 'darwin',
        homeDir: '/Users/dev',
        pathExists: (p) => p === '/usr/bin/sandbox-exec',
        isDirectory: () => false,
        realpath: (p) => p,
        execFileSync: vi.fn(() => Buffer.from('')) as unknown as OsSandboxDeps['execFileSync'],
        spawn: splitSpawn as unknown as OsSandboxDeps['spawn'],
      },
    });
    expect(utf8Res.stdout).toBe('繁體中文測試成功');
    expect(utf8Res.stdout).not.toContain('\uFFFD');
  });

  it('propagates osSandboxConfig in AgentCoreEngine to SubagentManager and SystemPromptBuilder', async () => {
    const engine = new AgentCoreEngine({
      workspaceRoot: tempDir,
      osSandboxConfig: {
        enabled: true,
        networkMode: 'allowlist',
        allowedDomains: ['registry.npmjs.org'],
      },
    });

    try {
      expect(engine.getOsSandboxConfig().enabled).toBe(true);
      expect(engine.getSubagentManager().getOsSandboxConfig().enabled).toBe(true);
      expect(engine.getSubagentManager().getOsSandboxConfig().allowedDomains).toEqual([
        'registry.npmjs.org',
      ]);

      engine.setOsSandboxConfig({ enabled: false, networkMode: 'disabled' });
      expect(engine.getOsSandboxConfig().enabled).toBe(false);
      expect(engine.getSubagentManager().getOsSandboxConfig().enabled).toBe(false);

      const note = formatOsSandboxPromptNote(
        normalizeOsSandboxConfig({
          enabled: true,
          networkMode: 'allowlist',
          allowedDomains: ['registry.npmjs.org'],
        }),
        {
          platform: 'linux',
          supported: true,
          backend: 'bubblewrap',
          binaryPath: '/usr/bin/bwrap',
          networkAllowlistSupported: true,
        },
      );
      expect(note).toContain('OS Sandbox: ACTIVE');
      const prompt = SystemPromptBuilder.build({
        workspaceRoot: tempDir,
        osSandboxNote: note,
      });
      expect(prompt).toContain('OS Sandbox: ACTIVE');
    } finally {
      await engine.dispose();
    }
  });

  it('blocks protected localhost ports across matcher, proxy, DNS rebinding, and Seatbelt, locks missing bwrap git stubs, and strips env in AutoTestRunner', async () => {
    // 1. Matcher blocks protected localhost port even when allowLocalhost or explicit entry is present
    expect(
      matchesSandboxAllowedDomain('127.0.0.1', 3001, ['127.0.0.1:3001'], {
        allowLocalhost: true,
        blockedLocalhostPorts: [3001],
      }),
    ).toBe(false);
    expect(
      matchesSandboxAllowedDomain('127.0.0.1', 8080, [], {
        allowLocalhost: true,
        blockedLocalhostPorts: [3001],
      }),
    ).toBe(true);

    // 2. SandboxNetworkProxy blocks direct and DNS-rebound connections to blockedLocalhostPorts
    const proxy = new SandboxNetworkProxy({
      allowedDomains: ['rebind.example'],
      allowLocalhost: true,
      blockedLocalhostPorts: [3001],
      transport: 'tcp',
      lookup: async () => [{ address: '127.0.0.1', family: 4 }],
    });
    try {
      expect(await proxy.resolveAndValidateTarget('127.0.0.1', 3001)).toEqual({
        allowed: false,
        reason: expect.stringMatching(/blocked/i),
      });
      expect(await proxy.resolveAndValidateTarget('rebind.example', 3001)).toEqual({
        allowed: false,
        reason: expect.stringMatching(/blocked/i),
      });
    } finally {
      await proxy.close();
    }

    // 3. Seatbelt emits deny rule for blockedLocalhostPorts after localhost allow (and never blocks proxyPort)
    const sbProfile = buildSeatbeltProfile({
      workspaceRoot: '/Users/dev/app',
      config: normalizeOsSandboxConfig({
        enabled: true,
        networkMode: 'allowlist',
        allowLocalhostNetwork: true,
        blockedLocalhostPorts: [3001, 45678],
      }),
      proxyPort: 45678,
      deps: { platform: 'darwin', homeDir: '/Users/dev', realpath: (p) => p, pathExists: () => false },
    });
    expect(sbProfile).toContain('(deny network-outbound (remote tcp "localhost:3001"))');
    expect(sbProfile).not.toContain('(deny network-outbound (remote tcp "localhost:45678"))');

    // 4. Linux bwrap locks non-existent .git/hooks and .git/config.worktree when parent .git exists
    const existingDirs = new Set(['/home/dev/project', '/home/dev/project/.git']);
    const existingFiles = new Set(['/home/dev/project/.git/config', '/bin/bash']);
    const bwrapSpec = buildBubblewrapCommandSpec({
      command: 'echo hi',
      workspaceRoot: '/home/dev/project',
      config: normalizeOsSandboxConfig({ enabled: true }),
      binaryPath: '/usr/bin/bwrap',
      deps: {
        platform: 'linux',
        homeDir: '/home/dev',
        pathExists: (p) => existingDirs.has(p) || existingFiles.has(p),
        isDirectory: (p) => existingDirs.has(p),
        realpath: (p) => p,
      },
    });
    const bwrapJoined = bwrapSpec.args.join(' ');
    expect(bwrapJoined).toContain('--tmpfs /home/dev/project/.git/hooks --remount-ro /home/dev/project/.git/hooks');
    expect(bwrapJoined).toContain('--ro-bind /dev/null /home/dev/project/.git/config.worktree');

    // 5. AutoTestRunner strips sensitive env vars before executing fallback command
    const prevKey = process.env.ANTHROPIC_API_KEY;
    const prevAuth = process.env.AUTH_TOKEN;
    const prevMaster = process.env.APP_MASTER_KEY;
    process.env.ANTHROPIC_API_KEY = 'sk-leak-check';
    process.env.AUTH_TOKEN = 'auth-leak-check';
    process.env.APP_MASTER_KEY = 'master-leak-check';
    try {
      const cmd = `"${process.execPath}" -e "console.log(JSON.stringify({k:process.env.ANTHROPIC_API_KEY||'',a:process.env.AUTH_TOKEN||'',m:process.env.APP_MASTER_KEY||''}))"`;
      const testRes = await AutoTestRunner.runTest({
        command: cmd,
        workspaceRoot: tempDir,
      });
      expect(testRes.passed).toBe(true);
      expect(JSON.parse(testRes.output.trim())).toEqual({ k: '', a: '', m: '' });
    } finally {
      if (prevKey === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = prevKey;
      if (prevAuth === undefined) delete process.env.AUTH_TOKEN;
      else process.env.AUTH_TOKEN = prevAuth;
      if (prevMaster === undefined) delete process.env.APP_MASTER_KEY;
      else process.env.APP_MASTER_KEY = prevMaster;
    }
  });
});
