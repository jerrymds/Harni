import * as crypto from 'node:crypto';
import * as path from 'node:path';
import {
  matchPathGlob,
  type ApproveAutomationGrantInput,
  type AutomationExecutionKind,
  type AutomationPermissionGrant,
  type AutomationPermissionSuggestion,
  type AutomationPermissionViolation,
  type FileScopePolicy,
  type ToolCall,
} from '@harni/types';
import { isPathWritable, isFileScopeCheckedTool } from '../utils/fileScopeGuard.js';
import { SecretGuard, matchDefaultSecretPath } from '../utils/secretGuard.js';

export interface UnattendedToolGuardDecision {
  allowed: boolean;
  message?: string;
  summary?: string;
}

export interface UnattendedToolGuard {
  evaluate(
    toolCall: ToolCall,
    canonicalToolName: string,
    workspaceRoot: string,
  ): Promise<UnattendedToolGuardDecision>;
}

const SHELL_META_OPERATOR_RE = /&&|\|\||[;|`<>]|\$\(|[\r\n]/;

const BROAD_SHELL_EXECUTABLES = new Set([
  'sh',
  'bash',
  'zsh',
  'dash',
  'fish',
  'cmd',
  'cmd.exe',
  'powershell',
  'powershell.exe',
  'pwsh',
  'pwsh.exe',
  'eval',
  'exec',
  'source',
  'sudo',
  'su',
  'curl',
  'wget',
]);

const ENV_DUMP_COMMAND_RE =
  /^(?:env|printenv|export|set|get-childitem\s+env:|gci\s+env:|ls\s+env:|dir\s+env:)\b/i;

const SECRET_COMMAND_SUBSTR_RE =
  /\bgh\s+auth\s+token\b|\$env:|\bprocess\.env\b|\$\{[A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASS)/i;

const DANGEROUS_GIT_GH_FLAGS = new Set([
  '-c',
  '--config',
  '--exec-path',
  '--upload-pack',
  '--receive-pack',
  '--ext-diff',
]);

const READ_DISCOVERY_TOOLS = new Set(['read_file', 'list_files', 'search_files']);

const TWO_TOKEN_SUBCOMMAND_ROOTS = new Set([
  'git',
  'gh',
  'pnpm',
  'npm',
  'yarn',
  'bun',
  'npx',
  'cargo',
  'go',
  'docker',
  'kubectl',
]);

const THREE_TOKEN_COMMAND_ROOTS = new Set([
  'gh pr',
  'gh issue',
  'gh repo',
  'gh run',
  'gh workflow',
  'npm run',
  'yarn run',
  'bun run',
  'pnpm run',
  'pnpm exec',
]);

export function createStrictAutomationSecretGuard(): SecretGuard {
  return new SecretGuard({
    enabled: true,
    blockDefaultSecrets: true,
    respectHarniignore: true,
    respectGitignoreOnDiscovery: true,
    blockGitignoredOnDirectAccess: false,
    allowIgnoreNegationOverride: false,
  });
}

export function containsShellMetaOperators(command: string): boolean {
  return SHELL_META_OPERATOR_RE.test(command);
}

export function tokenizeShellCommand(command: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  let escaping = false;

  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i]!;
    if (escaping) {
      current += ch;
      escaping = false;
      continue;
    }
    if (ch === '\\' && quote !== "'") {
      // Preserve Windows path separators when followed by non-quote/non-space
      const next = command[i + 1];
      if (next === '"' || next === "'" || next === ' ' || next === '\\') {
        escaping = true;
        continue;
      }
      current += ch;
      continue;
    }
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = '';
      }
      continue;
    }
    current += ch;
  }

  if (current.length > 0) {
    tokens.push(current);
  }
  return tokens;
}

function normalizeExecutableName(raw: string): string {
  return path.posix.basename(raw.replace(/\\/g, '/')).toLowerCase();
}

function isDangerousCommandArgs(tokens: string[]): string | null {
  if (tokens.length === 0) return 'Empty command';
  const exec = normalizeExecutableName(tokens[0]!);
  if (exec === 'git' || exec === 'gh') {
    for (const tok of tokens.slice(1)) {
      const flagBase = tok.split('=')[0]!;
      if (DANGEROUS_GIT_GH_FLAGS.has(flagBase)) {
        return `Flag '${flagBase}' is disallowed for unattended ${exec} commands`;
      }
    }
  }
  if (exec === 'node' && tokens.some((t) => t === '-e' || t === '--eval' || t === '-p' || t === '--print')) {
    return 'Inline script evaluation (node -e/-p) cannot be granted in unattended automations';
  }
  if (
    (exec === 'python' || exec === 'python3') &&
    tokens.some((t) => t === '-c')
  ) {
    return 'Inline script evaluation (python -c) cannot be granted in unattended automations';
  }
  return null;
}

export function extractNarrowCommandPattern(
  command: string,
): { ok: true; pattern: string } | { ok: false; reason: string } {
  const trimmed = command.trim();
  if (!trimmed) {
    return { ok: false, reason: 'Command is empty' };
  }
  if (containsShellMetaOperators(trimmed)) {
    return {
      ok: false,
      reason: 'Shell chaining, piping, substitution, and redirection are disallowed in automation commands',
    };
  }
  const tokens = tokenizeShellCommand(trimmed);
  if (tokens.length === 0) {
    return { ok: false, reason: 'Command produced no tokens' };
  }

  const exec = normalizeExecutableName(tokens[0]!);
  if (BROAD_SHELL_EXECUTABLES.has(exec)) {
    return {
      ok: false,
      reason: `Executable '${exec}' is too broad to grant in unattended automations`,
    };
  }
  const dangerousArgReason = isDangerousCommandArgs(tokens);
  if (dangerousArgReason) {
    return { ok: false, reason: dangerousArgReason };
  }

  if (tokens.length >= 3) {
    const twoPrefix = `${exec} ${tokens[1]!.toLowerCase()}`;
    if (THREE_TOKEN_COMMAND_ROOTS.has(twoPrefix) && !tokens[2]!.startsWith('-')) {
      return { ok: true, pattern: `${exec} ${tokens[1]!} ${tokens[2]!}` };
    }
  }

  if (tokens.length >= 2 && TWO_TOKEN_SUBCOMMAND_ROOTS.has(exec) && !tokens[1]!.startsWith('-')) {
    return { ok: true, pattern: `${exec} ${tokens[1]!}` };
  }

  return { ok: true, pattern: exec };
}

function isSecretLikeToken(token: string): string | null {
  const cleaned = token.replace(/^['"]|['"]$/g, '').trim();
  if (!cleaned || cleaned.startsWith('-')) return null;

  // Strip common flag=value prefix (e.g. --file=.env)
  const eqIdx = cleaned.indexOf('=');
  const candidate = eqIdx > 0 && cleaned.startsWith('--') ? cleaned.slice(eqIdx + 1) : cleaned;
  const slashNormalized = candidate.replace(/\\/g, '/');
  const directMatch = matchDefaultSecretPath(slashNormalized);
  if (directMatch) return directMatch;

  const baseName = path.posix.basename(slashNormalized);
  if (baseName) {
    const baseMatch = matchDefaultSecretPath(baseName);
    if (baseMatch) return baseMatch;
  }

  return null;
}

export async function checkCommandForSecretAccess(
  command: string,
  workspaceRoot: string,
  strictSecretGuard: SecretGuard,
): Promise<{ blocked: boolean; message?: string; target?: string }> {
  const trimmed = command.trim();
  if (ENV_DUMP_COMMAND_RE.test(trimmed)) {
    return {
      blocked: true,
      target: trimmed,
      message: 'Access denied by Agent Path Guard: environment-dumping commands are forbidden in automation runs.',
    };
  }
  if (SECRET_COMMAND_SUBSTR_RE.test(trimmed)) {
    return {
      blocked: true,
      target: trimmed,
      message: 'Access denied by Agent Path Guard: referencing secrets or auth tokens in commands is forbidden in automation runs.',
    };
  }

  const tokens = tokenizeShellCommand(trimmed);
  for (const token of tokens.slice(1)) {
    const tokenForPath = token.includes('=') && token.startsWith('-')
      ? token.slice(token.indexOf('=') + 1)
      : token;
    if (!tokenForPath || tokenForPath.startsWith('-')) continue;

    const staticSecret = isSecretLikeToken(tokenForPath);
    if (staticSecret) {
      return {
        blocked: true,
        target: tokenForPath,
        message: `Access denied by Agent Path Guard: command references protected secret path '${tokenForPath}' (${staticSecret}).`,
      };
    }

    const slashNorm = tokenForPath.replace(/\\/g, '/');
    const resolved = path.isAbsolute(slashNorm)
      ? path.resolve(slashNorm)
      : path.resolve(workspaceRoot, slashNorm);
    const guardCheck = await strictSecretGuard.checkPath(resolved, workspaceRoot, 'read');
    if (guardCheck.blocked) {
      return {
        blocked: true,
        target: tokenForPath,
        message:
          guardCheck.message ??
          `Access denied by Agent Path Guard: '${tokenForPath}' is protected.`,
      };
    }
  }

  return { blocked: false };
}

export function validateNarrowGrant(
  input: ApproveAutomationGrantInput,
  workspaceRoot?: string,
): { ok: true; grant: AutomationPermissionGrant } | { ok: false; reason: string } {
  const toolName = input.toolName?.trim();
  if (!toolName) {
    return { ok: false, reason: 'toolName is required' };
  }
  if (toolName === '*' || toolName.includes('*') || toolName.includes('?')) {
    return { ok: false, reason: 'Wildcard tool grants are disallowed' };
  }
  if (toolName === 'ask_question') {
    return { ok: false, reason: 'Interactive tool ask_question cannot be granted in unattended automations' };
  }

  if (input.kind === 'command') {
    if (toolName !== 'run_command') {
      return { ok: false, reason: 'Command grants must target toolName "run_command"' };
    }
    const rawPattern = input.commandPattern?.trim();
    if (!rawPattern) {
      return { ok: false, reason: 'commandPattern is required for command grants' };
    }
    if (rawPattern.includes('*') || rawPattern.includes('?')) {
      return { ok: false, reason: 'Wildcard commandPattern grants are disallowed' };
    }
    if (containsShellMetaOperators(rawPattern)) {
      return { ok: false, reason: 'commandPattern must be a single command without shell operators' };
    }
    const extracted = extractNarrowCommandPattern(rawPattern);
    if (!extracted.ok) {
      return { ok: false, reason: extracted.reason };
    }
    if (ENV_DUMP_COMMAND_RE.test(rawPattern) || SECRET_COMMAND_SUBSTR_RE.test(rawPattern)) {
      return { ok: false, reason: 'Secret/env-dumping commands can never be granted' };
    }
    const tokens = tokenizeShellCommand(rawPattern);
    for (const tok of tokens) {
      if (isSecretLikeToken(tok)) {
        return { ok: false, reason: `Secret path '${tok}' can never be granted` };
      }
    }

    return {
      ok: true,
      grant: {
        id: `grant_${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`,
        kind: 'command',
        toolName: 'run_command',
        commandPattern: rawPattern,
        ...(input.reason ? { reason: input.reason.trim() } : {}),
        approvedAt: Date.now(),
        source: input.source ?? 'dry_run_approved',
      },
    };
  }

  const pathPattern = input.pathPattern?.trim() || undefined;
  if (pathPattern) {
    const normalizedPath = pathPattern.replace(/\\/g, '/');
    if (normalizedPath === '**' || normalizedPath === '*' || normalizedPath === '/') {
      return { ok: false, reason: 'Overly broad wildcard pathPattern is disallowed' };
    }
    if (matchDefaultSecretPath(normalizedPath)) {
      return { ok: false, reason: `Secret path '${pathPattern}' can never be granted` };
    }
    if (workspaceRoot && path.isAbsolute(normalizedPath)) {
      const rel = path.relative(path.resolve(workspaceRoot), path.resolve(normalizedPath));
      if (rel.startsWith('..')) {
        return { ok: false, reason: 'pathPattern cannot point outside workspaceRoot' };
      }
    }
  }

  return {
    ok: true,
    grant: {
      id: `grant_${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`,
      kind: input.kind,
      toolName,
      ...(pathPattern ? { pathPattern } : {}),
      ...(input.reason ? { reason: input.reason.trim() } : {}),
      approvedAt: Date.now(),
      source: input.source ?? 'dry_run_approved',
    },
  };
}

function commandMatchesGrant(command: string, grantPattern: string): boolean {
  if (containsShellMetaOperators(command)) return false;
  const cmdTokens = tokenizeShellCommand(command);
  const patTokens = tokenizeShellCommand(grantPattern);
  if (cmdTokens.length < patTokens.length || patTokens.length === 0) return false;
  if (isDangerousCommandArgs(cmdTokens)) return false;

  const cmdExec = normalizeExecutableName(cmdTokens[0]!);
  const patExec = normalizeExecutableName(patTokens[0]!);
  if (cmdExec !== patExec) return false;

  for (let i = 1; i < patTokens.length; i += 1) {
    if (cmdTokens[i] !== patTokens[i]) {
      return false;
    }
  }
  return true;
}

function extractToolTargetPath(args: Record<string, unknown>): string | undefined {
  for (const key of ['path', 'filePath', 'directory', 'targetPath']) {
    const val = args[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }
  return undefined;
}

export function grantKey(
  kind: AutomationPermissionGrant['kind'],
  toolName: string,
  commandPattern?: string,
  pathPattern?: string,
): string {
  return `${kind}|${toolName}|${commandPattern ?? ''}|${pathPattern ?? ''}`;
}

export interface AutomationToolGuardSessionOptions {
  mode: 'trial' | 'strict';
  executionKind: AutomationExecutionKind;
  permissionGrants: AutomationPermissionGrant[];
  fileScope?: FileScopePolicy;
  secretGuard?: SecretGuard;
}

export class AutomationToolGuardSession implements UnattendedToolGuard {
  private readonly mode: 'trial' | 'strict';
  private readonly executionKind: AutomationExecutionKind;
  private readonly grants: AutomationPermissionGrant[];
  private readonly fileScope?: FileScopePolicy;
  private readonly secretGuard: SecretGuard;
  private readonly suggestionsByKey = new Map<string, AutomationPermissionSuggestion>();
  public readonly violations: AutomationPermissionViolation[] = [];
  public allowedToolCalls = 0;

  constructor(options: AutomationToolGuardSessionOptions) {
    this.mode = options.mode;
    this.executionKind = options.executionKind;
    this.grants = options.permissionGrants;
    this.fileScope = options.fileScope;
    this.secretGuard = options.secretGuard ?? createStrictAutomationSecretGuard();
  }

  public getObservedSuggestions(): AutomationPermissionSuggestion[] {
    return Array.from(this.suggestionsByKey.values());
  }

  private recordSuggestion(suggestion: Omit<AutomationPermissionSuggestion, 'id'>): void {
    const key = grantKey(
      suggestion.kind,
      suggestion.toolName,
      suggestion.commandPattern,
      suggestion.pathPattern,
    );
    const existing = this.suggestionsByKey.get(key);
    if (existing) {
      if (suggestion.nonGrantable && !existing.nonGrantable) {
        this.suggestionsByKey.set(key, {
          ...existing,
          nonGrantable: true,
          nonGrantableReason: suggestion.nonGrantableReason,
        });
      }
      return;
    }
    this.suggestionsByKey.set(key, {
      id: `sugg_${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`,
      ...suggestion,
    });
  }

  private recordViolation(violation: Omit<AutomationPermissionViolation, 'timestamp'>): UnattendedToolGuardDecision {
    const entry: AutomationPermissionViolation = {
      timestamp: Date.now(),
      ...violation,
    };
    this.violations.push(entry);
    return {
      allowed: false,
      message: entry.message,
      summary: `Automation guard denied (${entry.reason}): ${entry.toolName}`,
    };
  }

  private findMatchingGrant(
    canonicalToolName: string,
    rawToolName: string,
    args: Record<string, unknown>,
    commandText?: string,
    targetPath?: string,
    workspaceRoot?: string,
  ): AutomationPermissionGrant | undefined {
    for (const grant of this.grants) {
      if (grant.kind === 'command') {
        if (
          canonicalToolName === 'run_command' &&
          commandText &&
          grant.commandPattern &&
          commandMatchesGrant(commandText, grant.commandPattern)
        ) {
          return grant;
        }
        continue;
      }

      if (grant.kind === 'mcp_tool') {
        if (grant.toolName === rawToolName) {
          return grant;
        }
        continue;
      }

      if (grant.kind === 'tool' && grant.toolName === canonicalToolName) {
        if (!grant.pathPattern) {
          return grant;
        }
        if (targetPath && workspaceRoot) {
          const slashNorm = targetPath.replace(/\\/g, '/');
          const rel = path.isAbsolute(slashNorm)
            ? path.relative(path.resolve(workspaceRoot), path.resolve(slashNorm)).replace(/\\/g, '/')
            : slashNorm.replace(/^\.\//, '');
          if (matchPathGlob(grant.pathPattern, rel, process.platform !== 'win32')) {
            return grant;
          }
        }
      }
    }
    void args;
    return undefined;
  }

  public async evaluate(
    toolCall: ToolCall,
    canonicalToolName: string,
    workspaceRoot: string,
  ): Promise<UnattendedToolGuardDecision> {
    const args = (toolCall.arguments ?? {}) as Record<string, unknown>;
    const normalizedName = canonicalToolName.trim().toLowerCase();

    // 1. Interactive tools are ALWAYS forbidden in unattended automation runs
    if (normalizedName === 'ask_question') {
      return this.recordViolation({
        toolName: toolCall.name,
        reason: 'interactive_blocked',
        message: 'Interactive tool ask_question is forbidden in unattended automation runs.',
      });
    }

    const isMcpTool = toolCall.name.startsWith('mcp__');
    const targetPath = extractToolTargetPath(args);

    // 2. Strict Agent Path Guard check for file access tools (NEVER bypassable, even in trial mode)
    if (READ_DISCOVERY_TOOLS.has(normalizedName) || isFileScopeCheckedTool(normalizedName)) {
      if (targetPath) {
        const mode = isFileScopeCheckedTool(normalizedName) ? 'write' : 'read';
        const secretCheck = await this.secretGuard.checkPath(targetPath, workspaceRoot, mode);
        if (secretCheck.blocked) {
          this.recordSuggestion({
            kind: 'tool',
            toolName: normalizedName,
            pathPattern: targetPath,
            observedInputPreview: targetPath,
            reason: 'Blocked secret path access',
            alreadyGranted: false,
            nonGrantable: true,
            nonGrantableReason: secretCheck.message ?? 'Secret access is permanently denied',
          });
          return this.recordViolation({
            toolName: toolCall.name,
            reason: 'secret_denied',
            target: targetPath,
            message:
              secretCheck.message ??
              `Access denied by Agent Path Guard: '${targetPath}' is a protected secret file.`,
          });
        }
      }
    }

    // 3. Shell command checks: secret guard + no shell chaining
    if (normalizedName === 'run_command') {
      const commandText = typeof args.command === 'string' ? args.command.trim() : '';
      if (!commandText) {
        return this.recordViolation({
          toolName: toolCall.name,
          reason: 'not_in_grants',
          message: 'Empty command denied in automation run.',
        });
      }

      const cmdSecretCheck = await checkCommandForSecretAccess(
        commandText,
        workspaceRoot,
        this.secretGuard,
      );
      if (cmdSecretCheck.blocked) {
        this.recordSuggestion({
          kind: 'command',
          toolName: 'run_command',
          commandPattern: commandText,
          observedInputPreview: commandText,
          reason: 'Blocked secret/environment command',
          alreadyGranted: false,
          nonGrantable: true,
          nonGrantableReason: cmdSecretCheck.message ?? 'Secret reads are permanently denied',
        });
        return this.recordViolation({
          toolName: toolCall.name,
          reason: 'secret_denied',
          command: commandText,
          target: cmdSecretCheck.target,
          message: cmdSecretCheck.message ?? 'Secret access via command is permanently denied.',
        });
      }

      const narrow = extractNarrowCommandPattern(commandText);
      if (!narrow.ok) {
        this.recordSuggestion({
          kind: 'command',
          toolName: 'run_command',
          commandPattern: commandText,
          observedInputPreview: commandText,
          reason: narrow.reason,
          alreadyGranted: false,
          nonGrantable: true,
          nonGrantableReason: narrow.reason,
        });
        return this.recordViolation({
          toolName: toolCall.name,
          reason: 'not_in_grants',
          command: commandText,
          message: `Automation denied command '${commandText}': ${narrow.reason}`,
        });
      }

      const matched = this.findMatchingGrant(
        normalizedName,
        toolCall.name,
        args,
        commandText,
        undefined,
        workspaceRoot,
      );
      if (matched) {
        this.recordSuggestion({
          kind: 'command',
          toolName: 'run_command',
          commandPattern: matched.commandPattern ?? narrow.pattern,
          observedInputPreview: commandText,
          reason: 'Matched approved command grant',
          alreadyGranted: true,
        });
        this.allowedToolCalls += 1;
        return { allowed: true };
      }

      this.recordSuggestion({
        kind: 'command',
        toolName: 'run_command',
        commandPattern: narrow.pattern,
        observedInputPreview: commandText,
        reason: `Allow single command prefix '${narrow.pattern}'`,
        alreadyGranted: false,
      });

      if (this.mode === 'trial') {
        this.allowedToolCalls += 1;
        return { allowed: true };
      }

      return this.recordViolation({
        toolName: toolCall.name,
        reason: 'not_in_grants',
        command: commandText,
        message: `Unattended automation denied command '${commandText}': not covered by approved narrow permissionGrants (suggested grant: '${narrow.pattern}').`,
      });
    }

    // 4. Write-tool guardrails (readonly mode + FileScopeGuard)
    if (isFileScopeCheckedTool(normalizedName)) {
      if (this.executionKind === 'readonly') {
        return this.recordViolation({
          toolName: toolCall.name,
          reason: 'not_in_grants',
          target: targetPath,
          message: `Automation is configured as 'readonly'; write tool '${toolCall.name}' is denied.`,
        });
      }

      if (targetPath && this.fileScope) {
        const scopeCheck = isPathWritable(targetPath, workspaceRoot, this.fileScope);
        if (!scopeCheck.allowed) {
          this.recordSuggestion({
            kind: 'tool',
            toolName: normalizedName,
            pathPattern: targetPath,
            observedInputPreview: targetPath,
            reason: 'Outside FileScopeGuard writablePaths',
            alreadyGranted: false,
            nonGrantable: true,
            nonGrantableReason: scopeCheck.message ?? 'Path outside FileScopeGuard writablePaths',
          });
          return this.recordViolation({
            toolName: toolCall.name,
            reason: 'file_scope_denied',
            target: targetPath,
            message:
              scopeCheck.message ??
              `File '${targetPath}' is outside allowed FileScopeGuard writablePaths.`,
          });
        }
      }
    }

    // 5. General tool & MCP tool grant check
    const matched = this.findMatchingGrant(
      normalizedName,
      toolCall.name,
      args,
      undefined,
      targetPath,
      workspaceRoot,
    );
    const kind: AutomationPermissionGrant['kind'] = isMcpTool ? 'mcp_tool' : 'tool';
    const grantToolName = isMcpTool ? toolCall.name : normalizedName;

    if (matched) {
      this.recordSuggestion({
        kind,
        toolName: grantToolName,
        ...(matched.pathPattern ? { pathPattern: matched.pathPattern } : {}),
        observedInputPreview: targetPath ?? toolCall.name,
        reason: 'Matched approved tool grant',
        alreadyGranted: true,
      });
      this.allowedToolCalls += 1;
      return { allowed: true };
    }

    this.recordSuggestion({
      kind,
      toolName: grantToolName,
      observedInputPreview: targetPath ?? toolCall.name,
      reason: isMcpTool
        ? `Allow MCP tool '${grantToolName}'`
        : `Allow tool '${grantToolName}'`,
      alreadyGranted: false,
    });

    if (this.mode === 'trial') {
      this.allowedToolCalls += 1;
      return { allowed: true };
    }

    return this.recordViolation({
      toolName: toolCall.name,
      reason: 'not_in_grants',
      target: targetPath,
      message: `Unattended automation denied tool '${toolCall.name}': not covered by approved permissionGrants.`,
    });
  }
}
