import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type {
  OsSandboxConfig,
  VerificationReport,
  VerificationStageName,
  VerificationStageResult,
} from '@harni/types';
import { redactSecrets } from '../utils/secretGuard.js';
import { AutoTestRunner } from './autoTestRunner.js';

export const DEFAULT_VERIFICATION_STAGES: readonly VerificationStageName[] = [
  'typecheck',
  'lint',
  'build',
  'test',
] as const;

export const VALID_VERIFICATION_STAGES: ReadonlySet<VerificationStageName> = new Set(
  DEFAULT_VERIFICATION_STAGES,
);

const TYPECHECK_SCRIPT_KEYS = ['typecheck', 'type-check', 'check-types'] as const;

export interface RunVerificationOptions {
  workspaceRoot: string;
  mainWorkspaceRoot?: string;
  stages?: VerificationStageName[];
  commands?: Partial<Record<VerificationStageName, string>>;
  failFast?: boolean;
  timeoutMs?: number;
  executeTerminalCommand?: (
    command: string,
    cwd?: string,
    onData?: (data: string) => void,
  ) => Promise<{ exitCode: number; output: string }>;
  onStageStart?: (stage: VerificationStageName, command: string) => void;
  onStageComplete?: (result: VerificationStageResult) => void;
  onData?: (data: string) => void;
  osSandboxConfig?: OsSandboxConfig;
}

type NodePackageManager = 'pnpm' | 'yarn' | 'bun' | 'npm';

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function detectNodePackageManager(workspaceRoot: string): Promise<NodePackageManager> {
  const [hasPnpmLock, hasYarnLock, hasBunLockb, hasBunLock] = await Promise.all([
    fileExists(path.join(workspaceRoot, 'pnpm-lock.yaml')),
    fileExists(path.join(workspaceRoot, 'yarn.lock')),
    fileExists(path.join(workspaceRoot, 'bun.lockb')),
    fileExists(path.join(workspaceRoot, 'bun.lock')),
  ]);

  if (hasPnpmLock) return 'pnpm';
  if (hasYarnLock) return 'yarn';
  if (hasBunLockb || hasBunLock) return 'bun';
  return 'npm';
}

function formatPackageScriptCommand(pm: NodePackageManager, scriptName: string): string {
  switch (pm) {
    case 'pnpm':
      return `pnpm ${scriptName}`;
    case 'yarn':
      return `yarn ${scriptName}`;
    case 'bun':
      return `bun run ${scriptName}`;
    case 'npm':
      return `npm run ${scriptName}`;
  }
}

function isPlaceholderScript(script: unknown): boolean {
  if (typeof script !== 'string') return true;
  const trimmed = script.trim();
  if (!trimmed) return true;
  if (/no\s+(?:test|lint|build|typecheck)\s+specified/i.test(trimmed)) return true;
  if (/^(?:true|:|exit\s+0)\s*$/i.test(trimmed)) return true;
  return false;
}

export class VerificationRunner {
  /**
   * Automatically detect verification commands (typecheck, lint, build, test)
   * across Node.js, Rust, Go, and Python workspaces, respecting explicit overrides.
   */
  public static async detectCommands(
    workspaceRoot: string,
    overrides?: Partial<Record<VerificationStageName, string>>,
  ): Promise<Partial<Record<VerificationStageName, string>>> {
    const detected: Partial<Record<VerificationStageName, string>> = {};

    for (const stage of DEFAULT_VERIFICATION_STAGES) {
      const override = overrides?.[stage];
      if (typeof override === 'string' && override.trim()) {
        detected[stage] = override.trim();
      }
    }

    // Delegate test command detection to AutoTestRunner for 100% compatibility
    if (!detected.test) {
      const testCmd = await AutoTestRunner.detectTestCommand(workspaceRoot, overrides?.test);
      if (testCmd) {
        detected.test = testCmd;
      }
    }

    // 1. Node.js / TypeScript (package.json)
    const packageJsonPath = path.join(workspaceRoot, 'package.json');
    try {
      const pkgContent = await fs.readFile(packageJsonPath, 'utf-8');
      const pkg = JSON.parse(pkgContent) as { scripts?: Record<string, unknown> };
      const scripts = pkg?.scripts;
      if (scripts && typeof scripts === 'object') {
        const pm = await detectNodePackageManager(workspaceRoot);

        if (!detected.typecheck) {
          for (const key of TYPECHECK_SCRIPT_KEYS) {
            if (!isPlaceholderScript(scripts[key])) {
              detected.typecheck = formatPackageScriptCommand(pm, key);
              break;
            }
          }
        }

        if (!detected.lint && !isPlaceholderScript(scripts.lint)) {
          detected.lint = formatPackageScriptCommand(pm, 'lint');
        }

        if (!detected.build && !isPlaceholderScript(scripts.build)) {
          detected.build = formatPackageScriptCommand(pm, 'build');
        }
      }
    } catch {
      // package.json doesn't exist or isn't valid JSON
    }

    // 2. Rust (Cargo.toml)
    if (await fileExists(path.join(workspaceRoot, 'Cargo.toml'))) {
      if (!detected.typecheck) {
        detected.typecheck = 'cargo check';
      }
      if (!detected.build) {
        detected.build = 'cargo build';
      }
    }

    // 3. Go (go.mod)
    if (await fileExists(path.join(workspaceRoot, 'go.mod'))) {
      if (!detected.typecheck) {
        detected.typecheck = 'go vet ./...';
      }
      if (!detected.build) {
        detected.build = 'go build ./...';
      }
    }

    return detected;
  }

  /**
   * Execute the multi-stage verification pipeline (typecheck -> lint -> build -> test).
   */
  public static async runPipeline(
    options: RunVerificationOptions,
  ): Promise<VerificationReport> {
    const pipelineStart = Date.now();
    const stagesToRun: VerificationStageName[] =
      options.stages && options.stages.length > 0
        ? options.stages
        : [...DEFAULT_VERIFICATION_STAGES];
    const failFast = options.failFast ?? true;
    const timeoutMs = options.timeoutMs ?? 120_000;

    const commands = await this.detectCommands(options.workspaceRoot, options.commands);
    const stageResults: VerificationStageResult[] = [];
    let failedStage: VerificationStageName | undefined;
    let abortedByFailFast = false;

    for (const stage of stagesToRun) {
      const command = commands[stage]?.trim();

      if (abortedByFailFast || !command) {
        const skippedResult: VerificationStageResult = {
          stage,
          status: 'skipped',
          ...(command ? { command } : {}),
          durationMs: 0,
        };
        stageResults.push(skippedResult);
        options.onStageComplete?.(skippedResult);
        continue;
      }

      options.onStageStart?.(stage, command);

      const execResult = await AutoTestRunner.runTest({
        command,
        workspaceRoot: options.workspaceRoot,
        mainWorkspaceRoot: options.mainWorkspaceRoot,
        timeoutMs,
        executeTerminalCommand: options.executeTerminalCommand,
        osSandboxConfig: options.osSandboxConfig,
        onData: options.onData,
      });

      const safeOutput = redactSecrets(execResult.output || '').text;
      const stageResult: VerificationStageResult = {
        stage,
        status: execResult.passed ? 'passed' : 'failed',
        command,
        exitCode: execResult.exitCode,
        durationMs: execResult.durationMs,
        output: safeOutput,
        ...(execResult.passed
          ? {}
          : {
              errorSummary: AutoTestRunner.extractErrorStacktrace(safeOutput, 1500),
            }),
      };

      stageResults.push(stageResult);
      options.onStageComplete?.(stageResult);

      if (!execResult.passed) {
        if (!failedStage) {
          failedStage = stage;
        }
        if (failFast) {
          abortedByFailFast = true;
        }
      }
    }

    return {
      passed: !failedStage,
      workspaceRoot: options.workspaceRoot,
      stages: stageResults,
      ...(failedStage ? { failedStage } : {}),
      totalDurationMs: Date.now() - pipelineStart,
      timestamp: Date.now(),
    };
  }

  /**
   * Format a multi-stage verification failure into a structured observation prompt.
   */
  public static formatFailureObservation(params: {
    report: VerificationReport;
    retries: number;
    maxRetries: number;
  }): string {
    const failed = params.report.stages.find((s) => s.status === 'failed');
    const stageName = failed?.stage ?? params.report.failedStage ?? 'test';
    const command = failed?.command ?? '(unknown)';
    const exitCode = failed?.exitCode ?? 1;
    const stacktrace =
      failed?.errorSummary ||
      AutoTestRunner.extractErrorStacktrace(failed?.output || '', 8000);

    return [
      `[統一驗證修復系統 (Unified Verification Gate & Auto-Repair)]`,
      `⚠️ 檢測到代碼修改後觸發多階段驗證管線，但在「${stageName}」階段未通過。`,
      `失敗階段: ${stageName}`,
      `執行指令: \`${command}\` (Exit Code: ${exitCode})`,
      `自動修復重試次數: 第 ${params.retries} / ${params.maxRetries} 次`,
      ``,
      `【錯誤摘要與堆疊 (Error Stacktrace)】:`,
      `\`\`\``,
      stacktrace,
      `\`\`\``,
      ``,
      `【修復指示】:`,
      `請仔細分析上述「${stageName}」階段的錯誤訊息與檔案行號。`,
      `請調用相應代碼修改工具（如 \`edit_file\` 或 \`write_file\`）修正問題。`,
      `修正完成後，系統將再次自動觸發統一驗證管線（typecheck / lint / build / test），直到全部通過才會完成任務並通知使用者。`,
    ].join('\n');
  }
}
