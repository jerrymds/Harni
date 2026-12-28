import * as childProcess from 'node:child_process';
import * as crypto from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import {
  createDefaultOsSandboxConfig,
  sanitizeHookEnv,
  type HookCommandJsonOutput,
  type HookEventName,
  type HookExecutionOutcome,
  type HookExecutionRecord,
  type HookStdinPayload,
  type NormalizedOsSandboxConfig,
  type NormalizedUserHookRule,
} from '@harni/types';
import {
  executeSandboxedCommand,
  OsSandboxError,
  stripSensitiveChildEnv,
} from '../sandbox/osSandbox.js';
import { redactSecrets } from '../utils/secretGuard.js';

export const MAX_HOOK_PREVIEW_CHARS = 500;
export const MAX_HOOK_CONTEXT_CHARS = 8_000;
export const MAX_HOOK_STREAM_BYTES = 256 * 1024;
export const MAX_HOOK_PAYLOAD_TEXT_CHARS = 16_384;

const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export interface HookCommandRunResult {
  decision: 'allow' | 'block' | 'ask';
  reason?: string;
  systemMessage?: string;
  additionalContext?: string;
  updatedInput?: Record<string, unknown>;
  updatedPrompt?: string;
  record: HookExecutionRecord;
}

export interface ExecuteUserHookParams {
  rule: NormalizedUserHookRule;
  payload: HookStdinPayload;
  cwd: string;
  envOverrides?: Record<string, string>;
  runInOsSandbox?: boolean;
  osSandboxConfig?: NormalizedOsSandboxConfig;
  signal?: AbortSignal;
}

export function extractTargetFilePathFromToolArgs(
  args?: Record<string, unknown>,
): string | undefined {
  if (!args || typeof args !== 'object') return undefined;
  for (const key of ['path', 'file_path', 'TargetFile', 'AbsolutePath'] as const) {
    const val = args[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }
  return undefined;
}

export function sanitizePlainObject(raw: unknown): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return undefined;
  }
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (FORBIDDEN_OBJECT_KEYS.has(key)) {
      continue;
    }
    clean[key] = value;
  }
  return clean;
}

export function safeTruncateAndRedact(text: string, maxChars: number): string {
  if (!text) return '';
  const redacted = redactSecrets(text).text;
  if (redacted.length <= maxChars) return redacted;
  return `${redacted.slice(0, maxChars)}…`;
}

function tryParseHookJson(stdout: string): HookCommandJsonOutput | null {
  const trimmed = stdout.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    const clean = sanitizePlainObject(parsed);
    if (!clean) return null;
    return clean as HookCommandJsonOutput;
  } catch {
    return null;
  }
}

export function parseHookCommandOutput(params: {
  rule: NormalizedUserHookRule;
  event: HookEventName;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  durationMs: number;
  spawnError?: string;
  sessionId?: string;
  taskId?: string;
  toolName?: string;
}): HookCommandRunResult {
  const { rule, event, exitCode, stdout, stderr, timedOut, durationMs, spawnError } = params;

  const stdoutPreview = safeTruncateAndRedact(stdout.trim(), MAX_HOOK_PREVIEW_CHARS);
  const stderrPreview = safeTruncateAndRedact(
    (spawnError ? `${spawnError}\n${stderr}` : stderr).trim(),
    MAX_HOOK_PREVIEW_CHARS,
  );

  const makeRecord = (
    outcome: HookExecutionOutcome,
    reason?: string,
  ): HookExecutionRecord => ({
    id: `hook_exec_${crypto.randomUUID()}`,
    hookId: rule.id,
    hookName: rule.name,
    event,
    source: rule.source,
    ...(params.sessionId ? { sessionId: params.sessionId } : {}),
    ...(params.taskId ? { taskId: params.taskId } : {}),
    ...(params.toolName ? { toolName: params.toolName } : {}),
    outcome,
    exitCode,
    durationMs,
    ...(timedOut ? { timedOut: true } : {}),
    ...(reason ? { reason: safeTruncateAndRedact(reason, MAX_HOOK_PREVIEW_CHARS) } : {}),
    ...(stdoutPreview ? { stdoutPreview } : {}),
    ...(stderrPreview ? { stderrPreview } : {}),
    timestamp: Date.now(),
  });

  // 1. Timeout or spawn failure
  if (timedOut) {
    const timeoutReason = `Hook '${rule.name}' timed out after ${rule.timeoutMs}ms.`;
    if (rule.failClosed) {
      return {
        decision: 'block',
        reason: timeoutReason,
        record: makeRecord('blocked', timeoutReason),
      };
    }
    return {
      decision: 'allow',
      reason: timeoutReason,
      record: makeRecord('timeout', timeoutReason),
    };
  }

  if (spawnError) {
    const errReason = `Hook '${rule.name}' failed to run: ${spawnError}`;
    const safeReason = safeTruncateAndRedact(errReason, MAX_HOOK_PREVIEW_CHARS);
    if (rule.failClosed) {
      return {
        decision: 'block',
        reason: safeReason,
        record: makeRecord('blocked', safeReason),
      };
    }
    return {
      decision: 'allow',
      reason: safeReason,
      record: makeRecord('error', safeReason),
    };
  }

  // 2. Exit code 2 always blocks
  if (exitCode === 2) {
    const rawReason = stderr.trim() || stdout.trim() || `Blocked by ${event} hook '${rule.name}'.`;
    const safeReason = safeTruncateAndRedact(rawReason, MAX_HOOK_CONTEXT_CHARS);
    return {
      decision: 'block',
      reason: safeReason,
      record: makeRecord('blocked', safeReason),
    };
  }

  // 3. Exit code 0: parse JSON contract or plain text context
  if (exitCode === 0) {
    const jsonOut = tryParseHookJson(stdout);
    if (jsonOut) {
      const specific = sanitizePlainObject(jsonOut.hookSpecificOutput) as
        | HookCommandJsonOutput['hookSpecificOutput']
        | undefined;

      const rawDecision = specific?.permissionDecision ?? jsonOut.decision;
      const rawReason =
        specific?.permissionDecisionReason ??
        jsonOut.reason ??
        jsonOut.stopReason;
      const safeReason =
        typeof rawReason === 'string' && rawReason.trim()
          ? safeTruncateAndRedact(rawReason.trim(), MAX_HOOK_CONTEXT_CHARS)
          : undefined;
      const safeSystemMessage =
        typeof jsonOut.systemMessage === 'string' && jsonOut.systemMessage.trim()
          ? safeTruncateAndRedact(jsonOut.systemMessage.trim(), MAX_HOOK_CONTEXT_CHARS)
          : undefined;
      const rawContext =
        typeof specific?.additionalContext === 'string' && specific.additionalContext.trim()
          ? specific.additionalContext.trim()
          : typeof jsonOut.additionalContext === 'string' && jsonOut.additionalContext.trim()
            ? jsonOut.additionalContext.trim()
            : undefined;
      const safeContext = rawContext
        ? safeTruncateAndRedact(rawContext, MAX_HOOK_CONTEXT_CHARS)
        : undefined;

      const updatedInput =
        event === 'PreToolUse'
          ? sanitizePlainObject(specific?.updatedInput ?? jsonOut.updatedInput)
          : undefined;

      const updatedPrompt =
        event === 'UserPromptSubmit' && typeof jsonOut.updatedPrompt === 'string'
          ? redactSecrets(jsonOut.updatedPrompt).text
          : undefined;

      if (
        jsonOut.continue === false ||
        rawDecision === 'block' ||
        rawDecision === 'deny'
      ) {
        const blockReason =
          safeReason || `Blocked by ${event} hook '${rule.name}'.`;
        return {
          decision: 'block',
          reason: blockReason,
          ...(safeSystemMessage ? { systemMessage: safeSystemMessage } : {}),
          ...(safeContext ? { additionalContext: safeContext } : {}),
          record: makeRecord('blocked', blockReason),
        };
      }

      if (event === 'PreToolUse' && rawDecision === 'ask') {
        return {
          decision: 'ask',
          ...(safeReason ? { reason: safeReason } : {}),
          ...(safeSystemMessage ? { systemMessage: safeSystemMessage } : {}),
          ...(safeContext ? { additionalContext: safeContext } : {}),
          ...(updatedInput ? { updatedInput } : {}),
          record: makeRecord('modified', safeReason || 'Requested approval'),
        };
      }

      const modified = Boolean(
        updatedInput || updatedPrompt !== undefined || safeContext || safeSystemMessage,
      );
      return {
        decision: 'allow',
        ...(safeReason ? { reason: safeReason } : {}),
        ...(safeSystemMessage ? { systemMessage: safeSystemMessage } : {}),
        ...(safeContext ? { additionalContext: safeContext } : {}),
        ...(updatedInput ? { updatedInput } : {}),
        ...(updatedPrompt !== undefined ? { updatedPrompt } : {}),
        record: makeRecord(modified ? 'modified' : 'allowed', safeReason),
      };
    }

    const trimmedStdout = stdout.trim();
    if (trimmedStdout && (event === 'UserPromptSubmit' || event === 'PostToolUse')) {
      const safeContext = safeTruncateAndRedact(trimmedStdout, MAX_HOOK_CONTEXT_CHARS);
      return {
        decision: 'allow',
        additionalContext: safeContext,
        record: makeRecord('modified'),
      };
    }

    return {
      decision: 'allow',
      record: makeRecord('allowed'),
    };
  }

  // 4. Other non-zero exit codes
  const fallbackErr =
    stderr.trim() ||
    stdout.trim() ||
    `Hook '${rule.name}' exited with code ${exitCode ?? 'null'}.`;
  const safeErr = safeTruncateAndRedact(fallbackErr, MAX_HOOK_PREVIEW_CHARS);

  if (rule.failClosed) {
    return {
      decision: 'block',
      reason: safeErr,
      record: makeRecord('blocked', safeErr),
    };
  }

  return {
    decision: 'allow',
    reason: safeErr,
    record: makeRecord('error', safeErr),
  };
}

function terminateProcessTree(child: childProcess.ChildProcess): void {
  const pid = child.pid;
  try {
    if (process.platform === 'win32') {
      if (typeof pid === 'number' && pid > 0) {
        childProcess.execFile(
          'taskkill',
          ['/pid', String(pid), '/T', '/F'],
          { windowsHide: true },
          (err) => {
            if (err) {
              try {
                child.kill();
              } catch {
                // Ignore fallback kill errors
              }
            }
          },
        );
      } else {
        child.kill();
      }
    } else if (typeof pid === 'number' && pid > 0) {
      try {
        process.kill(-pid, 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
    } else {
      child.kill('SIGKILL');
    }
  } catch {
    // Ignore termination errors
  }
}

function buildHookEnvironment(params: ExecuteUserHookParams): NodeJS.ProcessEnv {
  const { rule, payload, envOverrides } = params;
  const toolName =
    payload.hook_event_name === 'PreToolUse' || payload.hook_event_name === 'PostToolUse'
      ? payload.canonical_tool_name
      : undefined;
  const filePath =
    payload.hook_event_name === 'PreToolUse' || payload.hook_event_name === 'PostToolUse'
      ? payload.file_path
      : undefined;

  return {
    ...stripSensitiveChildEnv(process.env),
    ...(sanitizeHookEnv(rule.env) ?? {}),
    ...(sanitizeHookEnv(envOverrides) ?? {}),
    CI: 'true',
    TERM: 'dumb',
    FORCE_COLOR: '0',
    HARNI_HOOK_EVENT: payload.hook_event_name,
    HARNI_SESSION_ID: payload.session_id,
    HARNI_TASK_ID: payload.task_id,
    HARNI_PROJECT_DIR: payload.cwd,
    HARNI_MAIN_WORKSPACE_DIR: payload.main_workspace_root,
    HARNI_MODE: payload.mode,
    ...(toolName ? { HARNI_TOOL_NAME: toolName } : {}),
    ...(filePath ? { HARNI_FILE_PATH: filePath } : {}),
  };
}

export async function executeUserHook(
  params: ExecuteUserHookParams,
): Promise<HookCommandRunResult> {
  const startMs = Date.now();
  const { rule, payload, cwd } = params;
  const toolName =
    payload.hook_event_name === 'PreToolUse' || payload.hook_event_name === 'PostToolUse'
      ? payload.canonical_tool_name
      : undefined;

  if (params.signal?.aborted) {
    return parseHookCommandOutput({
      rule,
      event: payload.hook_event_name,
      exitCode: null,
      stdout: '',
      stderr: '',
      timedOut: false,
      durationMs: Date.now() - startMs,
      spawnError: 'Hook execution aborted.',
      sessionId: payload.session_id,
      taskId: payload.task_id,
      toolName,
    });
  }

  const env = buildHookEnvironment(params);
  const stdinJson = `${JSON.stringify(payload)}\n`;

  // Optional OS sandbox execution (fail-closed by default when runInOsSandbox is enabled)
  if (params.runInOsSandbox) {
    const effectiveSandboxConfig: NormalizedOsSandboxConfig = {
      ...(params.osSandboxConfig ?? createDefaultOsSandboxConfig()),
      enabled: true,
    };
    try {
      const res = await executeSandboxedCommand({
        command: rule.command,
        workspaceRoot: cwd,
        mainWorkspaceRoot: payload.main_workspace_root,
        cwd,
        config: effectiveSandboxConfig,
        env,
        stdinData: stdinJson,
        timeoutMs: rule.timeoutMs,
        maxTotalTimeoutMs: rule.timeoutMs + 2_000,
        maxOutputBytes: MAX_HOOK_STREAM_BYTES,
        signal: params.signal,
      });

      if (res.sandboxed) {
        return parseHookCommandOutput({
          rule,
          event: payload.hook_event_name,
          exitCode: res.exitCode,
          stdout: res.stdout ?? res.output ?? '',
          stderr: res.stderr ?? '',
          timedOut: Boolean(res.timedOut),
          durationMs: Date.now() - startMs,
          sessionId: payload.session_id,
          taskId: payload.task_id,
          toolName,
        });
      }
      // Only fall back to unsandboxed execution when onUnavailable='unsandboxed' was explicitly set.
    } catch (err: unknown) {
      const msg = err instanceof OsSandboxError ? err.message : err instanceof Error ? err.message : String(err);
      return parseHookCommandOutput({
        rule,
        event: payload.hook_event_name,
        exitCode: null,
        stdout: '',
        stderr: '',
        timedOut: false,
        durationMs: Date.now() - startMs,
        spawnError: msg,
        sessionId: payload.session_id,
        taskId: payload.task_id,
        toolName,
      });
    }
  }

  return await new Promise<HookCommandRunResult>((resolve) => {
    let stdout = '';
    let stderr = '';
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let timedOut = false;
    let spawnError: string | undefined;
    let settled = false;
    const stdoutDecoder = new StringDecoder('utf8');
    const stderrDecoder = new StringDecoder('utf8');

    let forceFinalizeTimer: NodeJS.Timeout | null = null;
    const scheduleForcedFinalize = () => {
      if (settled || forceFinalizeTimer) return;
      forceFinalizeTimer = setTimeout(() => {
        finalize(null);
      }, 1_000);
      forceFinalizeTimer.unref?.();
    };

    const finalize = (exitCode: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (forceFinalizeTimer) {
        clearTimeout(forceFinalizeTimer);
        forceFinalizeTimer = null;
      }
      params.signal?.removeEventListener('abort', onAbort);
      if (stdoutBytes < MAX_HOOK_STREAM_BYTES) {
        stdout += stdoutDecoder.end();
      }
      if (stderrBytes < MAX_HOOK_STREAM_BYTES) {
        stderr += stderrDecoder.end();
      }
      resolve(
        parseHookCommandOutput({
          rule,
          event: payload.hook_event_name,
          exitCode,
          stdout,
          stderr,
          timedOut,
          durationMs: Date.now() - startMs,
          spawnError,
          sessionId: payload.session_id,
          taskId: payload.task_id,
          toolName,
        }),
      );
    };

    let child: childProcess.ChildProcess;
    try {
      child = childProcess.spawn(rule.command, [], {
        cwd,
        env,
        shell: true,
        detached: process.platform !== 'win32',
        windowsHide: true,
      });
    } catch (err: unknown) {
      spawnError = err instanceof Error ? err.message : String(err);
      resolve(
        parseHookCommandOutput({
          rule,
          event: payload.hook_event_name,
          exitCode: null,
          stdout: '',
          stderr: '',
          timedOut: false,
          durationMs: Date.now() - startMs,
          spawnError,
          sessionId: payload.session_id,
          taskId: payload.task_id,
          toolName,
        }),
      );
      return;
    }

    const timer = setTimeout(() => {
      timedOut = true;
      terminateProcessTree(child);
      scheduleForcedFinalize();
    }, rule.timeoutMs);

    const onAbort = () => {
      spawnError = 'Hook execution aborted.';
      terminateProcessTree(child);
      scheduleForcedFinalize();
    };

    if (params.signal) {
      if (params.signal.aborted) {
        onAbort();
      } else {
        params.signal.addEventListener('abort', onAbort, { once: true });
      }
    }

    child.stdout?.on('data', (chunk: Buffer | string) => {
      if (stdoutBytes >= MAX_HOOK_STREAM_BYTES) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
      const remaining = MAX_HOOK_STREAM_BYTES - stdoutBytes;
      const slice = buf.length > remaining ? buf.subarray(0, remaining) : buf;
      stdout += stdoutDecoder.write(slice);
      stdoutBytes += slice.length;
    });

    child.stderr?.on('data', (chunk: Buffer | string) => {
      if (stderrBytes >= MAX_HOOK_STREAM_BYTES) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
      const remaining = MAX_HOOK_STREAM_BYTES - stderrBytes;
      const slice = buf.length > remaining ? buf.subarray(0, remaining) : buf;
      stderr += stderrDecoder.write(slice);
      stderrBytes += slice.length;
    });

    child.on('error', (err: Error) => {
      spawnError = err.message;
      finalize(null);
    });

    child.on('close', (code) => {
      finalize(code);
    });

    try {
      child.stdin?.on('error', () => {
        // Ignore EPIPE when hook script exits without reading stdin
      });
      child.stdin?.write(stdinJson);
      child.stdin?.end();
    } catch {
      // Ignore stdin write/close errors
    }
  });
}
