import { redactSecrets } from '@harni/agent-core';
import type {
  AgentStatus,
  FileDiff,
  HookExecutionRecord,
  ToolCallRequest,
  ToolResult,
  VerificationReport,
  VerificationStageName,
  VerificationStageResult,
} from '@harni/types';
import type { OutputFormat } from './args.js';
import type { HeadlessExecResult, HeadlessVerifyResult } from './runner.js';

export interface WritableLike {
  write(chunk: string): boolean | void;
}

export interface CliOutputFormatterOptions {
  format: OutputFormat;
  stdout: WritableLike;
  stderr: WritableLike;
  quiet?: boolean;
  verbose?: boolean;
}

const FORBIDDEN_REDACT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function safeRedact(text: string): string {
  return redactSecrets(text).text;
}

function redactValue(value: unknown, depth = 0): unknown {
  if (depth > 10) return '[truncated]';
  if (typeof value === 'string') {
    return safeRedact(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item, depth + 1));
  }
  if (value && typeof value === 'object') {
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (FORBIDDEN_REDACT_KEYS.has(k)) continue;
      clean[k] = redactValue(v, depth + 1);
    }
    return clean;
  }
  return value;
}

function sanitizeVerificationReportForOutput(
  report: VerificationReport,
): VerificationReport {
  return {
    ...report,
    stages: report.stages.map((stage) => ({
      ...stage,
      ...(stage.command !== undefined ? { command: safeRedact(stage.command) } : {}),
      ...(stage.output !== undefined ? { output: safeRedact(stage.output) } : {}),
      ...(stage.errorSummary !== undefined
        ? { errorSummary: safeRedact(stage.errorSummary) }
        : {}),
    })),
  };
}

function sanitizeExecResultForOutput(result: HeadlessExecResult): HeadlessExecResult {
  return {
    ...result,
    text: safeRedact(result.text),
    ...(result.error !== undefined ? { error: safeRedact(result.error) } : {}),
    ...(result.verificationReport
      ? { verificationReport: sanitizeVerificationReportForOutput(result.verificationReport) }
      : {}),
  };
}

export class CliOutputFormatter {
  private readonly format: OutputFormat;
  private readonly stdout: WritableLike;
  private readonly stderr: WritableLike;
  private readonly quiet: boolean;
  private readonly verbose: boolean;
  private wroteStdout = false;
  private endedWithNewline = true;

  constructor(options: CliOutputFormatterOptions) {
    this.format = options.format;
    this.stdout = options.stdout;
    this.stderr = options.stderr;
    this.quiet = Boolean(options.quiet);
    this.verbose = Boolean(options.verbose);
  }

  private emitJsonl(type: string, payload: Record<string, unknown> = {}): void {
    this.stdout.write(
      `${JSON.stringify({
        type,
        timestamp: Date.now(),
        ...payload,
      })}\n`,
    );
  }

  private writeStderr(line: string, options: { force?: boolean } = {}): void {
    if (this.quiet && !options.force) return;
    if (this.format === 'json' && !this.verbose && !options.force) return;
    this.stderr.write(`${safeRedact(line)}\n`);
  }

  public onExecStart(info: {
    sessionId: string;
    workspaceRoot: string;
    mode: string;
    provider: string;
    model?: string;
  }): void {
    if (this.format === 'jsonl') {
      this.emitJsonl('exec:start', info);
      return;
    }
    if (this.verbose) {
      const modelLabel = info.model ? ` (${info.model})` : '';
      this.writeStderr(
        `[harni] start mode=${info.mode} provider=${info.provider}${modelLabel} cwd=${info.workspaceRoot}`,
      );
    }
  }

  public onStatus(status: AgentStatus, taskId?: string): void {
    if (this.format === 'jsonl') {
      this.emitJsonl('task:status', { status, ...(taskId ? { taskId } : {}) });
      return;
    }
    if (this.verbose) {
      this.writeStderr(`[status] ${status}`);
    }
  }

  public onToken(text: string): void {
    if (this.format === 'jsonl') {
      this.emitJsonl('chat:token', { text: safeRedact(text) });
      return;
    }
    if (this.format === 'text') {
      this.stdout.write(text);
      if (text.length > 0) {
        this.wroteStdout = true;
        this.endedWithNewline = text.endsWith('\n');
      }
    }
  }

  public onThinking(thought: string): void {
    if (this.format === 'jsonl') {
      this.emitJsonl('chat:thinking', { thought: safeRedact(thought) });
      return;
    }
    if (this.format === 'text' && this.verbose) {
      this.stderr.write(safeRedact(thought));
    }
  }

  public onToolRequest(request: ToolCallRequest): void {
    if (this.format === 'jsonl') {
      this.emitJsonl('tool:request', {
        id: request.id,
        name: request.name,
        requiresApproval: Boolean(request.requiresApproval),
        arguments: redactValue(request.arguments),
      });
      return;
    }
    if (this.format === 'text') {
      this.writeStderr(`[tool] ${request.name}`);
    }
  }

  public onToolResult(result: ToolResult): void {
    if (this.format === 'jsonl') {
      this.emitJsonl('tool:result', {
        toolCallId: result.toolCallId,
        isError: Boolean(result.isError),
        ...(result.summary !== undefined ? { summary: safeRedact(result.summary) } : {}),
      });
      return;
    }
    if (this.format === 'text' && (result.isError || this.verbose)) {
      const prefix = result.isError ? '[tool:error]' : '[tool:done]';
      const detail = result.summary || result.toolCallId;
      this.writeStderr(`${prefix} ${detail}`);
    }
  }

  public onFileDiff(diff: FileDiff): void {
    if (this.format === 'jsonl') {
      this.emitJsonl('file:diff', {
        path: diff.path,
        ...(diff.isNewFile ? { isNewFile: true } : {}),
        ...(diff.isDeleted ? { isDeleted: true } : {}),
      });
      return;
    }
    if (this.format === 'text' && this.verbose) {
      this.writeStderr(`[diff] ${diff.path}`);
    }
  }

  public onApprovalDecision(info: {
    toolCallId: string;
    name: string;
    approved: boolean;
    feedback?: string;
  }): void {
    if (this.format === 'jsonl') {
      this.emitJsonl('approval:decision', {
        ...info,
        ...(info.feedback !== undefined ? { feedback: safeRedact(info.feedback) } : {}),
      });
      return;
    }
    if (this.format === 'text' && (!info.approved || this.verbose)) {
      const status = info.approved ? 'approved' : 'denied';
      const detail = info.feedback ? ` (${info.feedback})` : '';
      this.writeStderr(`[approval:${status}] ${info.name}${detail}`);
    }
  }

  public onQuestionAutoAnswered(info: {
    toolCallId: string;
    question: string;
    answer: string;
  }): void {
    if (this.format === 'jsonl') {
      this.emitJsonl('question:auto_answered', {
        toolCallId: info.toolCallId,
        question: safeRedact(info.question),
        answer: safeRedact(info.answer),
      });
      return;
    }
    if (this.format === 'text') {
      this.writeStderr(`[question:auto] ${info.question}`);
    }
  }

  public onTestResult(info: {
    passed: boolean;
    command: string;
    exitCode: number;
    retries?: number;
    durationMs?: number;
  }): void {
    if (this.format === 'jsonl') {
      this.emitJsonl('test:result', {
        ...info,
        command: safeRedact(info.command),
      });
      return;
    }
    if (this.format === 'text') {
      const label = info.passed ? 'PASS' : 'FAIL';
      this.writeStderr(`[verify:${label}] ${info.command} (exit ${info.exitCode})`);
    }
  }

  public onHookExecuted(record: HookExecutionRecord): void {
    if (this.format === 'jsonl') {
      this.emitJsonl('hook:executed', redactValue({ ...record }) as Record<string, unknown>);
      return;
    }
    if (
      this.format === 'text' &&
      (record.outcome === 'blocked' ||
        record.outcome === 'continued' ||
        record.outcome === 'error' ||
        record.outcome === 'timeout' ||
        this.verbose)
    ) {
      const reasonSuffix = record.reason ? `: ${record.reason}` : '';
      this.writeStderr(
        `[hook:${record.event}:${record.outcome}] ${record.hookName}${reasonSuffix}`,
      );
    }
  }

  public onError(message: string, code = 'TASK_ERROR'): void {
    const safeMsg = safeRedact(message);
    if (this.format === 'jsonl') {
      this.emitJsonl('error', { code, message: safeMsg });
      return;
    }
    this.writeStderr(`[error] ${safeMsg}`, { force: true });
  }

  public onExecComplete(result: HeadlessExecResult): void {
    const safeResult = sanitizeExecResultForOutput(result);
    if (this.format === 'json') {
      this.stdout.write(`${JSON.stringify(safeResult, null, 2)}\n`);
      return;
    }
    if (this.format === 'jsonl') {
      this.emitJsonl('exec:complete', {
        ok: safeResult.ok,
        outcome: safeResult.outcome,
        exitCode: safeResult.exitCode,
        sessionId: safeResult.sessionId,
        turns: safeResult.turns,
        maxTurns: safeResult.maxTurns,
        durationMs: safeResult.durationMs,
        tokenUsage: safeResult.tokenUsage,
        ...(safeResult.error ? { error: safeResult.error } : {}),
        ...(safeResult.verificationReport
          ? { verificationPassed: safeResult.verificationReport.passed }
          : {}),
      });
      return;
    }

    if (!this.wroteStdout && safeResult.text) {
      this.stdout.write(safeResult.text);
      this.wroteStdout = true;
      this.endedWithNewline = safeResult.text.endsWith('\n');
    }
    if (this.wroteStdout && !this.endedWithNewline) {
      this.stdout.write('\n');
      this.endedWithNewline = true;
    }
    if (safeResult.outcome !== 'completed' && safeResult.error) {
      this.writeStderr(`[error] ${safeResult.error}`, { force: true });
    }
  }

  public onVerifyStart(info: {
    workspaceRoot: string;
    stages: VerificationStageName[];
  }): void {
    if (this.format === 'jsonl') {
      this.emitJsonl('verify:start', info);
      return;
    }
    if (this.verbose) {
      this.writeStderr(`[verify] root=${info.workspaceRoot} stages=${info.stages.join(',')}`);
    }
  }

  public onVerifyStageStart(stage: VerificationStageName, command: string): void {
    if (this.format === 'jsonl') {
      this.emitJsonl('verify:stage_start', { stage, command: safeRedact(command) });
      return;
    }
    if (this.format === 'text') {
      this.writeStderr(`[verify:${stage}] ${command}`);
    }
  }

  public onVerifyStageComplete(result: VerificationStageResult): void {
    if (this.format === 'jsonl') {
      this.emitJsonl('verify:stage_complete', {
        stage: result.stage,
        status: result.status,
        ...(result.command !== undefined ? { command: safeRedact(result.command) } : {}),
        exitCode: result.exitCode,
        durationMs: result.durationMs,
        ...(result.errorSummary ? { errorSummary: safeRedact(result.errorSummary) } : {}),
      });
      return;
    }
    if (this.format === 'text' && result.status === 'failed' && result.errorSummary) {
      this.writeStderr(`[verify:${result.stage}:error]\n${result.errorSummary}`, {
        force: true,
      });
    }
  }

  public onVerifyComplete(result: HeadlessVerifyResult): void {
    const safeResult: HeadlessVerifyResult = {
      ...result,
      report: sanitizeVerificationReportForOutput(result.report),
    };
    if (this.format === 'json') {
      this.stdout.write(`${JSON.stringify(safeResult, null, 2)}\n`);
      return;
    }
    if (this.format === 'jsonl') {
      this.emitJsonl('verify:complete', {
        ok: safeResult.ok,
        exitCode: safeResult.exitCode,
        passed: safeResult.report.passed,
        failedStage: safeResult.report.failedStage,
        totalDurationMs: safeResult.report.totalDurationMs,
        stages: safeResult.report.stages.map((s) => ({
          stage: s.stage,
          status: s.status,
          command: s.command,
          exitCode: s.exitCode,
          durationMs: s.durationMs,
        })),
      });
      return;
    }

    const lines = formatVerifyReportText(safeResult.report);
    this.stdout.write(`${lines}\n`);
  }
}

function formatVerifyReportText(report: VerificationReport): string {
  const lines = report.stages.map((stage) => {
    const label =
      stage.status === 'passed' ? 'PASS' : stage.status === 'failed' ? 'FAIL' : 'SKIP';
    const cmd = stage.command ? ` (${stage.command})` : '';
    const dur = stage.status === 'skipped' ? '' : ` [${stage.durationMs}ms]`;
    return `[${label}] ${stage.stage}${cmd}${dur}`;
  });
  const summary = report.passed
    ? `Verification passed in ${report.totalDurationMs}ms.`
    : `Verification failed at stage '${report.failedStage ?? 'unknown'}' in ${report.totalDurationMs}ms.`;
  lines.push(summary);
  return lines.join('\n');
}
