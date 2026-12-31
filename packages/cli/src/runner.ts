import { spawn } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  AgentCoreEngine,
  AutomationDaemon,
  AutomationService,
  DEFAULT_VERIFICATION_STAGES,
  SqliteAutomationStore,
  detectOsSandboxCapabilities,
  getDefaultAutomationDbPath,
  getDefaultDaemonLogFilePath,
  getDefaultDaemonStateFilePath,
  inspectWorkspaceHooks,
  MemoryService,
  VerificationRunner,
  type BaseLLMProvider,
  type DispatchEventResultItem,
} from '@harni/agent-core';
import {
  normalizeOsSandboxConfig,
  normalizeUserHooksConfig,
  type AgentStatus,
  type AppLocale,
  type AutomationDaemonStatus,
  type AutomationInboundEvent,
  type OsSandboxConfig,
  type OsSandboxStatusResponse,
  type TaskUsageBreakdown,
  type ThinkingDepth,
  type TokenUsage,
  type ToolCallRequest,
  type UserAgentMode,
  type UserHooksConfig,
  type UserHooksStatusResponse,
  type VerificationReport,
  type VerificationStageName,
} from '@harni/types';
import type {
  ParsedDaemonLogsOptions,
  ParsedDaemonStartOptions,
  ParsedDaemonStatusOptions,
  ParsedDaemonStopOptions,
  ParsedTriggerOptions,
} from './args.js';
import {
  createCliAutomationCredentialResolver,
  resolveProviderRuntimeConfig,
  type ResolvedProviderRuntimeConfig,
} from './credentials.js';
import { CLI_EXIT_CODES, CliUsageError, type CliExitCode } from './exitCodes.js';
import type { CliOutputFormatter } from './formatter.js';

export interface ApprovalDecision {
  approved: boolean;
  feedback?: string;
}

export type ApprovalPrompter = (
  request: ToolCallRequest,
  signal?: AbortSignal,
) => Promise<ApprovalDecision>;

export interface HeadlessExecOptions {
  prompt: string;
  workspaceRoot: string;
  mode?: UserAgentMode;
  provider?: string;
  model?: string;
  apiKey?: string;
  baseURL?: string;
  thinkingDepth?: ThinkingDepth;
  locale?: AppLocale;
  localOnly?: boolean;
  autoApprove?: boolean;
  writablePaths?: string[];
  readonlyPaths?: string[];
  autoTest?: boolean;
  testCommand?: string;
  maxTestRetries?: number;
  checkpoint?: boolean;
  worktree?: boolean;
  memoryEnabled?: boolean;
  memoryDbPath?: string;
  subagents?: boolean;
  strictOrchestration?: boolean;
  maxTurns?: number;
  timeoutSeconds?: number;
  contextWindow?: number;
  contextFiles?: string[];
  dbPath?: string;
  noDbCredentials?: boolean;
  noDotenv?: boolean;
  osSandboxConfig?: Partial<OsSandboxConfig>;
  userHooksConfig?: Partial<UserHooksConfig>;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  formatter?: CliOutputFormatter;
  promptForApproval?: ApprovalPrompter;
  customProvider?: BaseLLMProvider;
  executeTerminalCommand?: (
    command: string,
    cwd?: string,
    onData?: (data: string) => void,
  ) => Promise<{ exitCode: number; output: string }>;
}

export type HeadlessExecOutcome =
  | 'completed'
  | 'error'
  | 'max_turns'
  | 'verification_failed'
  | 'timeout'
  | 'cancelled';

export interface HeadlessExecResult {
  ok: boolean;
  outcome: HeadlessExecOutcome;
  exitCode: CliExitCode;
  sessionId: string;
  taskId?: string;
  provider: string;
  model: string;
  status: AgentStatus;
  text: string;
  turns: number;
  maxTurns: number;
  durationMs: number;
  tokenUsage: TokenUsage;
  usageBreakdown?: TaskUsageBreakdown;
  verificationReport?: VerificationReport;
  error?: string;
}

export interface HeadlessVerifyOptions {
  workspaceRoot: string;
  stages?: VerificationStageName[];
  commands?: Partial<Record<VerificationStageName, string>>;
  failFast?: boolean;
  timeoutSeconds?: number;
  osSandboxConfig?: Partial<OsSandboxConfig>;
  formatter?: CliOutputFormatter;
  executeTerminalCommand?: (
    command: string,
    cwd?: string,
    onData?: (data: string) => void,
  ) => Promise<{ exitCode: number; output: string }>;
}

export interface HeadlessVerifyResult {
  ok: boolean;
  exitCode: CliExitCode;
  report: VerificationReport;
}

const DEFAULT_HEADLESS_DENY_FEEDBACK =
  'Tool execution requires approval in headless mode. Re-run with --yes (-y) to auto-approve tool execution.';

const DEFAULT_HEADLESS_QUESTION_ANSWER =
  'Running in non-interactive headless mode; proceed with best judgment.';

function assertValidWorkspaceDirectory(workspaceRoot: string): string {
  const resolved = path.resolve(workspaceRoot);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolved);
  } catch {
    throw new CliUsageError(`Workspace directory does not exist: '${resolved}'`);
  }
  if (!stat.isDirectory()) {
    throw new CliUsageError(`Workspace path is not a directory: '${resolved}'`);
  }
  return resolved;
}

function extractFinalAssistantText(
  messages: Array<{ role: string; content: string; id: string }>,
): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]!;
    if (msg.role === 'assistant' && msg.content.trim().length > 0) {
      return msg.content;
    }
  }
  return '';
}

export async function runHeadlessExec(
  options: HeadlessExecOptions,
): Promise<HeadlessExecResult> {
  const startTime = Date.now();
  const workspaceRoot = assertValidWorkspaceDirectory(options.workspaceRoot);

  if (!options.prompt || !options.prompt.trim()) {
    throw new CliUsageError('Prompt cannot be empty.');
  }

  const resolvedConfig: ResolvedProviderRuntimeConfig | undefined = options.customProvider
    ? undefined
    : resolveProviderRuntimeConfig({
        workspaceRoot,
        provider: options.provider,
        model: options.model,
        apiKey: options.apiKey,
        baseURL: options.baseURL,
        thinkingDepth: options.thinkingDepth,
        localOnly: options.localOnly,
        dbPath: options.dbPath,
        noDbCredentials: options.noDbCredentials,
        noDotenv: options.noDotenv,
        env: options.env,
      });

  const providerName =
    resolvedConfig?.provider ??
    options.provider ??
    options.customProvider?.providerType ??
    'custom';
  const modelName =
    resolvedConfig?.model ??
    options.model ??
    options.customProvider?.getModel() ??
    '';
  const mode: UserAgentMode = options.mode ?? 'code';
  const maxTurns = options.maxTurns ?? 30;
  const timeoutSeconds = options.timeoutSeconds ?? 600;
  const autoApprove = Boolean(options.autoApprove);
  const subagentsEnabled = Boolean(options.subagents || options.strictOrchestration);
  const sessionId = `cli_${crypto.randomUUID()}`;
  const formatter = options.formatter;

  let ownedMemoryService: MemoryService | undefined;
  if (options.memoryEnabled) {
    ownedMemoryService = new MemoryService({
      ...(options.memoryDbPath ? { dbPath: path.resolve(options.memoryDbPath) } : {}),
    });
  }

  const engine = new AgentCoreEngine({
    workspaceRoot,
    defaultProvider: providerName,
    defaultModel: modelName || undefined,
    locale: options.locale,
    apiKey: resolvedConfig?.apiKey,
    baseURL: resolvedConfig?.baseURL,
    executeTerminalCommand: options.executeTerminalCommand,
    mcpEnabled: false,
    subagentsEnabled,
    strictOrchestration: Boolean(options.strictOrchestration),
    autoTestEnabled: Boolean(options.autoTest),
    testCommand: options.testCommand,
    maxTestRetries: options.maxTestRetries ?? 3,
    gitCheckpointEnabled: Boolean(options.checkpoint),
    worktreeIsolationEnabled: Boolean(options.worktree),
    experienceLearningEnabled: Boolean(options.memoryEnabled),
    memoryService: ownedMemoryService,
    localOnlyMode: Boolean(resolvedConfig?.localOnlyMode ?? options.localOnly),
    osSandboxConfig: options.osSandboxConfig,
    userHooksConfig: options.userHooksConfig,
  });
  engine.autoApprove = autoApprove;

  const pendingApprovalQueue: ToolCallRequest[] = [];
  const handledApprovalIds = new Set<string>();
  let approvalInFlight = false;
  let lastError: string | undefined;
  let timedOut = false;
  let cancelledBySignal = false;
  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;

  const cancelAbortController = new AbortController();

  const drainPendingApproval = async (): Promise<void> => {
    if (approvalInFlight || cancelAbortController.signal.aborted) {
      return;
    }
    const activeId = engine.getPendingApprovalToolCallId(sessionId);
    if (!activeId || handledApprovalIds.has(activeId)) {
      return;
    }

    const queuedTarget = pendingApprovalQueue.find((req) => req.id === activeId);
    const target: ToolCallRequest = queuedTarget ?? {
      id: activeId,
      name: 'unknown',
      arguments: {},
      requiresApproval: true,
    };

    approvalInFlight = true;
    try {
      let decision: ApprovalDecision;
      if (options.promptForApproval) {
        try {
          decision = await options.promptForApproval(target, cancelAbortController.signal);
        } catch {
          decision = {
            approved: false,
            feedback: autoApprove
              ? 'Tool requires explicit approval requested by a PreToolUse hook, which cannot be granted in non-interactive mode.'
              : DEFAULT_HEADLESS_DENY_FEEDBACK,
          };
        }
      } else {
        decision = {
          approved: false,
          feedback: autoApprove
            ? 'Tool requires explicit approval requested by a PreToolUse hook, which cannot be granted in non-interactive mode.'
            : DEFAULT_HEADLESS_DENY_FEEDBACK,
        };
      }

      if (cancelAbortController.signal.aborted) {
        return;
      }

      const applied = engine.handleApproval(
        target.id,
        decision.approved,
        decision.feedback,
        sessionId,
      );
      if (applied) {
        handledApprovalIds.add(target.id);
        formatter?.onApprovalDecision({
          toolCallId: target.id,
          name: target.name,
          approved: decision.approved,
          feedback: decision.feedback,
        });
      }
    } finally {
      approvalInFlight = false;
      const nextActiveId = engine.getPendingApprovalToolCallId(sessionId);
      if (
        nextActiveId &&
        !handledApprovalIds.has(nextActiveId) &&
        !cancelAbortController.signal.aborted
      ) {
        queueMicrotask(() => {
          void drainPendingApproval();
        });
      }
    }
  };

  engine.on('chat:token', (ev) => {
    if (ev.sessionId && ev.sessionId !== sessionId) return;
    formatter?.onToken(ev.text);
  });

  engine.on('chat:thinking', (ev) => {
    if (ev.sessionId && ev.sessionId !== sessionId) return;
    formatter?.onThinking(ev.thought);
  });

  engine.on('tool:request', (ev) => {
    if (ev.sessionId && ev.sessionId !== sessionId) return;
    if (ev.requiresApproval) {
      const existingIdx = pendingApprovalQueue.findIndex((r) => r.id === ev.id);
      if (existingIdx !== -1) {
        pendingApprovalQueue[existingIdx] = ev;
      } else {
        pendingApprovalQueue.push(ev);
      }
    }
    formatter?.onToolRequest(ev);
  });

  engine.on('tool:result', (ev) => {
    if (ev.sessionId && ev.sessionId !== sessionId) return;
    const idx = pendingApprovalQueue.findIndex((r) => r.id === ev.toolCallId);
    if (idx !== -1) {
      pendingApprovalQueue.splice(idx, 1);
    }
    formatter?.onToolResult(ev);
  });

  engine.on('file:diff', (ev) => {
    if (ev.sessionId && ev.sessionId !== sessionId) return;
    formatter?.onFileDiff(ev);
  });

  engine.on('test:result', (ev) => {
    if (ev.sessionId && ev.sessionId !== sessionId) return;
    formatter?.onTestResult({
      passed: ev.passed,
      command: ev.command,
      exitCode: ev.exitCode,
      retries: ev.retries,
      durationMs: ev.durationMs,
    });
  });

  engine.on('hook:executed', (ev) => {
    if (ev.sessionId && ev.sessionId !== sessionId) return;
    formatter?.onHookExecuted(ev);
  });

  engine.on('task:status', (ev) => {
    if (ev.sessionId && ev.sessionId !== sessionId) return;
    formatter?.onStatus(ev.status, ev.taskId);
    if (ev.status === 'waiting_approval') {
      queueMicrotask(() => {
        void drainPendingApproval();
      });
    }
  });

  engine.on('question:ask', (ev) => {
    if (ev.sessionId && ev.sessionId !== sessionId) return;
    const targetSessionId = ev.sessionId || sessionId;
    formatter?.onQuestionAutoAnswered({
      toolCallId: ev.toolCallId,
      question: ev.question,
      answer: DEFAULT_HEADLESS_QUESTION_ANSWER,
    });
    queueMicrotask(() => {
      engine.handleAnswerQuestion(
        ev.toolCallId,
        [],
        DEFAULT_HEADLESS_QUESTION_ANSWER,
        targetSessionId,
      );
    });
  });

  engine.on('error', (ev) => {
    if (ev.sessionId && ev.sessionId !== sessionId) return;
    lastError = ev.message;
    formatter?.onError(ev.message, ev.code);
  });

  const onExternalAbort = () => {
    cancelledBySignal = true;
    cancelAbortController.abort();
    engine.cancelTask(sessionId);
  };

  if (options.signal) {
    if (options.signal.aborted) {
      onExternalAbort();
    } else {
      options.signal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  if (timeoutSeconds > 0 && !cancelledBySignal) {
    const timeoutMs = Math.max(1, Math.round(timeoutSeconds * 1000));
    timeoutHandle = setTimeout(() => {
      timedOut = true;
      cancelAbortController.abort();
      engine.cancelTask(sessionId);
    }, timeoutMs);
    timeoutHandle.unref?.();
  }

  let caughtError: string | undefined;
  let taskState: ReturnType<AgentCoreEngine['getTaskState']> = null;

  try {
    formatter?.onExecStart({
      sessionId,
      workspaceRoot,
      mode,
      provider: providerName,
      model: modelName || undefined,
    });

    if (!cancelledBySignal) {
      await engine.startTask(options.prompt, {
        sessionId,
        mode,
        locale: options.locale,
        provider: providerName,
        model: modelName || undefined,
        apiKey: resolvedConfig?.apiKey,
        baseURL: resolvedConfig?.baseURL,
        autoApprove,
        thinkingDepth: options.thinkingDepth,
        contextFiles: options.contextFiles,
        customProvider: options.customProvider,
        workspaceRoot,
        anthropicOAuth: resolvedConfig?.anthropicOAuth,
        openaiOAuth: resolvedConfig?.openaiOAuth,
        openaiAccountId: resolvedConfig?.openaiAccountId,
        maxTurns,
        autoTest: Boolean(options.autoTest),
        testCommand: options.testCommand,
        maxTestRetries: options.maxTestRetries ?? 3,
        enableCheckpoint: Boolean(options.checkpoint),
        enableWorktree: Boolean(options.worktree),
        subagentsEnabled,
        modelTierMap: resolvedConfig?.modelTierMap,
        strictOrchestration: Boolean(options.strictOrchestration),
        writablePaths: options.writablePaths,
        readonlyPaths: options.readonlyPaths,
        contextWindow: options.contextWindow,
      });
    }
  } catch (err: unknown) {
    caughtError = err instanceof Error ? err.message : String(err);
    lastError = caughtError;
  } finally {
    if (timeoutHandle) {
      clearTimeout(timeoutHandle);
    }
    options.signal?.removeEventListener('abort', onExternalAbort);
    cancelAbortController.abort();
    const snapshot = engine.getTaskState(sessionId);
    taskState = snapshot ? { ...snapshot, messages: [...snapshot.messages] } : null;
    await engine.dispose().catch(() => {});
    try {
      ownedMemoryService?.close();
    } catch {
      // Ignore close errors
    }
  }

  const hitMaxTurns = Boolean(
    taskState?.messages.some((m) => m.id.startsWith('msg_limit_')),
  );
  const verificationReport = taskState?.autoTestStatus?.verificationReport;

  let outcome: HeadlessExecOutcome;
  let exitCode: CliExitCode;
  let errorMessage = caughtError ?? lastError;

  if (cancelledBySignal) {
    outcome = 'cancelled';
    exitCode = CLI_EXIT_CODES.CANCELLED;
    errorMessage = errorMessage ?? 'Task cancelled by signal.';
  } else if (timedOut) {
    outcome = 'timeout';
    exitCode = CLI_EXIT_CODES.TIMEOUT;
    errorMessage = errorMessage ?? `Task timed out after ${timeoutSeconds}s.`;
  } else if (caughtError || taskState?.status === 'error') {
    outcome = 'error';
    exitCode = CLI_EXIT_CODES.ERROR;
    errorMessage = errorMessage ?? 'Task failed with an unknown error.';
  } else if (taskState?.autoTestStatus?.passed === false) {
    outcome = 'verification_failed';
    exitCode = CLI_EXIT_CODES.VERIFICATION_FAILED;
    errorMessage =
      taskState.autoTestStatus.lastError ??
      errorMessage ??
      'Verification / auto-test gate failed.';
  } else if (hitMaxTurns) {
    outcome = 'max_turns';
    exitCode = CLI_EXIT_CODES.MAX_TURNS;
    errorMessage = `Reached --max-turns limit (${maxTurns}) before task completed.`;
  } else if (taskState?.status === 'cancelled') {
    outcome = 'cancelled';
    exitCode = CLI_EXIT_CODES.CANCELLED;
    errorMessage = errorMessage ?? 'Task cancelled.';
  } else {
    outcome = 'completed';
    exitCode = CLI_EXIT_CODES.SUCCESS;
    errorMessage = undefined;
  }

  const result: HeadlessExecResult = {
    ok: exitCode === CLI_EXIT_CODES.SUCCESS,
    outcome,
    exitCode,
    sessionId,
    taskId: taskState?.id,
    provider: taskState?.provider ?? providerName,
    model: taskState?.model ?? modelName,
    status: taskState?.status ?? (cancelledBySignal || timedOut ? 'cancelled' : 'error'),
    text: taskState ? extractFinalAssistantText(taskState.messages) : '',
    turns: taskState?.currentTurn ?? 0,
    maxTurns: taskState?.maxTurns ?? maxTurns,
    durationMs: Date.now() - startTime,
    tokenUsage: taskState?.tokenUsage ?? {
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
    },
    ...(taskState?.usageBreakdown ? { usageBreakdown: taskState.usageBreakdown } : {}),
    ...(verificationReport ? { verificationReport } : {}),
    ...(errorMessage ? { error: errorMessage } : {}),
  };

  formatter?.onExecComplete(result);
  return result;
}

export async function runHeadlessVerify(
  options: HeadlessVerifyOptions,
): Promise<HeadlessVerifyResult> {
  const workspaceRoot = assertValidWorkspaceDirectory(options.workspaceRoot);
  const stages =
    options.stages && options.stages.length > 0
      ? options.stages
      : [...DEFAULT_VERIFICATION_STAGES];
  const timeoutMs = Math.max(1, Math.round((options.timeoutSeconds ?? 120) * 1000));
  const formatter = options.formatter;

  formatter?.onVerifyStart({ workspaceRoot, stages });

  const report = await VerificationRunner.runPipeline({
    workspaceRoot,
    stages,
    commands: options.commands,
    failFast: options.failFast ?? true,
    timeoutMs,
    osSandboxConfig: options.osSandboxConfig
      ? normalizeOsSandboxConfig(options.osSandboxConfig)
      : undefined,
    executeTerminalCommand: options.executeTerminalCommand,
    onStageStart: (stage, command) => {
      formatter?.onVerifyStageStart(stage, command);
    },
    onStageComplete: (stageResult) => {
      formatter?.onVerifyStageComplete(stageResult);
    },
  });

  const result: HeadlessVerifyResult = {
    ok: report.passed,
    exitCode: report.passed ? CLI_EXIT_CODES.SUCCESS : CLI_EXIT_CODES.VERIFICATION_FAILED,
    report,
  };

  formatter?.onVerifyComplete(result);
  return result;
}

export function runSandboxStatus(
  config?: Partial<OsSandboxConfig>,
): OsSandboxStatusResponse {
  const normalized = normalizeOsSandboxConfig(config);
  return {
    config: normalized,
    capabilities: detectOsSandboxCapabilities(normalized),
  };
}

export function runHooksStatus(
  workspaceRoot: string,
  config?: Partial<UserHooksConfig>,
): UserHooksStatusResponse {
  const resolvedRoot = assertValidWorkspaceDirectory(workspaceRoot);
  const normalized = normalizeUserHooksConfig(config);
  return {
    pluginEnabled: normalized.enabled,
    config: normalized,
    workspaceHooks: inspectWorkspaceHooks(resolvedRoot, normalized.defaultTimeoutMs),
    recentExecutions: [],
  };
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return code === 'EPERM';
  }
}

function readDaemonStateFile(stateFilePath: string): AutomationDaemonStatus | null {
  try {
    if (!fs.existsSync(stateFilePath)) return null;
    const raw = fs.readFileSync(stateFilePath, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as AutomationDaemonStatus;
  } catch {
    return null;
  }
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function resolveCliBinPath(): string {
  const siblingBin = path.resolve(__dirname, 'bin.js');
  if (fs.existsSync(siblingBin)) return siblingBin;
  const distBin = path.resolve(__dirname, '../dist/bin.js');
  if (fs.existsSync(distBin)) return distBin;
  return siblingBin;
}

export async function runDaemonForeground(
  options: ParsedDaemonStartOptions,
  deps: {
    env?: NodeJS.ProcessEnv;
    signal?: AbortSignal;
    customProvider?: BaseLLMProvider;
    onStarted?: (status: AutomationDaemonStatus) => void;
  } = {},
): Promise<AutomationDaemonStatus> {
  const workspaceRoot = assertValidWorkspaceDirectory(options.cwd);
  const dbPath = path.resolve(options.dbPath ?? getDefaultAutomationDbPath());
  const stateFilePath = path.resolve(options.pidFile ?? getDefaultDaemonStateFilePath());
  const logFilePath = path.resolve(options.logFile ?? getDefaultDaemonLogFilePath());

  const daemon = new AutomationDaemon({
    workspaceRoot,
    dbPath,
    stateFilePath,
    logFilePath,
    ...(options.port !== undefined ? { httpPort: options.port } : {}),
    disableHttp: options.noHttp,
    ...(options.host ? { httpBindHost: options.host } : {}),
    watchFiles: options.watchFiles,
    pollGitIntervalMs: options.pollGitMs,
    localOnlyMode: options.localOnly,
    credentialResolver: createCliAutomationCredentialResolver({
      dbPath,
      noDbCredentials: options.noDbCredentials,
      noDotenv: options.noDotenv,
      env: deps.env,
    }),
    customProvider: deps.customProvider,
  });

  const startedStatus = await daemon.start();
  deps.onStarted?.(startedStatus);

  await new Promise<void>((resolve) => {
    if (deps.signal?.aborted) {
      resolve();
      return;
    }
    let settled = false;
    // Keep the Node.js event loop alive even when HTTP listener and watchers are inactive
    const keepAlive = setInterval(() => {}, 60_000);
    const done = () => {
      if (settled) return;
      settled = true;
      clearInterval(keepAlive);
      deps.signal?.removeEventListener('abort', done);
      process.off('SIGINT', done);
      process.off('SIGTERM', done);
      resolve();
    };
    deps.signal?.addEventListener('abort', done, { once: true });
    if (!deps.signal) {
      process.once('SIGINT', done);
      process.once('SIGTERM', done);
    }
  });

  return daemon.stop();
}

export async function runDaemonDetached(
  options: ParsedDaemonStartOptions,
  deps: { env?: NodeJS.ProcessEnv } = {},
): Promise<AutomationDaemonStatus> {
  const workspaceRoot = assertValidWorkspaceDirectory(options.cwd);
  const dbPath = path.resolve(options.dbPath ?? getDefaultAutomationDbPath());
  const stateFilePath = path.resolve(options.pidFile ?? getDefaultDaemonStateFilePath());
  const logFilePath = path.resolve(options.logFile ?? getDefaultDaemonLogFilePath());

  const existing = readDaemonStateFile(stateFilePath);
  if (existing?.running && existing.pid && isPidAlive(existing.pid)) {
    return existing;
  }

  const binPath = resolveCliBinPath();
  if (!fs.existsSync(binPath)) {
    throw new CliUsageError(
      `CLI binary not found at '${binPath}'. Build @harni/cli first or pass --foreground.`,
    );
  }

  const childArgs: string[] = [
    binPath,
    'daemon',
    'start',
    '--foreground',
    '--cwd',
    workspaceRoot,
    '--db-path',
    dbPath,
    '--pid-file',
    stateFilePath,
    '--log-file',
    logFilePath,
    '--poll-git-ms',
    String(options.pollGitMs),
  ];
  if (options.port !== undefined) {
    childArgs.push('--port', String(options.port));
  }
  if (options.host) {
    childArgs.push('--host', options.host);
  }
  if (options.noHttp) {
    childArgs.push('--no-http');
  }
  if (!options.watchFiles) {
    childArgs.push('--no-watch-files');
  }
  if (options.localOnly) {
    childArgs.push('--local-only');
  }
  if (options.noDbCredentials) {
    childArgs.push('--no-db-credentials');
  }
  if (options.noDotenv) {
    childArgs.push('--no-dotenv');
  }

  const child = spawn(process.execPath, childArgs, {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env: deps.env ?? process.env,
  });
  child.unref();

  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    const state = readDaemonStateFile(stateFilePath);
    if (state && state.running && state.pid === child.pid) {
      return state;
    }
    if (child.exitCode !== null) {
      break;
    }
    await sleepMs(100);
  }

  return (
    readDaemonStateFile(stateFilePath) ?? {
      running: child.pid !== undefined && isPidAlive(child.pid),
      ...(child.pid !== undefined ? { pid: child.pid } : {}),
      workspaceRoot,
      dbPath,
      logPath: logFilePath,
      stateFilePath,
      armedAutomations: 0,
      watchedWorkspaces: [],
      stats: {
        triggersReceived: 0,
        runsExecuted: 0,
        runsSkippedByGate: 0,
        triggersDeduplicated: 0,
        triggersCooldownSkipped: 0,
        signatureFailures: 0,
        estimatedSavedCostUsd: 0,
      },
      selfHostedNote:
        'Self-hosted local headless daemon running on your own machine/server (no cloud hosting).',
    }
  );
}

export function runDaemonStatus(
  options: ParsedDaemonStatusOptions,
): AutomationDaemonStatus {
  const stateFilePath = path.resolve(options.pidFile ?? getDefaultDaemonStateFilePath());
  const defaultLogPath = getDefaultDaemonLogFilePath();
  const state = readDaemonStateFile(stateFilePath);
  if (!state) {
    return {
      running: false,
      logPath: defaultLogPath,
      stateFilePath,
      armedAutomations: 0,
      watchedWorkspaces: [],
      stats: {
        triggersReceived: 0,
        runsExecuted: 0,
        runsSkippedByGate: 0,
        triggersDeduplicated: 0,
        triggersCooldownSkipped: 0,
        signatureFailures: 0,
        estimatedSavedCostUsd: 0,
      },
      selfHostedNote:
        'Self-hosted local headless daemon running on your own machine/server (no cloud hosting).',
    };
  }

  const alive = Boolean(state.running && state.pid && isPidAlive(state.pid));
  return {
    ...state,
    running: alive,
    ...(alive && state.pid ? { pid: state.pid } : { pid: undefined }),
    stateFilePath,
    logPath: state.logPath || defaultLogPath,
  };
}

export async function runDaemonStop(
  options: ParsedDaemonStopOptions,
): Promise<{
  stopped: boolean;
  alreadyStopped: boolean;
  pid?: number;
  status: AutomationDaemonStatus;
}> {
  const stateFilePath = path.resolve(options.pidFile ?? getDefaultDaemonStateFilePath());
  const current = runDaemonStatus({ pidFile: stateFilePath, format: options.format });
  if (!current.running || !current.pid) {
    return {
      stopped: false,
      alreadyStopped: true,
      status: current,
    };
  }

  const targetPid = current.pid;
  try {
    process.kill(targetPid, 'SIGTERM');
  } catch {
    // Process may have exited right before kill
  }

  const deadline = Date.now() + 4000;
  while (Date.now() < deadline && isPidAlive(targetPid)) {
    await sleepMs(100);
  }

  const stillAlive = isPidAlive(targetPid);
  const updatedStatus: AutomationDaemonStatus = {
    ...(readDaemonStateFile(stateFilePath) ?? current),
    running: stillAlive,
    ...(stillAlive ? { pid: targetPid } : { pid: undefined }),
    stateFilePath,
  };

  if (!stillAlive && fs.existsSync(stateFilePath)) {
    try {
      fs.writeFileSync(stateFilePath, `${JSON.stringify(updatedStatus, null, 2)}\n`, 'utf8');
    } catch {
      // ignore
    }
  }

  return {
    stopped: !stillAlive,
    alreadyStopped: false,
    pid: targetPid,
    status: updatedStatus,
  };
}

export function runDaemonLogs(options: ParsedDaemonLogsOptions): {
  logPath: string;
  exists: boolean;
  lines: string[];
} {
  const logPath = path.resolve(options.logFile ?? getDefaultDaemonLogFilePath());
  if (!fs.existsSync(logPath)) {
    return {
      logPath,
      exists: false,
      lines: [],
    };
  }
  const content = fs.readFileSync(logPath, 'utf8');
  const allLines = content.split(/\r?\n/).filter((line) => line.length > 0);
  return {
    logPath,
    exists: true,
    lines: allLines.slice(-options.lines),
  };
}

export async function runHeadlessTrigger(
  options: ParsedTriggerOptions,
  deps: {
    env?: NodeJS.ProcessEnv;
    customProvider?: BaseLLMProvider;
  } = {},
): Promise<{
  ok: boolean;
  event: AutomationInboundEvent;
  results: DispatchEventResultItem[];
}> {
  const workspaceRoot = assertValidWorkspaceDirectory(options.cwd);
  const dbPath = path.resolve(options.dbPath ?? getDefaultAutomationDbPath());

  const engine = new AgentCoreEngine({
    workspaceRoot,
    defaultProvider: 'ollama',
    gitCheckpointEnabled: true,
    autoTestEnabled: false,
    experienceLearningEnabled: false,
  });
  const store = new SqliteAutomationStore({ dbPath });
  const service = new AutomationService({
    engine,
    store,
    credentialResolver: createCliAutomationCredentialResolver({
      dbPath,
      noDbCredentials: options.noDbCredentials,
      noDotenv: options.noDotenv,
      env: deps.env,
    }),
  });
  service.initialize();

  const event: AutomationInboundEvent = {
    kind: options.kind,
    source: options.source ?? 'cli_trigger',
    ...(options.eventId ? { eventId: options.eventId } : {}),
    ...(options.branch ? { branch: options.branch } : {}),
    ...(options.ref ? { ref: options.ref } : {}),
    ...(options.commit ? { commitSha: options.commit } : {}),
    ...(options.beforeSha ? { beforeSha: options.beforeSha } : {}),
    ...(options.files.length > 0 ? { changedFiles: options.files } : {}),
    ...(options.ciStatus ? { ciStatus: options.ciStatus } : {}),
    ...(options.ciWorkflow ? { ciWorkflow: options.ciWorkflow } : {}),
    ...(options.ciJob ? { ciJob: options.ciJob } : {}),
    ...(options.ciRunUrl ? { ciRunUrl: options.ciRunUrl } : {}),
    ...(options.ciErrorSummary ? { ciErrorSummary: options.ciErrorSummary } : {}),
    ...(options.payloadSummary ? { payloadSummary: options.payloadSummary } : {}),
    receivedAt: Date.now(),
  };

  try {
    const results = await service.dispatchEventTrigger(event, {
      automationId: options.automationId,
      workspaceRoot: options.automationId ? undefined : workspaceRoot,
      customProvider: deps.customProvider,
    });
    return { ok: true, event, results };
  } finally {
    service.dispose();
    await engine.dispose().catch(() => {});
    store.close();
  }
}
