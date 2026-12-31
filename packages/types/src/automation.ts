import type { FileScopePolicy, TokenUsage, VerificationReport, VerificationStageName } from './agent.js';
import type { DecisionProviderType } from './decision.js';

export const AUTOMATION_SCOPES = ['workspace', 'global'] as const;
export type AutomationScope = (typeof AUTOMATION_SCOPES)[number];

export const AUTOMATION_CONVERSATION_MODES = ['new', 'reuse'] as const;
export type AutomationConversationMode = (typeof AUTOMATION_CONVERSATION_MODES)[number];

export const AUTOMATION_EXECUTION_KINDS = ['readonly', 'write'] as const;
export type AutomationExecutionKind = (typeof AUTOMATION_EXECUTION_KINDS)[number];

export const AUTOMATION_MISSED_TRIGGER_POLICIES = ['skip', 'catch_up_once'] as const;
export type AutomationMissedTriggerPolicy = (typeof AUTOMATION_MISSED_TRIGGER_POLICIES)[number];

export const AUTOMATION_OVERLAP_POLICIES = ['skip', 'queue', 'parallel'] as const;
export type AutomationOverlapPolicy = (typeof AUTOMATION_OVERLAP_POLICIES)[number];

export const AUTOMATION_RUN_STATUSES = [
  'queued',
  'running',
  'succeeded',
  'failed',
  'blocked',
  'cancelled',
  'budget_exceeded',
  'timeout',
  'skipped',
] as const;
export type AutomationRunStatus = (typeof AUTOMATION_RUN_STATUSES)[number];

export const AUTOMATION_EVENT_TRIGGER_KINDS = [
  'git_push',
  'file_change',
  'webhook',
  'ci_failure',
] as const;
export type AutomationEventTriggerKind = (typeof AUTOMATION_EVENT_TRIGGER_KINDS)[number];

export const AUTOMATION_RUN_TRIGGERS = [
  'schedule',
  'catch_up',
  'run_now',
  'dry_run',
  'git_push',
  'file_change',
  'webhook',
  'ci_failure',
] as const;
export type AutomationRunTrigger = (typeof AUTOMATION_RUN_TRIGGERS)[number];

export const AUTOMATION_CONDITION_FALLBACK_POLICIES = [
  'heuristic',
  'run',
  'skip',
] as const;
export type AutomationConditionFallbackPolicy =
  (typeof AUTOMATION_CONDITION_FALLBACK_POLICIES)[number];

export const DEFAULT_AUTOMATION_TRIGGER_COOLDOWN_MS = 60_000;
export const DEFAULT_AUTOMATION_TRIGGER_DEDUPE_WINDOW_MS = 300_000;
export const MAX_AUTOMATION_TRIGGER_WINDOW_MS = 86_400_000;

export const AUTOMATION_PERMISSION_GRANT_KINDS = ['tool', 'command', 'mcp_tool'] as const;
export type AutomationPermissionGrantKind = (typeof AUTOMATION_PERMISSION_GRANT_KINDS)[number];

export type AutomationPermissionViolationReason =
  | 'not_in_grants'
  | 'file_scope_denied'
  | 'secret_denied'
  | 'interactive_blocked';

export type AutomationDiffAcceptStatus = 'none' | 'pending' | 'accepted' | 'discarded';

export interface AutomationBudget {
  maxTokensPerRun: number;
  maxCostUsdPerRun: number;
  maxTotalTokens: number;
  maxTotalCostUsd: number;
  monthlyMaxTokens: number;
  monthlyMaxCostUsd: number;
}

export const DEFAULT_AUTOMATION_BUDGET: AutomationBudget = {
  maxTokensPerRun: 100_000,
  maxCostUsdPerRun: 0.5,
  maxTotalTokens: 1_000_000,
  maxTotalCostUsd: 5.0,
  monthlyMaxTokens: 1_000_000,
  monthlyMaxCostUsd: 5.0,
};

export const AUTOMATION_NOTIFICATION_EVENTS = [
  'run_completed',
  'run_failed',
  'needs_human',
  'budget_paused',
  'verification_failed',
  'run_skipped',
] as const;
export type AutomationNotificationEventType = (typeof AUTOMATION_NOTIFICATION_EVENTS)[number];

export const DEFAULT_WEBHOOK_MAX_RETRIES = 3;
export const MAX_WEBHOOK_RETRIES = 5;
export const DEFAULT_WEBHOOK_TIMEOUT_MS = 8_000;
export const MIN_WEBHOOK_TIMEOUT_MS = 1_000;
export const MAX_WEBHOOK_TIMEOUT_MS = 30_000;

export const AUTOMATION_AGENT_BOARD_MODES = ['disabled', 'board_only', 'both'] as const;
export type AutomationAgentBoardMode = (typeof AUTOMATION_AGENT_BOARD_MODES)[number];

export const AUTOMATION_AGENT_BOARD_TRANSPORTS = ['mcp', 'http'] as const;
export type AutomationAgentBoardTransport = (typeof AUTOMATION_AGENT_BOARD_TRANSPORTS)[number];

export type AutomationMeasurementStatus = 'measured' | 'unmeasured' | 'not_invoked';
export type AutomationCostMeasurementStatus = 'measured' | 'unmeasured';
export type AutomationRunFilterStatus = AutomationRunStatus | 'needs_human';
export type AutomationNotificationSeverity = 'info' | 'warning' | 'critical';
export type AutomationNotificationChannel = 'desktop' | 'webhook';
export type AutomationNotificationDeliveryStatus = 'sent' | 'failed' | 'skipped';

export const DEFAULT_AUTOMATION_MAX_RUNTIME_MS = 300_000;
export const MIN_AUTOMATION_MAX_RUNTIME_MS = 5_000;
export const MAX_AUTOMATION_MAX_RUNTIME_MS = 3_600_000;

export const DEFAULT_AUTOMATION_MAX_ITERATIONS = 50;
export const MIN_AUTOMATION_MAX_ITERATIONS = 1;
export const MAX_AUTOMATION_MAX_ITERATIONS = 10_000;

export const DEFAULT_AUTOMATION_JITTER_MS = 15_000;
export const MAX_AUTOMATION_JITTER_MS = 300_000;

export const DEFAULT_AUTOMATION_MAX_PARALLEL_RUNS = 1;
export const MAX_AUTOMATION_PARALLEL_RUNS = 5;

export const DEFAULT_AUTOMATION_MODEL = 'gemini-2.5-flash';

export function isAutomationScope(value: unknown): value is AutomationScope {
  return typeof value === 'string' && (AUTOMATION_SCOPES as readonly string[]).includes(value);
}

export function isAutomationConversationMode(value: unknown): value is AutomationConversationMode {
  return (
    typeof value === 'string' &&
    (AUTOMATION_CONVERSATION_MODES as readonly string[]).includes(value)
  );
}

export function isAutomationExecutionKind(value: unknown): value is AutomationExecutionKind {
  return (
    typeof value === 'string' &&
    (AUTOMATION_EXECUTION_KINDS as readonly string[]).includes(value)
  );
}

export function isAutomationMissedTriggerPolicy(
  value: unknown,
): value is AutomationMissedTriggerPolicy {
  return (
    typeof value === 'string' &&
    (AUTOMATION_MISSED_TRIGGER_POLICIES as readonly string[]).includes(value)
  );
}

export function isAutomationOverlapPolicy(value: unknown): value is AutomationOverlapPolicy {
  return (
    typeof value === 'string' &&
    (AUTOMATION_OVERLAP_POLICIES as readonly string[]).includes(value)
  );
}

export function isAutomationNotificationEventType(
  value: unknown,
): value is AutomationNotificationEventType {
  return (
    typeof value === 'string' &&
    (AUTOMATION_NOTIFICATION_EVENTS as readonly string[]).includes(value)
  );
}

export function isAutomationAgentBoardMode(value: unknown): value is AutomationAgentBoardMode {
  return (
    typeof value === 'string' &&
    (AUTOMATION_AGENT_BOARD_MODES as readonly string[]).includes(value)
  );
}

export function isAutomationAgentBoardTransport(
  value: unknown,
): value is AutomationAgentBoardTransport {
  return (
    typeof value === 'string' &&
    (AUTOMATION_AGENT_BOARD_TRANSPORTS as readonly string[]).includes(value)
  );
}

export function isAutomationEventTriggerKind(
  value: unknown,
): value is AutomationEventTriggerKind {
  return (
    typeof value === 'string' &&
    (AUTOMATION_EVENT_TRIGGER_KINDS as readonly string[]).includes(value)
  );
}

export function isAutomationConditionFallbackPolicy(
  value: unknown,
): value is AutomationConditionFallbackPolicy {
  return (
    typeof value === 'string' &&
    (AUTOMATION_CONDITION_FALLBACK_POLICIES as readonly string[]).includes(value)
  );
}

export interface AutomationTriggerSourceConfig {
  enabled: boolean;
  kinds: AutomationEventTriggerKind[];
  cooldownMs: number;
  dedupeWindowMs: number;
  filePatterns?: string[];
  branchPatterns?: string[];
  ciStatuses?: string[];
  webhookEnabled?: boolean;
  hasWebhookSecret?: boolean;
  maskedWebhookSecret?: string;
}

export interface AutomationInboundEvent {
  kind: AutomationEventTriggerKind;
  eventId?: string;
  source: string;
  branch?: string;
  ref?: string;
  commitSha?: string;
  beforeSha?: string;
  changedFiles?: string[];
  diffSummary?: string;
  ciWorkflow?: string;
  ciJob?: string;
  ciStatus?: string;
  ciRunUrl?: string;
  ciErrorSummary?: string;
  payloadSummary?: string;
  receivedAt?: number;
}

export type AutomationTriggerEventOutcome =
  | 'triggered'
  | 'deduplicated'
  | 'cooldown_skipped'
  | 'signature_failed'
  | 'filter_mismatch'
  | 'paused_ignored'
  | 'gate_skipped';

export interface AutomationTriggerAuditRecord {
  id: string;
  automationId?: string;
  automationName?: string;
  kind: AutomationEventTriggerKind;
  source: string;
  outcome: AutomationTriggerEventOutcome;
  dedupeKey?: string;
  reason: string;
  signatureValid?: boolean;
  remoteIp?: string;
  runId?: string;
  conditionDecision?: 'run' | 'skip';
  estimatedSavedCostUsd?: number;
  createdAt: number;
}

export interface AutomationConditionConfig {
  enabled: boolean;
  rulePrompt: string;
  watchPaths?: string[];
  skipWhenNoDiff?: boolean;
  fallbackPolicy?: AutomationConditionFallbackPolicy;
  estimatedTokensPerRun?: number;
  estimatedCostUsdPerRun?: number;
}

export interface AutomationConditionEvaluation {
  evaluated: boolean;
  decision: 'run' | 'skip';
  reason: string;
  decisionSource: 'decision_model' | 'heuristic' | 'no_diff_fast_skip' | 'fallback';
  confidence?: number;
  provider?: string;
  model?: string;
  latencyMs?: number;
  decisionTokens?: number;
  decisionCostUsd?: number;
  decisionMeasured: boolean;
  estimatedSavedTokens?: number;
  estimatedSavedCostUsd?: number;
  savingsMethod?: 'historical_avg' | 'configured_baseline' | 'budget_cap' | 'unmeasured';
  eventContextSummary?: string;
  evaluatedAt: number;
}

export interface AutomationConditionStats {
  automationId: string;
  automationName: string;
  enabled: boolean;
  evaluatedCount: number;
  executedCount: number;
  skippedCount: number;
  skipRatePct: number;
  estimatedSavedTokens: number;
  estimatedSavedCostUsd: number;
  decisionTokensSpent: number;
  decisionCostSpent: number;
}

export type AutomationConditionSummary = AutomationConditionStats;

export interface AutomationConditionOverview {
  generatedAt: number;
  automations: AutomationConditionStats[];
  totals: {
    evaluatedCount: number;
    executedCount: number;
    skippedCount: number;
    skipRatePct: number;
    estimatedSavedTokens: number;
    estimatedSavedCostUsd: number;
    decisionTokensSpent: number;
    decisionCostSpent: number;
  };
  recentDecisions: Array<{
    runId: string;
    automationId: string;
    automationName: string;
    trigger: AutomationRunTrigger;
    startedAt: number;
    evaluation: AutomationConditionEvaluation;
  }>;
}

export interface AutomationDaemonStatus {
  running: boolean;
  pid?: number;
  startedAt?: number;
  uptimeMs?: number;
  workspaceRoot?: string;
  dbPath?: string;
  logPath: string;
  stateFilePath: string;
  httpPort?: number;
  httpBindHost?: string;
  armedAutomations: number;
  watchedWorkspaces: string[];
  lastHeartbeatAt?: number;
  stats: {
    triggersReceived: number;
    runsExecuted: number;
    runsSkippedByGate: number;
    triggersDeduplicated: number;
    triggersCooldownSkipped: number;
    signatureFailures: number;
    estimatedSavedCostUsd: number;
  };
  selfHostedNote: string;
}

export interface AutomationLayerUsageMetrics {
  status: AutomationMeasurementStatus;
  calls?: number;
  measuredCalls?: number;
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  costUsd?: number;
  costStatus: AutomationCostMeasurementStatus;
  provider?: string;
  model?: string;
}

export interface AutomationRunLayerUsage {
  production: AutomationLayerUsageMetrics;
  decision: AutomationLayerUsageMetrics;
}

export interface AutomationMonthlyCostSummary {
  automationId: string;
  automationName: string;
  enabled: boolean;
  pausedReason?: string;
  monthKey: string;
  timezone: string;
  nextResetAt: number;
  monthlyMaxTokens: number;
  monthlyMaxCostUsd: number;
  production: {
    measuredTokens: number;
    measuredCostUsd: number;
    measuredRuns: number;
    unmeasuredRuns: number;
  };
  decision: {
    measuredTokens: number;
    measuredCostUsd: number;
    measuredCalls: number;
    totalCalls: number;
    unmeasuredRuns: number;
    notInvokedRuns: number;
  };
  combinedMeasuredTokens: number;
  combinedMeasuredCostUsd: number;
  tokenUtilizationPct: number;
  costUtilizationPct: number;
  isOverBudget: boolean;
  totalRunsInMonth: number;
  unmeasuredRuns: number;
}

export interface AutomationCostOverview {
  generatedAt: number;
  automations: AutomationMonthlyCostSummary[];
  totals: {
    productionMeasuredTokens: number;
    productionMeasuredCostUsd: number;
    decisionMeasuredTokens: number;
    decisionMeasuredCostUsd: number;
    decisionMeasuredCalls: number;
    decisionTotalCalls: number;
    combinedMeasuredTokens: number;
    combinedMeasuredCostUsd: number;
    totalRunsInMonth: number;
    unmeasuredRuns: number;
    overBudgetCount: number;
  };
}

export interface AutomationWebhookTarget {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  events: AutomationNotificationEventType[];
  hasSecret: boolean;
  maskedSecret?: string;
  maxRetries: number;
  timeoutMs: number;
  createdAt: number;
  updatedAt: number;
}

export interface CreateAutomationWebhookInput {
  name: string;
  url: string;
  enabled?: boolean;
  events?: AutomationNotificationEventType[];
  secret?: string;
  maxRetries?: number;
  timeoutMs?: number;
}

export interface UpdateAutomationWebhookInput {
  name?: string;
  url?: string;
  enabled?: boolean;
  events?: AutomationNotificationEventType[];
  secret?: string;
  clearSecret?: boolean;
  maxRetries?: number;
  timeoutMs?: number;
}

export interface AutomationNotificationSettings {
  desktopEnabled: boolean;
  desktopEvents: AutomationNotificationEventType[];
  webhookEnabled: boolean;
  webhooks: AutomationWebhookTarget[];
}

export interface AutomationNotificationPreferenceOverride {
  desktopEnabled?: boolean;
  webhookEnabled?: boolean;
  events?: AutomationNotificationEventType[];
}

export interface AutomationNotificationPayload {
  id: string;
  event: AutomationNotificationEventType;
  severity: AutomationNotificationSeverity;
  title: string;
  body: string;
  timestamp: number;
  automationId: string;
  automationName: string;
  runId?: string;
  runStatus?: AutomationRunStatus;
  needsHuman?: boolean;
  needsHumanReason?: string;
  failureReason?: string;
  pausedReason?: string;
  verificationPassed?: boolean;
  failedStage?: VerificationStageName;
  diffFileCount?: number;
  totalAdditions?: number;
  totalDeletions?: number;
  violationsCount?: number;
  productionTokensMeasured?: number;
  decisionTokensMeasured?: number;
  agentBoardTaskKey?: string;
}

export interface AutomationNotificationDeliveryRecord {
  id: string;
  channel: AutomationNotificationChannel;
  event: AutomationNotificationEventType;
  automationId: string;
  automationName: string;
  runId?: string;
  webhookId?: string;
  webhookName?: string;
  targetUrl?: string;
  status: AutomationNotificationDeliveryStatus;
  attempts: number;
  maxAttempts: number;
  httpStatus?: number;
  errorMessage?: string;
  createdAt: number;
  deliveredAt?: number;
}

export interface AutomationTemplateRecommendedGrant {
  kind: AutomationPermissionGrantKind;
  toolName: string;
  commandPattern?: string;
  pathPattern?: string;
  reason: string;
}

export interface AutomationTemplate {
  id: string;
  category: 'review' | 'testing' | 'security' | 'docs' | 'triage';
  name: string;
  description: string;
  prompt: string;
  recommendedCron: string;
  recommendedTimezone: string;
  executionKind: AutomationExecutionKind;
  worktreeIsolation: boolean;
  fileScope?: FileScopePolicy;
  recommendedGrants: AutomationTemplateRecommendedGrant[];
  defaultBudget: AutomationBudget;
  defaultMaxIterations: number;
  defaultMaxRuntimeMs: number;
  verificationEnabled: boolean;
  tags: string[];
}

export interface ApplyAutomationTemplateInput {
  templateId: string;
  workspaceRoot: string;
  name?: string;
  prompt?: string;
  cronExpression?: string;
  timezone?: string;
  scope?: AutomationScope;
  model?: string;
  provider?: string;
  conversationMode?: AutomationConversationMode;
  budget?: Partial<AutomationBudget>;
  maxIterations?: number;
  maxRuntimeMs?: number;
  agentBoard?: AutomationAgentBoardConfig;
  notifications?: AutomationNotificationPreferenceOverride;
}

export interface AutomationAgentBoardConfig {
  mode: AutomationAgentBoardMode;
  transport?: AutomationAgentBoardTransport;
  mcpServerName?: string;
  endpointUrl?: string;
  boardIdOrSlug?: string;
  templateId?: string;
  templateVariables?: Record<string, string>;
  assignedAgentId?: string;
  priority?: 'critical' | 'high' | 'medium' | 'low';
  tags?: string[];
  requiresReview?: boolean;
}

export interface AutomationAgentBoardRunResult {
  mode: AutomationAgentBoardMode;
  attempted: boolean;
  status: 'skipped' | 'created' | 'failed_fallback_local' | 'failed_alongside_local';
  transport?: AutomationAgentBoardTransport;
  boardIdOrSlug?: string;
  templateId?: string;
  taskId?: string;
  taskKey?: string;
  taskUrl?: string;
  errorReason?: string;
  fallbackToLocalRun: boolean;
  attemptedAt: number;
}

export interface AutomationAgentBoardGlobalStatus {
  mcpConnected: boolean;
  mcpServerName?: string;
  httpEndpointConfigured: boolean;
  defaultEndpointUrl?: string;
  tokenConfigured: boolean;
  maskedToken?: string;
}

export interface AutomationAgentBoardBoardInfo {
  id: string;
  slug: string;
  name: string;
}

export interface AutomationAgentBoardTemplateInfo {
  id: string;
  name: string;
  boardId?: string;
}

export interface AutomationAgentBoardCatalog {
  boards: AutomationAgentBoardBoardInfo[];
  templates: AutomationAgentBoardTemplateInfo[];
  error?: string;
}

export interface ListAutomationRunsFilter {
  automationId?: string;
  status?: AutomationRunFilterStatus;
  from?: number;
  to?: number;
  search?: string;
  limit?: number;
}

export interface AutomationDecisionUsageSnapshot {
  provider?: DecisionProviderType;
  model?: string;
  totalCalls: number;
  usageReportedCalls: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  pricingSource?: string;
}

export interface AutomationPermissionGrant {
  id: string;
  kind: AutomationPermissionGrantKind;
  toolName: string;
  commandPattern?: string;
  pathPattern?: string;
  reason?: string;
  approvedAt: number;
  source: 'dry_run_approved' | 'manual';
}

export interface ApproveAutomationGrantInput {
  kind: AutomationPermissionGrantKind;
  toolName: string;
  commandPattern?: string;
  pathPattern?: string;
  reason?: string;
  source?: 'dry_run_approved' | 'manual';
}

export interface AutomationPermissionSuggestion {
  id: string;
  kind: AutomationPermissionGrantKind;
  toolName: string;
  commandPattern?: string;
  pathPattern?: string;
  observedInputPreview: string;
  reason: string;
  alreadyGranted: boolean;
  nonGrantable?: boolean;
  nonGrantableReason?: string;
}

export interface AutomationPermissionViolation {
  timestamp: number;
  toolName: string;
  reason: AutomationPermissionViolationReason;
  target?: string;
  command?: string;
  message: string;
}

export interface AutomationDiffFileSummary {
  path: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed' | 'untracked';
  additions: number;
  deletions: number;
}

export interface AutomationRunDiffSummary {
  isWorktree: boolean;
  worktreePath?: string;
  worktreeBranch?: string;
  checkpointId?: string;
  files: AutomationDiffFileSummary[];
  totalAdditions: number;
  totalDeletions: number;
  patchPreview?: string;
  acceptStatus: AutomationDiffAcceptStatus;
  acceptedAt?: number;
  discardedAt?: number;
  acceptMessage?: string;
}

export interface AutomationRunRecord {
  id: string;
  automationId: string;
  trigger: AutomationRunTrigger;
  isDryRun: boolean;
  status: AutomationRunStatus;
  sessionId: string;
  promptSnapshot: string;
  startedAt: number;
  finishedAt?: number;
  durationMs?: number;
  scheduledFor?: number;
  iteration?: number;
  tokenUsage?: TokenUsage;
  estimatedCostUsd?: number;
  layerUsage?: AutomationRunLayerUsage;
  checkpointId?: string;
  diffSummary?: AutomationRunDiffSummary;
  verificationReport?: VerificationReport;
  observedPermissions?: AutomationPermissionSuggestion[];
  permissionViolations: AutomationPermissionViolation[];
  outputSummary?: string;
  failureReason?: string;
  needsHuman?: boolean;
  needsHumanReason?: string;
  agentBoardResult?: AutomationAgentBoardRunResult;
  triggerEvent?: AutomationInboundEvent;
  conditionEvaluation?: AutomationConditionEvaluation;
  autoPausedAutomation?: boolean;
  autoPauseReason?: string;
}

export interface AutomationRunWithMeta extends AutomationRunRecord {
  automationName: string;
}

export interface AutomationDefinition {
  id: string;
  name: string;
  prompt: string;
  cronExpression: string;
  timezone: string;
  scope: AutomationScope;
  workspaceRoot: string;
  provider?: string;
  model: string;
  conversationMode: AutomationConversationMode;
  reuseSessionId?: string;
  enabled: boolean;
  pausedReason?: string;
  executionKind: AutomationExecutionKind;
  worktreeIsolation: boolean;
  fileScope?: FileScopePolicy;
  permissionGrants: AutomationPermissionGrant[];
  maxRuntimeMs: number;
  budget: AutomationBudget;
  maxIterations: number;
  iterationsCompleted: number;
  expiresAt?: number;
  jitterMs: number;
  missedTriggerPolicy: AutomationMissedTriggerPolicy;
  overlapPolicy: AutomationOverlapPolicy;
  maxParallelRuns: number;
  verificationEnabled: boolean;
  verificationStages?: VerificationStageName[];
  verificationCommands?: Partial<Record<VerificationStageName, string>>;
  cumulativeTokensUsed: number;
  cumulativeCostUsd: number;
  templateId?: string;
  recommendedGrants?: AutomationTemplateRecommendedGrant[];
  budgetMonthKey?: string;
  monthlyTokensUsed?: number;
  monthlyCostUsd?: number;
  monthlyProductionTokensUsed?: number;
  monthlyProductionCostUsd?: number;
  monthlyDecisionTokensUsed?: number;
  monthlyDecisionCostUsd?: number;
  monthlyUnmeasuredRuns?: number;
  notifications?: AutomationNotificationPreferenceOverride;
  agentBoard?: AutomationAgentBoardConfig;
  triggers?: AutomationTriggerSourceConfig;
  condition?: AutomationConditionConfig;
  lastRunAt?: number;
  lastRunStatus?: AutomationRunStatus;
  nextRunAt?: number;
  createdAt: number;
  updatedAt: number;
}

export interface AutomationWithHistory extends AutomationDefinition {
  runHistory: AutomationRunRecord[];
}

export interface CreateAutomationInput {
  name: string;
  prompt: string;
  cronExpression: string;
  timezone?: string;
  scope?: AutomationScope;
  workspaceRoot: string;
  provider?: string;
  model?: string;
  conversationMode?: AutomationConversationMode;
  reuseSessionId?: string;
  executionKind?: AutomationExecutionKind;
  worktreeIsolation?: boolean;
  fileScope?: FileScopePolicy;
  permissionGrants?: AutomationPermissionGrant[];
  maxRuntimeMs?: number;
  budget?: Partial<AutomationBudget>;
  maxIterations?: number;
  expiresAt?: number | null;
  jitterMs?: number;
  missedTriggerPolicy?: AutomationMissedTriggerPolicy;
  overlapPolicy?: AutomationOverlapPolicy;
  maxParallelRuns?: number;
  verificationEnabled?: boolean;
  verificationStages?: VerificationStageName[];
  verificationCommands?: Partial<Record<VerificationStageName, string>>;
  templateId?: string;
  recommendedGrants?: AutomationTemplateRecommendedGrant[];
  notifications?: AutomationNotificationPreferenceOverride;
  agentBoard?: AutomationAgentBoardConfig;
  triggers?: AutomationTriggerSourceConfig;
  condition?: AutomationConditionConfig;
}

export interface UpdateAutomationInput {
  name?: string;
  prompt?: string;
  cronExpression?: string;
  timezone?: string;
  scope?: AutomationScope;
  workspaceRoot?: string;
  provider?: string | null;
  model?: string;
  conversationMode?: AutomationConversationMode;
  reuseSessionId?: string | null;
  executionKind?: AutomationExecutionKind;
  worktreeIsolation?: boolean;
  fileScope?: FileScopePolicy | null;
  maxRuntimeMs?: number;
  budget?: Partial<AutomationBudget>;
  maxIterations?: number;
  expiresAt?: number | null;
  jitterMs?: number;
  missedTriggerPolicy?: AutomationMissedTriggerPolicy;
  overlapPolicy?: AutomationOverlapPolicy;
  maxParallelRuns?: number;
  verificationEnabled?: boolean;
  verificationStages?: VerificationStageName[] | null;
  verificationCommands?: Partial<Record<VerificationStageName, string>> | null;
  templateId?: string | null;
  recommendedGrants?: AutomationTemplateRecommendedGrant[] | null;
  notifications?: AutomationNotificationPreferenceOverride | null;
  agentBoard?: AutomationAgentBoardConfig | null;
  triggers?: AutomationTriggerSourceConfig | null;
  condition?: AutomationConditionConfig | null;
}

export type AutomationCadence =
  | 'hourly'
  | 'daily'
  | 'weekdays'
  | 'weekly'
  | 'monthly'
  | 'custom';

export interface AutomationDecisionIntent {
  cadence: AutomationCadence;
  executionKind: AutomationExecutionKind;
  conversationMode: AutomationConversationMode;
  confidence: number;
  latencyMs: number;
  provider: string;
  model: string;
}

export interface AutomationDraftRequest {
  input: string;
  workspaceRoot: string;
  timezone?: string;
  scope?: AutomationScope;
  preferredModel?: string;
  preferredProvider?: string;
}

export interface AutomationDraft {
  name: string;
  prompt: string;
  cronExpression: string;
  timezone: string;
  scope: AutomationScope;
  workspaceRoot: string;
  provider?: string;
  model: string;
  conversationMode: AutomationConversationMode;
  executionKind: AutomationExecutionKind;
  worktreeIsolation: boolean;
  maxRuntimeMs: number;
  budget: AutomationBudget;
  maxIterations: number;
  jitterMs: number;
  missedTriggerPolicy: AutomationMissedTriggerPolicy;
  overlapPolicy: AutomationOverlapPolicy;
  maxParallelRuns: number;
  verificationEnabled: boolean;
  nextRunPreviewAt?: number;
  parserSource: 'decision_model' | 'heuristic';
  promptSource: 'llm' | 'template';
  decisionConfidence?: number;
  notes?: string[];
}

export interface AutomationExportPayload {
  schemaVersion: 1;
  scope: AutomationScope;
  exportedAt: number;
  workspaceRoot?: string;
  automations: AutomationDefinition[];
}
