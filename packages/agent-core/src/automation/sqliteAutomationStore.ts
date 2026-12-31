import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import {
  AUTOMATION_NOTIFICATION_EVENTS,
  DEFAULT_AUTOMATION_BUDGET,
  DEFAULT_AUTOMATION_JITTER_MS,
  DEFAULT_AUTOMATION_MAX_ITERATIONS,
  DEFAULT_AUTOMATION_MAX_PARALLEL_RUNS,
  DEFAULT_AUTOMATION_MAX_RUNTIME_MS,
  DEFAULT_AUTOMATION_MODEL,
  DEFAULT_AUTOMATION_TRIGGER_COOLDOWN_MS,
  DEFAULT_AUTOMATION_TRIGGER_DEDUPE_WINDOW_MS,
  DEFAULT_WEBHOOK_MAX_RETRIES,
  DEFAULT_WEBHOOK_TIMEOUT_MS,
  MAX_AUTOMATION_JITTER_MS,
  MAX_AUTOMATION_MAX_ITERATIONS,
  MAX_AUTOMATION_MAX_RUNTIME_MS,
  MAX_AUTOMATION_PARALLEL_RUNS,
  MAX_AUTOMATION_TRIGGER_WINDOW_MS,
  MAX_WEBHOOK_RETRIES,
  MAX_WEBHOOK_TIMEOUT_MS,
  MIN_AUTOMATION_MAX_ITERATIONS,
  MIN_AUTOMATION_MAX_RUNTIME_MS,
  MIN_WEBHOOK_TIMEOUT_MS,
  isAutomationConditionFallbackPolicy,
  isAutomationConversationMode,
  isAutomationEventTriggerKind,
  isAutomationExecutionKind,
  isAutomationMissedTriggerPolicy,
  isAutomationNotificationEventType,
  isAutomationOverlapPolicy,
  isAutomationScope,
  type AutomationAgentBoardConfig,
  type AutomationAgentBoardRunResult,
  type AutomationBudget,
  type AutomationConditionConfig,
  type AutomationConditionEvaluation,
  type AutomationConversationMode,
  type AutomationDefinition,
  type AutomationEventTriggerKind,
  type AutomationExecutionKind,
  type AutomationExportPayload,
  type AutomationInboundEvent,
  type AutomationMissedTriggerPolicy,
  type AutomationNotificationChannel,
  type AutomationNotificationDeliveryRecord,
  type AutomationNotificationDeliveryStatus,
  type AutomationNotificationEventType,
  type AutomationNotificationPreferenceOverride,
  type AutomationNotificationSettings,
  type AutomationOverlapPolicy,
  type AutomationPermissionGrant,
  type AutomationPermissionSuggestion,
  type AutomationPermissionViolation,
  type AutomationRunDiffSummary,
  type AutomationRunLayerUsage,
  type AutomationRunRecord,
  type AutomationRunStatus,
  type AutomationRunTrigger,
  type AutomationRunWithMeta,
  type AutomationScope,
  type AutomationTemplateRecommendedGrant,
  type AutomationTriggerAuditRecord,
  type AutomationTriggerEventOutcome,
  type AutomationTriggerSourceConfig,
  type AutomationWebhookTarget,
  type AutomationWithHistory,
  type CreateAutomationInput,
  type FileScopePolicy,
  type ListAutomationRunsFilter,
  type TokenUsage,
  type UpdateAutomationInput,
  type VerificationReport,
  type VerificationStageName,
} from '@harni/types';
import { isValidIanaTimezone, parseCronExpression } from '../scheduler/schedulerService.js';
import { resolveSafePath } from '../utils/pathSecurity.js';
import { redactSecrets } from '../utils/secretGuard.js';
import { sanitizeAgentBoardConfig } from './automationAgentBoardBridge.js';
import { getAutomationMonthKey, isMonthRolloverNeeded } from './automationBudgetUtils.js';

export interface SqliteAutomationStoreOptions {
  db?: DatabaseSync;
  dbPath?: string;
  globalExportPath?: string;
  autoExportJson?: boolean;
}

export interface ListAutomationsOptions {
  scope?: AutomationScope;
  workspaceRoot?: string;
  runLimit?: number;
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function asOptionalNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function parseOptionalJson<T>(raw: unknown): T | undefined {
  if (typeof raw !== 'string' || !raw) return undefined;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}

export function getSystemTimezone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz && isValidIanaTimezone(tz)) return tz;
  } catch {
    // ignore
  }
  return 'UTC';
}

export function normalizeAutomationBudget(
  input?: Partial<AutomationBudget>,
  base: AutomationBudget = DEFAULT_AUTOMATION_BUDGET,
): AutomationBudget {
  const maxTokensPerRun =
    input?.maxTokensPerRun !== undefined ? Math.round(input.maxTokensPerRun) : base.maxTokensPerRun;
  const maxCostUsdPerRun =
    input?.maxCostUsdPerRun !== undefined ? Number(input.maxCostUsdPerRun) : base.maxCostUsdPerRun;
  const maxTotalTokens =
    input?.maxTotalTokens !== undefined ? Math.round(input.maxTotalTokens) : base.maxTotalTokens;
  const maxTotalCostUsd =
    input?.maxTotalCostUsd !== undefined ? Number(input.maxTotalCostUsd) : base.maxTotalCostUsd;
  const monthlyMaxTokens =
    input?.monthlyMaxTokens !== undefined
      ? Math.round(input.monthlyMaxTokens)
      : input?.maxTotalTokens !== undefined
        ? Math.round(input.maxTotalTokens)
        : base.monthlyMaxTokens;
  const monthlyMaxCostUsd =
    input?.monthlyMaxCostUsd !== undefined
      ? Number(input.monthlyMaxCostUsd)
      : input?.maxTotalCostUsd !== undefined
        ? Number(input.maxTotalCostUsd)
        : base.monthlyMaxCostUsd;

  if (!Number.isFinite(maxTokensPerRun) || maxTokensPerRun <= 0) {
    throw new Error('budget.maxTokensPerRun must be a positive number');
  }
  if (!Number.isFinite(maxCostUsdPerRun) || maxCostUsdPerRun <= 0) {
    throw new Error('budget.maxCostUsdPerRun must be a positive number');
  }
  if (!Number.isFinite(maxTotalTokens) || maxTotalTokens <= 0) {
    throw new Error('budget.maxTotalTokens must be a positive number');
  }
  if (!Number.isFinite(maxTotalCostUsd) || maxTotalCostUsd <= 0) {
    throw new Error('budget.maxTotalCostUsd must be a positive number');
  }
  if (!Number.isFinite(monthlyMaxTokens) || monthlyMaxTokens <= 0) {
    throw new Error('budget.monthlyMaxTokens must be a positive number');
  }
  if (!Number.isFinite(monthlyMaxCostUsd) || monthlyMaxCostUsd <= 0) {
    throw new Error('budget.monthlyMaxCostUsd must be a positive number');
  }
  if (maxTotalTokens < maxTokensPerRun) {
    throw new Error('budget.maxTotalTokens must be greater than or equal to budget.maxTokensPerRun');
  }
  if (maxTotalCostUsd < maxCostUsdPerRun) {
    throw new Error('budget.maxTotalCostUsd must be greater than or equal to budget.maxCostUsdPerRun');
  }
  if (monthlyMaxTokens < maxTokensPerRun) {
    throw new Error('budget.monthlyMaxTokens must be greater than or equal to budget.maxTokensPerRun');
  }
  if (monthlyMaxCostUsd < maxCostUsdPerRun) {
    throw new Error('budget.monthlyMaxCostUsd must be greater than or equal to budget.maxCostUsdPerRun');
  }

  return {
    maxTokensPerRun,
    maxCostUsdPerRun: Number(maxCostUsdPerRun.toFixed(6)),
    maxTotalTokens,
    maxTotalCostUsd: Number(maxTotalCostUsd.toFixed(6)),
    monthlyMaxTokens,
    monthlyMaxCostUsd: Number(monthlyMaxCostUsd.toFixed(6)),
  };
}

function normalizeMaxRuntimeMs(raw: number | undefined, fallback = DEFAULT_AUTOMATION_MAX_RUNTIME_MS): number {
  const value = raw !== undefined ? Math.round(raw) : fallback;
  if (
    !Number.isFinite(value) ||
    value < MIN_AUTOMATION_MAX_RUNTIME_MS ||
    value > MAX_AUTOMATION_MAX_RUNTIME_MS
  ) {
    throw new Error(
      `maxRuntimeMs must be between ${MIN_AUTOMATION_MAX_RUNTIME_MS} and ${MAX_AUTOMATION_MAX_RUNTIME_MS}`,
    );
  }
  return value;
}

function normalizeMaxIterations(raw: number | undefined, fallback = DEFAULT_AUTOMATION_MAX_ITERATIONS): number {
  const value = raw !== undefined ? Math.round(raw) : fallback;
  if (
    !Number.isInteger(value) ||
    value < MIN_AUTOMATION_MAX_ITERATIONS ||
    value > MAX_AUTOMATION_MAX_ITERATIONS
  ) {
    throw new Error(
      `maxIterations must be an integer between ${MIN_AUTOMATION_MAX_ITERATIONS} and ${MAX_AUTOMATION_MAX_ITERATIONS}`,
    );
  }
  return value;
}

function normalizeJitterMs(raw: number | undefined, fallback = DEFAULT_AUTOMATION_JITTER_MS): number {
  const value = raw !== undefined ? Math.round(raw) : fallback;
  if (!Number.isFinite(value) || value < 0 || value > MAX_AUTOMATION_JITTER_MS) {
    throw new Error(`jitterMs must be between 0 and ${MAX_AUTOMATION_JITTER_MS}`);
  }
  return value;
}

function normalizeMaxParallelRuns(
  raw: number | undefined,
  fallback = DEFAULT_AUTOMATION_MAX_PARALLEL_RUNS,
): number {
  const value = raw !== undefined ? Math.round(raw) : fallback;
  if (!Number.isInteger(value) || value < 1 || value > MAX_AUTOMATION_PARALLEL_RUNS) {
    throw new Error(`maxParallelRuns must be an integer between 1 and ${MAX_AUTOMATION_PARALLEL_RUNS}`);
  }
  return value;
}

function normalizeStringList(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const list = raw
    .map((item) => (typeof item === 'string' ? item.trim() : ''))
    .filter((item) => item.length > 0);
  return list.length > 0 ? Array.from(new Set(list)) : undefined;
}

export function normalizeTriggersConfig(
  raw: unknown,
): AutomationTriggerSourceConfig | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const rec = raw as Record<string, unknown>;
  const kindsRaw = Array.isArray(rec.kinds) ? rec.kinds : [];
  const kinds = Array.from(
    new Set(
      kindsRaw.filter((k): k is AutomationEventTriggerKind =>
        isAutomationEventTriggerKind(k),
      ),
    ),
  );
  const rawCooldown =
    typeof rec.cooldownMs === 'number' && Number.isFinite(rec.cooldownMs)
      ? Math.round(rec.cooldownMs)
      : DEFAULT_AUTOMATION_TRIGGER_COOLDOWN_MS;
  const cooldownMs = Math.max(
    0,
    Math.min(MAX_AUTOMATION_TRIGGER_WINDOW_MS, rawCooldown),
  );

  const rawDedupe =
    typeof rec.dedupeWindowMs === 'number' && Number.isFinite(rec.dedupeWindowMs)
      ? Math.round(rec.dedupeWindowMs)
      : DEFAULT_AUTOMATION_TRIGGER_DEDUPE_WINDOW_MS;
  const dedupeWindowMs = Math.max(
    0,
    Math.min(MAX_AUTOMATION_TRIGGER_WINDOW_MS, rawDedupe),
  );

  const filePatterns = normalizeStringList(rec.filePatterns);
  const branchPatterns = normalizeStringList(rec.branchPatterns);
  const ciStatuses = normalizeStringList(rec.ciStatuses);

  return {
    enabled: Boolean(rec.enabled),
    kinds,
    cooldownMs,
    dedupeWindowMs,
    ...(filePatterns ? { filePatterns } : {}),
    ...(branchPatterns ? { branchPatterns } : {}),
    ...(ciStatuses ? { ciStatuses } : {}),
    ...(rec.webhookEnabled !== undefined
      ? { webhookEnabled: Boolean(rec.webhookEnabled) }
      : {}),
  };
}

export function normalizeConditionConfig(
  raw: unknown,
): AutomationConditionConfig | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const rec = raw as Record<string, unknown>;
  const rulePrompt = typeof rec.rulePrompt === 'string' ? rec.rulePrompt.trim() : '';
  const watchPaths = normalizeStringList(rec.watchPaths);
  const fallbackPolicy = isAutomationConditionFallbackPolicy(rec.fallbackPolicy)
    ? rec.fallbackPolicy
    : 'heuristic';
  const estimatedTokensPerRun =
    typeof rec.estimatedTokensPerRun === 'number' &&
    Number.isFinite(rec.estimatedTokensPerRun) &&
    rec.estimatedTokensPerRun > 0
      ? Math.round(rec.estimatedTokensPerRun)
      : undefined;
  const estimatedCostUsdPerRun =
    typeof rec.estimatedCostUsdPerRun === 'number' &&
    Number.isFinite(rec.estimatedCostUsdPerRun) &&
    rec.estimatedCostUsdPerRun > 0
      ? Number(rec.estimatedCostUsdPerRun.toFixed(6))
      : undefined;

  return {
    enabled: Boolean(rec.enabled),
    rulePrompt,
    ...(watchPaths ? { watchPaths } : {}),
    ...(rec.skipWhenNoDiff !== undefined
      ? { skipWhenNoDiff: Boolean(rec.skipWhenNoDiff) }
      : {}),
    fallbackPolicy,
    ...(estimatedTokensPerRun !== undefined ? { estimatedTokensPerRun } : {}),
    ...(estimatedCostUsdPerRun !== undefined ? { estimatedCostUsdPerRun } : {}),
  };
}

function validateCronAndTimezone(cronExpression: string, timezone: string): void {
  const trimmedCron = cronExpression.trim();
  if (!trimmedCron) {
    throw new Error('cronExpression is required');
  }
  parseCronExpression(trimmedCron);
  const trimmedTz = timezone.trim();
  if (!trimmedTz || !isValidIanaTimezone(trimmedTz)) {
    throw new Error(`Invalid IANA timezone: '${timezone}'`);
  }
}

function mapRowToAutomation(row: Record<string, unknown>): AutomationDefinition {
  const scopeRaw = asString(row.scope, 'workspace');
  const scope: AutomationScope = isAutomationScope(scopeRaw) ? scopeRaw : 'workspace';
  const convRaw = asString(row.conversation_mode, 'new');
  const conversationMode: AutomationConversationMode = isAutomationConversationMode(convRaw)
    ? convRaw
    : 'new';
  const kindRaw = asString(row.execution_kind, 'readonly');
  const executionKind: AutomationExecutionKind = isAutomationExecutionKind(kindRaw)
    ? kindRaw
    : 'readonly';
  const missedRaw = asString(row.missed_trigger_policy, 'skip');
  const missedTriggerPolicy: AutomationMissedTriggerPolicy = isAutomationMissedTriggerPolicy(missedRaw)
    ? missedRaw
    : 'skip';
  const overlapRaw = asString(row.overlap_policy, 'skip');
  const overlapPolicy: AutomationOverlapPolicy = isAutomationOverlapPolicy(overlapRaw)
    ? overlapRaw
    : 'skip';

  const budgetParsed = parseJson<Partial<AutomationBudget>>(row.budget_json, DEFAULT_AUTOMATION_BUDGET);
  const maxTotalTokens = asNumber(budgetParsed.maxTotalTokens, DEFAULT_AUTOMATION_BUDGET.maxTotalTokens);
  const maxTotalCostUsd = asNumber(budgetParsed.maxTotalCostUsd, DEFAULT_AUTOMATION_BUDGET.maxTotalCostUsd);
  const budget: AutomationBudget = {
    maxTokensPerRun: asNumber(budgetParsed.maxTokensPerRun, DEFAULT_AUTOMATION_BUDGET.maxTokensPerRun),
    maxCostUsdPerRun: asNumber(budgetParsed.maxCostUsdPerRun, DEFAULT_AUTOMATION_BUDGET.maxCostUsdPerRun),
    maxTotalTokens,
    maxTotalCostUsd,
    monthlyMaxTokens: asNumber(budgetParsed.monthlyMaxTokens, maxTotalTokens),
    monthlyMaxCostUsd: asNumber(budgetParsed.monthlyMaxCostUsd, maxTotalCostUsd),
  };

  const fileScope = parseOptionalJson<FileScopePolicy>(row.file_scope_json);
  const permissionGrants = parseJson<AutomationPermissionGrant[]>(row.permission_grants_json, []);
  const verificationStages = parseOptionalJson<VerificationStageName[]>(row.verification_stages_json);
  const verificationCommands = parseOptionalJson<Partial<Record<VerificationStageName, string>>>(
    row.verification_commands_json,
  );
  const templateId = asOptionalString(row.template_id);
  const recommendedGrants = parseOptionalJson<AutomationTemplateRecommendedGrant[]>(
    row.recommended_grants_json,
  );
  const budgetMonthKey = asOptionalString(row.budget_month_key);
  const notifications = parseOptionalJson<AutomationNotificationPreferenceOverride>(
    row.notifications_json,
  );
  const rawAgentBoard = parseOptionalJson<AutomationAgentBoardConfig>(row.agent_board_json);
  const agentBoard = sanitizeAgentBoardConfig(rawAgentBoard);
  const triggers = normalizeTriggersConfig(
    parseOptionalJson<AutomationTriggerSourceConfig>(row.triggers_json),
  );
  const condition = normalizeConditionConfig(
    parseOptionalJson<AutomationConditionConfig>(row.condition_json),
  );
  const provider = asOptionalString(row.provider);
  const reuseSessionId = asOptionalString(row.reuse_session_id);
  const pausedReason = asOptionalString(row.paused_reason);
  const expiresAt = asOptionalNumber(row.expires_at);
  const lastRunAt = asOptionalNumber(row.last_run_at);
  const lastRunStatus = asOptionalString(row.last_run_status) as AutomationRunStatus | undefined;
  const nextRunAt = asOptionalNumber(row.next_run_at);

  return {
    id: asString(row.id),
    name: asString(row.name),
    prompt: asString(row.prompt),
    cronExpression: asString(row.cron_expression),
    timezone: asString(row.timezone, 'UTC'),
    scope,
    workspaceRoot: asString(row.workspace_root),
    ...(provider !== undefined ? { provider } : {}),
    model: asString(row.model, DEFAULT_AUTOMATION_MODEL),
    conversationMode,
    ...(reuseSessionId !== undefined ? { reuseSessionId } : {}),
    enabled: Number(row.enabled) === 1,
    ...(pausedReason !== undefined ? { pausedReason } : {}),
    executionKind,
    worktreeIsolation: Number(row.worktree_isolation) === 1,
    ...(fileScope !== undefined ? { fileScope } : {}),
    permissionGrants,
    maxRuntimeMs: asNumber(row.max_runtime_ms, DEFAULT_AUTOMATION_MAX_RUNTIME_MS),
    budget,
    maxIterations: asNumber(row.max_iterations, DEFAULT_AUTOMATION_MAX_ITERATIONS),
    iterationsCompleted: asNumber(row.iterations_completed, 0),
    ...(expiresAt !== undefined ? { expiresAt } : {}),
    jitterMs: asNumber(row.jitter_ms, DEFAULT_AUTOMATION_JITTER_MS),
    missedTriggerPolicy,
    overlapPolicy,
    maxParallelRuns: asNumber(row.max_parallel_runs, DEFAULT_AUTOMATION_MAX_PARALLEL_RUNS),
    verificationEnabled: Number(row.verification_enabled) === 1,
    ...(verificationStages !== undefined ? { verificationStages } : {}),
    ...(verificationCommands !== undefined ? { verificationCommands } : {}),
    cumulativeTokensUsed: asNumber(row.cumulative_tokens_used, 0),
    cumulativeCostUsd: asNumber(row.cumulative_cost_usd, 0),
    ...(templateId !== undefined ? { templateId } : {}),
    ...(recommendedGrants !== undefined ? { recommendedGrants } : {}),
    ...(budgetMonthKey !== undefined ? { budgetMonthKey } : {}),
    monthlyTokensUsed: asNumber(row.monthly_tokens_used, 0),
    monthlyCostUsd: asNumber(row.monthly_cost_usd, 0),
    monthlyProductionTokensUsed: asNumber(row.monthly_production_tokens_used, 0),
    monthlyProductionCostUsd: asNumber(row.monthly_production_cost_usd, 0),
    monthlyDecisionTokensUsed: asNumber(row.monthly_decision_tokens_used, 0),
    monthlyDecisionCostUsd: asNumber(row.monthly_decision_cost_usd, 0),
    monthlyUnmeasuredRuns: asNumber(row.monthly_unmeasured_runs, 0),
    ...(notifications !== undefined ? { notifications } : {}),
    ...(agentBoard !== undefined ? { agentBoard } : {}),
    ...(triggers !== undefined ? { triggers } : {}),
    ...(condition !== undefined ? { condition } : {}),
    ...(lastRunAt !== undefined ? { lastRunAt } : {}),
    ...(lastRunStatus !== undefined ? { lastRunStatus } : {}),
    ...(nextRunAt !== undefined ? { nextRunAt } : {}),
    createdAt: asNumber(row.created_at, 0),
    updatedAt: asNumber(row.updated_at, 0),
  };
}

function mapRowToRun(row: Record<string, unknown>): AutomationRunRecord {
  const tokenUsage = parseOptionalJson<TokenUsage>(row.token_usage_json);
  const layerUsage = parseOptionalJson<AutomationRunLayerUsage>(row.layer_usage_json);
  const diffSummary = parseOptionalJson<AutomationRunDiffSummary>(row.diff_summary_json);
  const verificationReport = parseOptionalJson<VerificationReport>(row.verification_report_json);
  const observedPermissions = parseOptionalJson<AutomationPermissionSuggestion[]>(
    row.observed_permissions_json,
  );
  const permissionViolations = parseJson<AutomationPermissionViolation[]>(
    row.permission_violations_json,
    [],
  );
  const agentBoardResult = parseOptionalJson<AutomationAgentBoardRunResult>(
    row.agent_board_result_json,
  );
  const triggerEvent = parseOptionalJson<AutomationInboundEvent>(
    row.trigger_event_json,
  );
  const conditionEvaluation = parseOptionalJson<AutomationConditionEvaluation>(
    row.condition_evaluation_json,
  );

  const finishedAt = asOptionalNumber(row.finished_at);
  const durationMs = asOptionalNumber(row.duration_ms);
  const scheduledFor = asOptionalNumber(row.scheduled_for);
  const iteration = asOptionalNumber(row.iteration);
  const estimatedCostUsd = asOptionalNumber(row.estimated_cost_usd);
  const checkpointId = asOptionalString(row.checkpoint_id);
  const outputSummary = asOptionalString(row.output_summary);
  const failureReason = asOptionalString(row.failure_reason);
  const needsHuman = Number(row.needs_human) === 1;
  const needsHumanReason = asOptionalString(row.needs_human_reason);
  const autoPauseReason = asOptionalString(row.auto_pause_reason);

  return {
    id: asString(row.id),
    automationId: asString(row.automation_id),
    trigger: asString(row.trigger, 'run_now') as AutomationRunTrigger,
    isDryRun: Number(row.is_dry_run) === 1,
    status: asString(row.status, 'running') as AutomationRunStatus,
    sessionId: asString(row.session_id),
    promptSnapshot: asString(row.prompt_snapshot),
    startedAt: asNumber(row.started_at, 0),
    ...(finishedAt !== undefined ? { finishedAt } : {}),
    ...(durationMs !== undefined ? { durationMs } : {}),
    ...(scheduledFor !== undefined ? { scheduledFor } : {}),
    ...(iteration !== undefined ? { iteration } : {}),
    ...(tokenUsage !== undefined ? { tokenUsage } : {}),
    ...(estimatedCostUsd !== undefined ? { estimatedCostUsd } : {}),
    ...(layerUsage !== undefined ? { layerUsage } : {}),
    ...(checkpointId !== undefined ? { checkpointId } : {}),
    ...(diffSummary !== undefined ? { diffSummary } : {}),
    ...(verificationReport !== undefined ? { verificationReport } : {}),
    ...(observedPermissions !== undefined ? { observedPermissions } : {}),
    permissionViolations,
    ...(outputSummary !== undefined ? { outputSummary } : {}),
    ...(failureReason !== undefined ? { failureReason } : {}),
    ...(needsHuman ? { needsHuman: true } : {}),
    ...(needsHumanReason !== undefined ? { needsHumanReason } : {}),
    ...(agentBoardResult !== undefined ? { agentBoardResult } : {}),
    ...(triggerEvent !== undefined ? { triggerEvent } : {}),
    ...(conditionEvaluation !== undefined ? { conditionEvaluation } : {}),
    autoPausedAutomation: Number(row.auto_paused_automation) === 1,
    ...(autoPauseReason !== undefined ? { autoPauseReason } : {}),
  };
}

function sanitizeNotificationEvents(
  raw: unknown,
  fallback: AutomationNotificationEventType[] = [...AUTOMATION_NOTIFICATION_EVENTS],
): AutomationNotificationEventType[] {
  if (!Array.isArray(raw)) return fallback;
  const filtered = raw.filter((item): item is AutomationNotificationEventType =>
    isAutomationNotificationEventType(item),
  );
  return Array.from(new Set(filtered));
}

function sanitizeExportedAutomation(def: AutomationDefinition): AutomationDefinition {
  const safeAgentBoard = sanitizeAgentBoardConfig(def.agentBoard);
  const safeTriggers = normalizeTriggersConfig(def.triggers);
  const safeCondition = def.condition
    ? {
        ...def.condition,
        rulePrompt: redactSecrets(def.condition.rulePrompt).text,
      }
    : undefined;
  return {
    ...def,
    prompt: redactSecrets(def.prompt).text,
    ...(def.pausedReason ? { pausedReason: redactSecrets(def.pausedReason).text } : {}),
    ...(safeAgentBoard ? { agentBoard: safeAgentBoard } : {}),
    ...(safeTriggers ? { triggers: safeTriggers } : {}),
    ...(safeCondition ? { condition: safeCondition } : {}),
  };
}

export class SqliteAutomationStore {
  private readonly db: DatabaseSync;
  private readonly ownsDb: boolean;
  private readonly globalExportPath: string;
  private readonly autoExportJson: boolean;

  constructor(options: SqliteAutomationStoreOptions = {}) {
    this.globalExportPath = path.resolve(
      options.globalExportPath ?? path.join(os.homedir(), '.harni', 'automations.json'),
    );
    this.autoExportJson = options.autoExportJson ?? true;

    if (options.db) {
      this.db = options.db;
      this.ownsDb = false;
    } else {
      const targetPath = options.dbPath ?? ':memory:';
      if (targetPath !== ':memory:') {
        fs.mkdirSync(path.dirname(path.resolve(targetPath)), { recursive: true });
      }
      this.db = new DatabaseSync(targetPath);
      this.ownsDb = true;
      if (targetPath !== ':memory:') {
        this.db.exec('PRAGMA journal_mode = WAL;');
      }
    }

    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS automations (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        prompt TEXT NOT NULL,
        cron_expression TEXT NOT NULL,
        timezone TEXT NOT NULL,
        scope TEXT NOT NULL,
        workspace_root TEXT NOT NULL,
        provider TEXT,
        model TEXT NOT NULL,
        conversation_mode TEXT NOT NULL,
        reuse_session_id TEXT,
        enabled INTEGER NOT NULL DEFAULT 0,
        paused_reason TEXT,
        execution_kind TEXT NOT NULL,
        worktree_isolation INTEGER NOT NULL DEFAULT 0,
        file_scope_json TEXT,
        permission_grants_json TEXT NOT NULL,
        max_runtime_ms INTEGER NOT NULL,
        budget_json TEXT NOT NULL,
        max_iterations INTEGER NOT NULL,
        iterations_completed INTEGER NOT NULL DEFAULT 0,
        expires_at INTEGER,
        jitter_ms INTEGER NOT NULL DEFAULT 15000,
        missed_trigger_policy TEXT NOT NULL DEFAULT 'skip',
        overlap_policy TEXT NOT NULL DEFAULT 'skip',
        max_parallel_runs INTEGER NOT NULL DEFAULT 1,
        verification_enabled INTEGER NOT NULL DEFAULT 1,
        verification_stages_json TEXT,
        verification_commands_json TEXT,
        cumulative_tokens_used INTEGER NOT NULL DEFAULT 0,
        cumulative_cost_usd REAL NOT NULL DEFAULT 0,
        last_run_at INTEGER,
        last_run_status TEXT,
        next_run_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_automations_scope_workspace
        ON automations(scope, workspace_root);

      CREATE TABLE IF NOT EXISTS automation_runs (
        id TEXT PRIMARY KEY,
        automation_id TEXT NOT NULL,
        trigger TEXT NOT NULL,
        is_dry_run INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL,
        session_id TEXT NOT NULL,
        prompt_snapshot TEXT NOT NULL,
        started_at INTEGER NOT NULL,
        finished_at INTEGER,
        duration_ms INTEGER,
        scheduled_for INTEGER,
        iteration INTEGER,
        token_usage_json TEXT,
        estimated_cost_usd REAL,
        checkpoint_id TEXT,
        diff_summary_json TEXT,
        verification_report_json TEXT,
        observed_permissions_json TEXT,
        permission_violations_json TEXT NOT NULL,
        output_summary TEXT,
        failure_reason TEXT,
        auto_paused_automation INTEGER NOT NULL DEFAULT 0,
        auto_pause_reason TEXT,
        FOREIGN KEY(automation_id) REFERENCES automations(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_automation_runs_auto_started
        ON automation_runs(automation_id, started_at DESC);

      CREATE TABLE IF NOT EXISTS automation_notification_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        desktop_enabled INTEGER NOT NULL DEFAULT 1,
        desktop_events_json TEXT NOT NULL,
        webhook_enabled INTEGER NOT NULL DEFAULT 1,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS automation_webhooks (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        url TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        events_json TEXT NOT NULL,
        max_retries INTEGER NOT NULL DEFAULT 3,
        timeout_ms INTEGER NOT NULL DEFAULT 8000,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS automation_notification_deliveries (
        id TEXT PRIMARY KEY,
        channel TEXT NOT NULL,
        event TEXT NOT NULL,
        automation_id TEXT NOT NULL,
        automation_name TEXT NOT NULL,
        run_id TEXT,
        webhook_id TEXT,
        webhook_name TEXT,
        target_url TEXT,
        status TEXT NOT NULL,
        attempts INTEGER NOT NULL,
        max_attempts INTEGER NOT NULL,
        http_status INTEGER,
        error_message TEXT,
        created_at INTEGER NOT NULL,
        delivered_at INTEGER
      );

      CREATE INDEX IF NOT EXISTS idx_automation_deliveries_created
        ON automation_notification_deliveries(created_at DESC);
    `);

    // Idempotent Phase 2 column migrations for existing Phase 1 SQLite DBs
    this.ensureColumn('automations', 'template_id', 'TEXT');
    this.ensureColumn('automations', 'recommended_grants_json', 'TEXT');
    this.ensureColumn('automations', 'budget_month_key', 'TEXT');
    this.ensureColumn('automations', 'monthly_tokens_used', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn('automations', 'monthly_cost_usd', 'REAL NOT NULL DEFAULT 0');
    this.ensureColumn('automations', 'monthly_production_tokens_used', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn('automations', 'monthly_production_cost_usd', 'REAL NOT NULL DEFAULT 0');
    this.ensureColumn('automations', 'monthly_decision_tokens_used', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn('automations', 'monthly_decision_cost_usd', 'REAL NOT NULL DEFAULT 0');
    this.ensureColumn('automations', 'monthly_unmeasured_runs', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn('automations', 'notifications_json', 'TEXT');
    this.ensureColumn('automations', 'agent_board_json', 'TEXT');

    this.ensureColumn('automation_runs', 'layer_usage_json', 'TEXT');
    this.ensureColumn('automation_runs', 'needs_human', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn('automation_runs', 'needs_human_reason', 'TEXT');
    this.ensureColumn('automation_runs', 'agent_board_result_json', 'TEXT');

    // Phase 3 column migrations & trigger audit table
    this.ensureColumn('automations', 'triggers_json', 'TEXT');
    this.ensureColumn('automations', 'condition_json', 'TEXT');
    this.ensureColumn('automation_runs', 'trigger_event_json', 'TEXT');
    this.ensureColumn('automation_runs', 'condition_evaluation_json', 'TEXT');

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS automation_trigger_events (
        id TEXT PRIMARY KEY,
        automation_id TEXT,
        automation_name TEXT,
        kind TEXT NOT NULL,
        source TEXT NOT NULL,
        outcome TEXT NOT NULL,
        dedupe_key TEXT,
        reason TEXT NOT NULL,
        signature_valid INTEGER,
        remote_ip TEXT,
        run_id TEXT,
        condition_decision TEXT,
        estimated_saved_cost_usd REAL,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_automation_trigger_events_created
        ON automation_trigger_events(created_at DESC);

      CREATE INDEX IF NOT EXISTS idx_automation_trigger_events_auto_created
        ON automation_trigger_events(automation_id, created_at DESC);
    `);

    // Seed singleton notification settings row if missing
    this.db
      .prepare(`
        INSERT OR IGNORE INTO automation_notification_settings
          (id, desktop_enabled, desktop_events_json, webhook_enabled, updated_at)
        VALUES (1, 1, ?, 1, ?)
      `)
      .run(JSON.stringify(AUTOMATION_NOTIFICATION_EVENTS), Date.now());
  }

  private ensureColumn(table: string, column: string, definition: string): void {
    const cols = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name?: string }>;
    if (cols.some((c) => c.name === column)) return;
    this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }

  public getGlobalExportPath(): string {
    return this.globalExportPath;
  }

  public getWorkspaceExportPath(workspaceRoot: string): string {
    return resolveSafePath('.harni/automations.json', path.resolve(workspaceRoot));
  }

  public create(input: CreateAutomationInput): AutomationDefinition {
    const name = input.name.trim();
    if (!name) throw new Error('name is required');
    if (!input.prompt || !input.prompt.trim()) {
      throw new Error('prompt is required');
    }
    const workspaceRoot = path.resolve(input.workspaceRoot);
    const timezone = input.timezone?.trim() || getSystemTimezone();
    validateCronAndTimezone(input.cronExpression, timezone);

    const scope: AutomationScope = input.scope && isAutomationScope(input.scope) ? input.scope : 'workspace';
    const conversationMode: AutomationConversationMode =
      input.conversationMode && isAutomationConversationMode(input.conversationMode)
        ? input.conversationMode
        : 'new';
    const executionKind: AutomationExecutionKind =
      input.executionKind && isAutomationExecutionKind(input.executionKind)
        ? input.executionKind
        : 'readonly';
    // Security redline: write-mode automations default to worktree isolation
    const worktreeIsolation =
      input.worktreeIsolation !== undefined
        ? Boolean(input.worktreeIsolation)
        : executionKind === 'write';
    const missedTriggerPolicy: AutomationMissedTriggerPolicy =
      input.missedTriggerPolicy && isAutomationMissedTriggerPolicy(input.missedTriggerPolicy)
        ? input.missedTriggerPolicy
        : 'skip';
    const overlapPolicy: AutomationOverlapPolicy =
      input.overlapPolicy && isAutomationOverlapPolicy(input.overlapPolicy)
        ? input.overlapPolicy
        : 'skip';

    const budget = normalizeAutomationBudget(input.budget);
    const maxRuntimeMs = normalizeMaxRuntimeMs(input.maxRuntimeMs);
    const maxIterations = normalizeMaxIterations(input.maxIterations);
    const jitterMs = normalizeJitterMs(input.jitterMs);
    const maxParallelRuns = normalizeMaxParallelRuns(input.maxParallelRuns);

    const expiresAt =
      input.expiresAt !== undefined && input.expiresAt !== null
        ? Math.round(input.expiresAt)
        : undefined;
    if (expiresAt !== undefined && !Number.isFinite(expiresAt)) {
      throw new Error('expiresAt must be a valid epoch timestamp');
    }

    const now = Date.now();
    const id = `auto_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const model = input.model?.trim() || DEFAULT_AUTOMATION_MODEL;
    const provider = input.provider?.trim() || undefined;
    const reuseSessionId =
      conversationMode === 'reuse'
        ? input.reuseSessionId?.trim() || `auto_reuse_${id}`
        : undefined;
    const permissionGrants = input.permissionGrants ?? [];
    const verificationEnabled = input.verificationEnabled ?? true;

    const safeAgentBoard = sanitizeAgentBoardConfig(input.agentBoard);
    const safeTriggers = normalizeTriggersConfig(input.triggers);
    const safeCondition = normalizeConditionConfig(input.condition);
    const budgetMonthKey = getAutomationMonthKey(now, timezone);

    // Security redline: newly created automations ALWAYS start paused (enabled = false)
    const def: AutomationDefinition = {
      id,
      name,
      prompt: input.prompt,
      cronExpression: input.cronExpression.trim(),
      timezone,
      scope,
      workspaceRoot,
      ...(provider !== undefined ? { provider } : {}),
      model,
      conversationMode,
      ...(reuseSessionId !== undefined ? { reuseSessionId } : {}),
      enabled: false,
      pausedReason: 'created_paused',
      executionKind,
      worktreeIsolation,
      ...(input.fileScope !== undefined ? { fileScope: input.fileScope } : {}),
      permissionGrants,
      maxRuntimeMs,
      budget,
      maxIterations,
      iterationsCompleted: 0,
      ...(expiresAt !== undefined ? { expiresAt } : {}),
      jitterMs,
      missedTriggerPolicy,
      overlapPolicy,
      maxParallelRuns,
      verificationEnabled,
      ...(input.verificationStages !== undefined ? { verificationStages: input.verificationStages } : {}),
      ...(input.verificationCommands !== undefined ? { verificationCommands: input.verificationCommands } : {}),
      cumulativeTokensUsed: 0,
      cumulativeCostUsd: 0,
      ...(input.templateId?.trim() ? { templateId: input.templateId.trim() } : {}),
      ...(input.recommendedGrants ? { recommendedGrants: input.recommendedGrants } : {}),
      budgetMonthKey,
      monthlyTokensUsed: 0,
      monthlyCostUsd: 0,
      monthlyProductionTokensUsed: 0,
      monthlyProductionCostUsd: 0,
      monthlyDecisionTokensUsed: 0,
      monthlyDecisionCostUsd: 0,
      monthlyUnmeasuredRuns: 0,
      ...(input.notifications ? { notifications: input.notifications } : {}),
      ...(safeAgentBoard ? { agentBoard: safeAgentBoard } : {}),
      ...(safeTriggers ? { triggers: safeTriggers } : {}),
      ...(safeCondition ? { condition: safeCondition } : {}),
      createdAt: now,
      updatedAt: now,
    };

    this.db
      .prepare(`
        INSERT INTO automations (
          id, name, prompt, cron_expression, timezone, scope, workspace_root,
          provider, model, conversation_mode, reuse_session_id,
          enabled, paused_reason, execution_kind, worktree_isolation,
          file_scope_json, permission_grants_json, max_runtime_ms, budget_json,
          max_iterations, iterations_completed, expires_at, jitter_ms,
          missed_trigger_policy, overlap_policy, max_parallel_runs,
          verification_enabled, verification_stages_json, verification_commands_json,
          cumulative_tokens_used, cumulative_cost_usd, last_run_at, last_run_status,
          next_run_at, template_id, recommended_grants_json, budget_month_key,
          monthly_tokens_used, monthly_cost_usd, monthly_production_tokens_used,
          monthly_production_cost_usd, monthly_decision_tokens_used,
          monthly_decision_cost_usd, monthly_unmeasured_runs, notifications_json,
          agent_board_json, triggers_json, condition_json, created_at, updated_at
        ) VALUES (
          ?, ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?,
          ?, ?,
          ?, ?, ?,
          ?, ?, ?, ?, ?
        )
      `)
      .run(
        def.id,
        def.name,
        def.prompt,
        def.cronExpression,
        def.timezone,
        def.scope,
        def.workspaceRoot,
        def.provider ?? null,
        def.model,
        def.conversationMode,
        def.reuseSessionId ?? null,
        0,
        def.pausedReason ?? null,
        def.executionKind,
        def.worktreeIsolation ? 1 : 0,
        def.fileScope ? JSON.stringify(def.fileScope) : null,
        JSON.stringify(def.permissionGrants),
        def.maxRuntimeMs,
        JSON.stringify(def.budget),
        def.maxIterations,
        0,
        def.expiresAt ?? null,
        def.jitterMs,
        def.missedTriggerPolicy,
        def.overlapPolicy,
        def.maxParallelRuns,
        def.verificationEnabled ? 1 : 0,
        def.verificationStages ? JSON.stringify(def.verificationStages) : null,
        def.verificationCommands ? JSON.stringify(def.verificationCommands) : null,
        0,
        0,
        null,
        null,
        null,
        def.templateId ?? null,
        def.recommendedGrants ? JSON.stringify(def.recommendedGrants) : null,
        budgetMonthKey,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        def.notifications ? JSON.stringify(def.notifications) : null,
        def.agentBoard ? JSON.stringify(def.agentBoard) : null,
        def.triggers ? JSON.stringify(def.triggers) : null,
        def.condition ? JSON.stringify(def.condition) : null,
        def.createdAt,
        def.updatedAt,
      );

    if (this.autoExportJson) {
      this.safeAutoExport(def.scope, def.workspaceRoot);
    }

    return def;
  }

  public getById(id: string): AutomationDefinition | null {
    const row = this.db
      .prepare('SELECT * FROM automations WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapRowToAutomation(row) : null;
  }

  public getWithHistory(id: string, runLimit = 30): AutomationWithHistory | null {
    const def = this.getById(id);
    if (!def) return null;
    return {
      ...def,
      runHistory: this.listRuns(id, runLimit),
    };
  }

  public list(options: ListAutomationsOptions = {}): AutomationWithHistory[] {
    const clauses: string[] = [];
    const params: SQLInputValue[] = [];

    if (options.scope) {
      clauses.push('scope = ?');
      params.push(options.scope);
    }
    if (options.workspaceRoot) {
      clauses.push('(scope = ? OR workspace_root = ?)');
      params.push('global', path.resolve(options.workspaceRoot));
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db
      .prepare(`SELECT * FROM automations ${whereSql} ORDER BY updated_at DESC, created_at DESC`)
      .all(...params) as Array<Record<string, unknown>>;

    const runLimit = options.runLimit ?? 20;
    return rows.map((row) => {
      const def = mapRowToAutomation(row);
      return {
        ...def,
        runHistory: this.listRuns(def.id, runLimit),
      };
    });
  }

  public update(
    id: string,
    patch: UpdateAutomationInput & {
      enabled?: boolean;
      pausedReason?: string | null;
      permissionGrants?: AutomationPermissionGrant[];
      iterationsCompleted?: number;
      cumulativeTokensUsed?: number;
      cumulativeCostUsd?: number;
      budgetMonthKey?: string | null;
      monthlyTokensUsed?: number;
      monthlyCostUsd?: number;
      monthlyProductionTokensUsed?: number;
      monthlyProductionCostUsd?: number;
      monthlyDecisionTokensUsed?: number;
      monthlyDecisionCostUsd?: number;
      monthlyUnmeasuredRuns?: number;
      lastRunAt?: number | null;
      lastRunStatus?: AutomationRunStatus | null;
      nextRunAt?: number | null;
    },
  ): AutomationDefinition | null {
    const existing = this.getById(id);
    if (!existing) return null;

    const nextCron = patch.cronExpression !== undefined ? patch.cronExpression.trim() : existing.cronExpression;
    const nextTz = patch.timezone !== undefined ? patch.timezone.trim() : existing.timezone;
    validateCronAndTimezone(nextCron, nextTz);

    const nextName = patch.name !== undefined ? patch.name.trim() : existing.name;
    if (!nextName) throw new Error('name must not be empty');
    const nextPrompt = patch.prompt !== undefined ? patch.prompt : existing.prompt;
    if (!nextPrompt.trim()) throw new Error('prompt must not be empty');

    const nextScope = patch.scope && isAutomationScope(patch.scope) ? patch.scope : existing.scope;
    const nextWorkspaceRoot =
      patch.workspaceRoot !== undefined ? path.resolve(patch.workspaceRoot) : existing.workspaceRoot;
    const nextProvider =
      patch.provider === null
        ? undefined
        : patch.provider !== undefined
          ? patch.provider.trim() || undefined
          : existing.provider;
    const nextModel = patch.model !== undefined ? patch.model.trim() || DEFAULT_AUTOMATION_MODEL : existing.model;
    const nextConversationMode =
      patch.conversationMode && isAutomationConversationMode(patch.conversationMode)
        ? patch.conversationMode
        : existing.conversationMode;
    const nextReuseSessionId =
      patch.reuseSessionId === null
        ? undefined
        : patch.reuseSessionId !== undefined
          ? patch.reuseSessionId.trim() || undefined
          : nextConversationMode === 'reuse'
            ? existing.reuseSessionId ?? `auto_reuse_${existing.id}`
            : undefined;
    const nextExecutionKind =
      patch.executionKind && isAutomationExecutionKind(patch.executionKind)
        ? patch.executionKind
        : existing.executionKind;
    const nextWorktreeIsolation =
      patch.worktreeIsolation !== undefined ? Boolean(patch.worktreeIsolation) : existing.worktreeIsolation;
    const nextFileScope =
      patch.fileScope === null
        ? undefined
        : patch.fileScope !== undefined
          ? patch.fileScope
          : existing.fileScope;
    const nextPermissionGrants =
      patch.permissionGrants !== undefined ? patch.permissionGrants : existing.permissionGrants;
    const nextMaxRuntimeMs = normalizeMaxRuntimeMs(patch.maxRuntimeMs, existing.maxRuntimeMs);
    const nextBudget = normalizeAutomationBudget(patch.budget, existing.budget);
    const nextMaxIterations = normalizeMaxIterations(patch.maxIterations, existing.maxIterations);
    const nextIterationsCompleted =
      patch.iterationsCompleted !== undefined
        ? Math.max(0, Math.round(patch.iterationsCompleted))
        : existing.iterationsCompleted;
    const nextExpiresAt =
      patch.expiresAt === null
        ? undefined
        : patch.expiresAt !== undefined
          ? Math.round(patch.expiresAt)
          : existing.expiresAt;
    const nextJitterMs = normalizeJitterMs(patch.jitterMs, existing.jitterMs);
    const nextMissed =
      patch.missedTriggerPolicy && isAutomationMissedTriggerPolicy(patch.missedTriggerPolicy)
        ? patch.missedTriggerPolicy
        : existing.missedTriggerPolicy;
    const nextOverlap =
      patch.overlapPolicy && isAutomationOverlapPolicy(patch.overlapPolicy)
        ? patch.overlapPolicy
        : existing.overlapPolicy;
    const nextMaxParallel = normalizeMaxParallelRuns(patch.maxParallelRuns, existing.maxParallelRuns);
    const nextVerificationEnabled =
      patch.verificationEnabled !== undefined
        ? Boolean(patch.verificationEnabled)
        : existing.verificationEnabled;
    const nextVerificationStages =
      patch.verificationStages === null
        ? undefined
        : patch.verificationStages !== undefined
          ? patch.verificationStages
          : existing.verificationStages;
    const nextVerificationCommands =
      patch.verificationCommands === null
        ? undefined
        : patch.verificationCommands !== undefined
          ? patch.verificationCommands
          : existing.verificationCommands;
    const nextEnabled = patch.enabled !== undefined ? Boolean(patch.enabled) : existing.enabled;
    const nextPausedReason =
      patch.pausedReason === null
        ? undefined
        : patch.pausedReason !== undefined
          ? patch.pausedReason
          : existing.pausedReason;
    const nextCumulativeTokens =
      patch.cumulativeTokensUsed !== undefined
        ? Math.max(0, Math.round(patch.cumulativeTokensUsed))
        : existing.cumulativeTokensUsed;
    const nextCumulativeCost =
      patch.cumulativeCostUsd !== undefined
        ? Number(Math.max(0, patch.cumulativeCostUsd).toFixed(6))
        : existing.cumulativeCostUsd;
    const nextTemplateId =
      patch.templateId === null
        ? undefined
        : patch.templateId !== undefined
          ? patch.templateId.trim() || undefined
          : existing.templateId;
    const nextRecommendedGrants =
      patch.recommendedGrants === null
        ? undefined
        : patch.recommendedGrants !== undefined
          ? patch.recommendedGrants
          : existing.recommendedGrants;
    const nextBudgetMonthKey =
      patch.budgetMonthKey === null
        ? getAutomationMonthKey(Date.now(), nextTz)
        : patch.budgetMonthKey !== undefined
          ? patch.budgetMonthKey
          : existing.budgetMonthKey ?? getAutomationMonthKey(Date.now(), nextTz);
    const nextMonthlyTokens =
      patch.monthlyTokensUsed !== undefined
        ? Math.max(0, Math.round(patch.monthlyTokensUsed))
        : existing.monthlyTokensUsed ?? 0;
    const nextMonthlyCost =
      patch.monthlyCostUsd !== undefined
        ? Number(Math.max(0, patch.monthlyCostUsd).toFixed(6))
        : existing.monthlyCostUsd ?? 0;
    const nextMonthlyProdTokens =
      patch.monthlyProductionTokensUsed !== undefined
        ? Math.max(0, Math.round(patch.monthlyProductionTokensUsed))
        : existing.monthlyProductionTokensUsed ?? 0;
    const nextMonthlyProdCost =
      patch.monthlyProductionCostUsd !== undefined
        ? Number(Math.max(0, patch.monthlyProductionCostUsd).toFixed(6))
        : existing.monthlyProductionCostUsd ?? 0;
    const nextMonthlyDecTokens =
      patch.monthlyDecisionTokensUsed !== undefined
        ? Math.max(0, Math.round(patch.monthlyDecisionTokensUsed))
        : existing.monthlyDecisionTokensUsed ?? 0;
    const nextMonthlyDecCost =
      patch.monthlyDecisionCostUsd !== undefined
        ? Number(Math.max(0, patch.monthlyDecisionCostUsd).toFixed(6))
        : existing.monthlyDecisionCostUsd ?? 0;
    const nextMonthlyUnmeasuredRuns =
      patch.monthlyUnmeasuredRuns !== undefined
        ? Math.max(0, Math.round(patch.monthlyUnmeasuredRuns))
        : existing.monthlyUnmeasuredRuns ?? 0;
    const nextNotifications =
      patch.notifications === null
        ? undefined
        : patch.notifications !== undefined
          ? patch.notifications
          : existing.notifications;
    const nextAgentBoard =
      patch.agentBoard === null
        ? undefined
        : patch.agentBoard !== undefined
          ? sanitizeAgentBoardConfig(patch.agentBoard)
          : existing.agentBoard;
    const nextTriggers =
      patch.triggers === null
        ? undefined
        : patch.triggers !== undefined
          ? normalizeTriggersConfig(patch.triggers)
          : existing.triggers;
    const nextCondition =
      patch.condition === null
        ? undefined
        : patch.condition !== undefined
          ? normalizeConditionConfig(patch.condition)
          : existing.condition;
    const nextLastRunAt =
      patch.lastRunAt === null
        ? undefined
        : patch.lastRunAt !== undefined
          ? patch.lastRunAt
          : existing.lastRunAt;
    const nextLastRunStatus =
      patch.lastRunStatus === null
        ? undefined
        : patch.lastRunStatus !== undefined
          ? patch.lastRunStatus
          : existing.lastRunStatus;
    const nextRunAt =
      patch.nextRunAt === null
        ? undefined
        : patch.nextRunAt !== undefined
          ? patch.nextRunAt
          : existing.nextRunAt;
    const updatedAt = Date.now();

    this.db
      .prepare(`
        UPDATE automations SET
          name = ?, prompt = ?, cron_expression = ?, timezone = ?, scope = ?, workspace_root = ?,
          provider = ?, model = ?, conversation_mode = ?, reuse_session_id = ?,
          enabled = ?, paused_reason = ?, execution_kind = ?, worktree_isolation = ?,
          file_scope_json = ?, permission_grants_json = ?, max_runtime_ms = ?, budget_json = ?,
          max_iterations = ?, iterations_completed = ?, expires_at = ?, jitter_ms = ?,
          missed_trigger_policy = ?, overlap_policy = ?, max_parallel_runs = ?,
          verification_enabled = ?, verification_stages_json = ?, verification_commands_json = ?,
          cumulative_tokens_used = ?, cumulative_cost_usd = ?, last_run_at = ?, last_run_status = ?,
          next_run_at = ?, template_id = ?, recommended_grants_json = ?, budget_month_key = ?,
          monthly_tokens_used = ?, monthly_cost_usd = ?, monthly_production_tokens_used = ?,
          monthly_production_cost_usd = ?, monthly_decision_tokens_used = ?,
          monthly_decision_cost_usd = ?, monthly_unmeasured_runs = ?, notifications_json = ?,
          agent_board_json = ?, triggers_json = ?, condition_json = ?, updated_at = ?
        WHERE id = ?
      `)
      .run(
        nextName,
        nextPrompt,
        nextCron,
        nextTz,
        nextScope,
        nextWorkspaceRoot,
        nextProvider ?? null,
        nextModel,
        nextConversationMode,
        nextReuseSessionId ?? null,
        nextEnabled ? 1 : 0,
        nextPausedReason ?? null,
        nextExecutionKind,
        nextWorktreeIsolation ? 1 : 0,
        nextFileScope ? JSON.stringify(nextFileScope) : null,
        JSON.stringify(nextPermissionGrants),
        nextMaxRuntimeMs,
        JSON.stringify(nextBudget),
        nextMaxIterations,
        nextIterationsCompleted,
        nextExpiresAt ?? null,
        nextJitterMs,
        nextMissed,
        nextOverlap,
        nextMaxParallel,
        nextVerificationEnabled ? 1 : 0,
        nextVerificationStages ? JSON.stringify(nextVerificationStages) : null,
        nextVerificationCommands ? JSON.stringify(nextVerificationCommands) : null,
        nextCumulativeTokens,
        nextCumulativeCost,
        nextLastRunAt ?? null,
        nextLastRunStatus ?? null,
        nextRunAt ?? null,
        nextTemplateId ?? null,
        nextRecommendedGrants ? JSON.stringify(nextRecommendedGrants) : null,
        nextBudgetMonthKey,
        nextMonthlyTokens,
        nextMonthlyCost,
        nextMonthlyProdTokens,
        nextMonthlyProdCost,
        nextMonthlyDecTokens,
        nextMonthlyDecCost,
        nextMonthlyUnmeasuredRuns,
        nextNotifications ? JSON.stringify(nextNotifications) : null,
        nextAgentBoard ? JSON.stringify(nextAgentBoard) : null,
        nextTriggers ? JSON.stringify(nextTriggers) : null,
        nextCondition ? JSON.stringify(nextCondition) : null,
        updatedAt,
        id,
      );

    const updated = this.getById(id)!;
    if (this.autoExportJson) {
      this.safeAutoExport(updated.scope, updated.workspaceRoot);
      if (existing.scope !== updated.scope || existing.workspaceRoot !== updated.workspaceRoot) {
        this.safeAutoExport(existing.scope, existing.workspaceRoot);
      }
    }
    return updated;
  }

  public delete(id: string): boolean {
    const existing = this.getById(id);
    if (!existing) return false;
    this.db.prepare('DELETE FROM automations WHERE id = ?').run(id);
    if (this.autoExportJson) {
      this.safeAutoExport(existing.scope, existing.workspaceRoot);
    }
    return true;
  }

  public ensureMonthRollover(
    idOrDef: string | AutomationDefinition,
    nowMs = Date.now(),
  ): AutomationDefinition {
    const def = typeof idOrDef === 'string' ? this.getById(idOrDef) : idOrDef;
    if (!def) {
      throw new Error(`Automation '${String(idOrDef)}' not found`);
    }
    if (!isMonthRolloverNeeded(def.budgetMonthKey, nowMs, def.timezone)) {
      return def;
    }
    const nextMonthKey = getAutomationMonthKey(nowMs, def.timezone);
    return this.update(def.id, {
      budgetMonthKey: nextMonthKey,
      monthlyTokensUsed: 0,
      monthlyCostUsd: 0,
      monthlyProductionTokensUsed: 0,
      monthlyProductionCostUsd: 0,
      monthlyDecisionTokensUsed: 0,
      monthlyDecisionCostUsd: 0,
      monthlyUnmeasuredRuns: 0,
    })!;
  }

  public insertRun(run: AutomationRunRecord): void {
    this.db
      .prepare(`
        INSERT INTO automation_runs (
          id, automation_id, trigger, is_dry_run, status, session_id, prompt_snapshot,
          started_at, finished_at, duration_ms, scheduled_for, iteration,
          token_usage_json, estimated_cost_usd, layer_usage_json, checkpoint_id, diff_summary_json,
          verification_report_json, observed_permissions_json, permission_violations_json,
          output_summary, failure_reason, needs_human, needs_human_reason,
          agent_board_result_json, trigger_event_json, condition_evaluation_json,
          auto_paused_automation, auto_pause_reason
        ) VALUES (
          ?, ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?,
          ?, ?
        )
      `)
      .run(
        run.id,
        run.automationId,
        run.trigger,
        run.isDryRun ? 1 : 0,
        run.status,
        run.sessionId,
        run.promptSnapshot,
        run.startedAt,
        run.finishedAt ?? null,
        run.durationMs ?? null,
        run.scheduledFor ?? null,
        run.iteration ?? null,
        run.tokenUsage ? JSON.stringify(run.tokenUsage) : null,
        run.estimatedCostUsd ?? null,
        run.layerUsage ? JSON.stringify(run.layerUsage) : null,
        run.checkpointId ?? null,
        run.diffSummary ? JSON.stringify(run.diffSummary) : null,
        run.verificationReport ? JSON.stringify(run.verificationReport) : null,
        run.observedPermissions ? JSON.stringify(run.observedPermissions) : null,
        JSON.stringify(run.permissionViolations ?? []),
        run.outputSummary ?? null,
        run.failureReason ?? null,
        run.needsHuman ? 1 : 0,
        run.needsHumanReason ?? null,
        run.agentBoardResult ? JSON.stringify(run.agentBoardResult) : null,
        run.triggerEvent ? JSON.stringify(run.triggerEvent) : null,
        run.conditionEvaluation ? JSON.stringify(run.conditionEvaluation) : null,
        run.autoPausedAutomation ? 1 : 0,
        run.autoPauseReason ?? null,
      );
  }

  public updateRun(runId: string, patch: Partial<AutomationRunRecord>): AutomationRunRecord | null {
    const existing = this.getRunById(runId);
    if (!existing) return null;

    const merged: AutomationRunRecord = {
      ...existing,
      ...patch,
      permissionViolations: patch.permissionViolations ?? existing.permissionViolations,
    };

    this.db
      .prepare(`
        UPDATE automation_runs SET
          status = ?, finished_at = ?, duration_ms = ?, iteration = ?,
          token_usage_json = ?, estimated_cost_usd = ?, layer_usage_json = ?, checkpoint_id = ?,
          diff_summary_json = ?, verification_report_json = ?,
          observed_permissions_json = ?, permission_violations_json = ?,
          output_summary = ?, failure_reason = ?, needs_human = ?, needs_human_reason = ?,
          agent_board_result_json = ?, trigger_event_json = ?, condition_evaluation_json = ?,
          auto_paused_automation = ?, auto_pause_reason = ?
        WHERE id = ?
      `)
      .run(
        merged.status,
        merged.finishedAt ?? null,
        merged.durationMs ?? null,
        merged.iteration ?? null,
        merged.tokenUsage ? JSON.stringify(merged.tokenUsage) : null,
        merged.estimatedCostUsd ?? null,
        merged.layerUsage ? JSON.stringify(merged.layerUsage) : null,
        merged.checkpointId ?? null,
        merged.diffSummary ? JSON.stringify(merged.diffSummary) : null,
        merged.verificationReport ? JSON.stringify(merged.verificationReport) : null,
        merged.observedPermissions ? JSON.stringify(merged.observedPermissions) : null,
        JSON.stringify(merged.permissionViolations),
        merged.outputSummary ?? null,
        merged.failureReason ?? null,
        merged.needsHuman ? 1 : 0,
        merged.needsHumanReason ?? null,
        merged.agentBoardResult ? JSON.stringify(merged.agentBoardResult) : null,
        merged.triggerEvent ? JSON.stringify(merged.triggerEvent) : null,
        merged.conditionEvaluation ? JSON.stringify(merged.conditionEvaluation) : null,
        merged.autoPausedAutomation ? 1 : 0,
        merged.autoPauseReason ?? null,
        runId,
      );

    return merged;
  }

  public getRunById(runId: string): AutomationRunRecord | null {
    const row = this.db
      .prepare('SELECT * FROM automation_runs WHERE id = ?')
      .get(runId) as Record<string, unknown> | undefined;
    return row ? mapRowToRun(row) : null;
  }

  public listRuns(automationId: string, limit = 30): AutomationRunRecord[] {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
    const rows = this.db
      .prepare(
        'SELECT * FROM automation_runs WHERE automation_id = ? ORDER BY started_at DESC, rowid DESC LIMIT ?',
      )
      .all(automationId, safeLimit) as Array<Record<string, unknown>>;
    return rows.map(mapRowToRun);
  }

  public listRunsFiltered(filter: ListAutomationRunsFilter = {}): AutomationRunWithMeta[] {
    const clauses: string[] = [];
    const params: SQLInputValue[] = [];

    if (filter.automationId && filter.automationId.trim()) {
      clauses.push('r.automation_id = ?');
      params.push(filter.automationId.trim());
    }
    if (filter.status) {
      if (filter.status === 'needs_human') {
        clauses.push('r.needs_human = 1');
      } else {
        clauses.push('r.status = ?');
        params.push(filter.status);
      }
    }
    if (typeof filter.from === 'number' && Number.isFinite(filter.from)) {
      clauses.push('r.started_at >= ?');
      params.push(Math.round(filter.from));
    }
    if (typeof filter.to === 'number' && Number.isFinite(filter.to)) {
      clauses.push('r.started_at <= ?');
      params.push(Math.round(filter.to));
    }
    if (filter.search && filter.search.trim()) {
      const like = `%${filter.search.trim().toLowerCase()}%`;
      clauses.push(
        '(LOWER(a.name) LIKE ? OR LOWER(COALESCE(r.failure_reason, \'\')) LIKE ? OR LOWER(COALESCE(r.output_summary, \'\')) LIKE ? OR LOWER(COALESCE(r.needs_human_reason, \'\')) LIKE ? OR LOWER(r.id) LIKE ?)',
      );
      params.push(like, like, like, like, like);
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const safeLimit = Math.max(1, Math.min(200, Math.floor(filter.limit ?? 50)));
    params.push(safeLimit);

    const rows = this.db
      .prepare(`
        SELECT r.*, a.name AS automation_name
        FROM automation_runs r
        INNER JOIN automations a ON a.id = r.automation_id
        ${whereSql}
        ORDER BY r.started_at DESC, r.rowid DESC
        LIMIT ?
      `)
      .all(...params) as Array<Record<string, unknown>>;

    return rows.map((row) => ({
      ...mapRowToRun(row),
      automationName: asString(row.automation_name, ''),
    }));
  }

  public listRunsForMonth(
    automationId: string,
    monthKey: string,
    timezone: string,
  ): AutomationRunRecord[] {
    const rows = this.db
      .prepare(
        'SELECT * FROM automation_runs WHERE automation_id = ? ORDER BY started_at DESC, rowid DESC LIMIT 500',
      )
      .all(automationId) as Array<Record<string, unknown>>;
    return rows
      .map(mapRowToRun)
      .filter((r) => getAutomationMonthKey(r.startedAt, timezone) === monthKey);
  }

  // --- Notification Settings, Webhooks & Delivery Logs ---

  public getNotificationSettings(): AutomationNotificationSettings {
    const row = this.db
      .prepare('SELECT * FROM automation_notification_settings WHERE id = 1')
      .get() as Record<string, unknown> | undefined;
    const desktopEnabled = row ? Number(row.desktop_enabled) === 1 : true;
    const desktopEvents = row
      ? sanitizeNotificationEvents(parseJson(row.desktop_events_json, AUTOMATION_NOTIFICATION_EVENTS))
      : [...AUTOMATION_NOTIFICATION_EVENTS];
    const webhookEnabled = row ? Number(row.webhook_enabled) === 1 : true;

    return {
      desktopEnabled,
      desktopEvents,
      webhookEnabled,
      webhooks: this.listWebhooks(),
    };
  }

  public updateNotificationSettings(patch: {
    desktopEnabled?: boolean;
    desktopEvents?: AutomationNotificationEventType[];
    webhookEnabled?: boolean;
  }): AutomationNotificationSettings {
    const current = this.getNotificationSettings();
    const nextDesktopEnabled =
      patch.desktopEnabled !== undefined ? Boolean(patch.desktopEnabled) : current.desktopEnabled;
    const nextDesktopEvents =
      patch.desktopEvents !== undefined
        ? sanitizeNotificationEvents(patch.desktopEvents, current.desktopEvents)
        : current.desktopEvents;
    const nextWebhookEnabled =
      patch.webhookEnabled !== undefined ? Boolean(patch.webhookEnabled) : current.webhookEnabled;

    this.db
      .prepare(`
        INSERT INTO automation_notification_settings
          (id, desktop_enabled, desktop_events_json, webhook_enabled, updated_at)
        VALUES (1, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          desktop_enabled = excluded.desktop_enabled,
          desktop_events_json = excluded.desktop_events_json,
          webhook_enabled = excluded.webhook_enabled,
          updated_at = excluded.updated_at
      `)
      .run(
        nextDesktopEnabled ? 1 : 0,
        JSON.stringify(nextDesktopEvents),
        nextWebhookEnabled ? 1 : 0,
        Date.now(),
      );

    return this.getNotificationSettings();
  }

  private mapRowToWebhook(row: Record<string, unknown>): AutomationWebhookTarget {
    return {
      id: asString(row.id),
      name: asString(row.name),
      url: asString(row.url),
      enabled: Number(row.enabled) === 1,
      events: sanitizeNotificationEvents(parseJson(row.events_json, AUTOMATION_NOTIFICATION_EVENTS)),
      hasSecret: false,
      maxRetries: asNumber(row.max_retries, DEFAULT_WEBHOOK_MAX_RETRIES),
      timeoutMs: asNumber(row.timeout_ms, DEFAULT_WEBHOOK_TIMEOUT_MS),
      createdAt: asNumber(row.created_at, 0),
      updatedAt: asNumber(row.updated_at, 0),
    };
  }

  public listWebhooks(): AutomationWebhookTarget[] {
    const rows = this.db
      .prepare('SELECT * FROM automation_webhooks ORDER BY created_at DESC')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapRowToWebhook(r));
  }

  public getWebhookById(id: string): AutomationWebhookTarget | null {
    const row = this.db
      .prepare('SELECT * FROM automation_webhooks WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapRowToWebhook(row) : null;
  }

  public createWebhook(input: {
    name: string;
    url: string;
    enabled: boolean;
    events?: AutomationNotificationEventType[];
    maxRetries?: number;
    timeoutMs?: number;
  }): AutomationWebhookTarget {
    const now = Date.now();
    const id = `wh_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const events = sanitizeNotificationEvents(input.events);
    const maxRetries = Math.max(
      0,
      Math.min(MAX_WEBHOOK_RETRIES, Math.round(input.maxRetries ?? DEFAULT_WEBHOOK_MAX_RETRIES)),
    );
    const timeoutMs = Math.max(
      MIN_WEBHOOK_TIMEOUT_MS,
      Math.min(MAX_WEBHOOK_TIMEOUT_MS, Math.round(input.timeoutMs ?? DEFAULT_WEBHOOK_TIMEOUT_MS)),
    );

    this.db
      .prepare(`
        INSERT INTO automation_webhooks
          (id, name, url, enabled, events_json, max_retries, timeout_ms, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        id,
        input.name.trim(),
        input.url.trim(),
        input.enabled ? 1 : 0,
        JSON.stringify(events),
        maxRetries,
        timeoutMs,
        now,
        now,
      );

    return this.getWebhookById(id)!;
  }

  public updateWebhook(
    id: string,
    patch: {
      name?: string;
      url?: string;
      enabled?: boolean;
      events?: AutomationNotificationEventType[];
      maxRetries?: number;
      timeoutMs?: number;
    },
  ): AutomationWebhookTarget | null {
    const existing = this.getWebhookById(id);
    if (!existing) return null;

    const nextName = patch.name !== undefined ? patch.name.trim() || existing.name : existing.name;
    const nextUrl = patch.url !== undefined ? patch.url.trim() || existing.url : existing.url;
    const nextEnabled = patch.enabled !== undefined ? Boolean(patch.enabled) : existing.enabled;
    const nextEvents =
      patch.events !== undefined ? sanitizeNotificationEvents(patch.events) : existing.events;
    const nextMaxRetries =
      patch.maxRetries !== undefined
        ? Math.max(0, Math.min(MAX_WEBHOOK_RETRIES, Math.round(patch.maxRetries)))
        : existing.maxRetries;
    const nextTimeoutMs =
      patch.timeoutMs !== undefined
        ? Math.max(
            MIN_WEBHOOK_TIMEOUT_MS,
            Math.min(MAX_WEBHOOK_TIMEOUT_MS, Math.round(patch.timeoutMs)),
          )
        : existing.timeoutMs;

    this.db
      .prepare(`
        UPDATE automation_webhooks SET
          name = ?, url = ?, enabled = ?, events_json = ?, max_retries = ?, timeout_ms = ?, updated_at = ?
        WHERE id = ?
      `)
      .run(
        nextName,
        nextUrl,
        nextEnabled ? 1 : 0,
        JSON.stringify(nextEvents),
        nextMaxRetries,
        nextTimeoutMs,
        Date.now(),
        id,
      );

    return this.getWebhookById(id);
  }

  public deleteWebhook(id: string): boolean {
    const res = this.db.prepare('DELETE FROM automation_webhooks WHERE id = ?').run(id);
    return Number(res.changes ?? 0) > 0;
  }

  public insertNotificationDelivery(record: AutomationNotificationDeliveryRecord): void {
    this.db
      .prepare(`
        INSERT INTO automation_notification_deliveries (
          id, channel, event, automation_id, automation_name, run_id,
          webhook_id, webhook_name, target_url, status, attempts, max_attempts,
          http_status, error_message, created_at, delivered_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        record.id,
        record.channel,
        record.event,
        record.automationId,
        record.automationName,
        record.runId ?? null,
        record.webhookId ?? null,
        record.webhookName ?? null,
        record.targetUrl ?? null,
        record.status,
        record.attempts,
        record.maxAttempts,
        record.httpStatus ?? null,
        record.errorMessage ?? null,
        record.createdAt,
        record.deliveredAt ?? null,
      );
  }

  public listNotificationDeliveries(options?: {
    automationId?: string;
    channel?: AutomationNotificationChannel;
    status?: AutomationNotificationDeliveryStatus;
    limit?: number;
  }): AutomationNotificationDeliveryRecord[] {
    const clauses: string[] = [];
    const params: SQLInputValue[] = [];
    if (options?.automationId) {
      clauses.push('automation_id = ?');
      params.push(options.automationId);
    }
    if (options?.channel) {
      clauses.push('channel = ?');
      params.push(options.channel);
    }
    if (options?.status) {
      clauses.push('status = ?');
      params.push(options.status);
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const safeLimit = Math.max(1, Math.min(200, Math.floor(options?.limit ?? 50)));
    params.push(safeLimit);

    const rows = this.db
      .prepare(
        `SELECT * FROM automation_notification_deliveries ${whereSql} ORDER BY created_at DESC, rowid DESC LIMIT ?`,
      )
      .all(...params) as Array<Record<string, unknown>>;

    return rows.map((row) => ({
      id: asString(row.id),
      channel: asString(row.channel, 'desktop') as AutomationNotificationChannel,
      event: asString(row.event, 'run_completed') as AutomationNotificationEventType,
      automationId: asString(row.automation_id),
      automationName: asString(row.automation_name),
      ...(asOptionalString(row.run_id) ? { runId: asOptionalString(row.run_id) } : {}),
      ...(asOptionalString(row.webhook_id) ? { webhookId: asOptionalString(row.webhook_id) } : {}),
      ...(asOptionalString(row.webhook_name) ? { webhookName: asOptionalString(row.webhook_name) } : {}),
      ...(asOptionalString(row.target_url) ? { targetUrl: asOptionalString(row.target_url) } : {}),
      status: asString(row.status, 'sent') as AutomationNotificationDeliveryStatus,
      attempts: asNumber(row.attempts, 0),
      maxAttempts: asNumber(row.max_attempts, 1),
      ...(asOptionalNumber(row.http_status) !== undefined
        ? { httpStatus: asOptionalNumber(row.http_status) }
        : {}),
      ...(asOptionalString(row.error_message) ? { errorMessage: asOptionalString(row.error_message) } : {}),
      createdAt: asNumber(row.created_at, 0),
      ...(asOptionalNumber(row.delivered_at) !== undefined
        ? { deliveredAt: asOptionalNumber(row.delivered_at) }
        : {}),
    }));
  }

  public exportPayload(scope: AutomationScope, workspaceRoot?: string): AutomationExportPayload {
    const items =
      scope === 'workspace'
        ? this.list({
            scope: 'workspace',
            runLimit: 0,
          }).filter(
            (item) =>
              !workspaceRoot ||
              path.resolve(item.workspaceRoot) === path.resolve(workspaceRoot),
          )
        : this.list({ scope: 'global', runLimit: 0 });

    const automations: AutomationDefinition[] = items.map(({ runHistory: _h, ...def }) =>
      sanitizeExportedAutomation(def),
    );

    return {
      schemaVersion: 1,
      scope,
      exportedAt: Date.now(),
      ...(scope === 'workspace' && workspaceRoot
        ? { workspaceRoot: path.resolve(workspaceRoot) }
        : {}),
      automations,
    };
  }

  public exportWorkspaceJson(workspaceRoot: string): string {
    const resolvedRoot = path.resolve(workspaceRoot);
    const targetPath = this.getWorkspaceExportPath(resolvedRoot);
    const payload = this.exportPayload('workspace', resolvedRoot);
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.writeFileSync(targetPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf-8');
    return targetPath;
  }

  public exportGlobalJson(): string {
    const payload = this.exportPayload('global');
    fs.mkdirSync(path.dirname(this.globalExportPath), { recursive: true });
    fs.writeFileSync(this.globalExportPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf-8');
    return this.globalExportPath;
  }

  public importFromJson(
    payload: AutomationExportPayload,
    options?: { overrideWorkspaceRoot?: string; overrideScope?: AutomationScope },
  ): AutomationDefinition[] {
    if (!payload || payload.schemaVersion !== 1 || !Array.isArray(payload.automations)) {
      throw new Error('Invalid automation export payload (expected schemaVersion 1 and automations array)');
    }

    const imported: AutomationDefinition[] = [];
    for (const raw of payload.automations) {
      if (!raw || typeof raw !== 'object') continue;
      const scope = options?.overrideScope ?? raw.scope ?? payload.scope ?? 'workspace';
      const workspaceRoot =
        options?.overrideWorkspaceRoot ?? raw.workspaceRoot ?? payload.workspaceRoot;
      if (!workspaceRoot) {
        throw new Error(`Missing workspaceRoot for imported automation '${raw.name}'`);
      }
      // Always imported paused (enabled: false) per security redline
      const created = this.create({
        name: raw.name,
        prompt: raw.prompt,
        cronExpression: raw.cronExpression,
        timezone: raw.timezone,
        scope,
        workspaceRoot,
        provider: raw.provider,
        model: raw.model,
        conversationMode: raw.conversationMode,
        reuseSessionId: raw.reuseSessionId,
        executionKind: raw.executionKind,
        worktreeIsolation: raw.worktreeIsolation,
        fileScope: raw.fileScope,
        permissionGrants: Array.isArray(raw.permissionGrants) ? raw.permissionGrants : [],
        maxRuntimeMs: raw.maxRuntimeMs,
        budget: raw.budget,
        maxIterations: raw.maxIterations,
        expiresAt: raw.expiresAt ?? null,
        jitterMs: raw.jitterMs,
        missedTriggerPolicy: raw.missedTriggerPolicy,
        overlapPolicy: raw.overlapPolicy,
        maxParallelRuns: raw.maxParallelRuns,
        verificationEnabled: raw.verificationEnabled,
        verificationStages: raw.verificationStages,
        verificationCommands: raw.verificationCommands,
        templateId: raw.templateId,
        recommendedGrants: raw.recommendedGrants,
        notifications: raw.notifications,
        agentBoard: sanitizeAgentBoardConfig(raw.agentBoard),
        triggers: normalizeTriggersConfig(raw.triggers),
        condition: normalizeConditionConfig(raw.condition),
      });
      imported.push(created);
    }

    return imported;
  }

  // --- Phase 3: Trigger Audit Events ---

  private mapRowToTriggerEvent(row: Record<string, unknown>): AutomationTriggerAuditRecord {
    const sigRaw = row.signature_valid;
    const signatureValid =
      sigRaw === null || sigRaw === undefined ? undefined : Number(sigRaw) === 1;
    const conditionDecisionRaw = asOptionalString(row.condition_decision);
    const conditionDecision =
      conditionDecisionRaw === 'run' || conditionDecisionRaw === 'skip'
        ? conditionDecisionRaw
        : undefined;
    const estimatedSavedCostUsd = asOptionalNumber(row.estimated_saved_cost_usd);

    return {
      id: asString(row.id),
      ...(asOptionalString(row.automation_id)
        ? { automationId: asOptionalString(row.automation_id) }
        : {}),
      ...(asOptionalString(row.automation_name)
        ? { automationName: asOptionalString(row.automation_name) }
        : {}),
      kind: asString(row.kind, 'webhook') as AutomationEventTriggerKind,
      source: asString(row.source),
      outcome: asString(row.outcome, 'triggered') as AutomationTriggerEventOutcome,
      ...(asOptionalString(row.dedupe_key)
        ? { dedupeKey: asOptionalString(row.dedupe_key) }
        : {}),
      reason: asString(row.reason),
      ...(signatureValid !== undefined ? { signatureValid } : {}),
      ...(asOptionalString(row.remote_ip) ? { remoteIp: asOptionalString(row.remote_ip) } : {}),
      ...(asOptionalString(row.run_id) ? { runId: asOptionalString(row.run_id) } : {}),
      ...(conditionDecision ? { conditionDecision } : {}),
      ...(estimatedSavedCostUsd !== undefined ? { estimatedSavedCostUsd } : {}),
      createdAt: asNumber(row.created_at, 0),
    };
  }

  public insertTriggerEvent(record: AutomationTriggerAuditRecord): void {
    this.db
      .prepare(`
        INSERT INTO automation_trigger_events (
          id, automation_id, automation_name, kind, source, outcome,
          dedupe_key, reason, signature_valid, remote_ip, run_id,
          condition_decision, estimated_saved_cost_usd, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        record.id,
        record.automationId ?? null,
        record.automationName ?? null,
        record.kind,
        record.source,
        record.outcome,
        record.dedupeKey ?? null,
        redactSecrets(record.reason).text,
        record.signatureValid === undefined ? null : record.signatureValid ? 1 : 0,
        record.remoteIp ?? null,
        record.runId ?? null,
        record.conditionDecision ?? null,
        record.estimatedSavedCostUsd ?? null,
        record.createdAt,
      );
  }

  public listTriggerEvents(filter?: {
    automationId?: string;
    kind?: AutomationEventTriggerKind;
    outcome?: AutomationTriggerEventOutcome;
    limit?: number;
  }): AutomationTriggerAuditRecord[] {
    const clauses: string[] = [];
    const params: SQLInputValue[] = [];
    if (filter?.automationId && filter.automationId.trim()) {
      clauses.push('automation_id = ?');
      params.push(filter.automationId.trim());
    }
    if (filter?.kind) {
      clauses.push('kind = ?');
      params.push(filter.kind);
    }
    if (filter?.outcome) {
      clauses.push('outcome = ?');
      params.push(filter.outcome);
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const safeLimit = Math.max(1, Math.min(200, Math.floor(filter?.limit ?? 50)));
    params.push(safeLimit);

    const rows = this.db
      .prepare(
        `SELECT * FROM automation_trigger_events ${whereSql} ORDER BY created_at DESC, rowid DESC LIMIT ?`,
      )
      .all(...params) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapRowToTriggerEvent(r));
  }

  public updateTriggerEventOutcome(
    id: string,
    patch: {
      outcome?: AutomationTriggerEventOutcome;
      reason?: string;
      runId?: string;
      conditionDecision?: 'run' | 'skip';
      estimatedSavedCostUsd?: number;
    },
  ): AutomationTriggerAuditRecord | null {
    const existingRow = this.db
      .prepare('SELECT * FROM automation_trigger_events WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    if (!existingRow) return null;
    const existing = this.mapRowToTriggerEvent(existingRow);

    const nextOutcome = patch.outcome ?? existing.outcome;
    const nextReason =
      patch.reason !== undefined ? redactSecrets(patch.reason).text : existing.reason;
    const nextRunId = patch.runId !== undefined ? patch.runId : existing.runId;
    const nextDecision =
      patch.conditionDecision !== undefined ? patch.conditionDecision : existing.conditionDecision;
    const nextSaved =
      patch.estimatedSavedCostUsd !== undefined
        ? patch.estimatedSavedCostUsd
        : existing.estimatedSavedCostUsd;

    this.db
      .prepare(`
        UPDATE automation_trigger_events SET
          outcome = ?, reason = ?, run_id = ?, condition_decision = ?, estimated_saved_cost_usd = ?
        WHERE id = ?
      `)
      .run(
        nextOutcome,
        nextReason,
        nextRunId ?? null,
        nextDecision ?? null,
        nextSaved ?? null,
        id,
      );

    return {
      ...existing,
      outcome: nextOutcome,
      reason: nextReason,
      ...(nextRunId !== undefined ? { runId: nextRunId } : {}),
      ...(nextDecision !== undefined ? { conditionDecision: nextDecision } : {}),
      ...(nextSaved !== undefined ? { estimatedSavedCostUsd: nextSaved } : {}),
    };
  }

  private safeAutoExport(scope: AutomationScope, workspaceRoot: string): void {
    try {
      if (scope === 'workspace') {
        if (fs.existsSync(workspaceRoot)) {
          this.exportWorkspaceJson(workspaceRoot);
        }
      } else {
        this.exportGlobalJson();
      }
    } catch {
      // Auto-export best effort; SQLite remains the authoritative runtime store
    }
  }

  public close(): void {
    if (this.ownsDb) {
      this.db.close();
    }
  }
}
