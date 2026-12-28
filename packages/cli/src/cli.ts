import * as readline from 'node:readline/promises';
import { Writable } from 'node:stream';
import { redactSecrets, type BaseLLMProvider } from '@harni/agent-core';
import type {
  OsSandboxStatusResponse,
  ToolCallRequest,
  UserHooksStatusResponse,
} from '@harni/types';
import {
  CLI_VERSION,
  detectOutputFormatFromArgv,
  formatHelpText,
  parseCliArgs,
  type OutputFormat,
} from './args.js';
import {
  resolveOsSandboxRuntimeConfig,
  resolveUserHooksRuntimeConfig,
} from './credentials.js';
import { CLI_EXIT_CODES, CliUsageError } from './exitCodes.js';
import { CliOutputFormatter, type WritableLike } from './formatter.js';
import {
  runHeadlessExec,
  runHeadlessVerify,
  runHooksStatus,
  runSandboxStatus,
  type ApprovalPrompter,
} from './runner.js';

export interface CliIo {
  stdin: NodeJS.ReadableStream;
  stdout: WritableLike;
  stderr: WritableLike;
  isStdinTTY: boolean;
  isStderrTTY: boolean;
  cwd: string;
  env: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  customProvider?: BaseLLMProvider;
  executeTerminalCommand?: (
    command: string,
    cwd?: string,
    onData?: (data: string) => void,
  ) => Promise<{ exitCode: number; output: string }>;
}

async function readAllStdin(stdin: NodeJS.ReadableStream): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stdin) {
    if (typeof chunk === 'string') {
      chunks.push(Buffer.from(chunk, 'utf8'));
    } else if (Buffer.isBuffer(chunk)) {
      chunks.push(chunk);
    } else {
      chunks.push(Buffer.from(chunk as Uint8Array));
    }
  }
  return Buffer.concat(chunks).toString('utf8');
}

function createInteractiveApprovalPrompter(
  stdin: NodeJS.ReadableStream,
  stderr: WritableLike,
): ApprovalPrompter {
  return async (request: ToolCallRequest, signal?: AbortSignal) => {
    const stderrStream = new Writable({
      write(chunk: Buffer | string, _encoding, callback) {
        stderr.write(typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
        callback();
      },
    });
    const rl = readline.createInterface({
      input: stdin,
      output: stderrStream,
      terminal: true,
    });
    const argsPreview = redactSecrets(
      JSON.stringify(request.arguments ?? {}),
    ).text.slice(0, 200);
    const question = `[approval] Allow tool '${request.name}' (${argsPreview})? [y/N] `;
    try {
      const answer = signal
        ? await rl.question(question, { signal })
        : await rl.question(question);
      const normalized = answer.trim().toLowerCase();
      if (normalized === 'y' || normalized === 'yes') {
        return { approved: true };
      }
      return {
        approved: false,
        feedback: 'Denied by user in interactive terminal.',
      };
    } catch {
      return {
        approved: false,
        feedback: 'Approval prompt aborted.',
      };
    } finally {
      rl.close();
      stderrStream.end();
    }
  };
}

function formatSandboxStatusText(status: OsSandboxStatusResponse): string {
  const { capabilities, config } = status;
  const lines = [
    'Harni OS Sandbox Status',
    `  platform: ${capabilities.platform}`,
    `  supported: ${capabilities.supported}`,
    `  backend: ${capabilities.backend}`,
    `  binaryPath: ${capabilities.binaryPath ?? '(none)'}`,
    `  networkAllowlistSupported: ${capabilities.networkAllowlistSupported}`,
    `  enabled: ${config.enabled}`,
    `  networkMode: ${config.networkMode}`,
    `  onUnavailable: ${config.onUnavailable}`,
  ];
  if (capabilities.unavailableReason) {
    lines.push(`  unavailableReason: ${capabilities.unavailableReason}`);
  }
  return lines.join('\n');
}

function formatHooksStatusText(status: UserHooksStatusResponse): string {
  const { config, workspaceHooks } = status;
  const lines = [
    'Harni User Lifecycle Hooks Status',
    `  enabled: ${config.enabled}`,
    `  allowWorkspaceHooks: ${config.allowWorkspaceHooks}`,
    `  runInOsSandbox: ${config.runInOsSandbox}`,
    `  defaultTimeoutMs: ${config.defaultTimeoutMs}`,
    `  maxStopContinuations: ${config.maxStopContinuations}`,
    `  configuredRules: ${config.hooks.length}`,
    `  detectedWorkspaceFiles: ${workspaceHooks.detectedFiles.length > 0 ? workspaceHooks.detectedFiles.join(', ') : '(none)'}`,
    `  workspaceRulesDetected: ${workspaceHooks.loadedCount}`,
  ];
  if (workspaceHooks.errors.length > 0) {
    lines.push(`  workspaceErrors: ${workspaceHooks.errors.join(' | ')}`);
  }
  return lines.join('\n');
}

function writeCliError(
  format: OutputFormat,
  stdout: WritableLike,
  stderr: WritableLike,
  exitCode: number,
  code: string,
  message: string,
): void {
  const safeMessage = redactSecrets(message).text;
  if (format === 'json') {
    stdout.write(
      `${JSON.stringify(
        {
          ok: false,
          outcome: 'error',
          exitCode,
          error: safeMessage,
        },
        null,
        2,
      )}\n`,
    );
    return;
  }
  if (format === 'jsonl') {
    stdout.write(
      `${JSON.stringify({
        type: 'error',
        timestamp: Date.now(),
        code,
        message: safeMessage,
        exitCode,
      })}\n`,
    );
    return;
  }
  stderr.write(`Error: ${safeMessage}\n`);
}

export async function runCli(
  argv: string[],
  ioOverrides: Partial<CliIo> = {},
): Promise<number> {
  const stdin = ioOverrides.stdin ?? process.stdin;
  const stdout = ioOverrides.stdout ?? process.stdout;
  const stderr = ioOverrides.stderr ?? process.stderr;
  const isStdinTTY = ioOverrides.isStdinTTY ?? Boolean(process.stdin.isTTY);
  const isStderrTTY = ioOverrides.isStderrTTY ?? Boolean(process.stderr.isTTY);
  const cwd = ioOverrides.cwd ?? process.cwd();
  const env = ioOverrides.env ?? process.env;

  const fallbackFormat = detectOutputFormatFromArgv(argv);

  try {
    const command = parseCliArgs(argv, { defaultCwd: cwd, isStdinTTY });

    if (command.kind === 'help') {
      stdout.write(`${formatHelpText(command.topic)}\n`);
      return CLI_EXIT_CODES.SUCCESS;
    }

    if (command.kind === 'version') {
      stdout.write(`${CLI_VERSION}\n`);
      return CLI_EXIT_CODES.SUCCESS;
    }

    if (command.kind === 'sandbox-status') {
      const osSandboxConfig = resolveOsSandboxRuntimeConfig({
        cli: command.options.sandbox,
        dbPath: command.options.dbPath,
        noDbCredentials: command.options.noDbCredentials,
        env,
      });
      const status = runSandboxStatus(osSandboxConfig);
      if (command.options.format === 'json') {
        stdout.write(`${JSON.stringify(status, null, 2)}\n`);
      } else if (command.options.format === 'jsonl') {
        stdout.write(
          `${JSON.stringify({
            type: 'sandbox:status',
            timestamp: Date.now(),
            ...status,
          })}\n`,
        );
      } else {
        stdout.write(`${formatSandboxStatusText(status)}\n`);
      }
      return CLI_EXIT_CODES.SUCCESS;
    }

    if (command.kind === 'hooks-status') {
      const userHooksConfig = resolveUserHooksRuntimeConfig({
        workspaceRoot: command.options.cwd,
        cli: command.options.hooks,
        dbPath: command.options.dbPath,
        noDbCredentials: command.options.noDbCredentials,
        env,
      });
      const status = runHooksStatus(command.options.cwd, userHooksConfig);
      if (command.options.format === 'json') {
        stdout.write(`${JSON.stringify(status, null, 2)}\n`);
      } else if (command.options.format === 'jsonl') {
        stdout.write(
          `${JSON.stringify({
            type: 'hooks:status',
            timestamp: Date.now(),
            ...status,
          })}\n`,
        );
      } else {
        stdout.write(`${formatHooksStatusText(status)}\n`);
      }
      return CLI_EXIT_CODES.SUCCESS;
    }

    if (command.kind === 'verify') {
      const osSandboxConfig = resolveOsSandboxRuntimeConfig({
        cli: command.options.sandbox,
        dbPath: command.options.dbPath,
        noDbCredentials: command.options.noDbCredentials,
        env,
      });
      const formatter = new CliOutputFormatter({
        format: command.options.format,
        stdout,
        stderr,
        quiet: command.options.quiet,
        verbose: command.options.verbose,
      });
      const result = await runHeadlessVerify({
        workspaceRoot: command.options.cwd,
        stages: command.options.stages,
        commands: command.options.commands,
        failFast: command.options.failFast,
        timeoutSeconds: command.options.timeoutSeconds,
        osSandboxConfig,
        formatter,
        executeTerminalCommand: ioOverrides.executeTerminalCommand,
      });
      return result.exitCode;
    }

    const execOptions = command.options;
    let prompt = execOptions.prompt ?? '';
    if (execOptions.promptFromStdin) {
      prompt = await readAllStdin(stdin);
    }
    if (!prompt.trim()) {
      throw new CliUsageError(
        'Missing prompt. Provide -p <prompt>, pass a prompt argument to "harni exec", or pipe non-empty input via stdin.',
      );
    }

    const formatter = new CliOutputFormatter({
      format: execOptions.format,
      stdout,
      stderr,
      quiet: execOptions.quiet,
      verbose: execOptions.verbose,
    });

    const promptForApproval =
      execOptions.format === 'text' &&
      isStdinTTY &&
      isStderrTTY
        ? createInteractiveApprovalPrompter(stdin, stderr)
        : undefined;

    const osSandboxConfig = resolveOsSandboxRuntimeConfig({
      cli: execOptions.sandbox,
      dbPath: execOptions.dbPath,
      noDbCredentials: execOptions.noDbCredentials,
      env,
    });

    const userHooksConfig = resolveUserHooksRuntimeConfig({
      workspaceRoot: execOptions.cwd,
      cli: execOptions.hooks,
      dbPath: execOptions.dbPath,
      noDbCredentials: execOptions.noDbCredentials,
      env,
    });

    const result = await runHeadlessExec({
      prompt,
      workspaceRoot: execOptions.cwd,
      mode: execOptions.mode,
      provider: execOptions.provider,
      model: execOptions.model,
      apiKey: execOptions.apiKey,
      baseURL: execOptions.baseURL,
      thinkingDepth: execOptions.thinkingDepth,
      locale: execOptions.locale,
      localOnly: execOptions.localOnly,
      autoApprove: execOptions.autoApprove,
      writablePaths: execOptions.writablePaths,
      readonlyPaths: execOptions.readonlyPaths,
      autoTest: execOptions.autoTest,
      testCommand: execOptions.testCommand,
      maxTestRetries: execOptions.maxTestRetries,
      checkpoint: execOptions.checkpoint,
      worktree: execOptions.worktree,
      memoryEnabled: execOptions.memory,
      memoryDbPath: execOptions.memoryDbPath,
      subagents: execOptions.subagents,
      strictOrchestration: execOptions.strictOrchestration,
      maxTurns: execOptions.maxTurns,
      timeoutSeconds: execOptions.timeoutSeconds,
      contextWindow: execOptions.contextWindow,
      contextFiles: execOptions.contextFiles,
      dbPath: execOptions.dbPath,
      noDbCredentials: execOptions.noDbCredentials,
      noDotenv: execOptions.noDotenv,
      osSandboxConfig,
      userHooksConfig,
      env,
      signal: ioOverrides.signal,
      formatter,
      promptForApproval,
      customProvider: ioOverrides.customProvider,
      executeTerminalCommand: ioOverrides.executeTerminalCommand,
    });

    return result.exitCode;
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    if (err instanceof CliUsageError) {
      writeCliError(
        fallbackFormat,
        stdout,
        stderr,
        CLI_EXIT_CODES.INVALID_USAGE,
        'INVALID_USAGE',
        message,
      );
      return CLI_EXIT_CODES.INVALID_USAGE;
    }
    writeCliError(
      fallbackFormat,
      stdout,
      stderr,
      CLI_EXIT_CODES.ERROR,
      'CLI_ERROR',
      message,
    );
    return CLI_EXIT_CODES.ERROR;
  }
}
