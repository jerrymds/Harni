import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { promisify } from 'node:util';
import {
  estimateTokenCostUsd,
  isDecisionProviderType,
  matchPathGlob,
  roundUsd,
  type AutomationConditionEvaluation,
  type AutomationDefinition,
  type AutomationInboundEvent,
  type AutomationRunRecord,
  type AutomationRunTrigger,
} from '@harni/types';
import type { DecisionService } from '../decision/decisionService.js';
import { redactSecrets } from '../utils/secretGuard.js';

const execFileAsync = promisify(execFile);

const MAX_DIFF_SUMMARY_CHARS = 2000;
const GIT_TIMEOUT_MS = 5000;

export interface EvaluateAutomationConditionGateParams {
  automation: AutomationDefinition;
  trigger: AutomationRunTrigger;
  triggerEvent?: AutomationInboundEvent;
  decisionService?: DecisionService;
  priorRuns?: AutomationRunRecord[];
  sessionId?: string;
  runId?: string;
  nowFn?: () => number;
  signal?: AbortSignal;
}

function isSensitiveFilePath(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, '/').toLowerCase();
  const base = path.posix.basename(normalized);
  if (base === '.env' || base.startsWith('.env.')) return true;
  if (base.endsWith('.pem') || base.endsWith('.key') || base.endsWith('.p12')) return true;
  if (normalized.includes('.master.key') || normalized.includes('id_rsa')) return true;
  return false;
}

function normalizeRelPosix(filePath: string): string {
  return filePath.replace(/\\/g, '/').replace(/^\.\//, '').trim();
}

function sanitizeFileList(files: string[] | undefined): string[] {
  if (!Array.isArray(files)) return [];
  const result: string[] = [];
  const seen = new Set<string>();
  for (const raw of files) {
    if (typeof raw !== 'string') continue;
    const norm = normalizeRelPosix(raw);
    if (!norm || isSensitiveFilePath(norm) || seen.has(norm)) continue;
    seen.add(norm);
    result.push(norm);
  }
  return result;
}

function truncateSafe(text: string, maxChars: number): string {
  const redacted = redactSecrets(text.trim()).text;
  if (redacted.length <= maxChars) return redacted;
  return `${redacted.slice(0, maxChars - 1)}…`;
}

async function runGitQuiet(args: string[], cwd: string): Promise<string> {
  try {
    const { stdout } = await execFileAsync('git', args, {
      cwd,
      timeout: GIT_TIMEOUT_MS,
      windowsHide: true,
      maxBuffer: 512 * 1024,
    });
    return String(stdout ?? '').trim();
  } catch {
    return '';
  }
}

async function collectWorkspaceGitContext(workspaceRoot: string): Promise<{
  changedFiles: string[];
  diffSummary: string;
}> {
  if (!workspaceRoot || !fs.existsSync(workspaceRoot)) {
    return { changedFiles: [], diffSummary: '' };
  }
  const inside = await runGitQuiet(['rev-parse', '--is-inside-work-tree'], workspaceRoot);
  if (inside !== 'true') {
    return { changedFiles: [], diffSummary: '' };
  }

  const statusOut = await runGitQuiet(['status', '--short'], workspaceRoot);
  const changedFiles: string[] = [];
  if (statusOut) {
    for (const line of statusOut.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      // Format: XY path or XY old -> new
      const rawPath = line.slice(3).trim();
      const targetPath = rawPath.includes(' -> ') ? rawPath.split(' -> ').pop()!.trim() : rawPath;
      const unquoted = targetPath.replace(/^"|"$/g, '');
      if (unquoted && !isSensitiveFilePath(unquoted)) {
        changedFiles.push(normalizeRelPosix(unquoted));
      }
    }
  }

  const diffStat = await runGitQuiet(['diff', '--stat'], workspaceRoot);
  const cachedStat = await runGitQuiet(['diff', '--cached', '--stat'], workspaceRoot);
  const combinedParts = [
    statusOut
      ? `Status:\n${statusOut
          .split(/\r?\n/)
          .filter((l) => !isSensitiveFilePath(l.slice(3)))
          .slice(0, 40)
          .join('\n')}`
      : '',
    diffStat ? `Unstaged diff:\n${diffStat}` : '',
    cachedStat ? `Staged diff:\n${cachedStat}` : '',
  ].filter(Boolean);

  return {
    changedFiles: sanitizeFileList(changedFiles),
    diffSummary: truncateSafe(combinedParts.join('\n\n'), MAX_DIFF_SUMMARY_CHARS),
  };
}

function buildEventContextSummary(
  trigger: AutomationRunTrigger,
  triggerEvent?: AutomationInboundEvent,
  changedFiles: string[] = [],
): string {
  const parts: string[] = [`trigger=${trigger}`];
  if (triggerEvent) {
    parts.push(`kind=${triggerEvent.kind}`);
    if (triggerEvent.source) parts.push(`source=${triggerEvent.source}`);
    if (triggerEvent.branch) parts.push(`branch=${triggerEvent.branch}`);
    if (triggerEvent.commitSha) parts.push(`commit=${triggerEvent.commitSha.slice(0, 12)}`);
    if (triggerEvent.ciWorkflow) parts.push(`workflow=${triggerEvent.ciWorkflow}`);
    if (triggerEvent.ciStatus) parts.push(`ciStatus=${triggerEvent.ciStatus}`);
    if (triggerEvent.ciErrorSummary) {
      parts.push(`ciError=${truncateSafe(triggerEvent.ciErrorSummary, 240)}`);
    }
    if (triggerEvent.payloadSummary) {
      parts.push(`payload=${truncateSafe(triggerEvent.payloadSummary, 240)}`);
    }
  }
  if (changedFiles.length > 0) {
    parts.push(`files=${changedFiles.slice(0, 15).join(', ')}`);
  }
  return truncateSafe(parts.join(' | '), 600);
}

function matchesWatchPaths(file: string, watchPaths: string[]): boolean {
  const normFile = normalizeRelPosix(file);
  for (const rawPattern of watchPaths) {
    const pattern = normalizeRelPosix(rawPattern);
    if (!pattern) continue;
    if (matchPathGlob(pattern, normFile)) return true;
    // Allow directory prefix shorthand like "src" or "src/"
    if (!pattern.includes('*') && !pattern.includes('?')) {
      const dirPrefix = pattern.endsWith('/') ? pattern : `${pattern}/`;
      if (normFile === pattern || normFile.startsWith(dirPrefix)) {
        return true;
      }
    }
  }
  return false;
}

function computeEstimatedSavings(
  automation: AutomationDefinition,
  priorRuns: AutomationRunRecord[] = [],
): {
  estimatedSavedTokens: number;
  estimatedSavedCostUsd: number;
  savingsMethod: AutomationConditionEvaluation['savingsMethod'];
} {
  const measuredProdRuns = priorRuns.filter(
    (r) =>
      r.layerUsage?.production.status === 'measured' &&
      typeof r.layerUsage.production.totalTokens === 'number' &&
      r.layerUsage.production.totalTokens > 0,
  );

  if (measuredProdRuns.length > 0) {
    let tokenSum = 0;
    let costSum = 0;
    let costCount = 0;
    for (const run of measuredProdRuns) {
      tokenSum += run.layerUsage!.production.totalTokens ?? 0;
      if (
        run.layerUsage!.production.costStatus === 'measured' &&
        typeof run.layerUsage!.production.costUsd === 'number'
      ) {
        costSum += run.layerUsage!.production.costUsd;
        costCount += 1;
      }
    }
    const avgTokens = Math.round(tokenSum / measuredProdRuns.length);
    const avgCost =
      costCount > 0
        ? roundUsd(costSum / costCount)
        : roundUsd(automation.budget.maxCostUsdPerRun);
    return {
      estimatedSavedTokens: avgTokens,
      estimatedSavedCostUsd: avgCost,
      savingsMethod: 'historical_avg',
    };
  }

  const cond = automation.condition;
  if (
    (typeof cond?.estimatedTokensPerRun === 'number' && cond.estimatedTokensPerRun > 0) ||
    (typeof cond?.estimatedCostUsdPerRun === 'number' && cond.estimatedCostUsdPerRun > 0)
  ) {
    return {
      estimatedSavedTokens: Math.round(
        cond?.estimatedTokensPerRun && cond.estimatedTokensPerRun > 0
          ? cond.estimatedTokensPerRun
          : automation.budget.maxTokensPerRun,
      ),
      estimatedSavedCostUsd: roundUsd(
        cond?.estimatedCostUsdPerRun && cond.estimatedCostUsdPerRun > 0
          ? cond.estimatedCostUsdPerRun
          : automation.budget.maxCostUsdPerRun,
      ),
      savingsMethod: 'configured_baseline',
    };
  }

  return {
    estimatedSavedTokens: Math.round(automation.budget.maxTokensPerRun),
    estimatedSavedCostUsd: roundUsd(automation.budget.maxCostUsdPerRun),
    savingsMethod: 'budget_cap',
  };
}

/**
 * Evaluates the pre-run conditional automation gate before allocating a worktree or invoking the production LLM.
 */
export async function evaluateAutomationConditionGate(
  params: EvaluateAutomationConditionGateParams,
): Promise<AutomationConditionEvaluation> {
  const nowFn = params.nowFn ?? (() => Date.now());
  const evaluatedAt = nowFn();
  const { automation, trigger, triggerEvent } = params;
  const condition = automation.condition;

  if (!condition || !condition.enabled) {
    return {
      evaluated: false,
      decision: 'run',
      reason: 'Condition gate is disabled.',
      decisionSource: 'fallback',
      decisionMeasured: false,
      evaluatedAt,
    };
  }

  const eventFiles = sanitizeFileList(triggerEvent?.changedFiles);
  let changedFiles = eventFiles;
  let diffSummary = triggerEvent?.diffSummary
    ? truncateSafe(triggerEvent.diffSummary, MAX_DIFF_SUMMARY_CHARS)
    : '';

  if (changedFiles.length === 0 && !diffSummary) {
    const gitCtx = await collectWorkspaceGitContext(automation.workspaceRoot);
    changedFiles = gitCtx.changedFiles;
    diffSummary = gitCtx.diffSummary;
  }

  const eventContextSummary = buildEventContextSummary(trigger, triggerEvent, changedFiles);

  // Fast-skip when skipWhenNoDiff is enabled and no files/diff were observed
  if (condition.skipWhenNoDiff && changedFiles.length === 0 && !diffSummary.trim()) {
    const savings = computeEstimatedSavings(automation, params.priorRuns);
    return {
      evaluated: true,
      decision: 'skip',
      reason: 'Skipped immediately: skipWhenNoDiff is enabled and no changed files or diff were detected.',
      decisionSource: 'no_diff_fast_skip',
      decisionMeasured: false,
      ...savings,
      eventContextSummary,
      evaluatedAt,
    };
  }

  // Primary path: small DecisionService model evaluates rulePrompt + event/diff context
  if (params.decisionService && params.decisionService.isAvailable()) {
    const dmRes = await params.decisionService.evaluateAutomationCondition(
      {
        automationName: automation.name,
        rulePrompt: condition.rulePrompt,
        eventSummary: eventContextSummary,
        ...(diffSummary ? { diffSummary } : {}),
        ...(changedFiles.length > 0 ? { changedFiles } : {}),
        ...(condition.watchPaths && condition.watchPaths.length > 0
          ? { watchPaths: condition.watchPaths }
          : {}),
      },
      params.signal,
      {
        ...(params.sessionId ? { sessionId: params.sessionId } : {}),
        ...(params.runId ? { taskId: params.runId } : {}),
      },
    );

    if (dmRes) {
      const usage = dmRes.usage;
      const inputTokens =
        usage && Number.isFinite(usage.totalInputTokens) && usage.totalInputTokens > 0
          ? Math.round(usage.totalInputTokens)
          : 0;
      const outputTokens =
        usage && Number.isFinite(usage.totalOutputTokens) && usage.totalOutputTokens > 0
          ? Math.round(usage.totalOutputTokens)
          : 0;
      const rawTotal =
        usage && Number.isFinite(usage.totalTokens) && usage.totalTokens > 0
          ? Math.round(usage.totalTokens)
          : 0;
      const decisionTokens = rawTotal > 0 ? rawTotal : inputTokens + outputTokens;
      const decisionMeasured = Boolean(
        usage &&
          (inputTokens > 0 ||
            outputTokens > 0 ||
            decisionTokens > 0 ||
            (typeof usage.costUsd === 'number' && Number.isFinite(usage.costUsd))),
      );
      const decisionCostUsd = decisionMeasured
        ? estimateTokenCostUsd({
            provider: isDecisionProviderType(dmRes.provider) ? dmRes.provider : 'custom',
            model: dmRes.model,
            inputTokens,
            outputTokens,
            reportedCostUsd: usage?.costUsd,
            layer: 'decision',
          }).costUsd
        : undefined;

      const savings =
        dmRes.decision === 'skip'
          ? computeEstimatedSavings(automation, params.priorRuns)
          : {};

      return {
        evaluated: true,
        decision: dmRes.decision,
        reason: `Decision model (${dmRes.reasonCategory}): ${dmRes.decision === 'run' ? 'condition satisfied' : 'condition not satisfied'} (confidence ${(dmRes.confidence * 100).toFixed(0)}%).`,
        decisionSource: 'decision_model',
        confidence: dmRes.confidence,
        provider: dmRes.provider,
        model: dmRes.model,
        latencyMs: dmRes.latencyMs,
        ...(decisionMeasured ? { decisionTokens } : {}),
        ...(decisionMeasured && decisionCostUsd !== undefined ? { decisionCostUsd } : {}),
        decisionMeasured,
        ...savings,
        eventContextSummary,
        evaluatedAt,
      };
    }
  }

  // Fallback path when DecisionService is unavailable, disabled, or below minConfidence
  const fallbackPolicy = condition.fallbackPolicy ?? 'heuristic';
  if (fallbackPolicy === 'heuristic') {
    const watchPaths = condition.watchPaths?.filter((p) => p.trim().length > 0) ?? [];
    if (watchPaths.length > 0 && changedFiles.length > 0) {
      const matched = changedFiles.filter((file) => matchesWatchPaths(file, watchPaths));
      if (matched.length > 0) {
        return {
          evaluated: true,
          decision: 'run',
          reason: `Heuristic watchPaths matched ${matched.length} changed file(s): ${matched.slice(0, 5).join(', ')}.`,
          decisionSource: 'heuristic',
          decisionMeasured: false,
          eventContextSummary,
          evaluatedAt,
        };
      }
      const savings = computeEstimatedSavings(automation, params.priorRuns);
      return {
        evaluated: true,
        decision: 'skip',
        reason: `Heuristic watchPaths (${watchPaths.join(', ')}) did not match any of the ${changedFiles.length} changed file(s).`,
        decisionSource: 'heuristic',
        decisionMeasured: false,
        ...savings,
        eventContextSummary,
        evaluatedAt,
      };
    }

    return {
      evaluated: true,
      decision: 'run',
      reason: 'Fallback heuristic allowed execution (no watchPaths exclusion matched).',
      decisionSource: 'fallback',
      decisionMeasured: false,
      eventContextSummary,
      evaluatedAt,
    };
  }

  if (fallbackPolicy === 'skip') {
    const savings = computeEstimatedSavings(automation, params.priorRuns);
    return {
      evaluated: true,
      decision: 'skip',
      reason: 'Decision model unavailable; fallbackPolicy=skip skipped execution.',
      decisionSource: 'fallback',
      decisionMeasured: false,
      ...savings,
      eventContextSummary,
      evaluatedAt,
    };
  }

  return {
    evaluated: true,
    decision: 'run',
    reason: 'Decision model unavailable; fallbackPolicy=run proceeded with execution.',
    decisionSource: 'fallback',
    decisionMeasured: false,
    eventContextSummary,
    evaluatedAt,
  };
}

export const evaluateAutomationGate = evaluateAutomationConditionGate;
