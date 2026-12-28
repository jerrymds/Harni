export const HOOK_EVENT_NAMES = [
  'PreToolUse',
  'PostToolUse',
  'UserPromptSubmit',
  'Stop',
] as const;

export type HookEventName = (typeof HOOK_EVENT_NAMES)[number];

export type HookRuleSource = 'global' | 'workspace' | 'cli';

export type HookExecutionOutcome =
  | 'allowed'
  | 'blocked'
  | 'modified'
  | 'continued'
  | 'error'
  | 'timeout';

export const DEFAULT_HOOK_TIMEOUT_MS = 15_000;
export const MIN_HOOK_TIMEOUT_MS = 100;
export const MAX_HOOK_TIMEOUT_MS = 120_000;
export const DEFAULT_MAX_STOP_CONTINUATIONS = 3;
export const MAX_STOP_CONTINUATIONS = 5;
export const MAX_USER_HOOK_RULES = 100;
export const MAX_HOOK_ENV_ENTRIES = 50;
export const MAX_HOOK_MATCHER_LENGTH = 256;

const FORBIDDEN_ENV_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'NODE_OPTIONS',
  'NODE_PATH',
  'NODE_EXTRA_CA_CERTS',
  'BASH_ENV',
  'ENV',
  'CDPATH',
  'GLOBIGNORE',
  'PROMPT_COMMAND',
  'PYTHONSTARTUP',
  'PYTHONPATH',
  'PYTHONHOME',
  'PERL5OPT',
  'PERL5LIB',
  'RUBYOPT',
  'RUBYLIB',
  'GCONV_PATH',
  'IFS',
  'LD_PRELOAD',
  'LD_LIBRARY_PATH',
  'LD_AUDIT',
  'DYLD_INSERT_LIBRARIES',
  'DYLD_LIBRARY_PATH',
  'DYLD_FRAMEWORK_PATH',
]);
const FORBIDDEN_ENV_PREFIXES = ['LD_', 'DYLD_', 'BASH_FUNC_'] as const;
const VALID_ENV_KEY_REGEX = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function isForbiddenHookEnvKey(key: string): boolean {
  if (FORBIDDEN_ENV_KEYS.has(key)) {
    return true;
  }
  const upper = key.toUpperCase();
  if (FORBIDDEN_ENV_KEYS.has(upper)) {
    return true;
  }
  return FORBIDDEN_ENV_PREFIXES.some((prefix) => upper.startsWith(prefix));
}

export interface UserHookRule {
  id: string;
  name?: string;
  event: HookEventName;
  matcher?: string;
  command: string;
  enabled?: boolean;
  timeoutMs?: number;
  failClosed?: boolean;
  applyToSubagents?: boolean;
  env?: Record<string, string>;
  source?: HookRuleSource;
}

export interface NormalizedUserHookRule {
  id: string;
  name: string;
  event: HookEventName;
  matcher: string;
  command: string;
  enabled: boolean;
  timeoutMs: number;
  failClosed: boolean;
  applyToSubagents: boolean;
  env?: Record<string, string>;
  source: HookRuleSource;
}

export interface UserHooksConfig {
  enabled?: boolean;
  allowWorkspaceHooks?: boolean;
  defaultTimeoutMs?: number;
  maxStopContinuations?: number;
  runInOsSandbox?: boolean;
  hooks?: UserHookRule[];
}

export interface NormalizedUserHooksConfig {
  enabled: boolean;
  allowWorkspaceHooks: boolean;
  defaultTimeoutMs: number;
  maxStopContinuations: number;
  runInOsSandbox: boolean;
  hooks: NormalizedUserHookRule[];
}

export interface HookInputBase {
  hook_event_name: HookEventName;
  session_id: string;
  task_id: string;
  cwd: string;
  main_workspace_root: string;
  mode: string;
  is_subagent: boolean;
  subagent_id?: string;
  subagent_role?: string;
  timestamp: number;
}

export interface PreToolUseHookInput extends HookInputBase {
  hook_event_name: 'PreToolUse';
  tool_call_id: string;
  tool_name: string;
  canonical_tool_name: string;
  tool_input: Record<string, unknown>;
  is_mcp_tool: boolean;
  requires_approval: boolean;
  file_path?: string;
}

export interface PostToolUseHookInput extends HookInputBase {
  hook_event_name: 'PostToolUse';
  tool_call_id: string;
  tool_name: string;
  canonical_tool_name: string;
  tool_input: Record<string, unknown>;
  is_mcp_tool: boolean;
  file_path?: string;
  tool_result: {
    is_error: boolean;
    output: string;
    summary?: string;
  };
}

export interface UserPromptSubmitHookInput extends HookInputBase {
  hook_event_name: 'UserPromptSubmit';
  prompt: string;
  context_files?: string[];
  attachment_names?: string[];
}

export interface StopHookInput extends HookInputBase {
  hook_event_name: 'Stop';
  stop_hook_active: boolean;
  stop_hook_attempts: number;
  final_response: string;
  modified_files: string[];
  current_turn: number;
  max_turns: number;
}

export type HookStdinPayload =
  | PreToolUseHookInput
  | PostToolUseHookInput
  | UserPromptSubmitHookInput
  | StopHookInput;

export interface HookSpecificOutput {
  hookEventName?: HookEventName;
  permissionDecision?: 'allow' | 'deny' | 'ask';
  permissionDecisionReason?: string;
  updatedInput?: Record<string, unknown>;
  additionalContext?: string;
}

export interface HookCommandJsonOutput {
  continue?: boolean;
  stopReason?: string;
  suppressOutput?: boolean;
  decision?: 'allow' | 'block' | 'deny' | 'ask';
  reason?: string;
  systemMessage?: string;
  additionalContext?: string;
  updatedInput?: Record<string, unknown>;
  updatedPrompt?: string;
  hookSpecificOutput?: HookSpecificOutput;
}

export interface HookExecutionRecord {
  id: string;
  hookId: string;
  hookName: string;
  event: HookEventName;
  source: HookRuleSource;
  sessionId?: string;
  taskId?: string;
  toolName?: string;
  outcome: HookExecutionOutcome;
  exitCode: number | null;
  durationMs: number;
  timedOut?: boolean;
  reason?: string;
  stdoutPreview?: string;
  stderrPreview?: string;
  timestamp: number;
}

export interface WorkspaceHooksSummary {
  detectedFiles: string[];
  loadedCount: number;
  rules: NormalizedUserHookRule[];
  errors: string[];
}

export interface UserHooksStatusResponse {
  pluginEnabled: boolean;
  config: NormalizedUserHooksConfig;
  workspaceHooks: WorkspaceHooksSummary;
  recentExecutions: HookExecutionRecord[];
}

export interface HookTestRequest {
  rule: UserHookRule;
  sampleToolName?: string;
  sampleToolInput?: Record<string, unknown>;
  samplePrompt?: string;
  sampleFinalResponse?: string;
}

export interface HookTestResponse {
  success: boolean;
  execution: HookExecutionRecord;
  parsed: {
    decision: 'allow' | 'block' | 'ask';
    reason?: string;
    systemMessage?: string;
    additionalContext?: string;
    updatedInput?: Record<string, unknown>;
    updatedPrompt?: string;
  };
}

export function isHookEventName(value: unknown): value is HookEventName {
  return (
    typeof value === 'string' &&
    (HOOK_EVENT_NAMES as readonly string[]).includes(value)
  );
}

export function clampHookTimeoutMs(raw: unknown, fallback = DEFAULT_HOOK_TIMEOUT_MS): number {
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num)) {
    return Math.min(MAX_HOOK_TIMEOUT_MS, Math.max(MIN_HOOK_TIMEOUT_MS, Math.round(fallback)));
  }
  return Math.min(MAX_HOOK_TIMEOUT_MS, Math.max(MIN_HOOK_TIMEOUT_MS, Math.round(num)));
}

export function clampMaxStopContinuations(
  raw: unknown,
  fallback = DEFAULT_MAX_STOP_CONTINUATIONS,
): number {
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num)) {
    return Math.min(MAX_STOP_CONTINUATIONS, Math.max(0, Math.round(fallback)));
  }
  return Math.min(MAX_STOP_CONTINUATIONS, Math.max(0, Math.round(num)));
}

export function createDefaultUserHooksConfig(): NormalizedUserHooksConfig {
  return {
    enabled: true,
    allowWorkspaceHooks: false,
    defaultTimeoutMs: DEFAULT_HOOK_TIMEOUT_MS,
    maxStopContinuations: DEFAULT_MAX_STOP_CONTINUATIONS,
    runInOsSandbox: false,
    hooks: [],
  };
}

export function sanitizeHookEnv(raw?: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return undefined;
  }
  const result: Record<string, string> = {};
  let count = 0;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (count >= MAX_HOOK_ENV_ENTRIES) break;
    if (isForbiddenHookEnvKey(key) || !VALID_ENV_KEY_REGEX.test(key)) {
      continue;
    }
    if (typeof value !== 'string') {
      continue;
    }
    if (value.includes('\0')) {
      continue;
    }
    result[key] = value;
    count += 1;
  }
  return count > 0 ? result : undefined;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function normalizeUserHookRule(
  raw: Partial<UserHookRule>,
  options?: {
    defaultTimeoutMs?: number;
    source?: HookRuleSource;
    fallbackIndex?: number;
  },
): NormalizedUserHookRule | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  if (!isHookEventName(raw.event)) {
    return null;
  }
  if (typeof raw.command !== 'string') {
    return null;
  }
  const command = raw.command.trim();
  if (!command || command.includes('\0')) {
    return null;
  }

  const source: HookRuleSource =
    raw.source === 'global' || raw.source === 'workspace' || raw.source === 'cli'
      ? raw.source
      : options?.source ?? 'global';

  const fallbackIdx = options?.fallbackIndex ?? 0;
  const rawId = typeof raw.id === 'string' ? raw.id.trim() : '';
  const id = rawId || `${source}_${raw.event.toLowerCase()}_${fallbackIdx + 1}`;

  const rawName = typeof raw.name === 'string' ? raw.name.trim() : '';
  const name = rawName || id;

  const rawMatcher = typeof raw.matcher === 'string' ? raw.matcher.trim() : '';
  const matcher =
    rawMatcher.length > MAX_HOOK_MATCHER_LENGTH
      ? rawMatcher.slice(0, MAX_HOOK_MATCHER_LENGTH)
      : rawMatcher || '*';

  const defaultTimeout = clampHookTimeoutMs(
    options?.defaultTimeoutMs,
    DEFAULT_HOOK_TIMEOUT_MS,
  );
  const timeoutMs =
    raw.timeoutMs !== undefined ? clampHookTimeoutMs(raw.timeoutMs, defaultTimeout) : defaultTimeout;

  const env = sanitizeHookEnv(raw.env);

  return {
    id,
    name,
    event: raw.event,
    matcher,
    command,
    enabled: raw.enabled !== false,
    timeoutMs,
    failClosed: raw.failClosed === true,
    applyToSubagents: raw.applyToSubagents !== false,
    ...(env ? { env } : {}),
    source,
  };
}

/**
 * Supports both Harni flat rule arrays (`UserHookRule[]`) and Claude Code-style
 * event maps (`{ PreToolUse: [{ matcher, hooks: [{ type: 'command', command, timeout }] }] }`).
 */
export function parseHooksArrayOrEventMap(
  rawHooks: unknown,
  options?: {
    defaultTimeoutMs?: number;
    source?: HookRuleSource;
  },
): NormalizedUserHookRule[] {
  const defaultTimeoutMs = clampHookTimeoutMs(
    options?.defaultTimeoutMs,
    DEFAULT_HOOK_TIMEOUT_MS,
  );
  const source: HookRuleSource = options?.source ?? 'global';
  const results: NormalizedUserHookRule[] = [];
  const seenIds = new Set<string>();

  const pushUnique = (rule: NormalizedUserHookRule | null) => {
    if (!rule || results.length >= MAX_USER_HOOK_RULES) return;
    let uniqueId = rule.id;
    let suffix = 2;
    while (seenIds.has(uniqueId)) {
      uniqueId = `${rule.id}_${suffix}`;
      suffix += 1;
    }
    seenIds.add(uniqueId);
    results.push(uniqueId === rule.id ? rule : { ...rule, id: uniqueId });
  };

  if (Array.isArray(rawHooks)) {
    for (let i = 0; i < rawHooks.length && results.length < MAX_USER_HOOK_RULES; i += 1) {
      const entry = rawHooks[i];
      if (!isPlainRecord(entry)) continue;
      pushUnique(
        normalizeUserHookRule(entry as Partial<UserHookRule>, {
          defaultTimeoutMs,
          source,
          fallbackIndex: i,
        }),
      );
    }
    return results;
  }

  if (isPlainRecord(rawHooks)) {
    let idx = 0;
    for (const [eventKey, groups] of Object.entries(rawHooks)) {
      if (!isHookEventName(eventKey) || !Array.isArray(groups)) continue;
      for (const group of groups) {
        if (!isPlainRecord(group)) continue;
        const groupMatcher =
          typeof group.matcher === 'string' && group.matcher.trim()
            ? group.matcher.trim()
            : '*';

        // Allow direct rule object inside event array as convenience
        if (typeof group.command === 'string' && !Array.isArray(group.hooks)) {
          const timeoutMs =
            typeof group.timeoutMs === 'number'
              ? group.timeoutMs
              : typeof group.timeout === 'number'
                ? group.timeout * 1000
                : defaultTimeoutMs;
          pushUnique(
            normalizeUserHookRule(
              {
                id: typeof group.id === 'string' ? group.id : undefined,
                name: typeof group.name === 'string' ? group.name : undefined,
                event: eventKey,
                matcher: groupMatcher,
                command: group.command,
                enabled: typeof group.enabled === 'boolean' ? group.enabled : true,
                timeoutMs,
                failClosed: group.failClosed === true,
                applyToSubagents:
                  typeof group.applyToSubagents === 'boolean'
                    ? group.applyToSubagents
                    : true,
                env: isPlainRecord(group.env)
                  ? (group.env as Record<string, string>)
                  : undefined,
                source,
              },
              { defaultTimeoutMs, source, fallbackIndex: idx },
            ),
          );
          idx += 1;
          continue;
        }

        if (!Array.isArray(group.hooks)) continue;
        for (const hookDef of group.hooks) {
          if (!isPlainRecord(hookDef)) continue;
          if (hookDef.type !== undefined && hookDef.type !== 'command') continue;
          if (typeof hookDef.command !== 'string') continue;

          const timeoutMs =
            typeof hookDef.timeoutMs === 'number'
              ? hookDef.timeoutMs
              : typeof hookDef.timeout === 'number'
                ? hookDef.timeout * 1000
                : defaultTimeoutMs;

          pushUnique(
            normalizeUserHookRule(
              {
                id: typeof hookDef.id === 'string' ? hookDef.id : undefined,
                name: typeof hookDef.name === 'string' ? hookDef.name : undefined,
                event: eventKey,
                matcher:
                  typeof hookDef.matcher === 'string' && hookDef.matcher.trim()
                    ? hookDef.matcher.trim()
                    : groupMatcher,
                command: hookDef.command,
                enabled: typeof hookDef.enabled === 'boolean' ? hookDef.enabled : true,
                timeoutMs,
                failClosed: hookDef.failClosed === true,
                applyToSubagents:
                  typeof hookDef.applyToSubagents === 'boolean'
                    ? hookDef.applyToSubagents
                    : true,
                env: isPlainRecord(hookDef.env)
                  ? (hookDef.env as Record<string, string>)
                  : undefined,
                source,
              },
              { defaultTimeoutMs, source, fallbackIndex: idx },
            ),
          );
          idx += 1;
        }
      }
    }
  }

  return results;
}

export function normalizeUserHooksConfig(
  raw?: Partial<UserHooksConfig> | Record<string, unknown> | null,
  options?: { source?: HookRuleSource },
): NormalizedUserHooksConfig {
  const defaults = createDefaultUserHooksConfig();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return defaults;
  }
  const rec = raw as Record<string, unknown>;
  const defaultTimeoutMs = clampHookTimeoutMs(
    rec.defaultTimeoutMs,
    defaults.defaultTimeoutMs,
  );
  const maxStopContinuations = clampMaxStopContinuations(
    rec.maxStopContinuations,
    defaults.maxStopContinuations,
  );

  return {
    enabled: typeof rec.enabled === 'boolean' ? rec.enabled : defaults.enabled,
    allowWorkspaceHooks:
      typeof rec.allowWorkspaceHooks === 'boolean'
        ? rec.allowWorkspaceHooks
        : defaults.allowWorkspaceHooks,
    defaultTimeoutMs,
    maxStopContinuations,
    runInOsSandbox:
      typeof rec.runInOsSandbox === 'boolean'
        ? rec.runInOsSandbox
        : defaults.runInOsSandbox,
    hooks: parseHooksArrayOrEventMap(rec.hooks, {
      defaultTimeoutMs,
      source: options?.source ?? 'global',
    }),
  };
}

/**
 * Iterative two-pointer wildcard matcher (`*` and `?`), case-insensitive.
 * Guaranteed O(n*m) worst-case time with no regex compilation or ReDoS risk.
 */
export function globMatchLinear(pattern: string, text: string): boolean {
  const p = pattern.toLowerCase();
  const t = text.toLowerCase();
  let pi = 0;
  let ti = 0;
  let starIdx = -1;
  let matchIdx = 0;

  while (ti < t.length) {
    if (pi < p.length && (p[pi] === '?' || p[pi] === t[ti])) {
      pi += 1;
      ti += 1;
    } else if (pi < p.length && p[pi] === '*') {
      starIdx = pi;
      matchIdx = ti;
      pi += 1;
    } else if (starIdx !== -1) {
      pi = starIdx + 1;
      matchIdx += 1;
      ti = matchIdx;
    } else {
      return false;
    }
  }

  while (pi < p.length && p[pi] === '*') {
    pi += 1;
  }

  return pi === p.length;
}

type PathGlobToken =
  | { kind: 'literal'; ch: string }
  | { kind: 'qmark' }
  | { kind: 'star' }
  | { kind: 'globstar' }
  | { kind: 'globstar_slash' };

/**
 * ReDoS-free O(P * N) dynamic-programming path glob matcher supporting
 * single-segment wildcards, cross-directory globstar wildcards, and `?`
 * (single non-slash char) with no regex compilation or backtracking.
 */
export function matchPathGlob(
  pattern: string,
  text: string,
  caseSensitive = true,
): boolean {
  const p = caseSensitive ? pattern : pattern.toLowerCase();
  const t = caseSensitive ? text : text.toLowerCase();
  const tokens: PathGlobToken[] = [];

  let i = 0;
  while (i < p.length) {
    if (p.slice(i, i + 4) === '/**/') {
      tokens.push({ kind: 'literal', ch: '/' });
      tokens.push({ kind: 'globstar_slash' });
      i += 4;
      continue;
    }
    if (p.slice(i, i + 3) === '**/') {
      tokens.push({ kind: 'globstar_slash' });
      i += 3;
      continue;
    }
    if (p.slice(i, i + 2) === '**') {
      if (tokens[tokens.length - 1]?.kind !== 'globstar') {
        tokens.push({ kind: 'globstar' });
      }
      i += 2;
      continue;
    }
    const ch = p[i]!;
    if (ch === '*') {
      if (tokens[tokens.length - 1]?.kind !== 'star') {
        tokens.push({ kind: 'star' });
      }
      i += 1;
      continue;
    }
    if (ch === '?') {
      tokens.push({ kind: 'qmark' });
      i += 1;
      continue;
    }
    tokens.push({ kind: 'literal', ch });
    i += 1;
  }

  const n = t.length;
  let dp = new Uint8Array(n + 1);
  dp[0] = 1;

  for (const token of tokens) {
    const next = new Uint8Array(n + 1);
    switch (token.kind) {
      case 'literal': {
        for (let j = 0; j < n; j += 1) {
          if (dp[j] && t[j] === token.ch) {
            next[j + 1] = 1;
          }
        }
        break;
      }
      case 'qmark': {
        for (let j = 0; j < n; j += 1) {
          if (dp[j] && t[j] !== '/') {
            next[j + 1] = 1;
          }
        }
        break;
      }
      case 'star': {
        let active = false;
        for (let j = 0; j <= n; j += 1) {
          if (j > 0 && t[j - 1] === '/') {
            active = false;
          }
          if (dp[j]) {
            active = true;
          }
          if (active) {
            next[j] = 1;
          }
        }
        break;
      }
      case 'globstar': {
        let active = false;
        for (let j = 0; j <= n; j += 1) {
          if (dp[j]) {
            active = true;
          }
          if (active) {
            next[j] = 1;
          }
        }
        break;
      }
      case 'globstar_slash': {
        let firstDp = -1;
        for (let j = 0; j <= n; j += 1) {
          if (dp[j]) {
            next[j] = 1;
            if (firstDp === -1) {
              firstDp = j;
            }
          } else if (firstDp !== -1 && j >= firstDp + 2 && t[j - 1] === '/') {
            next[j] = 1;
          }
        }
        break;
      }
    }
    dp = next;
  }

  return dp[n] === 1;
}

/**
 * Matches a hook rule's `matcher` pattern against candidate strings (e.g. canonical tool name,
 * raw tool name, prompt text, or mode). Supports `*`, `?`, and `|` alternation without regexes.
 */
export function matchesHookPattern(
  matcher: string | undefined,
  candidates: readonly string[],
): boolean {
  const trimmed = (matcher ?? '').trim();
  if (!trimmed || trimmed === '*') {
    return true;
  }

  const normalizedCandidates = candidates
    .map((c) => c.trim())
    .filter((c) => c.length > 0);
  if (normalizedCandidates.length === 0) {
    return false;
  }

  const patterns = trimmed
    .split('|')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  if (patterns.length === 0) {
    return true;
  }

  for (const pattern of patterns) {
    if (pattern === '*') {
      return true;
    }
    for (const candidate of normalizedCandidates) {
      if (globMatchLinear(pattern, candidate)) {
        return true;
      }
    }
  }

  return false;
}
