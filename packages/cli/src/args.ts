import { parseArgs, type ParseArgsConfig } from 'node:util';
import { VALID_VERIFICATION_STAGES } from '@harni/agent-core';
import {
  isAutomationEventTriggerKind,
  isOsSandboxBackend,
  isOsSandboxNetworkMode,
  isOsSandboxUnavailableBehavior,
  isSupportedLocale,
  validateSandboxDomainPattern,
  type AppLocale,
  type AutomationEventTriggerKind,
  type OsSandboxBackend,
  type OsSandboxNetworkMode,
  type OsSandboxUnavailableBehavior,
  type ThinkingDepth,
  type UserAgentMode,
  type VerificationStageName,
} from '@harni/types';
import { CliUsageError } from './exitCodes.js';

export const CLI_VERSION = '0.1.0';

export type OutputFormat = 'text' | 'json' | 'jsonl';

export interface ParsedSandboxOptions {
  enabled?: boolean;
  backend?: OsSandboxBackend;
  networkMode?: OsSandboxNetworkMode;
  allowedDomains: string[];
  allowLocalhostNetwork?: boolean;
  additionalWritablePaths: string[];
  deniedReadPaths: string[];
  onUnavailable?: OsSandboxUnavailableBehavior;
  binaryPath?: string;
}

export interface ParsedSandboxStatusOptions {
  format: OutputFormat;
  sandbox: ParsedSandboxOptions;
  dbPath?: string;
  noDbCredentials: boolean;
}

export interface ParsedHooksOptions {
  enabled?: boolean;
  hooksConfigPath?: string;
  allowWorkspaceHooks?: boolean;
}

export interface ParsedHooksStatusOptions {
  cwd: string;
  format: OutputFormat;
  hooks: ParsedHooksOptions;
  dbPath?: string;
  noDbCredentials: boolean;
}

export interface ParsedExecOptions {
  prompt?: string;
  promptFromStdin: boolean;
  cwd: string;
  mode: UserAgentMode;
  provider?: string;
  model?: string;
  apiKey?: string;
  baseURL?: string;
  thinkingDepth?: ThinkingDepth;
  locale?: AppLocale;
  localOnly: boolean;
  autoApprove: boolean;
  format: OutputFormat;
  writablePaths: string[];
  readonlyPaths: string[];
  autoTest: boolean;
  testCommand?: string;
  maxTestRetries: number;
  checkpoint: boolean;
  worktree: boolean;
  memory: boolean;
  memoryDbPath?: string;
  subagents: boolean;
  strictOrchestration: boolean;
  maxTurns: number;
  timeoutSeconds: number;
  contextWindow?: number;
  contextFiles: string[];
  dbPath?: string;
  noDbCredentials: boolean;
  noDotenv: boolean;
  sandbox: ParsedSandboxOptions;
  hooks: ParsedHooksOptions;
  quiet: boolean;
  verbose: boolean;
}

export interface ParsedVerifyOptions {
  cwd: string;
  stages?: VerificationStageName[];
  commands: Partial<Record<VerificationStageName, string>>;
  failFast: boolean;
  timeoutSeconds: number;
  dbPath?: string;
  noDbCredentials: boolean;
  sandbox: ParsedSandboxOptions;
  format: OutputFormat;
  quiet: boolean;
  verbose: boolean;
}

export interface ParsedDaemonStartOptions {
  cwd: string;
  dbPath?: string;
  port?: number;
  host?: string;
  foreground: boolean;
  pidFile?: string;
  logFile?: string;
  pollGitMs: number;
  watchFiles: boolean;
  noHttp: boolean;
  localOnly: boolean;
  noDbCredentials: boolean;
  noDotenv: boolean;
  format: OutputFormat;
}

export interface ParsedDaemonStopOptions {
  pidFile?: string;
  format: OutputFormat;
}

export interface ParsedDaemonStatusOptions {
  pidFile?: string;
  format: OutputFormat;
}

export interface ParsedDaemonLogsOptions {
  logFile?: string;
  lines: number;
  format: OutputFormat;
}

export interface ParsedTriggerOptions {
  kind: AutomationEventTriggerKind;
  automationId?: string;
  cwd: string;
  dbPath?: string;
  branch?: string;
  ref?: string;
  commit?: string;
  beforeSha?: string;
  files: string[];
  ciStatus?: string;
  ciWorkflow?: string;
  ciJob?: string;
  ciRunUrl?: string;
  ciErrorSummary?: string;
  source?: string;
  eventId?: string;
  payloadSummary?: string;
  noDbCredentials: boolean;
  noDotenv: boolean;
  format: OutputFormat;
}

export type ParsedCliCommand =
  | { kind: 'help'; topic: 'root' | 'exec' | 'verify' | 'sandbox' | 'hooks' | 'daemon' | 'trigger' }
  | { kind: 'version' }
  | { kind: 'exec'; options: ParsedExecOptions }
  | { kind: 'verify'; options: ParsedVerifyOptions }
  | { kind: 'sandbox-status'; options: ParsedSandboxStatusOptions }
  | { kind: 'hooks-status'; options: ParsedHooksStatusOptions }
  | { kind: 'daemon-start'; options: ParsedDaemonStartOptions }
  | { kind: 'daemon-stop'; options: ParsedDaemonStopOptions }
  | { kind: 'daemon-status'; options: ParsedDaemonStatusOptions }
  | { kind: 'daemon-logs'; options: ParsedDaemonLogsOptions }
  | { kind: 'trigger'; options: ParsedTriggerOptions };

export interface ParseCliArgsOptions {
  defaultCwd?: string;
  isStdinTTY?: boolean;
}

const VALID_MODES = new Set<string>(['code', 'ask']);
const VALID_FORMATS = new Set<string>(['text', 'json', 'jsonl']);
const VALID_THINKING_DEPTHS = new Set<string>(['off', 'low', 'medium', 'high', 'ultra']);

const SANDBOX_CLI_OPTIONS = {
  sandbox: { type: 'boolean' },
  'no-sandbox': { type: 'boolean' },
  'sandbox-backend': { type: 'string' },
  'sandbox-network': { type: 'string' },
  'sandbox-allow-domain': { type: 'string', multiple: true },
  'sandbox-allow-localhost': { type: 'boolean' },
  'sandbox-rw-path': { type: 'string', multiple: true },
  'sandbox-deny-read': { type: 'string', multiple: true },
  'sandbox-on-unavailable': { type: 'string' },
  'sandbox-binary': { type: 'string' },
} as const satisfies NonNullable<ParseArgsConfig['options']>;

const HOOKS_CLI_OPTIONS = {
  hooks: { type: 'boolean' },
  'no-hooks': { type: 'boolean' },
  'hooks-config': { type: 'string' },
  'allow-workspace-hooks': { type: 'boolean' },
} as const satisfies NonNullable<ParseArgsConfig['options']>;

const COMMON_EXEC_OPTIONS = {
  prompt: { type: 'string', short: 'p' },
  cwd: { type: 'string' },
  mode: { type: 'string', short: 'm' },
  provider: { type: 'string' },
  model: { type: 'string' },
  'api-key': { type: 'string' },
  'base-url': { type: 'string' },
  thinking: { type: 'string' },
  locale: { type: 'string' },
  'local-only': { type: 'boolean' },
  yes: { type: 'boolean', short: 'y' },
  'auto-approve': { type: 'boolean' },
  format: { type: 'string', short: 'f' },
  writable: { type: 'string', multiple: true },
  readonly: { type: 'string', multiple: true },
  'auto-test': { type: 'boolean' },
  'no-auto-test': { type: 'boolean' },
  'test-cmd': { type: 'string' },
  'max-test-retries': { type: 'string' },
  checkpoint: { type: 'boolean' },
  'no-checkpoint': { type: 'boolean' },
  worktree: { type: 'boolean' },
  'no-worktree': { type: 'boolean' },
  memory: { type: 'boolean' },
  'no-memory': { type: 'boolean' },
  'memory-db': { type: 'string' },
  subagents: { type: 'boolean' },
  'no-subagents': { type: 'boolean' },
  'strict-orchestration': { type: 'boolean' },
  'max-turns': { type: 'string' },
  timeout: { type: 'string' },
  'context-window': { type: 'string' },
  'context-file': { type: 'string', multiple: true },
  'db-path': { type: 'string' },
  'no-db-credentials': { type: 'boolean' },
  'no-dotenv': { type: 'boolean' },
  ...SANDBOX_CLI_OPTIONS,
  ...HOOKS_CLI_OPTIONS,
  quiet: { type: 'boolean', short: 'q' },
  verbose: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
} as const satisfies NonNullable<ParseArgsConfig['options']>;

const ROOT_EXEC_OPTIONS = {
  ...COMMON_EXEC_OPTIONS,
  version: { type: 'boolean', short: 'v' },
} as const satisfies NonNullable<ParseArgsConfig['options']>;

const VERIFY_OPTIONS = {
  cwd: { type: 'string' },
  stages: { type: 'string' },
  'typecheck-cmd': { type: 'string' },
  'lint-cmd': { type: 'string' },
  'build-cmd': { type: 'string' },
  'test-cmd': { type: 'string' },
  'no-fail-fast': { type: 'boolean' },
  timeout: { type: 'string' },
  'db-path': { type: 'string' },
  'no-db-credentials': { type: 'boolean' },
  ...SANDBOX_CLI_OPTIONS,
  format: { type: 'string', short: 'f' },
  quiet: { type: 'boolean', short: 'q' },
  verbose: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
} as const satisfies NonNullable<ParseArgsConfig['options']>;

const SANDBOX_STATUS_OPTIONS = {
  format: { type: 'string', short: 'f' },
  'sandbox-backend': { type: 'string' },
  'sandbox-binary': { type: 'string' },
  'db-path': { type: 'string' },
  'no-db-credentials': { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
} as const satisfies NonNullable<ParseArgsConfig['options']>;

const HOOKS_STATUS_OPTIONS = {
  cwd: { type: 'string' },
  format: { type: 'string', short: 'f' },
  ...HOOKS_CLI_OPTIONS,
  'db-path': { type: 'string' },
  'no-db-credentials': { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
} as const satisfies NonNullable<ParseArgsConfig['options']>;

const DAEMON_START_OPTIONS = {
  cwd: { type: 'string' },
  'db-path': { type: 'string' },
  port: { type: 'string' },
  host: { type: 'string' },
  foreground: { type: 'boolean' },
  'pid-file': { type: 'string' },
  'state-file': { type: 'string' },
  'log-file': { type: 'string' },
  'poll-git-ms': { type: 'string' },
  'watch-files': { type: 'boolean' },
  'no-watch-files': { type: 'boolean' },
  'no-http': { type: 'boolean' },
  'local-only': { type: 'boolean' },
  'no-db-credentials': { type: 'boolean' },
  'no-dotenv': { type: 'boolean' },
  format: { type: 'string', short: 'f' },
  help: { type: 'boolean', short: 'h' },
} as const satisfies NonNullable<ParseArgsConfig['options']>;

const DAEMON_STOP_STATUS_OPTIONS = {
  'pid-file': { type: 'string' },
  'state-file': { type: 'string' },
  format: { type: 'string', short: 'f' },
  help: { type: 'boolean', short: 'h' },
} as const satisfies NonNullable<ParseArgsConfig['options']>;

const DAEMON_LOGS_OPTIONS = {
  'log-file': { type: 'string' },
  lines: { type: 'string', short: 'n' },
  format: { type: 'string', short: 'f' },
  help: { type: 'boolean', short: 'h' },
} as const satisfies NonNullable<ParseArgsConfig['options']>;

const TRIGGER_OPTIONS = {
  kind: { type: 'string' },
  'automation-id': { type: 'string' },
  cwd: { type: 'string' },
  'db-path': { type: 'string' },
  branch: { type: 'string' },
  ref: { type: 'string' },
  commit: { type: 'string' },
  'before-sha': { type: 'string' },
  files: { type: 'string', multiple: true },
  'ci-status': { type: 'string' },
  'ci-workflow': { type: 'string' },
  'ci-job': { type: 'string' },
  'ci-run-url': { type: 'string' },
  'ci-error': { type: 'string' },
  source: { type: 'string' },
  'event-id': { type: 'string' },
  summary: { type: 'string' },
  'no-db-credentials': { type: 'boolean' },
  'no-dotenv': { type: 'boolean' },
  format: { type: 'string', short: 'f' },
  help: { type: 'boolean', short: 'h' },
} as const satisfies NonNullable<ParseArgsConfig['options']>;

function parseStrictArgs<T extends NonNullable<ParseArgsConfig['options']>>(
  args: string[],
  options: T,
) {
  try {
    return parseArgs({
      args,
      options,
      strict: true,
      allowPositionals: true,
      tokens: true,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    throw new CliUsageError(message);
  }
}

function parseOutputFormat(raw: string | undefined): OutputFormat {
  if (raw === undefined) return 'text';
  const normalized = raw.trim().toLowerCase();
  if (!VALID_FORMATS.has(normalized)) {
    throw new CliUsageError(
      `Invalid --format value '${raw}'. Expected one of: text, json, jsonl.`,
    );
  }
  return normalized as OutputFormat;
}

function parseMode(raw: string | undefined): UserAgentMode {
  if (raw === undefined) return 'code';
  const normalized = raw.trim().toLowerCase();
  if (!VALID_MODES.has(normalized)) {
    throw new CliUsageError(`Invalid --mode value '${raw}'. Expected 'code' or 'ask'.`);
  }
  return normalized as UserAgentMode;
}

function parseThinkingDepth(raw: string | undefined): ThinkingDepth | undefined {
  if (raw === undefined) return undefined;
  const normalized = raw.trim().toLowerCase();
  if (!VALID_THINKING_DEPTHS.has(normalized)) {
    throw new CliUsageError(
      `Invalid --thinking value '${raw}'. Expected one of: off, low, medium, high, ultra.`,
    );
  }
  return normalized as ThinkingDepth;
}

function parseLocale(raw: string | undefined): AppLocale | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!isSupportedLocale(trimmed)) {
    throw new CliUsageError(
      `Invalid --locale value '${raw}'. Expected one of: en, zh-TW, zh-CN.`,
    );
  }
  return trimmed;
}

function parseIntegerFlag(
  flagName: string,
  raw: string | undefined,
  defaultValue: number,
  min: number,
): number {
  if (raw === undefined) return defaultValue;
  const trimmed = raw.trim();
  if (!/^-?\d+$/.test(trimmed)) {
    throw new CliUsageError(`Invalid ${flagName} value '${raw}'. Expected an integer.`);
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < min) {
    throw new CliUsageError(
      `Invalid ${flagName} value '${raw}'. Expected an integer >= ${min}.`,
    );
  }
  return value;
}

function parseOptionalPositiveInteger(
  flagName: string,
  raw: string | undefined,
): number | undefined {
  if (raw === undefined) return undefined;
  return parseIntegerFlag(flagName, raw, 1, 1);
}

function parseNumberFlag(
  flagName: string,
  raw: string | undefined,
  defaultValue: number,
  options: { allowZero: boolean },
): number {
  if (raw === undefined) return defaultValue;
  const trimmed = raw.trim();
  const value = Number(trimmed);
  if (!trimmed || !Number.isFinite(value)) {
    throw new CliUsageError(`Invalid ${flagName} value '${raw}'. Expected a finite number.`);
  }
  if (options.allowZero ? value < 0 : value <= 0) {
    const comparator = options.allowZero ? '>= 0' : '> 0';
    throw new CliUsageError(`Invalid ${flagName} value '${raw}'. Expected a number ${comparator}.`);
  }
  return value;
}

function parseStagesFlag(raw: string | undefined): VerificationStageName[] | undefined {
  if (raw === undefined) return undefined;
  const parts = raw
    .split(',')
    .map((p) => p.trim().toLowerCase())
    .filter((p) => p.length > 0);
  if (parts.length === 0) {
    throw new CliUsageError(
      'Invalid --stages value. Expected a comma-separated list of: typecheck, lint, build, test.',
    );
  }
  const seen = new Set<VerificationStageName>();
  const stages: VerificationStageName[] = [];
  for (const part of parts) {
    if (!VALID_VERIFICATION_STAGES.has(part as VerificationStageName)) {
      throw new CliUsageError(
        `Invalid verification stage '${part}'. Expected one of: typecheck, lint, build, test.`,
      );
    }
    const stage = part as VerificationStageName;
    if (!seen.has(stage)) {
      seen.add(stage);
      stages.push(stage);
    }
  }
  return stages;
}

function parseSandboxBackendFlag(raw: string | undefined): OsSandboxBackend | undefined {
  if (raw === undefined) return undefined;
  const normalized = raw.trim().toLowerCase();
  if (!isOsSandboxBackend(normalized)) {
    throw new CliUsageError(
      `Invalid --sandbox-backend value '${raw}'. Expected one of: auto, bubblewrap, seatbelt.`,
    );
  }
  return normalized;
}

function parseSandboxNetworkFlag(raw: string | undefined): OsSandboxNetworkMode | undefined {
  if (raw === undefined) return undefined;
  const normalized = raw.trim().toLowerCase();
  if (!isOsSandboxNetworkMode(normalized)) {
    throw new CliUsageError(
      `Invalid --sandbox-network value '${raw}'. Expected one of: disabled, allowlist, unrestricted.`,
    );
  }
  return normalized;
}

function parseSandboxUnavailableFlag(
  raw: string | undefined,
): OsSandboxUnavailableBehavior | undefined {
  if (raw === undefined) return undefined;
  const normalized = raw.trim().toLowerCase();
  if (!isOsSandboxUnavailableBehavior(normalized)) {
    throw new CliUsageError(
      `Invalid --sandbox-on-unavailable value '${raw}'. Expected one of: fail, unsandboxed.`,
    );
  }
  return normalized;
}

function parseSandboxDomainsFlag(rawList: string[] | undefined): string[] {
  if (!rawList || rawList.length === 0) return [];
  const seen = new Set<string>();
  const domains: string[] = [];
  for (const raw of rawList) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const validated = validateSandboxDomainPattern(trimmed);
    if (!validated.valid || !validated.normalized) {
      throw new CliUsageError(
        `Invalid --sandbox-allow-domain value '${raw}': ${validated.error ?? 'invalid domain pattern'}`,
      );
    }
    if (!seen.has(validated.normalized)) {
      seen.add(validated.normalized);
      domains.push(validated.normalized);
    }
  }
  return domains;
}

function parseSandboxOptionsFromParsed(
  values: {
    'sandbox-backend'?: string;
    'sandbox-network'?: string;
    'sandbox-allow-domain'?: string[];
    'sandbox-allow-localhost'?: boolean;
    'sandbox-rw-path'?: string[];
    'sandbox-deny-read'?: string[];
    'sandbox-on-unavailable'?: string;
    'sandbox-binary'?: string;
  },
  tokens: Array<{ kind: string; name?: string }>,
): ParsedSandboxOptions {
  let enabled: boolean | undefined;
  for (const token of tokens) {
    if (token.kind !== 'option') continue;
    if (token.name === 'sandbox') {
      enabled = true;
    } else if (token.name === 'no-sandbox') {
      enabled = false;
    }
  }

  const allowedDomains = parseSandboxDomainsFlag(values['sandbox-allow-domain']);
  const explicitNetwork = parseSandboxNetworkFlag(values['sandbox-network']);
  const networkMode =
    explicitNetwork ?? (allowedDomains.length > 0 ? 'allowlist' : undefined);

  return {
    ...(enabled !== undefined ? { enabled } : {}),
    backend: parseSandboxBackendFlag(values['sandbox-backend']),
    networkMode,
    allowedDomains,
    ...(values['sandbox-allow-localhost'] ? { allowLocalhostNetwork: true } : {}),
    additionalWritablePaths: (values['sandbox-rw-path'] ?? [])
      .map((p) => p.trim())
      .filter(Boolean),
    deniedReadPaths: (values['sandbox-deny-read'] ?? [])
      .map((p) => p.trim())
      .filter(Boolean),
    onUnavailable: parseSandboxUnavailableFlag(values['sandbox-on-unavailable']),
    binaryPath: values['sandbox-binary']?.trim() || undefined,
  };
}

function parseHooksOptionsFromParsed(
  values: {
    'hooks-config'?: string;
    'allow-workspace-hooks'?: boolean;
  },
  tokens: Array<{ kind: string; name?: string }>,
): ParsedHooksOptions {
  let enabled: boolean | undefined;
  for (const token of tokens) {
    if (token.kind !== 'option') continue;
    if (token.name === 'hooks') {
      enabled = true;
    } else if (token.name === 'no-hooks') {
      enabled = false;
    }
  }

  return {
    ...(enabled !== undefined ? { enabled } : {}),
    ...(values['hooks-config']?.trim()
      ? { hooksConfigPath: values['hooks-config'].trim() }
      : {}),
    ...(values['allow-workspace-hooks'] ? { allowWorkspaceHooks: true } : {}),
  };
}

function buildExecOptionsFromParsed(
  values: {
    prompt?: string;
    cwd?: string;
    mode?: string;
    provider?: string;
    model?: string;
    'api-key'?: string;
    'base-url'?: string;
    thinking?: string;
    locale?: string;
    'local-only'?: boolean;
    yes?: boolean;
    'auto-approve'?: boolean;
    format?: string;
    writable?: string[];
    readonly?: string[];
    'test-cmd'?: string;
    'max-test-retries'?: string;
    'memory-db'?: string;
    'strict-orchestration'?: boolean;
    'max-turns'?: string;
    timeout?: string;
    'context-window'?: string;
    'context-file'?: string[];
    'db-path'?: string;
    'no-db-credentials'?: boolean;
    'no-dotenv'?: boolean;
    'sandbox-backend'?: string;
    'sandbox-network'?: string;
    'sandbox-allow-domain'?: string[];
    'sandbox-allow-localhost'?: boolean;
    'sandbox-rw-path'?: string[];
    'sandbox-deny-read'?: string[];
    'sandbox-on-unavailable'?: string;
    'sandbox-binary'?: string;
    'hooks-config'?: string;
    'allow-workspace-hooks'?: boolean;
    quiet?: boolean;
    verbose?: boolean;
  },
  tokens: Array<{ kind: string; name?: string }>,
  promptSpec: { prompt?: string; promptFromStdin: boolean },
  defaultCwd: string,
): ParsedExecOptions {
  let autoTest = false;
  let checkpoint = false;
  let worktree = false;
  let memory = false;
  let explicitSubagents: boolean | undefined;

  for (const token of tokens) {
    if (token.kind !== 'option') continue;
    switch (token.name) {
      case 'auto-test':
        autoTest = true;
        break;
      case 'no-auto-test':
        autoTest = false;
        break;
      case 'checkpoint':
        checkpoint = true;
        break;
      case 'no-checkpoint':
        checkpoint = false;
        break;
      case 'worktree':
        worktree = true;
        break;
      case 'no-worktree':
        worktree = false;
        break;
      case 'memory':
        memory = true;
        break;
      case 'no-memory':
        memory = false;
        break;
      case 'memory-db':
        memory = true;
        break;
      case 'subagents':
        explicitSubagents = true;
        break;
      case 'no-subagents':
        explicitSubagents = false;
        break;
    }
  }

  const strictOrchestration = Boolean(values['strict-orchestration']);
  if (strictOrchestration && explicitSubagents === false) {
    throw new CliUsageError(
      'Cannot combine --strict-orchestration with --no-subagents.',
    );
  }
  const subagents = strictOrchestration ? true : Boolean(explicitSubagents);

  const memoryDbPath = values['memory-db']?.trim() || undefined;
  const maxTestRetries = parseIntegerFlag(
    '--max-test-retries',
    values['max-test-retries'],
    3,
    0,
  );
  const maxTurns = parseIntegerFlag('--max-turns', values['max-turns'], 30, 1);
  const timeoutSeconds = parseNumberFlag('--timeout', values.timeout, 600, {
    allowZero: true,
  });
  const contextWindow = parseOptionalPositiveInteger(
    '--context-window',
    values['context-window'],
  );

  return {
    prompt: promptSpec.prompt,
    promptFromStdin: promptSpec.promptFromStdin,
    cwd: values.cwd?.trim() || defaultCwd,
    mode: parseMode(values.mode),
    provider: values.provider?.trim() || undefined,
    model: values.model?.trim() || undefined,
    apiKey: values['api-key'] !== undefined ? values['api-key'].trim() : undefined,
    baseURL: values['base-url']?.trim() || undefined,
    thinkingDepth: parseThinkingDepth(values.thinking),
    locale: parseLocale(values.locale),
    localOnly: Boolean(values['local-only']),
    autoApprove: Boolean(values.yes || values['auto-approve']),
    format: parseOutputFormat(values.format),
    writablePaths: (values.writable ?? []).map((p) => p.trim()).filter(Boolean),
    readonlyPaths: (values.readonly ?? []).map((p) => p.trim()).filter(Boolean),
    autoTest,
    testCommand: values['test-cmd']?.trim() || undefined,
    maxTestRetries,
    checkpoint,
    worktree,
    memory,
    memoryDbPath,
    subagents,
    strictOrchestration,
    maxTurns,
    timeoutSeconds,
    contextWindow,
    contextFiles: (values['context-file'] ?? []).map((p) => p.trim()).filter(Boolean),
    dbPath: values['db-path']?.trim() || undefined,
    noDbCredentials: Boolean(values['no-db-credentials']),
    noDotenv: Boolean(values['no-dotenv']),
    sandbox: parseSandboxOptionsFromParsed(values, tokens),
    hooks: parseHooksOptionsFromParsed(values, tokens),
    quiet: Boolean(values.quiet),
    verbose: Boolean(values.verbose),
  };
}

function resolveExecPrompt(
  promptFlag: string | undefined,
  positionals: string[],
  allowStdinFallback: boolean,
): { prompt?: string; promptFromStdin: boolean } {
  if (promptFlag !== undefined) {
    if (positionals.length > 0) {
      throw new CliUsageError(
        `Unexpected positional argument '${positionals[0]}' when --prompt/-p is already provided.`,
      );
    }
    if (promptFlag === '-') {
      return { promptFromStdin: true };
    }
    return { prompt: promptFlag, promptFromStdin: false };
  }

  if (positionals.length > 0) {
    if (positionals[0] === '-') {
      if (positionals.length > 1) {
        throw new CliUsageError(
          `Unexpected positional argument '${positionals[1]}' after '-'.`,
        );
      }
      return { promptFromStdin: true };
    }
    if (positionals.length > 1) {
      throw new CliUsageError(
        `Unexpected extra positional argument '${positionals[1]}'. Quote multi-word prompts as a single argument.`,
      );
    }
    return { prompt: positionals[0], promptFromStdin: false };
  }

  if (allowStdinFallback) {
    return { promptFromStdin: true };
  }

  throw new CliUsageError(
    'Missing prompt. Provide -p <prompt>, pass a prompt argument to "harni exec", or pipe input via stdin.',
  );
}

/**
 * Best-effort scan of raw argv to detect `--format` / `-f` even when argument validation fails.
 */
export function detectOutputFormatFromArgv(argv: string[]): OutputFormat {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--') break;
    let candidate: string | undefined;
    if (arg === '--format' || arg === '-f') {
      candidate = argv[i + 1];
      i++;
    } else if (arg.startsWith('--format=')) {
      candidate = arg.slice('--format='.length);
    }
    if (candidate) {
      const normalized = candidate.trim().toLowerCase();
      if (VALID_FORMATS.has(normalized)) {
        return normalized as OutputFormat;
      }
    }
  }
  return 'text';
}

export function parseCliArgs(
  argv: string[],
  options: ParseCliArgsOptions = {},
): ParsedCliCommand {
  const defaultCwd = options.defaultCwd ?? process.cwd();
  const isStdinTTY = options.isStdinTTY ?? Boolean(process.stdin.isTTY);

  if (argv.length === 0) {
    if (isStdinTTY) {
      return { kind: 'help', topic: 'root' };
    }
    return {
      kind: 'exec',
      options: buildExecOptionsFromParsed({}, [], { promptFromStdin: true }, defaultCwd),
    };
  }

  const first = argv[0]!;

  if (first === 'help') {
    const target = argv[1];
    if (target === 'exec') return { kind: 'help', topic: 'exec' };
    if (target === 'verify') return { kind: 'help', topic: 'verify' };
    if (target === 'sandbox') return { kind: 'help', topic: 'sandbox' };
    if (target === 'hooks') return { kind: 'help', topic: 'hooks' };
    if (target === 'daemon') return { kind: 'help', topic: 'daemon' };
    if (target === 'trigger') return { kind: 'help', topic: 'trigger' };
    return { kind: 'help', topic: 'root' };
  }

  if (first === 'daemon') {
    const sub = argv[1];
    if (!sub || sub === '--help' || sub === '-h' || sub === 'help') {
      return { kind: 'help', topic: 'daemon' };
    }
    if (sub === 'start') {
      const parsed = parseStrictArgs(argv.slice(2), DAEMON_START_OPTIONS);
      if (parsed.values.help) {
        return { kind: 'help', topic: 'daemon' };
      }
      if (parsed.positionals.length > 0) {
        throw new CliUsageError(
          `Unexpected positional argument '${parsed.positionals[0]}' for 'daemon start'.`,
        );
      }
      let watchFiles = true;
      for (const token of parsed.tokens) {
        if (token.kind !== 'option') continue;
        if (token.name === 'watch-files') watchFiles = true;
        if (token.name === 'no-watch-files') watchFiles = false;
      }
      const port =
        parsed.values.port !== undefined
          ? parseIntegerFlag('--port', parsed.values.port, 0, 0)
          : undefined;
      if (port !== undefined && port > 65535) {
        throw new CliUsageError(`Invalid --port value '${parsed.values.port}'. Expected 0..65535.`);
      }
      const pollGitMs = parseIntegerFlag('--poll-git-ms', parsed.values['poll-git-ms'], 10_000, 0);
      const pidFile =
        parsed.values['pid-file']?.trim() || parsed.values['state-file']?.trim() || undefined;
      return {
        kind: 'daemon-start',
        options: {
          cwd: parsed.values.cwd?.trim() || defaultCwd,
          dbPath: parsed.values['db-path']?.trim() || undefined,
          port,
          host: parsed.values.host?.trim() || undefined,
          foreground: Boolean(parsed.values.foreground),
          pidFile,
          logFile: parsed.values['log-file']?.trim() || undefined,
          pollGitMs,
          watchFiles,
          noHttp: Boolean(parsed.values['no-http']),
          localOnly: Boolean(parsed.values['local-only']),
          noDbCredentials: Boolean(parsed.values['no-db-credentials']),
          noDotenv: Boolean(parsed.values['no-dotenv']),
          format: parseOutputFormat(parsed.values.format),
        },
      };
    }
    if (sub === 'stop') {
      const parsed = parseStrictArgs(argv.slice(2), DAEMON_STOP_STATUS_OPTIONS);
      if (parsed.values.help) {
        return { kind: 'help', topic: 'daemon' };
      }
      if (parsed.positionals.length > 0) {
        throw new CliUsageError(
          `Unexpected positional argument '${parsed.positionals[0]}' for 'daemon stop'.`,
        );
      }
      const pidFile =
        parsed.values['pid-file']?.trim() || parsed.values['state-file']?.trim() || undefined;
      return {
        kind: 'daemon-stop',
        options: {
          pidFile,
          format: parseOutputFormat(parsed.values.format),
        },
      };
    }
    if (sub === 'status') {
      const parsed = parseStrictArgs(argv.slice(2), DAEMON_STOP_STATUS_OPTIONS);
      if (parsed.values.help) {
        return { kind: 'help', topic: 'daemon' };
      }
      if (parsed.positionals.length > 0) {
        throw new CliUsageError(
          `Unexpected positional argument '${parsed.positionals[0]}' for 'daemon status'.`,
        );
      }
      const pidFile =
        parsed.values['pid-file']?.trim() || parsed.values['state-file']?.trim() || undefined;
      return {
        kind: 'daemon-status',
        options: {
          pidFile,
          format: parseOutputFormat(parsed.values.format),
        },
      };
    }
    if (sub === 'logs') {
      const parsed = parseStrictArgs(argv.slice(2), DAEMON_LOGS_OPTIONS);
      if (parsed.values.help) {
        return { kind: 'help', topic: 'daemon' };
      }
      if (parsed.positionals.length > 0) {
        throw new CliUsageError(
          `Unexpected positional argument '${parsed.positionals[0]}' for 'daemon logs'.`,
        );
      }
      return {
        kind: 'daemon-logs',
        options: {
          logFile: parsed.values['log-file']?.trim() || undefined,
          lines: parseIntegerFlag('--lines', parsed.values.lines, 50, 1),
          format: parseOutputFormat(parsed.values.format),
        },
      };
    }
    throw new CliUsageError(
      `Unknown daemon subcommand '${sub}'. Expected one of: start, stop, status, logs.`,
    );
  }

  if (first === 'trigger') {
    const parsed = parseStrictArgs(argv.slice(1), TRIGGER_OPTIONS);
    if (parsed.values.help) {
      return { kind: 'help', topic: 'trigger' };
    }
    if (parsed.positionals.length > 0) {
      throw new CliUsageError(
        `Unexpected positional argument '${parsed.positionals[0]}' for 'trigger'.`,
      );
    }
    const rawKind = parsed.values.kind?.trim();
    if (!isAutomationEventTriggerKind(rawKind)) {
      throw new CliUsageError(
        `Missing or invalid --kind '${rawKind ?? ''}'. Expected one of: git_push, file_change, webhook, ci_failure.`,
      );
    }
    const files: string[] = [];
    for (const entry of parsed.values.files ?? []) {
      for (const part of entry.split(',')) {
        const trimmed = part.trim();
        if (trimmed) files.push(trimmed);
      }
    }
    return {
      kind: 'trigger',
      options: {
        kind: rawKind,
        automationId: parsed.values['automation-id']?.trim() || undefined,
        cwd: parsed.values.cwd?.trim() || defaultCwd,
        dbPath: parsed.values['db-path']?.trim() || undefined,
        branch: parsed.values.branch?.trim() || undefined,
        ref: parsed.values.ref?.trim() || undefined,
        commit: parsed.values.commit?.trim() || undefined,
        beforeSha: parsed.values['before-sha']?.trim() || undefined,
        files: Array.from(new Set(files)),
        ciStatus: parsed.values['ci-status']?.trim() || undefined,
        ciWorkflow: parsed.values['ci-workflow']?.trim() || undefined,
        ciJob: parsed.values['ci-job']?.trim() || undefined,
        ciRunUrl: parsed.values['ci-run-url']?.trim() || undefined,
        ciErrorSummary: parsed.values['ci-error']?.trim() || undefined,
        source: parsed.values.source?.trim() || undefined,
        eventId: parsed.values['event-id']?.trim() || undefined,
        payloadSummary: parsed.values.summary?.trim() || undefined,
        noDbCredentials: Boolean(parsed.values['no-db-credentials']),
        noDotenv: Boolean(parsed.values['no-dotenv']),
        format: parseOutputFormat(parsed.values.format),
      },
    };
  }

  if (first === 'hooks') {
    const sub = argv[1];
    if (!sub || sub === '--help' || sub === '-h' || sub === 'help') {
      return { kind: 'help', topic: 'hooks' };
    }
    if (sub !== 'status') {
      throw new CliUsageError(
        `Unknown hooks subcommand '${sub}'. Expected 'status'.`,
      );
    }
    const parsed = parseStrictArgs(argv.slice(2), HOOKS_STATUS_OPTIONS);
    if (parsed.values.help) {
      return { kind: 'help', topic: 'hooks' };
    }
    if (parsed.positionals.length > 0) {
      throw new CliUsageError(
        `Unexpected positional argument '${parsed.positionals[0]}' for 'hooks status'.`,
      );
    }
    return {
      kind: 'hooks-status',
      options: {
        cwd: parsed.values.cwd?.trim() || defaultCwd,
        format: parseOutputFormat(parsed.values.format),
        hooks: parseHooksOptionsFromParsed(parsed.values, parsed.tokens),
        dbPath: parsed.values['db-path']?.trim() || undefined,
        noDbCredentials: Boolean(parsed.values['no-db-credentials']),
      },
    };
  }

  if (first === 'sandbox') {
    const sub = argv[1];
    if (!sub || sub === '--help' || sub === '-h' || sub === 'help') {
      return { kind: 'help', topic: 'sandbox' };
    }
    if (sub !== 'status') {
      throw new CliUsageError(
        `Unknown sandbox subcommand '${sub}'. Expected 'status'.`,
      );
    }
    const parsed = parseStrictArgs(argv.slice(2), SANDBOX_STATUS_OPTIONS);
    if (parsed.values.help) {
      return { kind: 'help', topic: 'sandbox' };
    }
    if (parsed.positionals.length > 0) {
      throw new CliUsageError(
        `Unexpected positional argument '${parsed.positionals[0]}' for 'sandbox status'.`,
      );
    }
    return {
      kind: 'sandbox-status',
      options: {
        format: parseOutputFormat(parsed.values.format),
        sandbox: parseSandboxOptionsFromParsed(parsed.values, parsed.tokens),
        dbPath: parsed.values['db-path']?.trim() || undefined,
        noDbCredentials: Boolean(parsed.values['no-db-credentials']),
      },
    };
  }

  if (first === 'verify') {
    const parsed = parseStrictArgs(argv.slice(1), VERIFY_OPTIONS);
    if (parsed.values.help) {
      return { kind: 'help', topic: 'verify' };
    }
    if (parsed.positionals.length > 0) {
      throw new CliUsageError(
        `Unexpected positional argument '${parsed.positionals[0]}' for 'verify'.`,
      );
    }
    const commands: Partial<Record<VerificationStageName, string>> = {};
    if (parsed.values['typecheck-cmd']?.trim()) {
      commands.typecheck = parsed.values['typecheck-cmd'].trim();
    }
    if (parsed.values['lint-cmd']?.trim()) {
      commands.lint = parsed.values['lint-cmd'].trim();
    }
    if (parsed.values['build-cmd']?.trim()) {
      commands.build = parsed.values['build-cmd'].trim();
    }
    if (parsed.values['test-cmd']?.trim()) {
      commands.test = parsed.values['test-cmd'].trim();
    }
    return {
      kind: 'verify',
      options: {
        cwd: parsed.values.cwd?.trim() || defaultCwd,
        stages: parseStagesFlag(parsed.values.stages),
        commands,
        failFast: !parsed.values['no-fail-fast'],
        timeoutSeconds: parseNumberFlag('--timeout', parsed.values.timeout, 120, {
          allowZero: false,
        }),
        dbPath: parsed.values['db-path']?.trim() || undefined,
        noDbCredentials: Boolean(parsed.values['no-db-credentials']),
        sandbox: parseSandboxOptionsFromParsed(parsed.values, parsed.tokens),
        format: parseOutputFormat(parsed.values.format),
        quiet: Boolean(parsed.values.quiet),
        verbose: Boolean(parsed.values.verbose),
      },
    };
  }

  if (first === 'exec') {
    const parsed = parseStrictArgs(argv.slice(1), COMMON_EXEC_OPTIONS);
    if (parsed.values.help) {
      return { kind: 'help', topic: 'exec' };
    }
    const promptSpec = resolveExecPrompt(
      parsed.values.prompt,
      parsed.positionals,
      !isStdinTTY,
    );
    return {
      kind: 'exec',
      options: buildExecOptionsFromParsed(
        parsed.values,
        parsed.tokens,
        promptSpec,
        defaultCwd,
      ),
    };
  }

  const parsed = parseStrictArgs(argv, ROOT_EXEC_OPTIONS);
  if (parsed.values.help) {
    return { kind: 'help', topic: 'root' };
  }
  if (parsed.values.version) {
    return { kind: 'version' };
  }

  if (parsed.values.prompt === undefined && parsed.positionals[0] !== '-') {
    if (parsed.positionals.length > 0) {
      throw new CliUsageError(
        `Unknown command '${parsed.positionals[0]}'. Use 'exec', 'verify', or '-p <prompt>'.`,
      );
    }
    if (isStdinTTY) {
      throw new CliUsageError(
        'Missing prompt. Provide -p <prompt>, use "harni exec <prompt>", or pipe input via stdin.',
      );
    }
  }

  const promptSpec = resolveExecPrompt(
    parsed.values.prompt,
    parsed.positionals,
    !isStdinTTY,
  );

  return {
    kind: 'exec',
    options: buildExecOptionsFromParsed(
      parsed.values,
      parsed.tokens,
      promptSpec,
      defaultCwd,
    ),
  };
}

export function formatHelpText(
  topic: 'root' | 'exec' | 'verify' | 'sandbox' | 'hooks' | 'daemon' | 'trigger' = 'root',
): string {
  if (topic === 'daemon') {
    return [
      'Usage: harni daemon <start|stop|status|logs> [options]',
      '',
      'Run and manage Harni as a self-hosted headless automation daemon on your own',
      'machine or server (no cloud hosting).',
      '',
      'Subcommands:',
      '  start                     Start the headless daemon (detached by default)',
      '  stop                      Stop the running background daemon',
      '  status                    Inspect daemon PID, uptime, stats, and log location',
      '  logs                      Print recent lines from the daemon log file',
      '',
      'Start Options:',
      '  --cwd <dir>               Default workspace root (default: current directory)',
      '  --db-path <path>          SQLite DB path (default: ~/.harni/harni.db)',
      '  --port <n>                Enable local HTTP inbound webhook server on port <n>',
      '  --host <ip>               Bind host for HTTP listener (default: 127.0.0.1)',
      '  --no-http                 Disable HTTP inbound webhook listener',
      '  --foreground              Run in foreground (recommended for systemd / Docker)',
      '  --pid-file <path>         State/PID file path (default: ~/.harni/daemon.json)',
      '  --log-file <path>         Log file path (default: ~/.harni/logs/automation-daemon.log)',
      '  --poll-git-ms <ms>        Git ref poll interval in ms; 0 disables (default: 10000)',
      '  --no-watch-files          Disable fs.watch workspace monitoring',
      '  --local-only              Enforce local-only endpoints',
      '  --no-db-credentials       Do not read stored credentials from harni.db',
      '  --no-dotenv               Do not load workspace .env',
      '  -f, --format <fmt>        Output format: text | json (default: text)',
      '',
      'Logs Options:',
      '  --log-file <path>         Daemon log file path',
      '  -n, --lines <n>           Number of trailing lines to print (default: 50)',
      '  -f, --format <fmt>        Output format: text | json (default: text)',
    ].join('\n');
  }

  if (topic === 'trigger') {
    return [
      'Usage: harni trigger --kind <git_push|file_change|webhook|ci_failure> [options]',
      '',
      'Dispatch an automation trigger event directly against the local SQLite store',
      '(ideal for Git hooks like post-push/post-commit or CI scripts).',
      '',
      'Options:',
      '  --kind <kind>             Event kind: git_push | file_change | webhook | ci_failure',
      '  --automation-id <id>      Target a specific automation ID (optional)',
      '  --cwd <dir>               Workspace root (default: current directory)',
      '  --db-path <path>          SQLite DB path (default: ~/.harni/harni.db)',
      '  --branch <name>           Git branch name',
      '  --ref <ref>               Git ref name (e.g. refs/heads/main)',
      '  --commit <sha>            Git commit SHA',
      '  --before-sha <sha>        Previous Git commit SHA',
      '  --files <a,b>             Comma-separated changed file paths (repeatable)',
      '  --ci-status <status>      CI status (e.g. failure, timed_out)',
      '  --ci-workflow <name>      CI workflow name',
      '  --ci-job <name>           CI job name',
      '  --ci-run-url <url>        CI run URL',
      '  --ci-error <text>         CI error summary',
      '  --source <name>           Event source label (default: cli_trigger)',
      '  --event-id <id>           Deduplication event ID',
      '  --summary <text>          Short payload summary',
      '  --no-db-credentials       Do not read stored credentials from harni.db',
      '  --no-dotenv               Do not load workspace .env',
      '  -f, --format <fmt>        Output format: text | json (default: text)',
    ].join('\n');
  }

  if (topic === 'hooks') {
    return [
      'Usage: harni hooks status [options]',
      '',
      'Inspect configured lifecycle hooks (PreToolUse, PostToolUse, UserPromptSubmit, Stop)',
      'and detected workspace hooks (.harni/hooks.json, .harni/hooks.local.json).',
      '',
      'Options:',
      '  --cwd <dir>               Workspace directory (default: current directory)',
      '  -f, --format <fmt>        Output format: text | json | jsonl (default: text)',
      '  --hooks                   Enable lifecycle hooks',
      '  --no-hooks                Disable lifecycle hooks',
      '  --hooks-config <path>     Load hooks from an explicit JSON config file',
      '  --allow-workspace-hooks   Enable loading hooks from workspace .harni/hooks*.json',
      '  --db-path <path>          Override ~/.harni/harni.db path',
      '  --no-db-credentials       Do not read stored settings from ~/.harni/harni.db',
      '  -h, --help                Show help for hooks',
    ].join('\n');
  }

  if (topic === 'sandbox') {
    return [
      'Usage: harni sandbox status [options]',
      '',
      'Inspect OS-level shell sandbox availability and effective configuration.',
      'Supported backends: Linux (bubblewrap) and macOS (Seatbelt).',
      'Windows is currently unsupported (fail-closed by default when enabled).',
      '',
      'Options:',
      '  -f, --format <fmt>        Output format: text | json | jsonl (default: text)',
      '  --sandbox-backend <id>    Backend override: auto | bubblewrap | seatbelt',
      '  --sandbox-binary <path>   Explicit path to bwrap or sandbox-exec binary',
      '  --db-path <path>          Override ~/.harni/harni.db path',
      '  --no-db-credentials       Do not read stored settings from ~/.harni/harni.db',
      '  -h, --help                Show help for sandbox',
    ].join('\n');
  }

  if (topic === 'verify') {
    return [
      'Usage: harni verify [options]',
      '',
      'Run the 4-stage verification pipeline (typecheck, lint, build, test) without calling an LLM.',
      '',
      'Options:',
      '  --cwd <dir>               Workspace directory (default: current directory)',
      '  --stages <list>           Comma-separated stages: typecheck,lint,build,test',
      '  --typecheck-cmd <cmd>     Override typecheck command',
      '  --lint-cmd <cmd>          Override lint command',
      '  --build-cmd <cmd>         Override build command',
      '  --test-cmd <cmd>          Override test command',
      '  --no-fail-fast            Continue running remaining stages after a failure',
      '  --timeout <sec>           Per-stage timeout in seconds (default: 120)',
      '  --sandbox                 Enable OS-level shell sandbox (Linux/macOS)',
      '  --no-sandbox              Disable OS-level shell sandbox',
      '  --sandbox-backend <id>    Backend: auto | bubblewrap | seatbelt',
      '  --sandbox-network <mode>  Network: disabled | allowlist | unrestricted',
      '  --sandbox-allow-domain    Allow domain in allowlist mode (repeatable)',
      '  --sandbox-allow-localhost Allow localhost networking inside sandbox',
      '  --sandbox-rw-path <path>  Extra writable path inside sandbox (repeatable)',
      '  --sandbox-deny-read <p>   Extra read-denied path inside sandbox (repeatable)',
      '  --sandbox-on-unavailable  Fallback: fail | unsandboxed (default: fail)',
      '  --sandbox-binary <path>   Explicit path to bwrap or sandbox-exec binary',
      '  -f, --format <fmt>        Output format: text | json | jsonl (default: text)',
      '  -q, --quiet               Suppress non-essential stderr output',
      '  --verbose                 Emit detailed progress on stderr',
      '  -h, --help                Show help for verify',
      '',
      'Exit Codes:',
      '  0  All executed stages passed',
      '  2  Invalid CLI usage or workspace path',
      '  4  One or more verification stages failed',
    ].join('\n');
  }

  if (topic === 'exec') {
    return [
      'Usage: harni exec [prompt|-] [options]',
      '       harni -p <prompt> [options]',
      '',
      'Run a single headless Harni coding agent task.',
      '',
      'Options:',
      '  -p, --prompt <text>       Prompt text (or "-" to read from stdin)',
      '  --cwd <dir>               Workspace directory (default: current directory)',
      '  -m, --mode <code|ask>     Agent mode (default: code)',
      '  --provider <id>           LLM provider (anthropic, openai, gemini, ollama, etc.)',
      '  --model <id>              Model identifier',
      '  --api-key <key>           API key override (prefer env vars over CLI flags)',
      '  --base-url <url>          Custom API base URL',
      '  --thinking <depth>        Thinking depth: off | low | medium | high | ultra',
      '  --locale <locale>         Prompt locale: en | zh-TW | zh-CN',
      '  --local-only              Enforce local-only endpoints',
      '  -y, --yes, --auto-approve Auto-approve tool execution',
      '  -f, --format <fmt>        Output format: text | json | jsonl (default: text)',
      '  --writable <glob>         Allowed write path/glob (repeatable)',
      '  --readonly <glob>         Denied write path/glob (repeatable)',
      '  --auto-test               Enable post-edit verification loop (default: off)',
      '  --no-auto-test            Disable post-edit verification loop',
      '  --test-cmd <cmd>          Override test command for --auto-test',
      '  --max-test-retries <n>    Max auto-test repair retries (default: 3)',
      '  --checkpoint              Enable Git shadow checkpoints (default: off)',
      '  --no-checkpoint           Disable Git shadow checkpoints',
      '  --worktree                Enable Git worktree isolation (default: off)',
      '  --no-worktree             Disable Git worktree isolation',
      '  --memory                  Enable SQLite long-term memory (default: off)',
      '  --no-memory               Disable SQLite long-term memory',
      '  --memory-db <path>        Path to memory SQLite DB (implies --memory)',
      '  --subagents               Enable subagent orchestration (default: off)',
      '  --no-subagents            Disable subagent orchestration',
      '  --strict-orchestration    Delegate direct tools via subagents (implies --subagents)',
      '  --max-turns <n>           Maximum agent turns (default: 30)',
      '  --timeout <sec>           Total timeout in seconds; 0 disables (default: 600)',
      '  --context-window <tokens> Override context token window',
      '  --context-file <path>     Reference file path (repeatable)',
      '  --db-path <path>          Override ~/.harni/harni.db path for credentials',
      '  --no-db-credentials       Do not read stored credentials from ~/.harni/harni.db',
      '  --no-dotenv               Do not load workspace .env file',
      '  --sandbox                 Enable OS-level shell sandbox (Linux/macOS)',
      '  --no-sandbox              Disable OS-level shell sandbox',
      '  --sandbox-backend <id>    Backend: auto | bubblewrap | seatbelt',
      '  --sandbox-network <mode>  Network: disabled | allowlist | unrestricted',
      '  --sandbox-allow-domain    Allow domain in allowlist mode (repeatable)',
      '  --sandbox-allow-localhost Allow localhost networking inside sandbox',
      '  --sandbox-rw-path <path>  Extra writable path inside sandbox (repeatable)',
      '  --sandbox-deny-read <p>   Extra read-denied path inside sandbox (repeatable)',
      '  --sandbox-on-unavailable  Fallback: fail | unsandboxed (default: fail)',
      '  --sandbox-binary <path>   Explicit path to bwrap or sandbox-exec binary',
      '  --hooks                   Enable user lifecycle hooks',
      '  --no-hooks                Disable user lifecycle hooks',
      '  --hooks-config <path>     Load hooks from an explicit JSON config file',
      '  --allow-workspace-hooks   Allow executing workspace .harni/hooks*.json rules',
      '  -q, --quiet               Suppress progress output on stderr',
      '  --verbose                 Show thinking and detailed progress on stderr',
      '  -h, --help                Show help for exec',
      '',
      'Exit Codes:',
      '  0    Completed successfully',
      '  1    Runtime or LLM error',
      '  2    Invalid usage, missing prompt, or missing credentials',
      '  3    Reached --max-turns limit before finishing',
      '  4    Verification / auto-test gate failed',
      '  124  Timed out',
      '  130  Cancelled by signal',
    ].join('\n');
  }

  return [
    `Harni Headless CLI v${CLI_VERSION}`,
    '',
    'Usage:',
    '  harni exec [prompt|-] [options]   Run a headless coding agent task',
    '  harni -p <prompt> [options]       Shorthand for harni exec',
    '  harni verify [options]            Run verification pipeline without LLM',
    '  harni daemon <cmd> [options]      Manage self-hosted headless automation daemon',
    '  harni trigger --kind <k> [opts]   Dispatch automation trigger event (git hook / CI)',
    '  harni sandbox status [options]    Inspect OS sandbox capabilities',
    '  harni hooks status [options]      Inspect lifecycle hooks configuration',
    '  harni help [exec|verify|daemon|trigger|sandbox|hooks]  Show command help',
    '',
    'Global Options:',
    '  -h, --help                        Show help',
    '  -v, --version                     Show CLI version',
    '',
    'Examples:',
    '  harni -p "Explain the architecture of this repo" --mode ask',
    '  harni exec "Fix failing tests" --yes --auto-test --format json',
    '  echo "Summarize recent changes" | harni exec - --mode ask',
    '  harni verify --stages typecheck,lint,test --format json',
  ].join('\n');
}
