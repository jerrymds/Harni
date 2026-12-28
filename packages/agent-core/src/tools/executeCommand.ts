import { exec, execFile } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { BaseTool, type ToolExecutionContext } from './baseTool.js';
import { redactSecrets } from '../utils/secretGuard.js';
import {
  executeSandboxedCommand,
  OsSandboxError,
  stripSensitiveChildEnv,
} from '../sandbox/osSandbox.js';
import type { ExecuteCommandParams, ToolParametersSchema, ToolResult } from '@harni/types';

export class ExecuteCommandTool extends BaseTool<ExecuteCommandParams> {
  public readonly name = 'run_command';
  public readonly description =
    'Execute a terminal command within the workspace environment. Requires user confirmation before execution.';
  public readonly requiresApproval = true;

  public readonly parameters: ToolParametersSchema = {
    type: 'object',
    properties: {
      command: {
        type: 'string',
        description: 'The shell command line string to execute.',
      },
      cwd: {
        type: 'string',
        description: 'Optional sub-directory relative to workspace root.',
      },
    },
    required: ['command'],
  };

  public async execute(
    params: ExecuteCommandParams,
    context: ToolExecutionContext,
  ): Promise<ToolResult> {
    try {
      if (!params.command) {
        return {
          toolCallId: '',
          isError: true,
          output: 'Missing required parameter: command',
        };
      }

      const effectiveCwd = params.cwd
        ? this.resolveSafePath(params.cwd, context.workspaceRoot)
        : context.workspaceRoot;

      const emitSafeTerminalData = context.onTerminalData
        ? (chunk: string) => {
            if (!chunk) return;
            context.onTerminalData?.(redactSecrets(chunk).text);
          }
        : undefined;

      let sandboxWarningPrefix = '';
      if (context.osSandboxConfig?.enabled) {
        try {
          const sandboxRes = await executeSandboxedCommand({
            command: params.command,
            workspaceRoot: context.workspaceRoot,
            mainWorkspaceRoot: context.mainWorkspaceRoot,
            cwd: effectiveCwd,
            config: context.osSandboxConfig,
            onData: emitSafeTerminalData,
            signal: context.parentSignal,
          });
          if (sandboxRes.sandboxed) {
            const safeOutput = redactSecrets(
              sandboxRes.output || `(Command exited with code ${sandboxRes.exitCode})`,
            ).text;
            return {
              toolCallId: '',
              isError: sandboxRes.exitCode !== 0,
              output: safeOutput,
              summary: `Executed (sandbox:${sandboxRes.backend}): ${params.command} (exit code ${sandboxRes.exitCode})`,
            };
          }
          if (sandboxRes.warning) {
            sandboxWarningPrefix = `[OS Sandbox Warning] ${sandboxRes.warning}\n`;
            emitSafeTerminalData?.(sandboxWarningPrefix);
          }
        } catch (err: unknown) {
          if (err instanceof OsSandboxError) {
            return {
              toolCallId: '',
              isError: true,
              output: redactSecrets(err.message).text,
              summary: 'OS Sandbox blocked command execution',
            };
          }
          throw err;
        }
      }

      // If custom terminal executor (e.g. node-pty in server) is provided:
      if (context.executeTerminalCommand) {
        const result = await context.executeTerminalCommand(
          params.command,
          effectiveCwd,
          emitSafeTerminalData,
        );
        const safeOutput = redactSecrets(
          sandboxWarningPrefix + (result.output || `(Command exited with code ${result.exitCode})`),
        ).text;
        return {
          toolCallId: '',
          isError: result.exitCode !== 0,
          output: safeOutput,
          summary: `Executed: ${params.command} (exit code ${result.exitCode})`,
        };
      }

      if (context.parentSignal?.aborted) {
        return {
          toolCallId: '',
          isError: true,
          output: 'Command execution cancelled.',
          summary: `Cancelled: ${params.command}`,
        };
      }

      // Fallback to standard child_process execution
      return new Promise<ToolResult>((resolve) => {
        let settled = false;
        const finish = (result: ToolResult) => {
          if (settled) return;
          settled = true;
          context.parentSignal?.removeEventListener('abort', onAbort);
          resolve(result);
        };

        const proc = exec(
          params.command,
          {
            cwd: effectiveCwd,
            maxBuffer: 10 * 1024 * 1024,
            timeout: 300000,
            env: {
              ...stripSensitiveChildEnv(process.env),
              TERM: 'dumb',
              PAGER: 'cat',
              GIT_PAGER: 'cat',
              CI: 'true',
              FORCE_COLOR: '0',
            },
          },
          (error: Error | null, stdout: string, stderr: string) => {
            const combinedOutput = [stdout, stderr].filter(Boolean).join('\n');
            if (error) {
              finish({
                toolCallId: '',
                isError: true,
                output: redactSecrets(sandboxWarningPrefix + (combinedOutput || error.message)).text,
                summary: `Command failed: ${params.command}`,
              });
            } else {
              finish({
                toolCallId: '',
                isError: false,
                output:
                  redactSecrets(sandboxWarningPrefix + combinedOutput).text ||
                  '(command executed successfully with no output)',
                summary: `Executed: ${params.command}`,
              });
            }
          },
        );

        const onAbort = () => {
          if (process.platform === 'win32' && proc.pid) {
            execFile(
              'taskkill',
              ['/pid', String(proc.pid), '/T', '/F'],
              { windowsHide: true },
              () => {},
            );
          } else {
            try {
              proc.kill('SIGKILL');
            } catch {
              // ignore already exited
            }
          }
          finish({
            toolCallId: '',
            isError: true,
            output: redactSecrets(`${sandboxWarningPrefix}Command execution cancelled.`).text,
            summary: `Cancelled: ${params.command}`,
          });
        };

        context.parentSignal?.addEventListener('abort', onAbort, { once: true });

        if (emitSafeTerminalData && proc.stdout) {
          const stdoutDecoder = new StringDecoder('utf8');
          proc.stdout.on('data', (chunk: Buffer | string) => {
            const text = typeof chunk === 'string' ? chunk : stdoutDecoder.write(chunk);
            if (text) emitSafeTerminalData(text);
          });
          proc.stdout.on('end', () => {
            const tail = stdoutDecoder.end();
            if (tail) emitSafeTerminalData(tail);
          });
        }
        if (emitSafeTerminalData && proc.stderr) {
          const stderrDecoder = new StringDecoder('utf8');
          proc.stderr.on('data', (chunk: Buffer | string) => {
            const text = typeof chunk === 'string' ? chunk : stderrDecoder.write(chunk);
            if (text) emitSafeTerminalData(text);
          });
          proc.stderr.on('end', () => {
            const tail = stderrDecoder.end();
            if (tail) emitSafeTerminalData(tail);
          });
        }
      });
    } catch (err: unknown) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      return {
        toolCallId: '',
        isError: true,
        output: redactSecrets(`Failed to execute command: ${errorMsg}`).text,
      };
    }
  }
}
