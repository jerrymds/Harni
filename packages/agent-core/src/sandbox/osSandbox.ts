import * as childProcess from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import {
  isForbiddenHookEnvKey,
  normalizeOsSandboxConfig,
  type NormalizedOsSandboxConfig,
  type OsSandboxCapabilities,
  type OsSandboxConfig,
  type ResolvedOsSandboxBackend,
} from '@harni/types';
import {
  getUdsProxyBridgeScript,
  SandboxNetworkProxy,
  type SandboxNetworkProxyStats,
} from './sandboxNetworkProxy.js';

export type OsSandboxErrorCode =
  | 'SANDBOX_UNAVAILABLE'
  | 'SANDBOX_CONFIG_INVALID'
  | 'SANDBOX_PREPARE_FAILED';

export class OsSandboxError extends Error {
  public readonly code: OsSandboxErrorCode;
  public readonly platform: string;
  public readonly backend: ResolvedOsSandboxBackend;
  public readonly reason: string;

  constructor(params: {
    code: OsSandboxErrorCode;
    platform: string;
    backend: ResolvedOsSandboxBackend;
    reason: string;
    message?: string;
  }) {
    super(
      params.message ??
        `OS Sandbox (${params.platform}/${params.backend}) error [${params.code}]: ${params.reason}`,
    );
    this.name = 'OsSandboxError';
    this.code = params.code;
    this.platform = params.platform;
    this.backend = params.backend;
    this.reason = params.reason;
  }
}

export interface OsSandboxDeps {
  platform?: NodeJS.Platform;
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  pathExists?: (p: string) => boolean;
  isDirectory?: (p: string) => boolean;
  realpath?: (p: string) => string;
  readFileSync?: (p: string) => string;
  execFileSync?: typeof childProcess.execFileSync;
  spawn?: typeof childProcess.spawn;
  nodeExecPath?: string;
  defaultShell?: string;
  skipProbeCache?: boolean;
}

export interface SandboxCommandSpec {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  cwd: string;
}

export interface PreparedSandboxedCommand {
  sandboxed: boolean;
  backend: ResolvedOsSandboxBackend;
  warning?: string;
  spec?: SandboxCommandSpec;
  profileText?: string;
  proxy?: SandboxNetworkProxy;
  cleanup: () => Promise<void>;
}

export interface ExecuteSandboxedCommandOptions {
  command: string;
  workspaceRoot: string;
  mainWorkspaceRoot?: string;
  cwd?: string;
  config: OsSandboxConfig;
  env?: NodeJS.ProcessEnv;
  stdinData?: string;
  timeoutMs?: number;
  maxTotalTimeoutMs?: number;
  maxOutputBytes?: number;
  onData?: (data: string) => void;
  signal?: AbortSignal;
  deps?: OsSandboxDeps;
}

export interface ExecuteSandboxedCommandResult {
  exitCode: number;
  output: string;
  stdout?: string;
  stderr?: string;
  sandboxed: boolean;
  backend: ResolvedOsSandboxBackend;
  timedOut?: boolean;
  warning?: string;
  proxyStats?: SandboxNetworkProxyStats;
}

const CAPABILITIES_CACHE_TTL_MS = 30_000;
const capabilitiesCache = new Map<
  string,
  { expiresAt: number; value: OsSandboxCapabilities }
>();

const DEFAULT_SENSITIVE_RELATIVE_PATHS = [
  '.ssh',
  '.aws',
  '.gnupg',
  '.kube',
  '.config/gh',
  '.config/gcloud',
  '.azure',
  'Library/Keychains',
  '.docker/config.json',
  '.netrc',
  '.npmrc',
  '.pypirc',
  '.git-credentials',
  '.harni/.master.key',
  '.harni/harni.db',
] as const;

const BWRAP_FALLBACK_PATHS = ['/usr/bin/bwrap', '/usr/local/bin/bwrap', '/bin/bwrap'] as const;
const SEATBELT_DEFAULT_PATH = '/usr/bin/sandbox-exec';

export function clearOsSandboxCapabilitiesCache(): void {
  capabilitiesCache.clear();
}

function defaultPathExists(p: string): boolean {
  try {
    fs.accessSync(p, fs.constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

function defaultIsDirectory(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function defaultRealpath(p: string): string {
  return fs.realpathSync(p);
}

function defaultReadFileSync(p: string): string {
  return fs.readFileSync(p, 'utf8');
}

function isPosixPlatform(platform: NodeJS.Platform): boolean {
  return platform !== 'win32';
}

function expandHomePosix(rawPath: string, homeDir: string): string {
  const trimmed = rawPath.trim();
  if (trimmed === '~') return path.posix.normalize(homeDir);
  if (trimmed.startsWith('~/')) {
    return path.posix.resolve(homeDir, trimmed.slice(2));
  }
  return trimmed;
}

function assertNoControlNewlines(value: string, label: string, platform: string, backend: ResolvedOsSandboxBackend): void {
  if (value.includes('\0') || value.includes('\r') || value.includes('\n')) {
    throw new OsSandboxError({
      code: 'SANDBOX_CONFIG_INVALID',
      platform,
      backend,
      reason: `${label} contains disallowed control characters (NUL, CR, or LF).`,
    });
  }
}

function isSameOrAncestorPosix(candidate: string, target: string): boolean {
  const rel = path.posix.relative(path.posix.resolve(candidate), path.posix.resolve(target));
  if (rel === '') return true;
  return !rel.startsWith('..') && !path.posix.isAbsolute(rel);
}

function isStrictlyInsidePosix(container: string, target: string): boolean {
  const rel = path.posix.relative(path.posix.resolve(container), path.posix.resolve(target));
  return rel !== '' && !rel.startsWith('..') && !path.posix.isAbsolute(rel);
}

function dedupeStrings(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const val of values) {
    if (!val || seen.has(val)) continue;
    seen.add(val);
    result.push(val);
  }
  return result;
}

function resolveBwrapBinary(
  explicitPath: string | undefined,
  env: NodeJS.ProcessEnv,
  pathExists: (p: string) => boolean,
): string | undefined {
  if (explicitPath) {
    return pathExists(explicitPath) ? explicitPath : undefined;
  }

  const pathEnv = env.PATH || '';
  const pathDirs = pathEnv
    .split(':')
    .map((entry) => entry.trim())
    .filter(Boolean);

  for (const dir of pathDirs) {
    const candidate = path.posix.join(dir, 'bwrap');
    if (pathExists(candidate)) {
      return candidate;
    }
  }

  for (const candidate of BWRAP_FALLBACK_PATHS) {
    if (pathExists(candidate)) {
      return candidate;
    }
  }

  return undefined;
}

function formatProbeError(err: unknown): string {
  if (err && typeof err === 'object') {
    const e = err as { stderr?: Buffer | string; message?: string };
    const stderr =
      typeof e.stderr === 'string'
        ? e.stderr.trim()
        : Buffer.isBuffer(e.stderr)
          ? e.stderr.toString('utf8').trim()
          : '';
    if (stderr) return stderr;
    if (typeof e.message === 'string' && e.message.trim()) return e.message.trim();
  }
  return String(err);
}

export function detectOsSandboxCapabilities(
  config?: Partial<OsSandboxConfig>,
  deps?: OsSandboxDeps,
): OsSandboxCapabilities {
  const normalized = normalizeOsSandboxConfig(config);
  const platform = deps?.platform ?? process.platform;
  const env = deps?.env ?? process.env;
  const pathExists = deps?.pathExists ?? defaultPathExists;
  const execFileSync = deps?.execFileSync ?? childProcess.execFileSync;

  const canUseCache = !deps && !normalized.binaryPath?.includes('\0');
  const cacheKey = `${platform}|${normalized.backend}|${normalized.binaryPath ?? ''}`;
  if (canUseCache) {
    const cached = capabilitiesCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }
  }

  let result: OsSandboxCapabilities;

  if (platform === 'win32') {
    result = {
      platform: 'win32',
      supported: false,
      backend: 'none',
      networkAllowlistSupported: false,
      unavailableReason:
        'OS-level sandboxing is not yet supported on Windows. Currently supported backends: Linux (bubblewrap) and macOS (Seatbelt).',
    };
  } else if (platform === 'linux') {
    if (normalized.backend === 'seatbelt') {
      result = {
        platform: 'linux',
        supported: false,
        backend: 'none',
        networkAllowlistSupported: false,
        unavailableReason:
          'macOS Seatbelt backend is not available on Linux. Use backend "auto" or "bubblewrap".',
      };
    } else {
      const bwrapPath = resolveBwrapBinary(normalized.binaryPath, env, pathExists);
      if (!bwrapPath) {
        result = {
          platform: 'linux',
          supported: false,
          backend: 'none',
          networkAllowlistSupported: false,
          unavailableReason: normalized.binaryPath
            ? `Configured bubblewrap binary was not found: '${normalized.binaryPath}'.`
            : 'bubblewrap (bwrap) was not found in PATH. Install bubblewrap (e.g. apt install bubblewrap / dnf install bubblewrap) to enable OS sandboxing on Linux.',
        };
      } else {
        try {
          execFileSync(
            bwrapPath,
            ['--ro-bind', '/', '/', '--unshare-pid', '--', '/bin/sh', '-c', ':'],
            { timeout: 3000, stdio: 'pipe' },
          );
          result = {
            platform: 'linux',
            supported: true,
            backend: 'bubblewrap',
            binaryPath: bwrapPath,
            networkAllowlistSupported: true,
          };
        } catch (err: unknown) {
          result = {
            platform: 'linux',
            supported: false,
            backend: 'none',
            binaryPath: bwrapPath,
            networkAllowlistSupported: false,
            unavailableReason:
              `bubblewrap (bwrap) probe failed: ${formatProbeError(err)}. ` +
              'Ensure unprivileged user namespaces are enabled (check kernel.unprivileged_userns_clone or AppArmor userns profile).',
          };
        }
      }
    }
  } else if (platform === 'darwin') {
    if (normalized.backend === 'bubblewrap') {
      result = {
        platform: 'darwin',
        supported: false,
        backend: 'none',
        networkAllowlistSupported: false,
        unavailableReason:
          'Linux bubblewrap backend is not available on macOS. Use backend "auto" or "seatbelt".',
      };
    } else {
      const seatbeltPath = normalized.binaryPath || SEATBELT_DEFAULT_PATH;
      if (!pathExists(seatbeltPath)) {
        result = {
          platform: 'darwin',
          supported: false,
          backend: 'none',
          networkAllowlistSupported: false,
          unavailableReason: normalized.binaryPath
            ? `Configured Seatbelt binary was not found: '${normalized.binaryPath}'.`
            : `macOS Seatbelt binary (${SEATBELT_DEFAULT_PATH}) was not found.`,
        };
      } else {
        try {
          execFileSync(
            seatbeltPath,
            ['-p', '(version 1)(allow default)', '/usr/bin/true'],
            { timeout: 3000, stdio: 'pipe' },
          );
          result = {
            platform: 'darwin',
            supported: true,
            backend: 'seatbelt',
            binaryPath: seatbeltPath,
            networkAllowlistSupported: true,
          };
        } catch (err: unknown) {
          result = {
            platform: 'darwin',
            supported: false,
            backend: 'none',
            binaryPath: seatbeltPath,
            networkAllowlistSupported: false,
            unavailableReason: `macOS Seatbelt (sandbox-exec) probe failed: ${formatProbeError(err)}.`,
          };
        }
      }
    }
  } else {
    result = {
      platform,
      supported: false,
      backend: 'none',
      networkAllowlistSupported: false,
      unavailableReason: `OS-level sandboxing is not supported on platform '${platform}'. Currently supported backends: Linux (bubblewrap) and macOS (Seatbelt).`,
    };
  }

  if (canUseCache) {
    capabilitiesCache.set(cacheKey, {
      expiresAt: Date.now() + CAPABILITIES_CACHE_TTL_MS,
      value: result,
    });
  }

  return result;
}

export function resolveWorktreeGitDir(
  workspaceRoot: string,
  mainWorkspaceRoot?: string,
  deps?: OsSandboxDeps,
): string | null {
  if (!mainWorkspaceRoot) {
    return null;
  }

  const platform = deps?.platform ?? process.platform;
  const pathExists = deps?.pathExists ?? defaultPathExists;
  const isDirectory = deps?.isDirectory ?? defaultIsDirectory;
  const realpath = deps?.realpath ?? defaultRealpath;
  const readFileSync = deps?.readFileSync ?? defaultReadFileSync;
  const pathLib = isPosixPlatform(platform) ? path.posix : path;

  const resolvedRoot = pathLib.resolve(workspaceRoot);
  const resolvedMain = pathLib.resolve(mainWorkspaceRoot);
  if (resolvedMain === resolvedRoot) {
    return null;
  }

  const dotGit = pathLib.join(resolvedRoot, '.git');
  if (!pathExists(dotGit) || isDirectory(dotGit)) {
    return null;
  }

  try {
    const content = readFileSync(dotGit);
    const match = /^gitdir:\s*(.+)$/m.exec(content);
    if (!match?.[1]) return null;
    const rawGitDir = match[1].trim();
    if (!rawGitDir || rawGitDir.includes('\0') || rawGitDir.includes('\r') || rawGitDir.includes('\n')) {
      return null;
    }

    const resolvedGitDir = pathLib.resolve(resolvedRoot, rawGitDir);
    const expectedWorktreesDir = pathLib.join(resolvedMain, '.git', 'worktrees');

    if (isPosixPlatform(platform)) {
      if (!isStrictlyInsidePosix(expectedWorktreesDir, resolvedGitDir)) {
        return null;
      }
    } else {
      const rel = pathLib.relative(expectedWorktreesDir, resolvedGitDir);
      if (!rel || rel.startsWith('..') || pathLib.isAbsolute(rel)) {
        return null;
      }
    }

    let realWorktreesDir = expectedWorktreesDir;
    try {
      realWorktreesDir = pathLib.normalize(realpath(expectedWorktreesDir));
    } catch {
      realWorktreesDir = expectedWorktreesDir;
    }

    let realGitDir = resolvedGitDir;
    try {
      realGitDir = pathLib.normalize(realpath(resolvedGitDir));
    } catch {
      if (pathExists(resolvedGitDir)) {
        return null;
      }
      realGitDir = resolvedGitDir;
    }

    if (isPosixPlatform(platform)) {
      if (!isStrictlyInsidePosix(realWorktreesDir, realGitDir)) {
        return null;
      }
    } else {
      const rel = pathLib.relative(realWorktreesDir, realGitDir);
      if (!rel || rel.startsWith('..') || pathLib.isAbsolute(rel)) {
        return null;
      }
    }

    return realGitDir;
  } catch {
    return null;
  }
}

export function getDefaultSensitiveReadPaths(
  homeDir: string,
  workspaceRoot: string,
  deps?: OsSandboxDeps,
): string[] {
  const platform = deps?.platform ?? process.platform;
  const pathLib = isPosixPlatform(platform) ? path.posix : path;
  const resolvedHome = pathLib.resolve(homeDir);
  const resolvedWorkspace = pathLib.resolve(workspaceRoot);

  const candidates: string[] = [];
  for (const rel of DEFAULT_SENSITIVE_RELATIVE_PATHS) {
    const fullPath = pathLib.join(resolvedHome, rel);
    if (isPosixPlatform(platform)) {
      if (isSameOrAncestorPosix(fullPath, resolvedWorkspace)) {
        continue;
      }
    }
    candidates.push(fullPath);
  }
  return candidates;
}

export function escapeSbplString(value: string): string {
  assertNoControlNewlines(value, 'SBPL string', 'darwin', 'seatbelt');
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function expandDarwinPrivateMirrors(targetPath: string): string[] {
  const results = [targetPath];
  if (
    targetPath === '/tmp' ||
    targetPath.startsWith('/tmp/') ||
    targetPath === '/var' ||
    targetPath.startsWith('/var/') ||
    targetPath === '/etc' ||
    targetPath.startsWith('/etc/')
  ) {
    results.push(`/private${targetPath}`);
  } else if (targetPath.startsWith('/private/')) {
    const stripped = targetPath.slice('/private'.length);
    if (
      stripped === '/tmp' ||
      stripped.startsWith('/tmp/') ||
      stripped === '/var' ||
      stripped.startsWith('/var/') ||
      stripped === '/etc' ||
      stripped.startsWith('/etc/')
    ) {
      results.push(stripped);
    }
  }
  return results;
}

function collectDenyPathsPosix(
  workspaceRoot: string,
  homeDir: string,
  config: NormalizedOsSandboxConfig,
  deps?: OsSandboxDeps,
): { externalDenies: string[]; interiorDenies: string[] } {
  const resolvedWorkspace = path.posix.resolve(workspaceRoot);
  const rawPaths: string[] = [];

  if (config.denyDefaultSensitiveReadPaths) {
    rawPaths.push(
      ...getDefaultSensitiveReadPaths(homeDir, resolvedWorkspace, {
        ...deps,
        platform: deps?.platform ?? 'linux',
      }),
    );
  }

  for (const custom of config.deniedReadPaths) {
    const expanded = expandHomePosix(custom, homeDir);
    const resolved = path.posix.isAbsolute(expanded)
      ? path.posix.normalize(expanded)
      : path.posix.resolve(resolvedWorkspace, expanded);
    rawPaths.push(resolved);
  }

  const externalDenies: string[] = [];
  const interiorDenies: string[] = [];
  for (const p of dedupeStrings(rawPaths)) {
    if (isSameOrAncestorPosix(p, resolvedWorkspace)) {
      continue;
    }
    if (isStrictlyInsidePosix(resolvedWorkspace, p)) {
      interiorDenies.push(p);
    } else {
      externalDenies.push(p);
    }
  }
  return { externalDenies, interiorDenies };
}

const SENSITIVE_CHILD_ENV_KEYS = new Set([
  'AUTH_TOKEN',
  'HARNI_AUTH_TOKEN',
  'SERVER_API_KEY',
  'APP_MASTER_KEY',
  'HARNI_SECRET_KEY',
  'HARNI_API_KEY',
  'GOOGLE_CLIENT_SECRET',
  'ANTIGRAVITY_AUTH_TOKEN',
  'AWS_SECRET_ACCESS_KEY',
  'AWS_SESSION_TOKEN',
  'GITHUB_TOKEN',
  'GH_TOKEN',
  'NPM_TOKEN',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'OPENROUTER_API_KEY',
  'DEEPSEEK_API_KEY',
  'GROQ_API_KEY',
  'XAI_API_KEY',
  'MISTRAL_API_KEY',
  'SILICONFLOW_API_KEY',
  'TOGETHER_API_KEY',
  'FIREWORKS_API_KEY',
  'CEREBRAS_API_KEY',
  'OPENCODE_API_KEY',
  'CLINE_API_KEY',
  'CUSTOM_API_KEY',
]);

const SENSITIVE_CHILD_ENV_SUFFIXES = [
  '_API_KEY',
  '_SECRET_KEY',
  '_SECRET_ACCESS_KEY',
  '_ACCESS_TOKEN',
  '_AUTH_TOKEN',
  '_PRIVATE_KEY',
  '_CLIENT_SECRET',
  '_SESSION_TOKEN',
] as const;

const SAFE_SANDBOX_LAUNCHER_ENV_KEYS = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TZ',
  'XDG_RUNTIME_DIR',
] as const;

function isSensitiveChildEnvKey(key: string): boolean {
  const upper = key.toUpperCase();
  if (SENSITIVE_CHILD_ENV_KEYS.has(upper)) {
    return true;
  }
  return SENSITIVE_CHILD_ENV_SUFFIXES.some((suffix) => upper.endsWith(suffix));
}

export const HARNI_INTERNAL_SECRET_ENV_KEYS: ReadonlySet<string> = new Set([
  'AUTH_TOKEN',
  'HARNI_AUTH_TOKEN',
  'APP_MASTER_KEY',
  'HARNI_SECRET_KEY',
  'SERVER_API_KEY',
]);

export function stripHarniInternalSecretsEnv(
  baseEnv: NodeJS.ProcessEnv | undefined,
): Record<string, string> {
  const source = baseEnv ?? {};
  const cleaned: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) {
    if (typeof value !== 'string') continue;
    if (HARNI_INTERNAL_SECRET_ENV_KEYS.has(key.toUpperCase())) {
      continue;
    }
    cleaned[key] = value;
  }
  return cleaned;
}

export function stripSensitiveChildEnv(
  baseEnv: NodeJS.ProcessEnv | undefined,
): NodeJS.ProcessEnv {
  const source = baseEnv ?? {};
  const cleaned: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(source)) {
    if (typeof value !== 'string') continue;
    if (isForbiddenHookEnvKey(key) || isSensitiveChildEnvKey(key)) {
      continue;
    }
    cleaned[key] = value;
  }
  return cleaned;
}

function buildCleanSandboxLauncherEnv(
  hostEnv?: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const source = hostEnv ?? process.env;
  const cleaned: NodeJS.ProcessEnv = {};
  for (const key of SAFE_SANDBOX_LAUNCHER_ENV_KEYS) {
    const value = source[key];
    if (typeof value !== 'string') continue;
    if (isForbiddenHookEnvKey(key) || isSensitiveChildEnvKey(key)) {
      continue;
    }
    cleaned[key] = value;
  }
  return cleaned;
}

function buildSanitizedChildEnv(
  baseEnv: NodeJS.ProcessEnv | undefined,
  extra: NodeJS.ProcessEnv = {},
): NodeJS.ProcessEnv {
  const cleaned = stripSensitiveChildEnv(baseEnv ?? process.env);
  cleaned.TERM = 'dumb';
  cleaned.PAGER = 'cat';
  cleaned.GIT_PAGER = 'cat';
  cleaned.CI = 'true';
  cleaned.FORCE_COLOR = '0';
  cleaned.NO_COLOR = '1';
  for (const [key, value] of Object.entries(extra)) {
    if (typeof value !== 'string') continue;
    if (isForbiddenHookEnvKey(key)) continue;
    cleaned[key] = value;
  }
  return cleaned;
}

interface ProtectedGitPaths {
  directories: string[];
  files: string[];
}

function collectProtectedGitPaths(
  workspaceRoot: string,
  mainWorkspaceRoot: string | undefined,
  worktreeGitDir: string | null,
  deps?: OsSandboxDeps,
  options?: { includeNonExistent?: boolean },
): ProtectedGitPaths {
  const pathExists = deps?.pathExists ?? defaultPathExists;
  const isDirectory = deps?.isDirectory ?? defaultIsDirectory;
  const includeNonExistent = Boolean(options?.includeNonExistent);
  const directories: string[] = [];
  const files: string[] = [];

  const addGitDirProtections = (gitDirPath: string) => {
    const hooksDir = path.posix.join(gitDirPath, 'hooks');
    if (includeNonExistent || (pathExists(hooksDir) && isDirectory(hooksDir))) {
      directories.push(hooksDir);
    }
    for (const fileName of ['config', 'config.worktree'] as const) {
      const filePath = path.posix.join(gitDirPath, fileName);
      if (includeNonExistent || pathExists(filePath)) {
        files.push(filePath);
      }
    }
  };

  const wsDotGit = path.posix.join(workspaceRoot, '.git');
  if (pathExists(wsDotGit)) {
    if (isDirectory(wsDotGit)) {
      addGitDirProtections(wsDotGit);
    } else {
      files.push(wsDotGit);
    }
  }

  if (worktreeGitDir) {
    addGitDirProtections(worktreeGitDir);
    if (mainWorkspaceRoot) {
      const mainGitDir = path.posix.join(path.posix.resolve(mainWorkspaceRoot), '.git');
      if (pathExists(mainGitDir) && isDirectory(mainGitDir)) {
        addGitDirProtections(mainGitDir);
      }
    }
  }

  return {
    directories: dedupeStrings(directories),
    files: dedupeStrings(files),
  };
}

const WORKTREE_MAIN_GIT_WRITABLE_SUBDIRS = ['objects', 'refs', 'logs'] as const;

export interface BuildBubblewrapCommandSpecParams {
  command: string;
  workspaceRoot: string;
  mainWorkspaceRoot?: string;
  cwd?: string;
  config: NormalizedOsSandboxConfig;
  binaryPath: string;
  env?: NodeJS.ProcessEnv;
  udsProxySocketPath?: string;
  udsBridgeScriptPath?: string;
  deps?: OsSandboxDeps;
}

export function buildBubblewrapCommandSpec(
  params: BuildBubblewrapCommandSpecParams,
): SandboxCommandSpec {
  const deps = params.deps;
  const env = params.env ?? deps?.env ?? process.env;
  const homeDir = path.posix.resolve(deps?.homeDir ?? env.HOME ?? '/root');
  const pathExists = deps?.pathExists ?? defaultPathExists;
  const isDirectory = deps?.isDirectory ?? defaultIsDirectory;
  const realpath = deps?.realpath ?? defaultRealpath;
  const nodeExecPath = deps?.nodeExecPath ?? process.execPath;

  const workspaceRoot = path.posix.resolve(params.workspaceRoot);
  assertNoControlNewlines(workspaceRoot, 'workspaceRoot', 'linux', 'bubblewrap');

  let realWorkspaceRoot = workspaceRoot;
  try {
    realWorkspaceRoot = path.posix.normalize(realpath(workspaceRoot));
  } catch {
    realWorkspaceRoot = workspaceRoot;
  }

  const effectiveCwd = params.cwd
    ? path.posix.resolve(workspaceRoot, params.cwd)
    : workspaceRoot;

  const shell =
    deps?.defaultShell ?? (pathExists('/bin/bash') ? '/bin/bash' : '/bin/sh');

  const args: string[] = [
    '--ro-bind',
    '/',
    '/',
    '--dev',
    '/dev',
    '--proc',
    '/proc',
  ];

  if (params.config.isolateTmp) {
    args.push('--tmpfs', '/tmp');
  } else if (pathExists('/tmp')) {
    args.push('--bind', '/tmp', '/tmp');
  }

  args.push(
    '--unshare-pid',
    '--unshare-ipc',
    '--unshare-uts',
    '--die-with-parent',
    '--new-session',
  );

  if (params.config.networkMode !== 'unrestricted') {
    args.push('--unshare-net');
  }

  const { externalDenies, interiorDenies } = collectDenyPathsPosix(
    workspaceRoot,
    homeDir,
    params.config,
    { ...deps, platform: 'linux' },
  );

  const appendMaskArgs = (targetPath: string) => {
    if (!pathExists(targetPath)) return;
    if (isDirectory(targetPath)) {
      args.push('--tmpfs', targetPath);
    } else {
      args.push('--ro-bind', '/dev/null', targetPath);
    }
  };

  const writableCandidates: string[] = [workspaceRoot];
  if (realWorkspaceRoot !== workspaceRoot) {
    writableCandidates.push(realWorkspaceRoot);
  }

  const worktreeGitDir = resolveWorktreeGitDir(workspaceRoot, params.mainWorkspaceRoot, {
    ...deps,
    platform: 'linux',
  });
  if (worktreeGitDir) {
    writableCandidates.push(worktreeGitDir);
  }

  if (params.mainWorkspaceRoot) {
    const resolvedMain = path.posix.resolve(params.mainWorkspaceRoot);
    const mainGitDir = path.posix.join(resolvedMain, '.git');
    if (worktreeGitDir && pathExists(mainGitDir)) {
      for (const subdir of WORKTREE_MAIN_GIT_WRITABLE_SUBDIRS) {
        const subPath = path.posix.join(mainGitDir, subdir);
        if (pathExists(subPath)) {
          writableCandidates.push(subPath);
        }
      }
    }
  }

  for (const extraWritable of params.config.additionalWritablePaths) {
    const expanded = expandHomePosix(extraWritable, homeDir);
    const resolved = path.posix.isAbsolute(expanded)
      ? path.posix.normalize(expanded)
      : path.posix.resolve(workspaceRoot, expanded);
    assertNoControlNewlines(resolved, 'additionalWritablePaths entry', 'linux', 'bubblewrap');
    writableCandidates.push(resolved);
    try {
      const realExtra = path.posix.normalize(realpath(resolved));
      if (realExtra !== resolved) {
        writableCandidates.push(realExtra);
      }
    } catch {
      // Ignore realpath failures for non-existent extra paths
    }
  }

  // Mount ALL writable binds first so final read-only git locks & deny masks cannot be shadowed by outer binds (e.g. `~`).
  for (const writablePath of dedupeStrings(writableCandidates)) {
    if (!pathExists(writablePath)) continue;
    args.push('--bind', writablePath, writablePath);
  }

  const protectedGit = collectProtectedGitPaths(
    workspaceRoot,
    params.mainWorkspaceRoot,
    worktreeGitDir,
    { ...deps, platform: 'linux' },
    { includeNonExistent: true },
  );
  const protectedGitDirs: string[] = [];
  for (const gitDir of protectedGit.directories) {
    protectedGitDirs.push(gitDir);
    try {
      const realGitDir = path.posix.normalize(realpath(gitDir));
      if (realGitDir !== gitDir) {
        protectedGitDirs.push(realGitDir);
      }
    } catch {
      // Ignore realpath failures for non-existent git dirs
    }
  }
  for (const gitDir of dedupeStrings(protectedGitDirs)) {
    if (pathExists(gitDir)) {
      args.push('--ro-bind', gitDir, gitDir);
    } else if (pathExists(path.posix.dirname(gitDir))) {
      args.push('--tmpfs', gitDir, '--remount-ro', gitDir);
    }
  }

  const protectedGitFiles: string[] = [];
  for (const gitFile of protectedGit.files) {
    protectedGitFiles.push(gitFile);
    try {
      const realGitFile = path.posix.normalize(realpath(gitFile));
      if (realGitFile !== gitFile) {
        protectedGitFiles.push(realGitFile);
      }
    } catch {
      // Ignore realpath failures for non-existent git files
    }
  }
  for (const gitFile of dedupeStrings(protectedGitFiles)) {
    if (pathExists(gitFile)) {
      args.push('--ro-bind', gitFile, gitFile);
    } else if (pathExists(path.posix.dirname(gitFile))) {
      args.push('--ro-bind', '/dev/null', gitFile);
    }
  }

  const expandedDenies: string[] = [];
  for (const denyPath of [...externalDenies, ...interiorDenies]) {
    expandedDenies.push(denyPath);
    try {
      const realDeny = path.posix.normalize(realpath(denyPath));
      if (realDeny !== denyPath) {
        expandedDenies.push(realDeny);
      }
    } catch {
      // Ignore realpath failures for non-existent deny paths
    }
  }

  const sortedDenies = dedupeStrings(expandedDenies)
    .filter(
      (denyPath) =>
        !isSameOrAncestorPosix(denyPath, workspaceRoot) &&
        !isSameOrAncestorPosix(denyPath, realWorkspaceRoot),
    )
    .sort((a, b) => a.split('/').length - b.split('/').length);

  for (const denyPath of sortedDenies) {
    appendMaskArgs(denyPath);
  }

  const childEnvExtra: NodeJS.ProcessEnv = {};
  if (params.config.isolateTmp) {
    childEnvExtra.TMPDIR = '/tmp';
  }
  if (params.udsProxySocketPath && params.udsBridgeScriptPath) {
    // Inside --unshare-net, host localhost is only reachable via the proxy relay.
    childEnvExtra.HARNI_SANDBOX_NO_PROXY = '';
  }

  const sandboxChildEnv = buildSanitizedChildEnv(env, childEnvExtra);
  args.push('--clearenv');
  for (const [envKey, envValue] of Object.entries(sandboxChildEnv)) {
    if (
      typeof envValue !== 'string' ||
      envKey.includes('\0') ||
      envValue.includes('\0') ||
      isForbiddenHookEnvKey(envKey)
    ) {
      continue;
    }
    args.push('--setenv', envKey, envValue);
  }

  if (params.udsProxySocketPath && params.udsBridgeScriptPath) {
    if (params.config.isolateTmp) {
      const containerProxyDir = '/tmp/.harni-sbx';
      const containerSocketPath = '/tmp/.harni-sbx/proxy.sock';
      const containerBridgePath = '/tmp/.harni-sbx/bridge.cjs';
      args.push(
        '--tmpfs',
        containerProxyDir,
        '--bind',
        params.udsProxySocketPath,
        containerSocketPath,
        '--ro-bind',
        params.udsBridgeScriptPath,
        containerBridgePath,
        '--chdir',
        effectiveCwd,
        '--',
        nodeExecPath,
        containerBridgePath,
        containerSocketPath,
        shell,
        '-c',
        params.command,
      );
    } else {
      args.push(
        '--bind',
        params.udsProxySocketPath,
        params.udsProxySocketPath,
        '--ro-bind',
        params.udsBridgeScriptPath,
        params.udsBridgeScriptPath,
        '--chdir',
        effectiveCwd,
        '--',
        nodeExecPath,
        params.udsBridgeScriptPath,
        params.udsProxySocketPath,
        shell,
        '-c',
        params.command,
      );
    }
  } else {
    args.push('--chdir', effectiveCwd, '--', shell, '-c', params.command);
  }

  return {
    command: params.binaryPath,
    args,
    env: buildCleanSandboxLauncherEnv(deps?.env ?? process.env),
    cwd: effectiveCwd,
  };
}

export interface BuildSeatbeltProfileParams {
  workspaceRoot: string;
  mainWorkspaceRoot?: string;
  config: NormalizedOsSandboxConfig;
  sandboxTmpDir?: string;
  proxyPort?: number;
  deps?: OsSandboxDeps;
}

export function buildSeatbeltProfile(params: BuildSeatbeltProfileParams): string {
  const deps = params.deps;
  const env = deps?.env ?? process.env;
  const homeDir = path.posix.resolve(deps?.homeDir ?? env.HOME ?? '/Users/sandbox');
  const realpath = deps?.realpath ?? defaultRealpath;
  const pathExists = deps?.pathExists ?? defaultPathExists;

  const workspaceRoot = path.posix.resolve(params.workspaceRoot);
  const expandWithReal = (targetPath: string): string[] => {
    const results = expandDarwinPrivateMirrors(path.posix.normalize(targetPath));
    try {
      const resolvedReal = path.posix.normalize(realpath(targetPath));
      results.push(...expandDarwinPrivateMirrors(resolvedReal));
    } catch {
      // Ignore realpath failures for non-existent paths during profile generation
    }
    return results;
  };

  const writablePaths: string[] = [...expandWithReal(workspaceRoot)];

  const worktreeGitDir = resolveWorktreeGitDir(workspaceRoot, params.mainWorkspaceRoot, {
    ...deps,
    platform: 'darwin',
  });
  if (worktreeGitDir) {
    writablePaths.push(...expandWithReal(worktreeGitDir));
  }

  if (params.mainWorkspaceRoot) {
    const mainGitDir = path.posix.join(path.posix.resolve(params.mainWorkspaceRoot), '.git');
    if (worktreeGitDir && pathExists(mainGitDir)) {
      for (const subdir of WORKTREE_MAIN_GIT_WRITABLE_SUBDIRS) {
        const subPath = path.posix.join(mainGitDir, subdir);
        if (pathExists(subPath)) {
          writablePaths.push(...expandWithReal(subPath));
        }
      }
    }
  }

  for (const extraWritable of params.config.additionalWritablePaths) {
    const expanded = expandHomePosix(extraWritable, homeDir);
    const resolved = path.posix.isAbsolute(expanded)
      ? path.posix.normalize(expanded)
      : path.posix.resolve(workspaceRoot, expanded);
    writablePaths.push(...expandWithReal(resolved));
  }

  if (params.config.isolateTmp && params.sandboxTmpDir) {
    writablePaths.push(...expandWithReal(params.sandboxTmpDir));
  } else {
    writablePaths.push('/tmp', '/private/tmp', '/var/folders', '/private/var/folders');
  }

  const lines: string[] = [
    '(version 1)',
    '(deny default)',
    '(allow process-exec)',
    '(allow process-fork)',
    '(allow process-info* (target same-sandbox))',
    '(allow signal (target same-sandbox))',
    '(allow sysctl-read)',
    '(allow mach-lookup)',
    '(allow ipc-posix-shm*)',
    '(allow file-ioctl)',
    '(allow pseudo-tty)',
    '(allow user-preference-read)',
    '(allow file-read*)',
    '(allow file-read-metadata)',
    '(allow file-write*',
    '  (literal "/dev/null")',
    '  (literal "/dev/zero")',
    '  (literal "/dev/tty")',
    '  (literal "/dev/dtracehelper")',
    '  (literal "/dev/random")',
    '  (literal "/dev/urandom")',
    '  (regex #"^/dev/fd/")',
    '  (regex #"^/dev/ttys[0-9]+$")',
    ')',
  ];

  for (const writablePath of dedupeStrings(writablePaths)) {
    lines.push(`(allow file-write* (subpath "${escapeSbplString(writablePath)}"))`);
  }

  // Lock Git hooks/config/worktree pointer read-only after writable allow rules (SBPL last-match wins).
  const protectedGit = collectProtectedGitPaths(
    workspaceRoot,
    params.mainWorkspaceRoot,
    worktreeGitDir,
    { ...deps, platform: 'darwin' },
    { includeNonExistent: true },
  );
  const protectedGitDirs: string[] = [];
  for (const gitDir of protectedGit.directories) {
    protectedGitDirs.push(...expandWithReal(gitDir));
  }
  for (const gitDir of dedupeStrings(protectedGitDirs)) {
    lines.push(`(deny file-write* (subpath "${escapeSbplString(gitDir)}"))`);
  }
  const protectedGitFiles: string[] = [];
  for (const gitFile of protectedGit.files) {
    protectedGitFiles.push(...expandWithReal(gitFile));
  }
  for (const gitFile of dedupeStrings(protectedGitFiles)) {
    lines.push(`(deny file-write* (literal "${escapeSbplString(gitFile)}"))`);
  }

  // Sensitive denials MUST come after allow rules (SBPL evaluates last-matching-rule-wins).
  const { externalDenies, interiorDenies } = collectDenyPathsPosix(
    workspaceRoot,
    homeDir,
    params.config,
    { ...deps, platform: 'darwin' },
  );
  const allDenyPaths: string[] = [];
  for (const denyPath of [...externalDenies, ...interiorDenies]) {
    allDenyPaths.push(...expandWithReal(denyPath));
  }

  for (const denyPath of dedupeStrings(allDenyPaths)) {
    const escaped = escapeSbplString(denyPath);
    lines.push(`(deny file-read-data (subpath "${escaped}"))`);
    lines.push(`(deny file-read-xattr (subpath "${escaped}"))`);
    lines.push(`(deny file-write* (subpath "${escaped}"))`);
  }

  if (params.config.networkMode === 'unrestricted') {
    lines.push('(allow system-socket)');
    lines.push('(allow network*)');
  } else if (params.config.networkMode === 'allowlist' && params.proxyPort) {
    lines.push('(allow system-socket)');
    lines.push(`(allow network-outbound (remote tcp "localhost:${params.proxyPort}"))`);
    if (params.config.allowLocalhostNetwork) {
      lines.push('(allow network-outbound (remote ip "localhost:*"))');
      lines.push('(allow network-inbound (local ip "localhost:*"))');
      lines.push('(allow network-bind (local ip "localhost:*"))');
      for (const blockedPort of params.config.blockedLocalhostPorts ?? []) {
        if (blockedPort === params.proxyPort) continue;
        lines.push(`(deny network-outbound (remote tcp "localhost:${blockedPort}"))`);
      }
    }
  } else if (params.config.networkMode === 'disabled' && params.config.allowLocalhostNetwork) {
    lines.push('(allow system-socket)');
    lines.push('(allow network-outbound (remote ip "localhost:*"))');
    lines.push('(allow network-inbound (local ip "localhost:*"))');
    lines.push('(allow network-bind (local ip "localhost:*"))');
    for (const blockedPort of params.config.blockedLocalhostPorts ?? []) {
      lines.push(`(deny network-outbound (remote tcp "localhost:${blockedPort}"))`);
    }
  } else {
    lines.push('(deny network*)');
  }

  return `${lines.join('\n')}\n`;
}

export interface BuildSeatbeltCommandSpecParams {
  command: string;
  profilePath: string;
  binaryPath: string;
  cwd: string;
  config: NormalizedOsSandboxConfig;
  sandboxTmpDir?: string;
  proxyPort?: number;
  env?: NodeJS.ProcessEnv;
  deps?: OsSandboxDeps;
}

export function buildSeatbeltCommandSpec(
  params: BuildSeatbeltCommandSpecParams,
): SandboxCommandSpec {
  const deps = params.deps;
  const shell = deps?.defaultShell ?? '/bin/bash';
  const childEnvExtra: NodeJS.ProcessEnv = {};

  if (params.sandboxTmpDir) {
    childEnvExtra.TMPDIR = params.sandboxTmpDir;
  }

  if (params.proxyPort) {
    const proxyUrl = `http://127.0.0.1:${params.proxyPort}`;
    const noProxy = params.config.allowLocalhostNetwork ? 'localhost,127.0.0.1,::1' : '';
    childEnvExtra.HTTP_PROXY = proxyUrl;
    childEnvExtra.HTTPS_PROXY = proxyUrl;
    childEnvExtra.http_proxy = proxyUrl;
    childEnvExtra.https_proxy = proxyUrl;
    childEnvExtra.ALL_PROXY = proxyUrl;
    childEnvExtra.all_proxy = proxyUrl;
    childEnvExtra.NO_PROXY = noProxy;
    childEnvExtra.no_proxy = noProxy;
  }

  return {
    command: params.binaryPath,
    args: ['-f', params.profilePath, '--', shell, '-c', params.command],
    env: buildSanitizedChildEnv(params.env ?? deps?.env, childEnvExtra),
    cwd: params.cwd,
  };
}

export interface PrepareSandboxedCommandParams {
  command: string;
  workspaceRoot: string;
  mainWorkspaceRoot?: string;
  cwd?: string;
  config: OsSandboxConfig;
  env?: NodeJS.ProcessEnv;
  deps?: OsSandboxDeps;
}

function shouldStartNetworkProxy(
  backend: ResolvedOsSandboxBackend,
  config: NormalizedOsSandboxConfig,
): boolean {
  if (config.networkMode === 'unrestricted') {
    return false;
  }
  if (backend === 'bubblewrap') {
    if (config.networkMode === 'allowlist') {
      return config.allowedDomains.length > 0 || config.allowLocalhostNetwork;
    }
    return config.networkMode === 'disabled' && config.allowLocalhostNetwork;
  }
  if (backend === 'seatbelt') {
    return (
      config.networkMode === 'allowlist' &&
      (config.allowedDomains.length > 0 || config.allowLocalhostNetwork)
    );
  }
  return false;
}

export async function prepareSandboxedCommand(
  params: PrepareSandboxedCommandParams,
): Promise<PreparedSandboxedCommand> {
  const normalized = normalizeOsSandboxConfig(params.config);
  const capabilities = detectOsSandboxCapabilities(normalized, params.deps);
  const platform = capabilities.platform;

  if (!capabilities.supported || capabilities.backend === 'none' || !capabilities.binaryPath) {
    const reason =
      capabilities.unavailableReason ??
      `OS sandbox is unavailable on platform '${platform}'.`;
    if (normalized.onUnavailable === 'unsandboxed') {
      return {
        sandboxed: false,
        backend: 'none',
        warning: `OS Sandbox unavailable (${reason}). Proceeding unsandboxed per onUnavailable="unsandboxed".`,
        cleanup: async () => {},
      };
    }
    throw new OsSandboxError({
      code: 'SANDBOX_UNAVAILABLE',
      platform,
      backend: 'none',
      reason,
    });
  }

  const backend = capabilities.backend;
  const binaryPath = capabilities.binaryPath;
  const needsProxy = shouldStartNetworkProxy(backend, normalized);
  const needsTempDir =
    backend === 'seatbelt' || needsProxy;

  let tempDir: string | undefined;
  let proxy: SandboxNetworkProxy | undefined;
  let cleanedUp = false;
  const createdGitStubPaths: Array<{ path: string; isDir: boolean }> = [];

  const cleanup = async (): Promise<void> => {
    if (cleanedUp) return;
    cleanedUp = true;
    try {
      await proxy?.close();
    } catch {
      // Ignore proxy close errors
    }
    for (const stub of createdGitStubPaths) {
      try {
        const stat = fs.statSync(stub.path);
        if (stub.isDir && stat.isDirectory() && fs.readdirSync(stub.path).length === 0) {
          fs.rmdirSync(stub.path);
        } else if (!stub.isDir && stat.isFile() && stat.size === 0) {
          fs.unlinkSync(stub.path);
        }
      } catch {
        // Best-effort cleanup of empty bubblewrap mount stubs
      }
    }
    if (tempDir) {
      try {
        await fs.promises.rm(tempDir, { recursive: true, force: true });
      } catch {
        // Ignore temp dir cleanup errors
      }
    }
  };

  try {
    if (needsTempDir) {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'harni-sbx-'));
      try {
        fs.chmodSync(tempDir, 0o700);
      } catch {
        // Ignore chmod errors
      }
    }

    if (backend === 'bubblewrap') {
      const pathExists = params.deps?.pathExists ?? defaultPathExists;
      const realpath = params.deps?.realpath ?? defaultRealpath;
      const wsRoot = path.posix.resolve(params.workspaceRoot);
      const wtGitDir = resolveWorktreeGitDir(wsRoot, params.mainWorkspaceRoot, {
        ...params.deps,
        platform: 'linux',
      });
      const protectedGit = collectProtectedGitPaths(
        wsRoot,
        params.mainWorkspaceRoot,
        wtGitDir,
        { ...params.deps, platform: 'linux' },
        { includeNonExistent: true },
      );
      const candidateDirs = dedupeStrings(protectedGit.directories);
      const candidateFiles = dedupeStrings(protectedGit.files);
      for (const p of candidateDirs) {
        if (!pathExists(p) && pathExists(path.posix.dirname(p))) {
          let resolved = p;
          try {
            resolved = path.posix.normalize(realpath(p));
          } catch {
            resolved = p;
          }
          createdGitStubPaths.push({ path: resolved, isDir: true });
        }
      }
      for (const p of candidateFiles) {
        if (!pathExists(p) && pathExists(path.posix.dirname(p))) {
          let resolved = p;
          try {
            resolved = path.posix.normalize(realpath(p));
          } catch {
            resolved = p;
          }
          createdGitStubPaths.push({ path: resolved, isDir: false });
        }
      }

      let udsProxySocketPath: string | undefined;
      let udsBridgeScriptPath: string | undefined;

      if (needsProxy && tempDir) {
        udsProxySocketPath = path.join(tempDir, 'proxy.sock');
        udsBridgeScriptPath = path.join(tempDir, 'bridge.cjs');
        fs.writeFileSync(udsBridgeScriptPath, getUdsProxyBridgeScript(), {
          encoding: 'utf8',
          mode: 0o600,
        });

        proxy = new SandboxNetworkProxy({
          allowedDomains:
            normalized.networkMode === 'allowlist' ? normalized.allowedDomains : [],
          allowLocalhost: normalized.allowLocalhostNetwork,
          blockedLocalhostPorts: normalized.blockedLocalhostPorts,
          transport: 'unix',
          unixSocketPath: udsProxySocketPath,
        });
        await proxy.start();
      }

      const spec = buildBubblewrapCommandSpec({
        command: params.command,
        workspaceRoot: params.workspaceRoot,
        mainWorkspaceRoot: params.mainWorkspaceRoot,
        cwd: params.cwd,
        config: normalized,
        binaryPath,
        env: params.env,
        udsProxySocketPath,
        udsBridgeScriptPath,
        deps: params.deps,
      });

      return {
        sandboxed: true,
        backend,
        spec,
        proxy,
        cleanup,
      };
    }

    // macOS Seatbelt
    let proxyPort: number | undefined;
    if (needsProxy) {
      proxy = new SandboxNetworkProxy({
        allowedDomains: normalized.allowedDomains,
        allowLocalhost: normalized.allowLocalhostNetwork,
        blockedLocalhostPorts: normalized.blockedLocalhostPorts,
        transport: 'tcp',
      });
      const started = await proxy.start();
      proxyPort = started.port;
    }

    let sandboxTmpDir: string | undefined;
    if (normalized.isolateTmp && tempDir) {
      sandboxTmpDir = path.join(tempDir, 'tmp');
      fs.mkdirSync(sandboxTmpDir, { recursive: true, mode: 0o700 });
    }

    const effectiveCwd = params.cwd
      ? path.posix.resolve(path.posix.resolve(params.workspaceRoot), params.cwd)
      : path.posix.resolve(params.workspaceRoot);

    const profileText = buildSeatbeltProfile({
      workspaceRoot: params.workspaceRoot,
      mainWorkspaceRoot: params.mainWorkspaceRoot,
      config: normalized,
      sandboxTmpDir,
      proxyPort,
      deps: params.deps,
    });

    const profilePath = path.join(tempDir!, 'sandbox.sb');
    fs.writeFileSync(profilePath, profileText, {
      encoding: 'utf8',
      mode: 0o600,
    });

    const spec = buildSeatbeltCommandSpec({
      command: params.command,
      profilePath,
      binaryPath,
      cwd: effectiveCwd,
      config: normalized,
      sandboxTmpDir,
      proxyPort,
      env: params.env,
      deps: params.deps,
    });

    return {
      sandboxed: true,
      backend,
      spec,
      profileText,
      proxy,
      cleanup,
    };
  } catch (err: unknown) {
    await cleanup();
    if (err instanceof OsSandboxError) {
      throw err;
    }
    const reason = err instanceof Error ? err.message : String(err);
    throw new OsSandboxError({
      code: 'SANDBOX_PREPARE_FAILED',
      platform,
      backend,
      reason,
    });
  }
}

export async function executeSandboxedCommand(
  options: ExecuteSandboxedCommandOptions,
): Promise<ExecuteSandboxedCommandResult> {
  if (options.signal?.aborted) {
    return {
      exitCode: 130,
      output: '⚠️ [Cancelled] Command aborted by signal.',
      stdout: '',
      stderr: '',
      sandboxed: false,
      backend: 'none',
    };
  }

  const prepared = await prepareSandboxedCommand({
    command: options.command,
    workspaceRoot: options.workspaceRoot,
    mainWorkspaceRoot: options.mainWorkspaceRoot,
    cwd: options.cwd,
    config: options.config,
    env: options.env,
    deps: options.deps,
  });

  if (!prepared.sandboxed || !prepared.spec) {
    return {
      exitCode: 0,
      output: '',
      sandboxed: false,
      backend: 'none',
      warning: prepared.warning,
    };
  }

  const spawnFn = options.deps?.spawn ?? childProcess.spawn;
  const platform = options.deps?.platform ?? process.platform;
  const timeoutMs = options.timeoutMs ?? 300_000;
  const hardTimeoutMs =
    typeof options.maxTotalTimeoutMs === 'number' && options.maxTotalTimeoutMs > 0
      ? options.maxTotalTimeoutMs
      : Math.max(timeoutMs * 3, 180_000);
  const maxOutputBytes = options.maxOutputBytes ?? 5 * 1024 * 1024;
  const spec = prepared.spec;

  try {
    if (options.signal?.aborted) {
      return {
        exitCode: 130,
        output: '⚠️ [Cancelled] Command aborted by signal.',
        stdout: '',
        stderr: '',
        sandboxed: true,
        backend: prepared.backend,
      };
    }

    return await new Promise<ExecuteSandboxedCommandResult>((resolve) => {
      let settled = false;
      let fullOutput = '';
      let stdoutBuf = '';
      let stderrBuf = '';
      let truncated = false;
      let stdoutTruncated = false;
      let stderrTruncated = false;
      let idleTimer: NodeJS.Timeout | null = null;
      let hardTimer: NodeJS.Timeout | null = null;
      const stdoutDecoder = new StringDecoder('utf8');
      const stderrDecoder = new StringDecoder('utf8');

      const child = spawnFn(spec.command, spec.args, {
        cwd: spec.cwd,
        env: spec.env,
        detached: platform !== 'win32',
      });

      child.stdin?.on?.('error', () => {
        // Ignore async EPIPE if sandboxed process exits without reading stdin
      });

      try {
        if (options.stdinData !== undefined) {
          child.stdin?.write(options.stdinData);
        }
        child.stdin?.end();
      } catch {
        // Ignore stdin write/close errors
      }

      const cleanupTimers = () => {
        if (idleTimer) {
          clearTimeout(idleTimer);
          idleTimer = null;
        }
        if (hardTimer) {
          clearTimeout(hardTimer);
          hardTimer = null;
        }
        options.signal?.removeEventListener('abort', onAbort);
      };

      const killChild = () => {
        try {
          if (platform !== 'win32' && typeof child.pid === 'number' && child.pid > 0) {
            try {
              process.kill(-child.pid, 'SIGKILL');
              return;
            } catch {
              // Fallback to direct kill
            }
          }
          child.kill('SIGKILL');
        } catch {
          // Ignore kill errors
        }
      };

      const appendOutput = (text: string) => {
        if (truncated) return;
        const remaining = maxOutputBytes - fullOutput.length;
        if (remaining <= 0) {
          truncated = true;
          return;
        }
        if (text.length > remaining) {
          const slice = text.slice(0, remaining);
          fullOutput += slice;
          truncated = true;
          options.onData?.(slice);
        } else {
          fullOutput += text;
          options.onData?.(text);
        }
      };

      const appendStream = (stream: 'stdout' | 'stderr', text: string) => {
        if (stream === 'stdout') {
          if (!stdoutTruncated) {
            const rem = maxOutputBytes - stdoutBuf.length;
            if (rem <= 0) {
              stdoutTruncated = true;
            } else if (text.length > rem) {
              stdoutBuf += text.slice(0, rem);
              stdoutTruncated = true;
            } else {
              stdoutBuf += text;
            }
          }
        } else {
          if (!stderrTruncated) {
            const rem = maxOutputBytes - stderrBuf.length;
            if (rem <= 0) {
              stderrTruncated = true;
            } else if (text.length > rem) {
              stderrBuf += text.slice(0, rem);
              stderrTruncated = true;
            } else {
              stderrBuf += text;
            }
          }
        }
        appendOutput(text);
      };

      const getTruncationSuffix = () =>
        truncated ? '\n⚠️ [Output truncated] Command output exceeded limit.' : '';

      const finish = (exitCode: number, output: string, timedOut?: boolean) => {
        if (settled) return;
        settled = true;
        cleanupTimers();
        resolve({
          exitCode,
          output,
          stdout: stdoutBuf,
          stderr: stderrBuf,
          sandboxed: true,
          backend: prepared.backend,
          ...(timedOut ? { timedOut: true } : {}),
          proxyStats: prepared.proxy?.getStats(),
        });
      };

      const resetIdleTimer = () => {
        if (settled) return;
        if (idleTimer) clearTimeout(idleTimer);
        idleTimer = setTimeout(() => {
          killChild();
          finish(
            124,
            `${fullOutput}${getTruncationSuffix()}\n⚠️ [Timeout] Command exceeded ${timeoutMs / 1000}s idle timeout inside OS sandbox.`,
            true,
          );
        }, timeoutMs);
      };

      const onAbort = () => {
        killChild();
        finish(
          130,
          `${fullOutput}${getTruncationSuffix()}\n⚠️ [Cancelled] Command aborted by signal.`,
        );
      };

      if (options.signal) {
        if (options.signal.aborted) {
          onAbort();
          return;
        }
        options.signal.addEventListener('abort', onAbort, { once: true });
      }

      resetIdleTimer();

      hardTimer = setTimeout(() => {
        killChild();
        finish(
          124,
          `${fullOutput}${getTruncationSuffix()}\n⚠️ [Timeout] Command exceeded ${hardTimeoutMs / 1000}s total timeout inside OS sandbox.`,
          true,
        );
      }, hardTimeoutMs);

      child.stdout?.on('data', (chunk: Buffer | string) => {
        resetIdleTimer();
        const text = typeof chunk === 'string' ? chunk : stdoutDecoder.write(chunk);
        if (text) appendStream('stdout', text);
      });

      child.stderr?.on('data', (chunk: Buffer | string) => {
        resetIdleTimer();
        const text = typeof chunk === 'string' ? chunk : stderrDecoder.write(chunk);
        if (text) appendStream('stderr', text);
      });

      child.on('close', (code) => {
        const tailOut = stdoutDecoder.end();
        if (tailOut) appendStream('stdout', tailOut);
        const tailErr = stderrDecoder.end();
        if (tailErr) appendStream('stderr', tailErr);
        finish(
          code ?? 0,
          fullOutput
            ? `${fullOutput}${getTruncationSuffix()}`
            : `(Command exited with code ${code ?? 0})`,
        );
      });

      child.on('error', (err) => {
        finish(1, `Failed to start sandboxed command: ${err.message}`);
      });
    });
  } finally {
    await prepared.cleanup();
  }
}

export function formatOsSandboxPromptNote(
  config?: OsSandboxConfig | null,
  capabilities?: OsSandboxCapabilities,
): string | undefined {
  if (!config?.enabled) return undefined;
  const normalized = normalizeOsSandboxConfig(config);
  const caps = capabilities ?? detectOsSandboxCapabilities(normalized);

  if (!caps.supported) {
    if (normalized.onUnavailable === 'unsandboxed') {
      return `OS Sandbox: REQUESTED BUT UNAVAILABLE (${caps.unavailableReason ?? caps.platform}); commands currently fall back to unsandboxed execution.`;
    }
    return `OS Sandbox: ENABLED (fail-closed) — currently UNAVAILABLE on ${caps.platform} (${caps.unavailableReason ?? 'unsupported backend'}); shell commands will be blocked.`;
  }

  let networkDesc: string;
  if (normalized.networkMode === 'unrestricted') {
    networkDesc = 'unrestricted';
  } else if (normalized.networkMode === 'allowlist') {
    networkDesc =
      normalized.allowedDomains.length > 0
        ? `allowlist(${normalized.allowedDomains.join(', ')})`
        : 'allowlist(empty - blocked)';
  } else {
    networkDesc = normalized.allowLocalhostNetwork ? 'localhost-only' : 'disabled';
  }

  return `OS Sandbox: ACTIVE (backend=${caps.backend}, writable=workspace only, rest=read-only, network=${networkDesc})`;
}
