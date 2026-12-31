import * as crypto from 'node:crypto';
import * as path from 'node:path';
import {
  roundUsd,
  type AutomationAgentBoardRunResult,
  type AutomationConditionEvaluation,
  type AutomationDefinition,
  type AutomationDiffFileSummary,
  type AutomationInboundEvent,
  type AutomationLayerUsageMetrics,
  type AutomationRunDiffSummary,
  type AutomationRunLayerUsage,
  type AutomationRunRecord,
  type AutomationRunStatus,
  type AutomationRunTrigger,
  type TokenUsage,
  type VerificationReport,
} from '@harni/types';
import type { BaseLLMProvider } from '../providers/baseProvider.js';
import type { AgentCoreEngine } from '../engine.js';
import { VerificationRunner } from '../testing/verificationRunner.js';
import { auditAndRevertOutOfScopeChanges } from '../utils/fileScopeGuard.js';
import { redactSecrets } from '../utils/secretGuard.js';
import type { AutomationAgentBoardBridge } from './automationAgentBoardBridge.js';
import { evaluateAutomationConditionGate } from './automationConditionEvaluator.js';
import type { AutomationNotificationService } from './automationNotificationService.js';
import {
  AutomationToolGuardSession,
  createStrictAutomationSecretGuard,
} from './automationPermissionGuard.js';
import type { SqliteAutomationStore } from './sqliteAutomationStore.js';

export interface AutomationCredentialResolverResult {
  provider?: string;
  model?: string;
  apiKey?: string;
  baseURL?: string;
  anthropicOAuth?: boolean;
  openaiOAuth?: boolean;
  openaiAccountId?: string;
  customProvider?: BaseLLMProvider;
}

export type AutomationCredentialResolver = (
  automation: AutomationDefinition,
) => Promise<AutomationCredentialResolverResult> | AutomationCredentialResolverResult;

export interface ExecuteAutomationRunOptions {
  trigger: AutomationRunTrigger;
  mode: 'trial' | 'strict';
  scheduledFor?: number;
  iteration?: number;
  triggerEvent?: AutomationInboundEvent;
  skipConditionGate?: boolean;
  customProvider?: BaseLLMProvider;
  executeTerminalCommand?: (
    command: string,
    cwd?: string,
    onData?: (data: string) => void,
  ) => Promise<{ exitCode: number; output: string }>;
  onRunStarted?: (run: AutomationRunRecord) => void;
}

export interface ExecuteAutomationRunResult {
  run: AutomationRunRecord;
  automation: AutomationDefinition;
}

export interface AutomationRunnerDeps {
  notificationService?: AutomationNotificationService;
  agentBoardBridge?: AutomationAgentBoardBridge;
  nowFn?: () => number;
}

function summarizeOutput(raw: string | undefined, maxChars = 1500): string | undefined {
  if (!raw) return undefined;
  const safe = redactSecrets(raw.trim()).text;
  if (!safe) return undefined;
  return safe.length <= maxChars ? safe : `${safe.slice(0, maxChars)}\n… (truncated)`;
}

function computeBudgetPauseReason(automation: AutomationDefinition, nowMs: number): string | undefined {
  if (automation.expiresAt !== undefined && nowMs >= automation.expiresAt) {
    return `Expired at ${new Date(automation.expiresAt).toISOString()}`;
  }
  if (automation.iterationsCompleted >= automation.maxIterations) {
    return `Reached maxIterations (${automation.iterationsCompleted}/${automation.maxIterations})`;
  }
  const monthlyTokens = automation.monthlyTokensUsed ?? 0;
  const monthlyCost = automation.monthlyCostUsd ?? 0;
  if (monthlyTokens >= automation.budget.monthlyMaxTokens) {
    return `monthly_budget_exceeded: tokens ${monthlyTokens}/${automation.budget.monthlyMaxTokens} (${automation.budgetMonthKey ?? 'current month'})`;
  }
  if (monthlyCost >= automation.budget.monthlyMaxCostUsd) {
    return `monthly_budget_exceeded: cost $${monthlyCost.toFixed(4)}/$${automation.budget.monthlyMaxCostUsd.toFixed(4)} (${automation.budgetMonthKey ?? 'current month'})`;
  }
  if (automation.cumulativeTokensUsed >= automation.budget.maxTotalTokens) {
    return `Exceeded cumulative token budget (${automation.cumulativeTokensUsed}/${automation.budget.maxTotalTokens})`;
  }
  if (automation.cumulativeCostUsd >= automation.budget.maxTotalCostUsd) {
    return `Exceeded cumulative cost budget ($${automation.cumulativeCostUsd.toFixed(4)}/$${automation.budget.maxTotalCostUsd.toFixed(4)})`;
  }
  return undefined;
}

function buildNotInvokedLayerUsage(): AutomationRunLayerUsage {
  return {
    production: {
      status: 'not_invoked',
      costStatus: 'unmeasured',
    },
    decision: {
      status: 'not_invoked',
      calls: 0,
      measuredCalls: 0,
      costStatus: 'unmeasured',
    },
  };
}

function buildGateOnlyLayerUsage(
  gateEval: AutomationConditionEvaluation,
): AutomationRunLayerUsage {
  if (gateEval.decisionSource !== 'decision_model') {
    return buildNotInvokedLayerUsage();
  }
  const measured = Boolean(gateEval.decisionMeasured);
  const costMeasured = measured && gateEval.decisionCostUsd !== undefined;
  return {
    production: {
      status: 'not_invoked',
      costStatus: 'unmeasured',
    },
    decision: {
      status: measured ? 'measured' : 'unmeasured',
      calls: 1,
      measuredCalls: measured ? 1 : 0,
      ...(measured ? { totalTokens: gateEval.decisionTokens ?? 0 } : {}),
      costStatus: costMeasured ? 'measured' : 'unmeasured',
      ...(costMeasured ? { costUsd: gateEval.decisionCostUsd } : {}),
      ...(gateEval.provider ? { provider: gateEval.provider } : {}),
      ...(gateEval.model ? { model: gateEval.model } : {}),
    },
  };
}

function mergeGateIntoLayerUsage(
  base: AutomationRunLayerUsage,
  gateEval?: AutomationConditionEvaluation,
): AutomationRunLayerUsage {
  if (!gateEval || !gateEval.evaluated || gateEval.decisionSource !== 'decision_model') {
    return base;
  }
  const prev = base.decision;
  const prevCalls = prev.calls ?? 0;
  const prevMeasuredCalls = prev.measuredCalls ?? 0;
  const gateMeasured = Boolean(gateEval.decisionMeasured);
  const totalCalls = prevCalls + 1;
  const measuredCalls = prevMeasuredCalls + (gateMeasured ? 1 : 0);
  const anyMeasured = measuredCalls > 0;
  const mergedTokens =
    (prev.status === 'measured' ? (prev.totalTokens ?? 0) : 0) +
    (gateMeasured ? (gateEval.decisionTokens ?? 0) : 0);
  const prevCostMeasured = prev.status === 'measured' && prev.costStatus === 'measured';
  const gateCostMeasured = gateMeasured && gateEval.decisionCostUsd !== undefined;
  const anyCostMeasured = prevCostMeasured || gateCostMeasured;
  const mergedCost = roundUsd(
    (prevCostMeasured ? (prev.costUsd ?? 0) : 0) +
      (gateCostMeasured ? (gateEval.decisionCostUsd ?? 0) : 0),
  );

  return {
    ...base,
    decision: {
      status: anyMeasured ? 'measured' : 'unmeasured',
      calls: totalCalls,
      measuredCalls,
      ...(anyMeasured ? { totalTokens: mergedTokens } : {}),
      costStatus: anyCostMeasured ? 'measured' : 'unmeasured',
      ...(anyCostMeasured ? { costUsd: mergedCost } : {}),
      ...(prev.provider ?? gateEval.provider
        ? { provider: prev.provider ?? gateEval.provider }
        : {}),
      ...(prev.model ?? gateEval.model ? { model: prev.model ?? gateEval.model } : {}),
    },
  };
}

function buildTruthfulLayerUsage(
  outcome: ReturnType<AgentCoreEngine['getSessionRunOutcome']>,
  fallbackProvider: string | undefined,
  fallbackModel: string,
): AutomationRunLayerUsage {
  const production: AutomationLayerUsageMetrics = outcome?.productionMeasured
    ? {
        status: 'measured',
        inputTokens: outcome.tokenUsage.promptTokens,
        outputTokens: outcome.tokenUsage.completionTokens,
        totalTokens: outcome.tokenUsage.totalTokens,
        costStatus:
          outcome.productionPricingSource && outcome.productionPricingSource !== 'unknown'
            ? 'measured'
            : 'unmeasured',
        ...(outcome.productionPricingSource && outcome.productionPricingSource !== 'unknown'
          ? { costUsd: outcome.estimatedCostUsd }
          : {}),
        provider: outcome.productionProvider,
        model: outcome.productionModel,
      }
    : {
        status: 'unmeasured',
        costStatus: 'unmeasured',
        provider: outcome?.productionProvider ?? fallbackProvider,
        model: outcome?.productionModel ?? fallbackModel,
      };

  const dec = outcome?.decisionUsage;
  const decision: AutomationLayerUsageMetrics =
    !dec || dec.totalCalls === 0
      ? {
          status: 'not_invoked',
          calls: 0,
          measuredCalls: 0,
          costStatus: 'unmeasured',
          ...(dec?.provider ? { provider: dec.provider } : {}),
          ...(dec?.model ? { model: dec.model } : {}),
        }
      : dec.usageReportedCalls > 0
        ? {
            status: 'measured',
            calls: dec.totalCalls,
            measuredCalls: dec.usageReportedCalls,
            inputTokens: dec.inputTokens,
            outputTokens: dec.outputTokens,
            totalTokens: dec.totalTokens,
            costStatus:
              dec.pricingSource && dec.pricingSource !== 'unknown' ? 'measured' : 'unmeasured',
            ...(dec.pricingSource && dec.pricingSource !== 'unknown'
              ? { costUsd: dec.estimatedCostUsd }
              : {}),
            ...(dec.provider ? { provider: dec.provider } : {}),
            ...(dec.model ? { model: dec.model } : {}),
          }
        : {
            status: 'unmeasured',
            calls: dec.totalCalls,
            measuredCalls: 0,
            costStatus: 'unmeasured',
            ...(dec.provider ? { provider: dec.provider } : {}),
            ...(dec.model ? { model: dec.model } : {}),
          };

  return { production, decision };
}

export class AutomationRunner {
  private readonly notificationService?: AutomationNotificationService;
  private readonly agentBoardBridge?: AutomationAgentBoardBridge;
  private readonly nowFn: () => number;

  constructor(
    private readonly engine: AgentCoreEngine,
    private readonly store: SqliteAutomationStore,
    private readonly credentialResolver?: AutomationCredentialResolver,
    private readonly defaultExecuteTerminalCommand?: (
      command: string,
      cwd?: string,
      onData?: (data: string) => void,
    ) => Promise<{ exitCode: number; output: string }>,
    deps: AutomationRunnerDeps = {},
  ) {
    this.notificationService = deps.notificationService;
    this.agentBoardBridge = deps.agentBoardBridge;
    this.nowFn = deps.nowFn ?? (() => Date.now());
  }

  private async emitNotificationsNonBlocking(
    automation: AutomationDefinition,
    run: AutomationRunRecord,
    autoPauseReason?: string,
  ): Promise<void> {
    if (!this.notificationService) return;
    try {
      if (autoPauseReason && (autoPauseReason.includes('budget') || autoPauseReason.includes('Budget'))) {
        await this.notificationService.dispatchEvent({
          event: 'budget_paused',
          automation,
          run,
          pausedReason: autoPauseReason,
        });
      }
      if (run.verificationReport && !run.verificationReport.passed) {
        await this.notificationService.dispatchEvent({
          event: 'verification_failed',
          automation,
          run,
        });
      }
      if (run.needsHuman) {
        await this.notificationService.dispatchEvent({
          event: 'needs_human',
          automation,
          run,
        });
      }
      if (run.status === 'succeeded') {
        await this.notificationService.dispatchEvent({
          event: 'run_completed',
          automation,
          run,
        });
      } else if (run.status === 'skipped') {
        await this.notificationService.dispatchEvent({
          event: 'run_skipped',
          automation,
          run,
        });
      } else if (
        run.status === 'failed' ||
        run.status === 'timeout' ||
        run.status === 'blocked'
      ) {
        await this.notificationService.dispatchEvent({
          event: 'run_failed',
          automation,
          run,
        });
      }
    } catch {
      // Notification errors must never affect run result
    }
  }

  public async executeRun(
    rawAutomation: AutomationDefinition,
    options: ExecuteAutomationRunOptions,
  ): Promise<ExecuteAutomationRunResult> {
    const startedAt = this.nowFn();
    // Ensure calendar-month budget rollover before pre-flight checks
    const automation = this.store.ensureMonthRollover(rawAutomation, startedAt);
    const runId = `run_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const isDryRun = options.mode === 'trial' || options.trigger === 'dry_run';
    const sessionId =
      automation.conversationMode === 'reuse' && !isDryRun
        ? automation.reuseSessionId || `auto_reuse_${automation.id}`
        : `auto_run_${runId}`;

    // Pre-flight checks: expiry, iterations, monthly & cumulative budget
    const prePauseReason = computeBudgetPauseReason(automation, startedAt);
    if (prePauseReason && options.trigger !== 'run_now' && options.trigger !== 'dry_run') {
      const isBudget =
        prePauseReason.startsWith('Exceeded') || prePauseReason.startsWith('monthly_budget_exceeded');
      const blockedRun: AutomationRunRecord = {
        id: runId,
        automationId: automation.id,
        trigger: options.trigger,
        isDryRun,
        status: isBudget ? 'budget_exceeded' : 'cancelled',
        sessionId,
        promptSnapshot: automation.prompt,
        startedAt,
        finishedAt: this.nowFn(),
        durationMs: 0,
        ...(options.scheduledFor !== undefined ? { scheduledFor: options.scheduledFor } : {}),
        ...(options.iteration !== undefined ? { iteration: options.iteration } : {}),
        ...(options.triggerEvent ? { triggerEvent: options.triggerEvent } : {}),
        layerUsage: buildNotInvokedLayerUsage(),
        permissionViolations: [],
        failureReason: prePauseReason,
        autoPausedAutomation: true,
        autoPauseReason: prePauseReason,
      };
      this.store.insertRun(blockedRun);
      const updatedAuto = this.store.update(automation.id, {
        enabled: false,
        pausedReason: prePauseReason,
        lastRunAt: startedAt,
        lastRunStatus: blockedRun.status,
        nextRunAt: null,
      })!;
      await this.emitNotificationsNonBlocking(updatedAuto, blockedRun, prePauseReason);
      return { run: blockedRun, automation: updatedAuto };
    }

    const initialRun: AutomationRunRecord = {
      id: runId,
      automationId: automation.id,
      trigger: options.trigger,
      isDryRun,
      status: 'running',
      sessionId,
      promptSnapshot: automation.prompt,
      startedAt,
      ...(options.scheduledFor !== undefined ? { scheduledFor: options.scheduledFor } : {}),
      ...(options.iteration !== undefined ? { iteration: options.iteration } : {}),
      ...(options.triggerEvent ? { triggerEvent: options.triggerEvent } : {}),
      permissionViolations: [],
    };
    this.store.insertRun(initialRun);
    options.onRunStarted?.(initialRun);

    // Pre-run conditional gate (Phase 3): evaluate BEFORE worktree creation or engine.startTask.
    // Security redline: rulePrompt stays strictly in the decision layer; automation.prompt stays verbatim.
    let gateEval: AutomationConditionEvaluation | undefined;
    if (!isDryRun && !options.skipConditionGate && automation.condition?.enabled) {
      const priorRuns = this.store.listRuns(automation.id, 30);
      gateEval = await evaluateAutomationConditionGate({
        automation,
        trigger: options.trigger,
        triggerEvent: options.triggerEvent,
        decisionService: this.engine.getDecisionService(),
        priorRuns,
        sessionId,
        runId,
        nowFn: this.nowFn,
      });

      if (gateEval.decision === 'skip') {
        const finishedAt = this.nowFn();
        const gateLayerUsage = buildGateOnlyLayerUsage(gateEval);
        const decTokens =
          gateLayerUsage.decision.status === 'measured'
            ? (gateLayerUsage.decision.totalTokens ?? 0)
            : 0;
        const decCost =
          gateLayerUsage.decision.status === 'measured' &&
          gateLayerUsage.decision.costStatus === 'measured'
            ? (gateLayerUsage.decision.costUsd ?? 0)
            : 0;
        const decUnmeasured = gateLayerUsage.decision.status === 'unmeasured' ? 1 : 0;

        const skippedRun = this.store.updateRun(runId, {
          status: 'skipped',
          finishedAt,
          durationMs: Math.max(0, finishedAt - startedAt),
          layerUsage: gateLayerUsage,
          conditionEvaluation: gateEval,
          outputSummary: `Skipped by conditional gate: ${gateEval.reason}`,
        })!;

        // Do NOT increment iterationsCompleted on skip; still track decision layer usage
        const updatedAuto = this.store.update(automation.id, {
          cumulativeTokensUsed: automation.cumulativeTokensUsed + decTokens,
          cumulativeCostUsd: Number((automation.cumulativeCostUsd + decCost).toFixed(6)),
          monthlyTokensUsed: (automation.monthlyTokensUsed ?? 0) + decTokens,
          monthlyCostUsd: Number(((automation.monthlyCostUsd ?? 0) + decCost).toFixed(6)),
          monthlyDecisionTokensUsed: (automation.monthlyDecisionTokensUsed ?? 0) + decTokens,
          monthlyDecisionCostUsd: Number(
            ((automation.monthlyDecisionCostUsd ?? 0) + decCost).toFixed(6),
          ),
          monthlyUnmeasuredRuns: (automation.monthlyUnmeasuredRuns ?? 0) + decUnmeasured,
          lastRunAt: startedAt,
          lastRunStatus: 'skipped',
        })!;

        await this.emitNotificationsNonBlocking(updatedAuto, skippedRun);
        return { run: skippedRun, automation: updatedAuto };
      }
    }

    // 0. Optional Agent Board integration dispatch (disabled by default)
    let agentBoardResult: AutomationAgentBoardRunResult | undefined;
    const boardMode = automation.agentBoard?.mode ?? 'disabled';
    if (!isDryRun && (boardMode === 'board_only' || boardMode === 'both')) {
      const attemptedAt = this.nowFn();
      if (!this.agentBoardBridge) {
        agentBoardResult = {
          mode: boardMode,
          attempted: true,
          status: boardMode === 'board_only' ? 'failed_fallback_local' : 'failed_alongside_local',
          boardIdOrSlug: automation.agentBoard?.boardIdOrSlug,
          templateId: automation.agentBoard?.templateId,
          errorReason: 'Agent Board bridge is not configured; falling back to local run.',
          fallbackToLocalRun: boardMode === 'board_only',
          attemptedAt,
        };
      } else {
        const dispatch = await this.agentBoardBridge.createTaskForRun(
          automation,
          runId,
          options.trigger,
        );
        if (dispatch.ok) {
          agentBoardResult = {
            mode: boardMode,
            attempted: true,
            status: 'created',
            transport: dispatch.transport,
            ...(automation.agentBoard?.boardIdOrSlug
              ? { boardIdOrSlug: automation.agentBoard.boardIdOrSlug }
              : {}),
            ...(automation.agentBoard?.templateId
              ? { templateId: automation.agentBoard.templateId }
              : {}),
            ...(dispatch.taskId ? { taskId: dispatch.taskId } : {}),
            ...(dispatch.taskKey ? { taskKey: dispatch.taskKey } : {}),
            ...(dispatch.taskUrl ? { taskUrl: dispatch.taskUrl } : {}),
            fallbackToLocalRun: false,
            attemptedAt,
          };

          if (boardMode === 'board_only') {
            const finishedAt = this.nowFn();
            const isScheduledTrigger =
              options.trigger === 'schedule' || options.trigger === 'catch_up';
            const nextIterationsCompleted = isScheduledTrigger
              ? automation.iterationsCompleted + 1
              : automation.iterationsCompleted;
            const autoPauseReason =
              nextIterationsCompleted >= automation.maxIterations
                ? `Reached maxIterations (${nextIterationsCompleted}/${automation.maxIterations})`
                : undefined;

            const boardOnlyRun = this.store.updateRun(runId, {
              status: 'succeeded',
              finishedAt,
              durationMs: Math.max(0, finishedAt - startedAt),
              layerUsage: buildNotInvokedLayerUsage(),
              agentBoardResult,
              outputSummary: dispatch.taskKey
                ? `Created Agent Board task ${dispatch.taskKey} (local run skipped per board_only mode).`
                : 'Created Agent Board task (local run skipped per board_only mode).',
              autoPausedAutomation: Boolean(autoPauseReason),
              ...(autoPauseReason ? { autoPauseReason } : {}),
            })!;
            const updatedAuto = this.store.update(automation.id, {
              iterationsCompleted: nextIterationsCompleted,
              lastRunAt: startedAt,
              lastRunStatus: 'succeeded',
              ...(autoPauseReason
                ? { enabled: false, pausedReason: autoPauseReason, nextRunAt: null }
                : {}),
            })!;
            await this.emitNotificationsNonBlocking(updatedAuto, boardOnlyRun, autoPauseReason);
            return { run: boardOnlyRun, automation: updatedAuto };
          }
        } else {
          agentBoardResult = {
            mode: boardMode,
            attempted: true,
            status: boardMode === 'board_only' ? 'failed_fallback_local' : 'failed_alongside_local',
            transport: dispatch.transport,
            ...(automation.agentBoard?.boardIdOrSlug
              ? { boardIdOrSlug: automation.agentBoard.boardIdOrSlug }
              : {}),
            ...(automation.agentBoard?.templateId
              ? { templateId: automation.agentBoard.templateId }
              : {}),
            errorReason: dispatch.errorReason || 'Agent Board task creation failed',
            fallbackToLocalRun: boardMode === 'board_only',
            attemptedAt,
          };
        }
      }
    }

    const gitService = this.engine.getGitCheckpointService();
    const workspaceRoot = path.resolve(automation.workspaceRoot);
    const isGit = await gitService.isGitRepo(workspaceRoot);
    const strictSecretGuard = createStrictAutomationSecretGuard();

    let execWorkspaceRoot = workspaceRoot;
    let worktreeCreated = false;
    let worktreeBranch: string | undefined;
    let worktreePath: string | undefined;
    const worktreeSessionKey = `auto_${runId}`;
    let checkpointId: string | undefined;

    // 1. Worktree isolation for write-mode (or explicitly opted-in) automations.
    // Security redline: skipCopyEnv=true so .env is NEVER copied into automation worktrees.
    if (automation.worktreeIsolation && isGit) {
      try {
        const wt = await gitService.createWorktree(workspaceRoot, worktreeSessionKey, undefined, {
          skipCopyEnv: true,
        });
        execWorkspaceRoot = wt.worktreePath;
        worktreePath = wt.worktreePath;
        worktreeBranch = wt.branch;
        worktreeCreated = true;
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        const failedRun = this.store.updateRun(runId, {
          status: 'failed',
          finishedAt: this.nowFn(),
          durationMs: Math.max(0, this.nowFn() - startedAt),
          layerUsage: buildNotInvokedLayerUsage(),
          ...(agentBoardResult ? { agentBoardResult } : {}),
          failureReason: `Failed to create isolated worktree: ${errMsg}`,
        })!;
        const updatedAuto = this.store.update(automation.id, {
          lastRunAt: startedAt,
          lastRunStatus: 'failed',
        })!;
        await this.emitNotificationsNonBlocking(updatedAuto, failedRun);
        return { run: failedRun, automation: updatedAuto };
      }
    }

    // 2. Always create checkpoint BEFORE execution
    try {
      const ckpt = await gitService.createCheckpoint(workspaceRoot, {
        sessionId: worktreeCreated ? worktreeSessionKey : sessionId,
        taskId: runId,
        description: `automation:${automation.name}:${runId}`,
        isWorktree: worktreeCreated,
        worktreeBranch,
        worktreePath,
      });
      checkpointId = ckpt.id;
    } catch {
      // Non-fatal fallback for uninitialized repos
    }

    const guardSession = new AutomationToolGuardSession({
      mode: options.mode,
      executionKind: automation.executionKind,
      permissionGrants: automation.permissionGrants,
      fileScope: automation.fileScope,
      secretGuard: strictSecretGuard,
    });

    let executionError: string | undefined;
    try {
      const resolvedCreds: AutomationCredentialResolverResult = options.customProvider
        ? { customProvider: options.customProvider }
        : this.credentialResolver
          ? await this.credentialResolver(automation)
          : {};

      // Use mode: 'code' so granted single read-only run_commands (e.g. git status, gh pr list)
      // are allowed while AutomationToolGuardSession strictly blocks writes in readonly mode,
      // blocks secrets, enforces FileScopeGuard, and eliminates interactive popups.
      await this.engine.startTask(automation.prompt, {
        sessionId,
        mode: 'code',
        provider: resolvedCreds.provider ?? automation.provider,
        model: resolvedCreds.model ?? automation.model,
        apiKey: resolvedCreds.apiKey,
        baseURL: resolvedCreds.baseURL,
        anthropicOAuth: resolvedCreds.anthropicOAuth,
        openaiOAuth: resolvedCreds.openaiOAuth,
        openaiAccountId: resolvedCreds.openaiAccountId,
        customProvider: resolvedCreds.customProvider,
        workspaceRoot: execWorkspaceRoot,
        resetContext: automation.conversationMode === 'new' || isDryRun,
        verbatimPrompt: true,
        autoApprove: false,
        autoTest: false,
        enableCheckpoint: false,
        enableWorktree: false,
        subagentsEnabled: false,
        writablePaths: automation.fileScope?.writablePaths,
        readonlyPaths: automation.fileScope?.readonlyPaths,
        secretGuard: strictSecretGuard,
        unattendedGuard: guardSession,
        budgetLimit: {
          maxTokensPerRun: automation.budget.maxTokensPerRun,
          maxCostUsdPerRun: automation.budget.maxCostUsdPerRun,
        },
        maxRuntimeMs: automation.maxRuntimeMs,
      });
    } catch (err) {
      executionError = err instanceof Error ? err.message : String(err);
    }

    const outcome = this.engine.getSessionRunOutcome(sessionId);

    // 3. Post-run FileScopeGuard audit
    if (automation.fileScope && isGit) {
      await auditAndRevertOutOfScopeChanges({
        workspaceRoot: execWorkspaceRoot,
        policy: automation.fileScope,
        gitCheckpointService: gitService,
      }).catch(() => {});
    }

    // 4. Compute diff summary (clean up empty worktrees automatically; keep pending diffs for Accept)
    let diffSummary: AutomationRunDiffSummary | undefined;
    if (isGit) {
      const changes = await gitService.getWorkingTreeChanges(execWorkspaceRoot);
      const files: AutomationDiffFileSummary[] = changes.files.map((f) => ({
        path: f.path,
        status: f.status,
        additions: f.additions,
        deletions: f.deletions,
      }));
      const hasChanges = files.length > 0;
      const rawPreview = hasChanges
        ? await gitService.getDiffPreview(execWorkspaceRoot, 4000)
        : '';
      const safePreview = rawPreview ? redactSecrets(rawPreview).text : undefined;

      if (worktreeCreated && !hasChanges) {
        await gitService.discardWorktree(workspaceRoot, worktreeSessionKey).catch(() => {});
        diffSummary = {
          isWorktree: true,
          ...(checkpointId ? { checkpointId } : {}),
          files: [],
          totalAdditions: 0,
          totalDeletions: 0,
          acceptStatus: 'none',
        };
      } else {
        diffSummary = {
          isWorktree: worktreeCreated,
          ...(worktreeCreated && worktreePath ? { worktreePath } : {}),
          ...(worktreeCreated && worktreeBranch ? { worktreeBranch } : {}),
          ...(checkpointId ? { checkpointId } : {}),
          files,
          totalAdditions: changes.totalAdditions,
          totalDeletions: changes.totalDeletions,
          ...(safePreview ? { patchPreview: safePreview } : {}),
          acceptStatus: worktreeCreated && hasChanges ? 'pending' : 'none',
        };
      }
    }

    // 5. Run VerificationRunner at end of every run when enabled
    let verificationReport: VerificationReport | undefined;
    if (automation.verificationEnabled) {
      verificationReport = await VerificationRunner.runPipeline({
        workspaceRoot: execWorkspaceRoot,
        mainWorkspaceRoot: workspaceRoot,
        stages: automation.verificationStages,
        commands: automation.verificationCommands,
        timeoutMs: Math.min(automation.maxRuntimeMs, 120_000),
        executeTerminalCommand:
          options.executeTerminalCommand ?? this.defaultExecuteTerminalCommand,
      });
    }

    // 6. Determine truthful dual-layer token/cost metrics (never fabricate/estimate unmeasured values)
    const layerUsage = mergeGateIntoLayerUsage(
      buildTruthfulLayerUsage(outcome, automation.provider, automation.model),
      gateEval,
    );
    const measuredProdTokens =
      layerUsage.production.status === 'measured' ? (layerUsage.production.totalTokens ?? 0) : 0;
    const measuredProdCost =
      layerUsage.production.status === 'measured' && layerUsage.production.costStatus === 'measured'
        ? (layerUsage.production.costUsd ?? 0)
        : 0;
    const measuredDecTokens =
      layerUsage.decision.status === 'measured' ? (layerUsage.decision.totalTokens ?? 0) : 0;
    const measuredDecCost =
      layerUsage.decision.status === 'measured' && layerUsage.decision.costStatus === 'measured'
        ? (layerUsage.decision.costUsd ?? 0)
        : 0;

    const runMeasuredTotalTokens = measuredProdTokens + measuredDecTokens;
    const runMeasuredTotalCost = roundUsd(measuredProdCost + measuredDecCost);
    const isUnmeasuredRun =
      layerUsage.production.status === 'unmeasured' || layerUsage.decision.status === 'unmeasured';

    // Preserve legacy tokenUsage/estimatedCostUsd strictly when measured (omit or 0 cleanly without estimation)
    const tokenUsage: TokenUsage | undefined =
      layerUsage.production.status === 'measured'
        ? {
            promptTokens: layerUsage.production.inputTokens ?? 0,
            completionTokens: layerUsage.production.outputTokens ?? 0,
            totalTokens: layerUsage.production.totalTokens ?? 0,
          }
        : undefined;
    const estimatedCostUsd: number | undefined =
      layerUsage.production.status === 'measured' && layerUsage.production.costStatus === 'measured'
        ? Number((layerUsage.production.costUsd ?? 0).toFixed(6))
        : undefined;

    let finalStatus: AutomationRunStatus = 'succeeded';
    let failureReason: string | undefined;

    if (outcome?.timedOut) {
      finalStatus = 'timeout';
      failureReason = `Run exceeded maxRuntimeMs (${automation.maxRuntimeMs} ms)`;
    } else if (outcome?.budgetExceeded) {
      finalStatus = 'budget_exceeded';
      failureReason = outcome.budgetExceededReason || 'Run exceeded configured budget limit';
    } else if (executionError) {
      finalStatus = 'failed';
      failureReason = redactSecrets(executionError).text;
    } else if (outcome?.status === 'error') {
      finalStatus = 'failed';
      failureReason =
        summarizeOutput(outcome.lastAssistantText, 500) || 'Agent run ended with error status';
    } else if (verificationReport && !verificationReport.passed) {
      finalStatus = 'failed';
      const failedStage = verificationReport.failedStage ?? 'unknown';
      const stageInfo = verificationReport.stages.find((s) => s.stage === failedStage);
      failureReason = stageInfo?.errorSummary
        ? `Verification failed at stage '${failedStage}': ${stageInfo.errorSummary.slice(0, 400)}`
        : `Verification failed at stage '${failedStage}'`;
    } else if (
      options.mode === 'strict' &&
      guardSession.violations.length > 0 &&
      guardSession.allowedToolCalls === 0
    ) {
      finalStatus = 'blocked';
      failureReason = `All tool calls denied (${guardSession.violations.length} violation(s)): ${guardSession.violations[0]!.message}`;
    }

    // Detect needs_human conditions explicitly for proactive notification
    const hasInteractiveViolation = guardSession.violations.some(
      (v) => v.reason === 'interactive_blocked',
    );
    let needsHuman = false;
    let needsHumanReason: string | undefined;
    if (diffSummary?.acceptStatus === 'pending') {
      needsHuman = true;
      needsHumanReason = `Isolated worktree produced ${diffSummary.files.length} file change(s) awaiting human review and accept.`;
    } else if (hasInteractiveViolation) {
      needsHuman = true;
      needsHumanReason =
        'Automation attempted an interactive question (ask_question) that is blocked in unattended mode.';
    } else if (finalStatus === 'blocked') {
      needsHuman = true;
      needsHumanReason =
        failureReason || 'Unattended run was blocked because required permissions were not granted.';
    }

    // 7. Update cumulative & calendar-month counters; auto-pause if budget/iterations/expiry hit
    const isScheduledTrigger = options.trigger === 'schedule' || options.trigger === 'catch_up';
    const nextIterationsCompleted = isScheduledTrigger
      ? automation.iterationsCompleted + 1
      : automation.iterationsCompleted;
    const nextCumulativeTokens = automation.cumulativeTokensUsed + runMeasuredTotalTokens;
    const nextCumulativeCost = Number(
      (automation.cumulativeCostUsd + runMeasuredTotalCost).toFixed(6),
    );
    const nextMonthlyTokens = (automation.monthlyTokensUsed ?? 0) + runMeasuredTotalTokens;
    const nextMonthlyCost = Number(
      ((automation.monthlyCostUsd ?? 0) + runMeasuredTotalCost).toFixed(6),
    );
    const nextMonthlyProdTokens = (automation.monthlyProductionTokensUsed ?? 0) + measuredProdTokens;
    const nextMonthlyProdCost = Number(
      ((automation.monthlyProductionCostUsd ?? 0) + measuredProdCost).toFixed(6),
    );
    const nextMonthlyDecTokens = (automation.monthlyDecisionTokensUsed ?? 0) + measuredDecTokens;
    const nextMonthlyDecCost = Number(
      ((automation.monthlyDecisionCostUsd ?? 0) + measuredDecCost).toFixed(6),
    );
    const nextMonthlyUnmeasuredRuns =
      (automation.monthlyUnmeasuredRuns ?? 0) + (isUnmeasuredRun ? 1 : 0);

    const finishedAt = this.nowFn();
    let autoPauseReason: string | undefined;
    if (finalStatus === 'budget_exceeded') {
      autoPauseReason = failureReason || 'Run exceeded per-run budget cap';
    } else if (nextMonthlyTokens >= automation.budget.monthlyMaxTokens) {
      autoPauseReason = `monthly_budget_exceeded: tokens ${nextMonthlyTokens}/${automation.budget.monthlyMaxTokens} (${automation.budgetMonthKey ?? 'current month'})`;
    } else if (nextMonthlyCost >= automation.budget.monthlyMaxCostUsd) {
      autoPauseReason = `monthly_budget_exceeded: cost $${nextMonthlyCost.toFixed(4)}/$${automation.budget.monthlyMaxCostUsd.toFixed(4)} (${automation.budgetMonthKey ?? 'current month'})`;
    } else if (nextCumulativeTokens >= automation.budget.maxTotalTokens) {
      autoPauseReason = `Exceeded cumulative token budget (${nextCumulativeTokens}/${automation.budget.maxTotalTokens})`;
    } else if (nextCumulativeCost >= automation.budget.maxTotalCostUsd) {
      autoPauseReason = `Exceeded cumulative cost budget ($${nextCumulativeCost.toFixed(4)}/$${automation.budget.maxTotalCostUsd.toFixed(4)})`;
    } else if (nextIterationsCompleted >= automation.maxIterations) {
      autoPauseReason = `Reached maxIterations (${nextIterationsCompleted}/${automation.maxIterations})`;
    } else if (automation.expiresAt !== undefined && finishedAt >= automation.expiresAt) {
      autoPauseReason = `Expired at ${new Date(automation.expiresAt).toISOString()}`;
    }

    const durationMs = Math.max(0, finishedAt - startedAt);
    const updatedRun = this.store.updateRun(runId, {
      status: finalStatus,
      finishedAt,
      durationMs,
      ...(tokenUsage ? { tokenUsage } : {}),
      ...(estimatedCostUsd !== undefined ? { estimatedCostUsd } : {}),
      layerUsage,
      ...(checkpointId ? { checkpointId } : {}),
      ...(diffSummary ? { diffSummary } : {}),
      ...(verificationReport ? { verificationReport } : {}),
      observedPermissions: guardSession.getObservedSuggestions(),
      permissionViolations: guardSession.violations,
      outputSummary: summarizeOutput(outcome?.lastAssistantText),
      ...(failureReason ? { failureReason } : {}),
      ...(needsHuman ? { needsHuman: true, needsHumanReason } : {}),
      ...(agentBoardResult ? { agentBoardResult } : {}),
      ...(gateEval ? { conditionEvaluation: gateEval } : {}),
      autoPausedAutomation: Boolean(autoPauseReason),
      ...(autoPauseReason ? { autoPauseReason } : {}),
    })!;

    const updatedAuto = this.store.update(automation.id, {
      iterationsCompleted: nextIterationsCompleted,
      cumulativeTokensUsed: nextCumulativeTokens,
      cumulativeCostUsd: nextCumulativeCost,
      monthlyTokensUsed: nextMonthlyTokens,
      monthlyCostUsd: nextMonthlyCost,
      monthlyProductionTokensUsed: nextMonthlyProdTokens,
      monthlyProductionCostUsd: nextMonthlyProdCost,
      monthlyDecisionTokensUsed: nextMonthlyDecTokens,
      monthlyDecisionCostUsd: nextMonthlyDecCost,
      monthlyUnmeasuredRuns: nextMonthlyUnmeasuredRuns,
      lastRunAt: startedAt,
      lastRunStatus: finalStatus,
      ...(autoPauseReason
        ? {
            enabled: false,
            pausedReason: autoPauseReason,
            nextRunAt: null,
          }
        : {}),
    })!;

    await this.emitNotificationsNonBlocking(updatedAuto, updatedRun, autoPauseReason);

    return { run: updatedRun, automation: updatedAuto };
  }
}
