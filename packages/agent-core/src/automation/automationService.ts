import { EventEmitter } from 'node:events';
import {
  DEFAULT_AUTOMATION_TRIGGER_COOLDOWN_MS,
  DEFAULT_AUTOMATION_TRIGGER_DEDUPE_WINDOW_MS,
  roundUsd,
  type AppLocale,
  type ApplyAutomationTemplateInput,
  type ApproveAutomationGrantInput,
  type AutomationAgentBoardCatalog,
  type AutomationAgentBoardGlobalStatus,
  type AutomationAgentBoardTransport,
  type AutomationConditionOverview,
  type AutomationConditionStats,
  type AutomationCostOverview,
  type AutomationDefinition,
  type AutomationDraft,
  type AutomationDraftRequest,
  type AutomationEventTriggerKind,
  type AutomationExportPayload,
  type AutomationInboundEvent,
  type AutomationNotificationDeliveryRecord,
  type AutomationNotificationEventType,
  type AutomationNotificationSettings,
  type AutomationPermissionGrant,
  type AutomationRunRecord,
  type AutomationRunTrigger,
  type AutomationRunWithMeta,
  type AutomationScope,
  type AutomationTemplate,
  type AutomationTriggerAuditRecord,
  type AutomationTriggerEventOutcome,
  type AutomationTriggerSourceConfig,
  type AutomationWebhookTarget,
  type AutomationWithHistory,
  type CreateAutomationInput,
  type CreateAutomationWebhookInput,
  type ListAutomationRunsFilter,
  type UpdateAutomationInput,
  type UpdateAutomationWebhookInput,
} from '@harni/types';
import type { AgentCoreEngine } from '../engine.js';
import type { BaseLLMProvider } from '../providers/baseProvider.js';
import {
  getNextCronRunAt,
  parseCronExpression,
  type SchedulerService,
} from '../scheduler/schedulerService.js';
import {
  AGENT_BOARD_TOKEN_SECRET_KEY,
  AutomationAgentBoardBridge,
  type CustomAgentBoardDispatcher,
} from './automationAgentBoardBridge.js';
import { buildMonthlyCostSummary, getAutomationMonthKey } from './automationBudgetUtils.js';
import {
  AutomationDraftService,
  type AutomationPromptGenerator,
} from './automationDraftService.js';
import {
  AutomationEventTriggerManager,
  inboundWebhookSecretVaultKey,
  type DispatchEventResultItem,
  type InboundWebhookResponse,
} from './automationEventManager.js';
import {
  AutomationNotificationService,
  InMemoryAutomationSecretVault,
  type AutomationSecretVault,
} from './automationNotificationService.js';
import { grantKey, validateNarrowGrant } from './automationPermissionGuard.js';
import {
  AutomationRunner,
  type AutomationCredentialResolver,
} from './automationRunner.js';
import { getAutomationTemplateById, getAutomationTemplates } from './automationTemplates.js';
import type { ListAutomationsOptions, SqliteAutomationStore } from './sqliteAutomationStore.js';

export interface AutomationServiceOptions {
  engine: AgentCoreEngine;
  store: SqliteAutomationStore;
  schedulerService?: SchedulerService;
  credentialResolver?: AutomationCredentialResolver;
  promptGenerator?: AutomationPromptGenerator;
  jitterFn?: (maxMs: number) => number;
  nowFn?: () => number;
  secretVault?: AutomationSecretVault;
  localOnlyModeGetter?: () => boolean;
  webhookFetch?: typeof fetch;
  webhookRetryBaseDelayMs?: number;
  getDefaultAgentBoardEndpoint?: () => string | null;
  setDefaultAgentBoardEndpoint?: (endpointUrl: string | null) => void;
  agentBoardFetch?: typeof fetch;
  agentBoardDispatcher?: CustomAgentBoardDispatcher;
  executeTerminalCommand?: (
    command: string,
    cwd?: string,
    onData?: (data: string) => void,
  ) => Promise<{ exitCode: number; output: string }>;
}

const AUTOMATION_SCHEDULE_SESSION_PREFIX = '__automation__:';

export class AutomationService extends EventEmitter {
  private readonly engine: AgentCoreEngine;
  private readonly store: SqliteAutomationStore;
  private readonly scheduler: SchedulerService;
  private readonly draftService: AutomationDraftService;
  private readonly notificationService: AutomationNotificationService;
  private readonly agentBoardBridge: AutomationAgentBoardBridge;
  private readonly secretVault: AutomationSecretVault;
  private readonly nowFn: () => number;
  private readonly setDefaultAgentBoardEndpointFn?: (endpointUrl: string | null) => void;
  private defaultEndpointFallback: string | null = null;
  private readonly runner: AutomationRunner;
  private readonly eventManager: AutomationEventTriggerManager;
  private readonly pendingEventProviders = new WeakMap<AutomationInboundEvent, BaseLLMProvider>();
  private readonly jitterFn?: (maxMs: number) => number;
  private initialized = false;
  private boundHandlers?: {
    onTriggered: (payload: {
      sessionId: string;
      scheduleId: string;
      prompt: string;
      iteration: number;
      scheduledFor?: number;
      trigger?: 'schedule' | 'catch_up';
    }) => void;
    onExpired: (payload: { sessionId: string; scheduleId: string; expiresAt?: number }) => void;
    onCancelled: (payload: { sessionId: string; scheduleId: string; reason?: string }) => void;
  };

  constructor(options: AutomationServiceOptions) {
    super();
    this.engine = options.engine;
    this.store = options.store;
    this.scheduler = options.schedulerService ?? options.engine.getSchedulerService();
    this.jitterFn = options.jitterFn;
    this.nowFn = options.nowFn ?? (() => Date.now());
    this.secretVault = options.secretVault ?? new InMemoryAutomationSecretVault();
    this.setDefaultAgentBoardEndpointFn = options.setDefaultAgentBoardEndpoint;

    this.draftService = new AutomationDraftService({
      decisionService: options.engine.getDecisionService(),
      promptGenerator: options.promptGenerator,
    });
    this.notificationService = new AutomationNotificationService({
      store: options.store,
      secretVault: this.secretVault,
      localOnlyModeGetter: options.localOnlyModeGetter ?? (() => options.engine.isLocalOnlyMode()),
      fetchFn: options.webhookFetch,
      retryBaseDelayMs: options.webhookRetryBaseDelayMs,
      onDesktopNotification: (notification, delivery, desktopEnabled) => {
        this.emit('automation:notification', { notification, delivery, desktopEnabled });
      },
    });
    this.agentBoardBridge = new AutomationAgentBoardBridge({
      mcpManager: options.engine.getMcpManager(),
      secretVault: this.secretVault,
      getDefaultEndpointUrl:
        options.getDefaultAgentBoardEndpoint ?? (() => this.defaultEndpointFallback),
      localOnlyModeGetter: options.localOnlyModeGetter ?? (() => options.engine.isLocalOnlyMode()),
      fetchFn: options.agentBoardFetch,
      customDispatcher: options.agentBoardDispatcher,
    });
    this.runner = new AutomationRunner(
      options.engine,
      options.store,
      options.credentialResolver,
      options.executeTerminalCommand,
      {
        notificationService: this.notificationService,
        agentBoardBridge: this.agentBoardBridge,
        nowFn: this.nowFn,
      },
    );
    this.eventManager = new AutomationEventTriggerManager({
      store: options.store,
      secretVault: this.secretVault,
      nowFn: this.nowFn,
      executeRun: async (automation, event) => {
        const customProvider = this.pendingEventProviders.get(event);
        return this.executeEventRun(automation, event, { customProvider });
      },
      onAuditEvent: (record) => {
        this.emit('automation:trigger:event', record);
      },
    });
  }

  public initialize(): void {
    if (this.initialized) return;
    this.initialized = true;

    const onTriggered = (payload: {
      sessionId: string;
      scheduleId: string;
      prompt: string;
      iteration: number;
      scheduledFor?: number;
      trigger?: 'schedule' | 'catch_up';
    }) => {
      if (!payload.sessionId.startsWith(AUTOMATION_SCHEDULE_SESSION_PREFIX)) return;
      const automationId = payload.scheduleId;
      void this.handleScheduledTrigger(automationId, {
        scheduledFor: payload.scheduledFor,
        iteration: payload.iteration,
        trigger: payload.trigger === 'catch_up' ? 'catch_up' : 'schedule',
      });
    };

    const onExpired = (payload: { sessionId: string; scheduleId: string; expiresAt?: number }) => {
      if (!payload.sessionId.startsWith(AUTOMATION_SCHEDULE_SESSION_PREFIX)) return;
      const existing = this.store.getById(payload.scheduleId);
      if (!existing || !existing.enabled) return;
      this.store.update(existing.id, {
        enabled: false,
        pausedReason: payload.expiresAt
          ? `Expired at ${new Date(payload.expiresAt).toISOString()}`
          : 'Expired',
        nextRunAt: null,
      });
      this.emitAutomationUpdated(existing.id);
    };

    const onCancelled = (payload: { sessionId: string; scheduleId: string; reason?: string }) => {
      if (!payload.sessionId.startsWith(AUTOMATION_SCHEDULE_SESSION_PREFIX)) return;
      if (payload.reason && payload.reason.includes('maxIterations')) {
        const existing = this.store.getById(payload.scheduleId);
        if (existing && existing.enabled) {
          this.store.update(existing.id, {
            enabled: false,
            pausedReason: payload.reason,
            nextRunAt: null,
          });
          this.emitAutomationUpdated(existing.id);
        }
      }
    };

    this.boundHandlers = { onTriggered, onExpired, onCancelled };
    this.scheduler.on('schedule:triggered', onTriggered);
    this.scheduler.on('schedule:expired', onExpired);
    this.scheduler.on('schedule:cancelled', onCancelled);

    // Arm enabled automations persisted in SQLite
    const all = this.store.list({ runLimit: 0 });
    for (const def of all) {
      if (!def.enabled) continue;
      this.armAutomationSafely(def, def.nextRunAt);
    }
  }

  public dispose(): void {
    if (this.boundHandlers) {
      this.scheduler.off('schedule:triggered', this.boundHandlers.onTriggered);
      this.scheduler.off('schedule:expired', this.boundHandlers.onExpired);
      this.scheduler.off('schedule:cancelled', this.boundHandlers.onCancelled);
      this.boundHandlers = undefined;
    }
    const all = this.store.list({ runLimit: 0 });
    for (const def of all) {
      this.scheduler.cancelSchedule(def.id, 'AutomationService disposed');
    }
    this.initialized = false;
    this.removeAllListeners();
  }

  private armAutomationSafely(rawDef: AutomationDefinition, expectedNextRunAt?: number): void {
    const now = this.nowFn();
    const def = this.store.ensureMonthRollover(rawDef, now);
    if (def.expiresAt !== undefined && now >= def.expiresAt) {
      this.store.update(def.id, {
        enabled: false,
        pausedReason: `Expired at ${new Date(def.expiresAt).toISOString()}`,
        nextRunAt: null,
      });
      this.emitAutomationUpdated(def.id);
      return;
    }
    if (def.iterationsCompleted >= def.maxIterations) {
      this.store.update(def.id, {
        enabled: false,
        pausedReason: `Reached maxIterations (${def.iterationsCompleted}/${def.maxIterations})`,
        nextRunAt: null,
      });
      this.emitAutomationUpdated(def.id);
      return;
    }
    const monthlyTokens = def.monthlyTokensUsed ?? 0;
    const monthlyCost = def.monthlyCostUsd ?? 0;
    if (
      monthlyTokens >= def.budget.monthlyMaxTokens ||
      monthlyCost >= def.budget.monthlyMaxCostUsd
    ) {
      this.store.update(def.id, {
        enabled: false,
        pausedReason: `monthly_budget_exceeded (${def.budgetMonthKey ?? getAutomationMonthKey(now, def.timezone)})`,
        nextRunAt: null,
      });
      this.emitAutomationUpdated(def.id);
      return;
    }
    if (
      def.cumulativeTokensUsed >= def.budget.maxTotalTokens ||
      def.cumulativeCostUsd >= def.budget.maxTotalCostUsd
    ) {
      this.store.update(def.id, {
        enabled: false,
        pausedReason: 'Exceeded cumulative budget',
        nextRunAt: null,
      });
      this.emitAutomationUpdated(def.id);
      return;
    }

    const schedInfo = this.scheduler.createCron({
      id: def.id,
      sessionId: `${AUTOMATION_SCHEDULE_SESSION_PREFIX}${def.id}`,
      cronExpression: def.cronExpression,
      prompt: def.prompt,
      timezone: def.timezone,
      jitterMs: def.jitterMs,
      jitterFn: this.jitterFn,
      missedTriggerPolicy: def.missedTriggerPolicy,
      overlapPolicy: def.overlapPolicy,
      maxParallelRuns: def.maxParallelRuns,
      expiresAt: def.expiresAt,
      initialIterations: def.iterationsCompleted,
      maxIterations: def.maxIterations,
      expectedNextRunAt,
      isDaemon: true,
    });

    this.store.update(def.id, {
      nextRunAt: schedInfo.nextRunAt ?? null,
    });
  }

  private async handleScheduledTrigger(
    automationId: string,
    meta: { scheduledFor?: number; iteration?: number; trigger: AutomationRunTrigger },
  ): Promise<void> {
    const def = this.store.getById(automationId);
    if (!def || !def.enabled) return;

    const activeRunKey = `sched_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    this.scheduler.markRunStarted(automationId, activeRunKey);

    try {
      const result = await this.runner.executeRun(def, {
        trigger: meta.trigger,
        mode: 'strict',
        scheduledFor: meta.scheduledFor,
        iteration: meta.iteration,
        onRunStarted: (run) => {
          this.emit('automation:run:started', { automationId, run });
        },
      });

      if (result.automation.enabled) {
        const refreshed = this.scheduler.listSchedules().find((s) => s.id === automationId);
        if (refreshed?.nextRunAt !== undefined) {
          this.store.update(automationId, { nextRunAt: refreshed.nextRunAt });
        }
      } else {
        this.scheduler.cancelSchedule(automationId, result.run.autoPauseReason || 'Auto-paused');
      }

      const withHistory = this.hydrateAutomation(this.store.getWithHistory(automationId)!);
      this.emit('automation:run:completed', {
        automationId,
        run: result.run,
        automation: withHistory,
      });
      this.emit('automation:updated', { automation: withHistory });
    } finally {
      this.scheduler.markRunFinished(automationId, activeRunKey);
    }
  }

  public async executeEventRun(
    automation: AutomationDefinition,
    event: AutomationInboundEvent,
    options?: { customProvider?: BaseLLMProvider },
  ): Promise<AutomationRunRecord> {
    const automationId = automation.id;
    const activeRunKey = `evt_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    this.scheduler.markRunStarted(automationId, activeRunKey);

    try {
      const result = await this.runner.executeRun(automation, {
        trigger: event.kind,
        mode: 'strict',
        triggerEvent: event,
        customProvider: options?.customProvider,
        onRunStarted: (run) => {
          this.emit('automation:run:started', { automationId, run });
        },
      });

      if (!result.automation.enabled) {
        this.scheduler.cancelSchedule(automationId, result.run.autoPauseReason || 'Auto-paused');
      }

      const withHistory = this.hydrateAutomation(this.store.getWithHistory(automationId)!);
      this.emit('automation:run:completed', {
        automationId,
        run: result.run,
        automation: withHistory,
      });
      this.emit('automation:updated', { automation: withHistory });
      return result.run;
    } finally {
      this.scheduler.markRunFinished(automationId, activeRunKey);
    }
  }

  public async draftFromNaturalLanguage(
    request: AutomationDraftRequest,
    signal?: AbortSignal,
  ): Promise<AutomationDraft> {
    return this.draftService.draftFromNaturalLanguage(request, signal);
  }

  public createAutomation(input: CreateAutomationInput): AutomationWithHistory {
    const created = this.store.create(input);
    const withHistory = this.hydrateAutomation(this.store.getWithHistory(created.id)!);
    this.emit('automation:updated', { automation: withHistory });
    return withHistory;
  }

  public updateAutomation(id: string, patch: UpdateAutomationInput): AutomationWithHistory | null {
    const existing = this.store.getById(id);
    if (!existing) return null;
    const updated = this.store.update(id, patch)!;

    if (updated.enabled) {
      this.scheduler.cancelSchedule(id, 'Re-arming after update');
      this.armAutomationSafely(updated);
    }

    const withHistory = this.hydrateAutomation(this.store.getWithHistory(id)!);
    this.emit('automation:updated', { automation: withHistory });
    return withHistory;
  }

  public deleteAutomation(id: string): boolean {
    this.scheduler.cancelSchedule(id, 'Deleted');
    const deleted = this.store.delete(id);
    if (deleted) {
      this.secretVault.deleteSecret(inboundWebhookSecretVaultKey(id));
      this.emit('automation:deleted', { automationId: id });
    }
    return deleted;
  }

  public setEnabled(id: string, enabled: boolean): AutomationWithHistory {
    const existing = this.store.getById(id);
    if (!existing) {
      throw new Error(`Automation '${id}' not found`);
    }

    if (!enabled) {
      this.scheduler.cancelSchedule(id, 'Paused by user');
      this.store.update(id, {
        enabled: false,
        pausedReason: 'paused_by_user',
        nextRunAt: null,
      });
      const withHistory = this.hydrateAutomation(this.store.getWithHistory(id)!);
      this.emit('automation:updated', { automation: withHistory });
      return withHistory;
    }

    const now = this.nowFn();
    const rolled = this.store.ensureMonthRollover(existing, now);
    if (rolled.expiresAt !== undefined && now >= rolled.expiresAt) {
      throw new Error(`Cannot enable expired automation (expired at ${new Date(rolled.expiresAt).toISOString()})`);
    }
    if (rolled.iterationsCompleted >= rolled.maxIterations) {
      throw new Error(
        `Cannot enable automation: maxIterations reached (${rolled.iterationsCompleted}/${rolled.maxIterations})`,
      );
    }
    const monthlyTokens = rolled.monthlyTokensUsed ?? 0;
    const monthlyCost = rolled.monthlyCostUsd ?? 0;
    if (monthlyTokens >= rolled.budget.monthlyMaxTokens) {
      throw new Error(
        `Cannot enable automation: monthly token budget exceeded (${monthlyTokens}/${rolled.budget.monthlyMaxTokens} in ${rolled.budgetMonthKey})`,
      );
    }
    if (monthlyCost >= rolled.budget.monthlyMaxCostUsd) {
      throw new Error(
        `Cannot enable automation: monthly cost budget exceeded ($${monthlyCost.toFixed(4)}/$${rolled.budget.monthlyMaxCostUsd.toFixed(4)} in ${rolled.budgetMonthKey})`,
      );
    }
    if (rolled.cumulativeTokensUsed >= rolled.budget.maxTotalTokens) {
      throw new Error(
        `Cannot enable automation: cumulative token budget exceeded (${rolled.cumulativeTokensUsed}/${rolled.budget.maxTotalTokens})`,
      );
    }
    if (rolled.cumulativeCostUsd >= rolled.budget.maxTotalCostUsd) {
      throw new Error(
        `Cannot enable automation: cumulative cost budget exceeded ($${rolled.cumulativeCostUsd.toFixed(4)}/$${rolled.budget.maxTotalCostUsd.toFixed(4)})`,
      );
    }

    // Compute preview nextRunAt immediately before arming
    const parsed = parseCronExpression(rolled.cronExpression);
    const previewNext = getNextCronRunAt(parsed, now, rolled.timezone);
    const updated = this.store.update(id, {
      enabled: true,
      pausedReason: null,
      nextRunAt: previewNext,
    })!;

    this.armAutomationSafely(updated);
    const withHistory = this.hydrateAutomation(this.store.getWithHistory(id)!);
    this.emit('automation:updated', { automation: withHistory });
    return withHistory;
  }

  public async runNow(
    id: string,
    options?: {
      mode?: 'trial' | 'strict';
      customProvider?: BaseLLMProvider;
      triggerEvent?: AutomationInboundEvent;
      skipConditionGate?: boolean;
    },
  ): Promise<{ run: AutomationRunRecord; automation: AutomationWithHistory }> {
    const def = this.store.getById(id);
    if (!def) {
      throw new Error(`Automation '${id}' not found`);
    }

    // Default to trial discovery mode when no narrow grants exist yet; otherwise strict mode.
    const effectiveMode = options?.mode ?? (def.permissionGrants.length === 0 ? 'trial' : 'strict');
    const trigger: AutomationRunTrigger =
      options?.triggerEvent?.kind ?? (effectiveMode === 'trial' ? 'dry_run' : 'run_now');

    const result = await this.runner.executeRun(def, {
      trigger,
      mode: effectiveMode,
      triggerEvent: options?.triggerEvent,
      skipConditionGate: options?.skipConditionGate,
      customProvider: options?.customProvider,
      onRunStarted: (run) => {
        this.emit('automation:run:started', { automationId: id, run });
      },
    });

    if (!result.automation.enabled) {
      this.scheduler.cancelSchedule(id, result.run.autoPauseReason || 'Auto-paused');
    }

    const withHistory = this.hydrateAutomation(this.store.getWithHistory(id)!);
    this.emit('automation:run:completed', {
      automationId: id,
      run: result.run,
      automation: withHistory,
    });
    this.emit('automation:updated', { automation: withHistory });
    return { run: result.run, automation: withHistory };
  }

  public approveGrants(
    id: string,
    inputs: ApproveAutomationGrantInput[],
  ): AutomationWithHistory {
    const def = this.store.getById(id);
    if (!def) {
      throw new Error(`Automation '${id}' not found`);
    }
    if (!Array.isArray(inputs) || inputs.length === 0) {
      throw new Error('At least one narrow permission grant must be provided');
    }

    const existingKeys = new Set(
      def.permissionGrants.map((g) => grantKey(g.kind, g.toolName, g.commandPattern, g.pathPattern)),
    );
    const nextGrants: AutomationPermissionGrant[] = [...def.permissionGrants];

    for (const input of inputs) {
      const check = validateNarrowGrant(input, def.workspaceRoot);
      if (!check.ok) {
        throw new Error(`Rejected unsafe permission grant: ${check.reason}`);
      }
      const key = grantKey(
        check.grant.kind,
        check.grant.toolName,
        check.grant.commandPattern,
        check.grant.pathPattern,
      );
      if (!existingKeys.has(key)) {
        existingKeys.add(key);
        nextGrants.push(check.grant);
      }
    }

    this.store.update(id, { permissionGrants: nextGrants });
    const withHistory = this.hydrateAutomation(this.store.getWithHistory(id)!);
    this.emit('automation:updated', { automation: withHistory });
    return withHistory;
  }

  public revokeGrant(id: string, grantId: string): AutomationWithHistory {
    const def = this.store.getById(id);
    if (!def) {
      throw new Error(`Automation '${id}' not found`);
    }
    const nextGrants = def.permissionGrants.filter((g) => g.id !== grantId);
    this.store.update(id, { permissionGrants: nextGrants });
    const withHistory = this.hydrateAutomation(this.store.getWithHistory(id)!);
    this.emit('automation:updated', { automation: withHistory });
    return withHistory;
  }

  public async acceptRunDiff(
    automationId: string,
    runId: string,
    options?: { commitMessage?: string; force?: boolean },
  ): Promise<{ success: boolean; message: string; run: AutomationRunRecord; automation: AutomationWithHistory }> {
    const def = this.store.getById(automationId);
    if (!def) throw new Error(`Automation '${automationId}' not found`);
    const run = this.store.getRunById(runId);
    if (!run || run.automationId !== automationId) {
      throw new Error(`Run '${runId}' not found for automation '${automationId}'`);
    }
    if (!run.diffSummary?.isWorktree || !run.diffSummary.worktreeBranch) {
      throw new Error('This run does not have a pending isolated worktree diff');
    }
    if (run.diffSummary.acceptStatus !== 'pending') {
      throw new Error(`Run diff is already '${run.diffSummary.acceptStatus}'`);
    }
    if (run.verificationReport && !run.verificationReport.passed && !options?.force) {
      const msg = `Blocked merge: VerificationRunner failed at stage '${run.verificationReport.failedStage ?? 'unknown'}'.`;
      return {
        success: false,
        message: msg,
        run,
        automation: this.hydrateAutomation(this.store.getWithHistory(automationId)!),
      };
    }

    const worktreeSessionKey = `auto_${runId}`;
    const mergeRes = await this.engine.getGitCheckpointService().mergeWorktree(
      def.workspaceRoot,
      worktreeSessionKey,
      options?.commitMessage || `automation(${def.name}): accept run ${runId}`,
    );

    const updatedRun = this.store.updateRun(runId, {
      diffSummary: {
        ...run.diffSummary,
        acceptStatus: mergeRes.success ? 'accepted' : 'pending',
        ...(mergeRes.success ? { acceptedAt: Date.now() } : {}),
        acceptMessage: mergeRes.message,
      },
    })!;

    const withHistory = this.hydrateAutomation(this.store.getWithHistory(automationId)!);
    this.emit('automation:updated', { automation: withHistory });
    return {
      success: mergeRes.success,
      message: mergeRes.message,
      run: updatedRun,
      automation: withHistory,
    };
  }

  public async discardRunDiff(
    automationId: string,
    runId: string,
  ): Promise<{ success: boolean; message: string; run: AutomationRunRecord; automation: AutomationWithHistory }> {
    const def = this.store.getById(automationId);
    if (!def) throw new Error(`Automation '${automationId}' not found`);
    const run = this.store.getRunById(runId);
    if (!run || run.automationId !== automationId) {
      throw new Error(`Run '${runId}' not found for automation '${automationId}'`);
    }
    if (!run.diffSummary?.isWorktree) {
      throw new Error('This run does not have an isolated worktree diff');
    }
    if (run.diffSummary.acceptStatus !== 'pending') {
      throw new Error(`Run diff is already '${run.diffSummary.acceptStatus}'`);
    }

    const worktreeSessionKey = `auto_${runId}`;
    const discardRes = await this.engine
      .getGitCheckpointService()
      .discardWorktree(def.workspaceRoot, worktreeSessionKey);

    const updatedRun = this.store.updateRun(runId, {
      diffSummary: {
        ...run.diffSummary,
        acceptStatus: 'discarded',
        discardedAt: Date.now(),
        acceptMessage: discardRes.message,
      },
    })!;

    const withHistory = this.hydrateAutomation(this.store.getWithHistory(automationId)!);
    this.emit('automation:updated', { automation: withHistory });
    return {
      success: discardRes.success,
      message: discardRes.message,
      run: updatedRun,
      automation: withHistory,
    };
  }

  public listAutomations(options?: ListAutomationsOptions): AutomationWithHistory[] {
    const now = this.nowFn();
    return this.store.list(options).map((item) => {
      const rolled = this.store.ensureMonthRollover(item, now);
      return this.hydrateAutomation({
        ...rolled,
        runHistory: item.runHistory,
      });
    });
  }

  public getAutomation(id: string, runLimit = 30): AutomationWithHistory | null {
    const found = this.store.getWithHistory(id, runLimit);
    if (!found) return null;
    const rolled = this.store.ensureMonthRollover(found, this.nowFn());
    return this.hydrateAutomation({
      ...rolled,
      runHistory: found.runHistory,
    });
  }

  // --- Phase 2: Templates ---

  public listTemplates(locale?: AppLocale): AutomationTemplate[] {
    return getAutomationTemplates(locale);
  }

  public createFromTemplate(
    input: ApplyAutomationTemplateInput,
    locale?: AppLocale,
  ): AutomationWithHistory {
    const template = getAutomationTemplateById(input.templateId, locale);
    if (!template) {
      throw new Error(`Automation template '${input.templateId}' not found`);
    }
    // Security redline: applying a template ALWAYS creates paused (enabled=false) with empty permissionGrants;
    // recommendedGrants are stored separately so the user must explicitly approve them before they take effect.
    return this.createAutomation({
      name: input.name?.trim() || template.name,
      prompt: input.prompt !== undefined && input.prompt.trim() ? input.prompt : template.prompt,
      cronExpression: input.cronExpression?.trim() || template.recommendedCron,
      timezone: input.timezone?.trim() || template.recommendedTimezone,
      scope: input.scope ?? 'workspace',
      workspaceRoot: input.workspaceRoot,
      provider: input.provider,
      model: input.model,
      conversationMode: input.conversationMode ?? 'new',
      executionKind: template.executionKind,
      worktreeIsolation: template.worktreeIsolation,
      fileScope: template.fileScope,
      permissionGrants: [],
      maxRuntimeMs: input.maxRuntimeMs ?? template.defaultMaxRuntimeMs,
      budget: {
        ...template.defaultBudget,
        ...(input.budget ?? {}),
      },
      maxIterations: input.maxIterations ?? template.defaultMaxIterations,
      verificationEnabled: template.verificationEnabled,
      templateId: template.id,
      recommendedGrants: template.recommendedGrants,
      notifications: input.notifications,
      agentBoard: input.agentBoard,
    });
  }

  // --- Phase 2: Filterable Run History ---

  public listRunsFiltered(filter?: ListAutomationRunsFilter): AutomationRunWithMeta[] {
    return this.store.listRunsFiltered(filter);
  }

  // --- Phase 2: Monthly Cost & Dual-Layer Usage Overview ---

  public getCostOverview(options?: {
    scope?: AutomationScope;
    workspaceRoot?: string;
  }): AutomationCostOverview {
    const now = this.nowFn();
    const list = this.listAutomations({
      ...(options?.scope ? { scope: options.scope } : {}),
      ...(options?.workspaceRoot ? { workspaceRoot: options.workspaceRoot } : {}),
      runLimit: 0,
    });

    const summaries = list.map((def) => {
      const monthKey = getAutomationMonthKey(now, def.timezone);
      const runsInMonth = this.store.listRunsForMonth(def.id, monthKey, def.timezone);
      return buildMonthlyCostSummary(def, runsInMonth, now);
    });

    let productionMeasuredTokens = 0;
    let productionMeasuredCostUsd = 0;
    let decisionMeasuredTokens = 0;
    let decisionMeasuredCostUsd = 0;
    let decisionMeasuredCalls = 0;
    let decisionTotalCalls = 0;
    let totalRunsInMonth = 0;
    let unmeasuredRuns = 0;
    let overBudgetCount = 0;

    for (const s of summaries) {
      productionMeasuredTokens += s.production.measuredTokens;
      productionMeasuredCostUsd += s.production.measuredCostUsd;
      decisionMeasuredTokens += s.decision.measuredTokens;
      decisionMeasuredCostUsd += s.decision.measuredCostUsd;
      decisionMeasuredCalls += s.decision.measuredCalls;
      decisionTotalCalls += s.decision.totalCalls;
      totalRunsInMonth += s.totalRunsInMonth;
      unmeasuredRuns += s.unmeasuredRuns;
      if (s.isOverBudget) overBudgetCount += 1;
    }

    return {
      generatedAt: now,
      automations: summaries,
      totals: {
        productionMeasuredTokens,
        productionMeasuredCostUsd: roundUsd(productionMeasuredCostUsd),
        decisionMeasuredTokens,
        decisionMeasuredCostUsd: roundUsd(decisionMeasuredCostUsd),
        decisionMeasuredCalls,
        decisionTotalCalls,
        combinedMeasuredTokens: productionMeasuredTokens + decisionMeasuredTokens,
        combinedMeasuredCostUsd: roundUsd(productionMeasuredCostUsd + decisionMeasuredCostUsd),
        totalRunsInMonth,
        unmeasuredRuns,
        overBudgetCount,
      },
    };
  }

  // --- Phase 2: Notifications & Webhooks ---

  public getNotificationSettings(): AutomationNotificationSettings {
    return this.notificationService.getSettings();
  }

  public updateNotificationSettings(patch: {
    desktopEnabled?: boolean;
    desktopEvents?: AutomationNotificationEventType[];
    webhookEnabled?: boolean;
  }): AutomationNotificationSettings {
    return this.notificationService.updateSettings(patch);
  }

  public createWebhook(input: CreateAutomationWebhookInput): AutomationWebhookTarget {
    return this.notificationService.createWebhook(input);
  }

  public updateWebhook(
    webhookId: string,
    patch: UpdateAutomationWebhookInput,
  ): AutomationWebhookTarget | null {
    return this.notificationService.updateWebhook(webhookId, patch);
  }

  public deleteWebhook(webhookId: string): boolean {
    return this.notificationService.deleteWebhook(webhookId);
  }

  public async testWebhook(webhookId: string): Promise<AutomationNotificationDeliveryRecord> {
    return this.notificationService.testWebhook(webhookId);
  }

  public listNotificationDeliveries(options?: {
    automationId?: string;
    channel?: 'desktop' | 'webhook';
    status?: 'sent' | 'failed' | 'skipped';
    limit?: number;
  }): AutomationNotificationDeliveryRecord[] {
    return this.notificationService.listDeliveries(options);
  }

  // --- Phase 2: Agent Board Integration ---

  public getAgentBoardStatus(): AutomationAgentBoardGlobalStatus {
    return this.agentBoardBridge.getGlobalStatus();
  }

  public updateAgentBoardConfig(input: {
    defaultEndpointUrl?: string | null;
    token?: string;
    clearToken?: boolean;
  }): AutomationAgentBoardGlobalStatus {
    if (input.defaultEndpointUrl !== undefined) {
      const nextEndpoint = input.defaultEndpointUrl?.trim() || null;
      if (this.setDefaultAgentBoardEndpointFn) {
        this.setDefaultAgentBoardEndpointFn(nextEndpoint);
      } else {
        this.defaultEndpointFallback = nextEndpoint;
      }
    }
    if (input.clearToken) {
      this.secretVault.deleteSecret(AGENT_BOARD_TOKEN_SECRET_KEY);
    } else if (input.token !== undefined && input.token.trim()) {
      this.secretVault.setSecret(AGENT_BOARD_TOKEN_SECRET_KEY, input.token.trim());
    }
    return this.agentBoardBridge.getGlobalStatus();
  }

  public async discoverAgentBoard(options?: {
    transport?: AutomationAgentBoardTransport;
    mcpServerName?: string;
    endpointUrl?: string;
  }): Promise<AutomationAgentBoardCatalog> {
    return this.agentBoardBridge.discover(options);
  }

  // --- Phase 3: Event Triggers, Inbound Webhook Secrets & Condition Overview ---

  public setInboundWebhookSecret(id: string, secret: string): AutomationWithHistory {
    const existing = this.store.getById(id);
    if (!existing) {
      throw new Error(`Automation '${id}' not found`);
    }
    const trimmed = secret.trim();
    if (!trimmed) {
      throw new Error('Webhook secret must not be empty');
    }
    this.secretVault.setSecret(inboundWebhookSecretVaultKey(id), trimmed);
    const withHistory = this.hydrateAutomation(this.store.getWithHistory(id)!);
    this.emit('automation:updated', { automation: withHistory });
    return withHistory;
  }

  public clearInboundWebhookSecret(id: string): AutomationWithHistory {
    const existing = this.store.getById(id);
    if (!existing) {
      throw new Error(`Automation '${id}' not found`);
    }
    this.secretVault.deleteSecret(inboundWebhookSecretVaultKey(id));
    const withHistory = this.hydrateAutomation(this.store.getWithHistory(id)!);
    this.emit('automation:updated', { automation: withHistory });
    return withHistory;
  }

  public async dispatchEventTrigger(
    event: AutomationInboundEvent,
    options?: {
      automationId?: string;
      workspaceRoot?: string;
      remoteIp?: string;
      customProvider?: BaseLLMProvider;
    },
  ): Promise<DispatchEventResultItem[]> {
    if (options?.customProvider) {
      this.pendingEventProviders.set(event, options.customProvider);
    }
    try {
      return await this.eventManager.dispatchEvent(event, {
        automationId: options?.automationId,
        workspaceRoot: options?.workspaceRoot,
        remoteIp: options?.remoteIp,
      });
    } finally {
      this.pendingEventProviders.delete(event);
    }
  }

  public async handleInboundWebhook(params: {
    automationId: string;
    rawBody: string | Buffer;
    headers: Record<string, string | string[] | undefined>;
    remoteIp?: string;
  }): Promise<InboundWebhookResponse> {
    return this.eventManager.handleInboundWebhook(params);
  }

  public listTriggerEvents(filter?: {
    automationId?: string;
    kind?: AutomationEventTriggerKind;
    outcome?: AutomationTriggerEventOutcome;
    limit?: number;
  }): AutomationTriggerAuditRecord[] {
    return this.store.listTriggerEvents(filter);
  }

  public getConditionOverview(options?: {
    scope?: AutomationScope;
    workspaceRoot?: string;
  }): AutomationConditionOverview {
    const now = this.nowFn();
    const list = this.listAutomations({
      ...(options?.scope ? { scope: options.scope } : {}),
      ...(options?.workspaceRoot ? { workspaceRoot: options.workspaceRoot } : {}),
      runLimit: 50,
    });

    const stats: AutomationConditionStats[] = [];
    const recentDecisions: AutomationConditionOverview['recentDecisions'] = [];

    let totalEvaluated = 0;
    let totalExecuted = 0;
    let totalSkipped = 0;
    let totalSavedTokens = 0;
    let totalSavedCostUsd = 0;
    let totalDecTokens = 0;
    let totalDecCost = 0;

    for (const auto of list) {
      const evaluatedRuns = auto.runHistory.filter(
        (r) => r.conditionEvaluation && r.conditionEvaluation.evaluated,
      );
      let executedCount = 0;
      let skippedCount = 0;
      let savedTokens = 0;
      let savedCost = 0;
      let decTokens = 0;
      let decCost = 0;

      for (const run of evaluatedRuns) {
        const ev = run.conditionEvaluation!;
        if (ev.decision === 'skip') {
          skippedCount += 1;
          savedTokens += Math.max(0, ev.estimatedSavedTokens ?? 0);
          savedCost += Math.max(0, ev.estimatedSavedCostUsd ?? 0);
        } else {
          executedCount += 1;
        }
        if (ev.decisionMeasured) {
          decTokens += Math.max(0, ev.decisionTokens ?? 0);
          decCost += Math.max(0, ev.decisionCostUsd ?? 0);
        }
        recentDecisions.push({
          runId: run.id,
          automationId: auto.id,
          automationName: auto.name,
          trigger: run.trigger,
          startedAt: run.startedAt,
          evaluation: ev,
        });
      }

      const evaluatedCount = executedCount + skippedCount;
      const skipRatePct =
        evaluatedCount > 0 ? Math.round((skippedCount / evaluatedCount) * 1000) / 10 : 0;

      stats.push({
        automationId: auto.id,
        automationName: auto.name,
        enabled: Boolean(auto.condition?.enabled),
        evaluatedCount,
        executedCount,
        skippedCount,
        skipRatePct,
        estimatedSavedTokens: savedTokens,
        estimatedSavedCostUsd: roundUsd(savedCost),
        decisionTokensSpent: decTokens,
        decisionCostSpent: roundUsd(decCost),
      });

      totalEvaluated += evaluatedCount;
      totalExecuted += executedCount;
      totalSkipped += skippedCount;
      totalSavedTokens += savedTokens;
      totalSavedCostUsd += savedCost;
      totalDecTokens += decTokens;
      totalDecCost += decCost;
    }

    recentDecisions.sort((a, b) => b.startedAt - a.startedAt);
    const overallSkipRatePct =
      totalEvaluated > 0 ? Math.round((totalSkipped / totalEvaluated) * 1000) / 10 : 0;

    return {
      generatedAt: now,
      automations: stats,
      totals: {
        evaluatedCount: totalEvaluated,
        executedCount: totalExecuted,
        skippedCount: totalSkipped,
        skipRatePct: overallSkipRatePct,
        estimatedSavedTokens: totalSavedTokens,
        estimatedSavedCostUsd: roundUsd(totalSavedCostUsd),
        decisionTokensSpent: totalDecTokens,
        decisionCostSpent: roundUsd(totalDecCost),
      },
      recentDecisions: recentDecisions.slice(0, 30),
    };
  }

  public exportJson(scope: AutomationScope, workspaceRoot?: string): AutomationExportPayload {
    return this.store.exportPayload(scope, workspaceRoot);
  }

  public importJson(
    payload: AutomationExportPayload,
    options?: { overrideWorkspaceRoot?: string; overrideScope?: AutomationScope },
  ): AutomationWithHistory[] {
    const imported = this.store.importFromJson(payload, options);
    const result: AutomationWithHistory[] = [];
    for (const def of imported) {
      const withHistory = this.hydrateAutomation(this.store.getWithHistory(def.id)!);
      this.emit('automation:updated', { automation: withHistory });
      result.push(withHistory);
    }
    return result;
  }

  private hydrateAutomation(item: AutomationWithHistory): AutomationWithHistory {
    const secret = this.secretVault.getSecret(inboundWebhookSecretVaultKey(item.id));
    if (!item.triggers && !secret) {
      return item;
    }
    const baseTriggers: AutomationTriggerSourceConfig = item.triggers ?? {
      enabled: false,
      kinds: ['webhook'],
      cooldownMs: DEFAULT_AUTOMATION_TRIGGER_COOLDOWN_MS,
      dedupeWindowMs: DEFAULT_AUTOMATION_TRIGGER_DEDUPE_WINDOW_MS,
      webhookEnabled: true,
    };
    return {
      ...item,
      triggers: {
        ...baseTriggers,
        hasWebhookSecret: Boolean(secret),
        ...(secret ? { maskedWebhookSecret: this.secretVault.maskSecret(secret) } : {}),
      },
    };
  }

  private emitAutomationUpdated(id: string): void {
    const found = this.store.getWithHistory(id);
    if (found) {
      this.emit('automation:updated', { automation: this.hydrateAutomation(found) });
    }
  }
}
