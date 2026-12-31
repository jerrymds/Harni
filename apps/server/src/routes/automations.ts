import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  AUTOMATION_RUN_STATUSES,
  DEFAULT_AUTOMATION_TRIGGER_COOLDOWN_MS,
  DEFAULT_AUTOMATION_TRIGGER_DEDUPE_WINDOW_MS,
  MAX_AUTOMATION_TRIGGER_WINDOW_MS,
  isAutomationAgentBoardMode,
  isAutomationAgentBoardTransport,
  isAutomationConditionFallbackPolicy,
  isAutomationConversationMode,
  isAutomationEventTriggerKind,
  isAutomationExecutionKind,
  isAutomationMissedTriggerPolicy,
  isAutomationNotificationEventType,
  isAutomationOverlapPolicy,
  isAutomationScope,
  type ApproveAutomationGrantInput,
  type AutomationAgentBoardConfig,
  type AutomationAgentBoardTransport,
  type AutomationBudget,
  type AutomationConditionConfig,
  type AutomationDaemonStatus,
  type AutomationEventTriggerKind,
  type AutomationExportPayload,
  type AutomationInboundEvent,
  type AutomationNotificationEventType,
  type AutomationNotificationPreferenceOverride,
  type AutomationRunFilterStatus,
  type AutomationScope,
  type AutomationTemplateRecommendedGrant,
  type AutomationTriggerEventOutcome,
  type AutomationTriggerSourceConfig,
  type CreateAutomationInput,
  type FileScopePolicy,
  type UpdateAutomationInput,
  type VerificationStageName,
} from '@harni/types';
import {
  getDefaultDaemonLogFilePath,
  getDefaultDaemonStateFilePath,
  hasDisallowedAgentBoardSecretField,
  sanitizeAgentBoardConfig,
} from '@harni/agent-core';
import type { Router } from './router.js';
import { readJsonBody, readRawBody, sendJsonError, sendJsonResponse } from '../utils/http.js';
import { resolveContextWorkspaceRoot } from '../utils/workspaceSecurity.js';
import { st } from '../i18n/index.js';

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter(Boolean);
}

function parseFileScope(raw: unknown): FileScopePolicy | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const writablePaths = parseStringArray(raw.writablePaths);
  const readonlyPaths = parseStringArray(raw.readonlyPaths);
  if (writablePaths === undefined && readonlyPaths === undefined) return undefined;
  return {
    ...(writablePaths !== undefined ? { writablePaths } : {}),
    ...(readonlyPaths !== undefined ? { readonlyPaths } : {}),
  };
}

function parseBudget(raw: unknown): Partial<AutomationBudget> | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const out: Partial<AutomationBudget> = {};
  if (typeof raw.maxTokensPerRun === 'number') out.maxTokensPerRun = raw.maxTokensPerRun;
  if (typeof raw.maxCostUsdPerRun === 'number') out.maxCostUsdPerRun = raw.maxCostUsdPerRun;
  if (typeof raw.maxTotalTokens === 'number') out.maxTotalTokens = raw.maxTotalTokens;
  if (typeof raw.maxTotalCostUsd === 'number') out.maxTotalCostUsd = raw.maxTotalCostUsd;
  if (typeof raw.monthlyMaxTokens === 'number') out.monthlyMaxTokens = raw.monthlyMaxTokens;
  if (typeof raw.monthlyMaxCostUsd === 'number') out.monthlyMaxCostUsd = raw.monthlyMaxCostUsd;
  return out;
}

function parseNotificationEvents(raw: unknown): AutomationNotificationEventType[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return Array.from(
    new Set(raw.filter((item): item is AutomationNotificationEventType => isAutomationNotificationEventType(item))),
  );
}

function parseNotificationOverride(
  raw: unknown,
): AutomationNotificationPreferenceOverride | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const events = parseNotificationEvents(raw.events);
  const out: AutomationNotificationPreferenceOverride = {
    ...(typeof raw.desktopEnabled === 'boolean' ? { desktopEnabled: raw.desktopEnabled } : {}),
    ...(typeof raw.webhookEnabled === 'boolean' ? { webhookEnabled: raw.webhookEnabled } : {}),
    ...(events !== undefined ? { events } : {}),
  };
  return Object.keys(out).length > 0 ? out : undefined;
}

function parseRecommendedGrants(
  raw: unknown,
): AutomationTemplateRecommendedGrant[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: AutomationTemplateRecommendedGrant[] = [];
  for (const item of raw) {
    if (!isPlainRecord(item)) continue;
    const kind = item.kind;
    if (kind !== 'tool' && kind !== 'command' && kind !== 'mcp_tool') continue;
    if (typeof item.toolName !== 'string' || !item.toolName.trim()) continue;
    out.push({
      kind,
      toolName: item.toolName.trim(),
      ...(typeof item.commandPattern === 'string' && item.commandPattern.trim()
        ? { commandPattern: item.commandPattern.trim() }
        : {}),
      ...(typeof item.pathPattern === 'string' && item.pathPattern.trim()
        ? { pathPattern: item.pathPattern.trim() }
        : {}),
      reason: typeof item.reason === 'string' ? item.reason.trim() : '',
    });
  }
  return out.length > 0 ? out : undefined;
}

function parseAgentBoardConfigSafe(
  raw: unknown,
): { ok: true; config: AutomationAgentBoardConfig | undefined } | { ok: false; field: string } {
  if (raw === undefined || raw === null) return { ok: true, config: undefined };
  if (!isPlainRecord(raw)) return { ok: true, config: undefined };
  const secretField = hasDisallowedAgentBoardSecretField(raw);
  if (secretField) {
    return { ok: false, field: secretField };
  }
  const mode = isAutomationAgentBoardMode(raw.mode) ? raw.mode : 'disabled';
  const transport = isAutomationAgentBoardTransport(raw.transport) ? raw.transport : undefined;
  const priority =
    raw.priority === 'critical' ||
    raw.priority === 'high' ||
    raw.priority === 'medium' ||
    raw.priority === 'low'
      ? raw.priority
      : undefined;
  let templateVariables: Record<string, string> | undefined;
  if (isPlainRecord(raw.templateVariables)) {
    const clean: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw.templateVariables)) {
      if (typeof v === 'string' && k.trim()) clean[k.trim()] = v;
    }
    if (Object.keys(clean).length > 0) templateVariables = clean;
  }
  const tags = parseStringArray(raw.tags);

  const sanitized = sanitizeAgentBoardConfig({
    mode,
    ...(transport ? { transport } : {}),
    ...(typeof raw.mcpServerName === 'string' ? { mcpServerName: raw.mcpServerName } : {}),
    ...(typeof raw.endpointUrl === 'string' ? { endpointUrl: raw.endpointUrl } : {}),
    ...(typeof raw.boardIdOrSlug === 'string' ? { boardIdOrSlug: raw.boardIdOrSlug } : {}),
    ...(typeof raw.templateId === 'string' ? { templateId: raw.templateId } : {}),
    ...(templateVariables ? { templateVariables } : {}),
    ...(typeof raw.assignedAgentId === 'string' ? { assignedAgentId: raw.assignedAgentId } : {}),
    ...(priority ? { priority } : {}),
    ...(tags ? { tags } : {}),
    ...(typeof raw.requiresReview === 'boolean' ? { requiresReview: raw.requiresReview } : {}),
  });
  return { ok: true, config: sanitized };
}

const VALID_RUN_STATUS_FILTERS = new Set<string>([...AUTOMATION_RUN_STATUSES, 'needs_human']);

const VALID_TRIGGER_OUTCOMES = new Set<AutomationTriggerEventOutcome>([
  'triggered',
  'deduplicated',
  'cooldown_skipped',
  'signature_failed',
  'filter_mismatch',
  'paused_ignored',
  'gate_skipped',
]);

const DISALLOWED_TRIGGER_SECRET_FIELDS = [
  'webhookSecret',
  'secret',
  'inboundSecret',
  'hmacSecret',
] as const;

function parseTriggersConfig(
  raw: unknown,
):
  | { ok: true; config: AutomationTriggerSourceConfig | undefined }
  | { ok: false; field: string } {
  if (raw === undefined || raw === null) return { ok: true, config: undefined };
  if (!isPlainRecord(raw)) return { ok: true, config: undefined };

  for (const field of DISALLOWED_TRIGGER_SECRET_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(raw, field) && raw[field] !== undefined) {
      return { ok: false, field };
    }
  }

  const kindsRaw = Array.isArray(raw.kinds) ? raw.kinds : [];
  const kinds = Array.from(
    new Set(
      kindsRaw.filter((k): k is AutomationEventTriggerKind => isAutomationEventTriggerKind(k)),
    ),
  );
  const rawCooldown =
    typeof raw.cooldownMs === 'number' && Number.isFinite(raw.cooldownMs)
      ? Math.round(raw.cooldownMs)
      : DEFAULT_AUTOMATION_TRIGGER_COOLDOWN_MS;
  const cooldownMs = Math.max(0, Math.min(MAX_AUTOMATION_TRIGGER_WINDOW_MS, rawCooldown));

  const rawDedupe =
    typeof raw.dedupeWindowMs === 'number' && Number.isFinite(raw.dedupeWindowMs)
      ? Math.round(raw.dedupeWindowMs)
      : DEFAULT_AUTOMATION_TRIGGER_DEDUPE_WINDOW_MS;
  const dedupeWindowMs = Math.max(0, Math.min(MAX_AUTOMATION_TRIGGER_WINDOW_MS, rawDedupe));

  const filePatterns = parseStringArray(raw.filePatterns);
  const branchPatterns = parseStringArray(raw.branchPatterns);
  const ciStatuses = parseStringArray(raw.ciStatuses);

  return {
    ok: true,
    config: {
      enabled: Boolean(raw.enabled),
      kinds,
      cooldownMs,
      dedupeWindowMs,
      ...(filePatterns && filePatterns.length > 0 ? { filePatterns } : {}),
      ...(branchPatterns && branchPatterns.length > 0 ? { branchPatterns } : {}),
      ...(ciStatuses && ciStatuses.length > 0 ? { ciStatuses } : {}),
      ...(typeof raw.webhookEnabled === 'boolean' ? { webhookEnabled: raw.webhookEnabled } : {}),
    },
  };
}

function parseConditionConfig(raw: unknown): AutomationConditionConfig | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const rulePrompt = typeof raw.rulePrompt === 'string' ? raw.rulePrompt.trim() : '';
  const watchPaths = parseStringArray(raw.watchPaths);
  const fallbackPolicy = isAutomationConditionFallbackPolicy(raw.fallbackPolicy)
    ? raw.fallbackPolicy
    : 'heuristic';
  const estimatedTokensPerRun =
    typeof raw.estimatedTokensPerRun === 'number' &&
    Number.isFinite(raw.estimatedTokensPerRun) &&
    raw.estimatedTokensPerRun > 0
      ? Math.round(raw.estimatedTokensPerRun)
      : undefined;
  const estimatedCostUsdPerRun =
    typeof raw.estimatedCostUsdPerRun === 'number' &&
    Number.isFinite(raw.estimatedCostUsdPerRun) &&
    raw.estimatedCostUsdPerRun > 0
      ? Number(raw.estimatedCostUsdPerRun.toFixed(6))
      : undefined;

  return {
    enabled: Boolean(raw.enabled),
    rulePrompt,
    ...(watchPaths && watchPaths.length > 0 ? { watchPaths } : {}),
    ...(typeof raw.skipWhenNoDiff === 'boolean' ? { skipWhenNoDiff: raw.skipWhenNoDiff } : {}),
    fallbackPolicy,
    ...(estimatedTokensPerRun !== undefined ? { estimatedTokensPerRun } : {}),
    ...(estimatedCostUsdPerRun !== undefined ? { estimatedCostUsdPerRun } : {}),
  };
}

const DEFAULT_DAEMON_SELF_HOSTED_NOTE =
  'Self-hosted local headless daemon running on your own machine/server (no cloud hosting).';

const VALID_STAGES = new Set<VerificationStageName>(['typecheck', 'lint', 'build', 'test']);

function parseStages(raw: unknown): VerificationStageName[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const stages = raw.filter(
    (item): item is VerificationStageName =>
      typeof item === 'string' && VALID_STAGES.has(item as VerificationStageName),
  );
  return stages.length > 0 ? stages : undefined;
}

function parseStageCommands(raw: unknown): Partial<Record<VerificationStageName, string>> | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const out: Partial<Record<VerificationStageName, string>> = {};
  for (const stage of VALID_STAGES) {
    const val = raw[stage];
    if (typeof val === 'string' && val.trim()) {
      out[stage] = val.trim();
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function parseGrantInputs(raw: unknown): ApproveAutomationGrantInput[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const parsed: ApproveAutomationGrantInput[] = [];
  for (const entry of raw) {
    if (!isPlainRecord(entry)) return null;
    const kind = entry.kind;
    if (kind !== 'tool' && kind !== 'command' && kind !== 'mcp_tool') return null;
    if (typeof entry.toolName !== 'string' || !entry.toolName.trim()) return null;
    const item: ApproveAutomationGrantInput = {
      kind,
      toolName: entry.toolName.trim(),
      ...(typeof entry.commandPattern === 'string' && entry.commandPattern.trim()
        ? { commandPattern: entry.commandPattern.trim() }
        : {}),
      ...(typeof entry.pathPattern === 'string' && entry.pathPattern.trim()
        ? { pathPattern: entry.pathPattern.trim() }
        : {}),
      ...(typeof entry.reason === 'string' && entry.reason.trim()
        ? { reason: entry.reason.trim() }
        : {}),
      ...(entry.source === 'manual' || entry.source === 'dry_run_approved'
        ? { source: entry.source }
        : {}),
    };
    parsed.push(item);
  }
  return parsed;
}

function mapAutomationErrorStatus(err: unknown): number {
  if (!(err instanceof Error)) return 500;
  const msg = err.message.toLowerCase();
  if (msg.includes('not found')) return 404;
  if (
    msg.includes('invalid') ||
    msg.includes('required') ||
    msg.includes('must ') ||
    msg.includes('expired') ||
    msg.includes('rejected') ||
    msg.includes('disallowed') ||
    msg.includes('cannot enable') ||
    msg.includes('maxiterations') ||
    msg.includes('budget') ||
    msg.includes('expected 5-field') ||
    msg.includes('already ') ||
    msg.includes('does not have') ||
    msg.includes('unsafe ') ||
    msg.includes('protocol') ||
    msg.includes('local-only')
  ) {
    return 400;
  }
  return 500;
}

export function registerAutomationsRoutes(router: Router): void {
  // Static routes MUST be registered before /api/automations/:id

  // GET /api/automations
  router.get('/api/automations', ({ res, url, ctx, locale }) => {
    try {
      const rawScope = url.searchParams.get('scope');
      let scope: AutomationScope | undefined;
      if (rawScope !== null && rawScope.trim()) {
        if (!isAutomationScope(rawScope.trim())) {
          sendJsonResponse(res, 400, { error: st(locale, 'automation.invalidScope') });
          return;
        }
        scope = rawScope.trim() as AutomationScope;
      }

      const rawWorkspaceRoot = url.searchParams.get('workspaceRoot') || undefined;
      const workspaceRoot = rawWorkspaceRoot
        ? resolveContextWorkspaceRoot(ctx, rawWorkspaceRoot)
        : undefined;

      const automations = ctx.automationService.listAutomations({
        ...(scope ? { scope } : {}),
        ...(workspaceRoot ? { workspaceRoot } : {}),
      });
      sendJsonResponse(res, 200, { automations });
    } catch (err: unknown) {
      sendJsonError(res, err, mapAutomationErrorStatus(err), undefined, locale);
    }
  });

  // POST /api/automations/draft
  router.post('/api/automations/draft', async ({ req, res, ctx, locale }) => {
    try {
      const rawBody = await readJsonBody(req, ctx.readBodyOpts);
      if (!isPlainRecord(rawBody)) {
        sendJsonResponse(res, 400, { error: st(locale, 'http.bodyMustBeJsonObject') });
        return;
      }
      if (typeof rawBody.input !== 'string' || !rawBody.input.trim()) {
        sendJsonResponse(res, 400, { error: st(locale, 'automation.inputRequired') });
        return;
      }

      const workspaceRoot = resolveContextWorkspaceRoot(
        ctx,
        typeof rawBody.workspaceRoot === 'string' && rawBody.workspaceRoot.trim()
          ? rawBody.workspaceRoot.trim()
          : undefined,
      );
      const scope =
        typeof rawBody.scope === 'string' && isAutomationScope(rawBody.scope)
          ? rawBody.scope
          : 'workspace';

      const draft = await ctx.automationService.draftFromNaturalLanguage({
        input: rawBody.input.trim(),
        workspaceRoot,
        scope,
        ...(typeof rawBody.timezone === 'string' && rawBody.timezone.trim()
          ? { timezone: rawBody.timezone.trim() }
          : {}),
        ...(typeof rawBody.preferredModel === 'string' && rawBody.preferredModel.trim()
          ? { preferredModel: rawBody.preferredModel.trim() }
          : {}),
        ...(typeof rawBody.preferredProvider === 'string' && rawBody.preferredProvider.trim()
          ? { preferredProvider: rawBody.preferredProvider.trim() }
          : {}),
      });
      sendJsonResponse(res, 200, { draft });
    } catch (err: unknown) {
      sendJsonError(res, err, mapAutomationErrorStatus(err), undefined, locale);
    }
  });

  // GET /api/automations/export
  router.get('/api/automations/export', ({ res, url, ctx, locale }) => {
    try {
      const rawScope = url.searchParams.get('scope')?.trim() || 'workspace';
      if (!isAutomationScope(rawScope)) {
        sendJsonResponse(res, 400, { error: st(locale, 'automation.invalidScope') });
        return;
      }
      const rawWorkspaceRoot = url.searchParams.get('workspaceRoot') || undefined;
      const workspaceRoot =
        rawScope === 'workspace'
          ? resolveContextWorkspaceRoot(ctx, rawWorkspaceRoot)
          : undefined;
      const payload = ctx.automationService.exportJson(rawScope, workspaceRoot);
      sendJsonResponse(res, 200, payload);
    } catch (err: unknown) {
      sendJsonError(res, err, mapAutomationErrorStatus(err), undefined, locale);
    }
  });

  // POST /api/automations/import
  router.post('/api/automations/import', async ({ req, res, ctx, locale }) => {
    try {
      const rawBody = await readJsonBody(req, ctx.readBodyOpts);
      if (!isPlainRecord(rawBody)) {
        sendJsonResponse(res, 400, { error: st(locale, 'http.bodyMustBeJsonObject') });
        return;
      }
      if (rawBody.schemaVersion !== 1 || !Array.isArray(rawBody.automations)) {
        sendJsonResponse(res, 400, { error: st(locale, 'automation.invalidImportPayload') });
        return;
      }

      const overrideScope =
        typeof rawBody.scope === 'string' && isAutomationScope(rawBody.scope)
          ? rawBody.scope
          : undefined;
      const overrideWorkspaceRoot =
        typeof rawBody.workspaceRoot === 'string' && rawBody.workspaceRoot.trim()
          ? resolveContextWorkspaceRoot(ctx, rawBody.workspaceRoot.trim())
          : undefined;

      const payload: AutomationExportPayload = {
        schemaVersion: 1,
        scope: overrideScope ?? 'workspace',
        exportedAt:
          typeof rawBody.exportedAt === 'number' ? rawBody.exportedAt : Date.now(),
        ...(overrideWorkspaceRoot ? { workspaceRoot: overrideWorkspaceRoot } : {}),
        automations: rawBody.automations as AutomationExportPayload['automations'],
      };

      const imported = ctx.automationService.importJson(payload, {
        ...(overrideWorkspaceRoot ? { overrideWorkspaceRoot } : {}),
        ...(overrideScope ? { overrideScope } : {}),
      });
      sendJsonResponse(res, 201, { automations: imported });
    } catch (err: unknown) {
      sendJsonError(res, err, mapAutomationErrorStatus(err), undefined, locale);
    }
  });

  // --- Phase 2 static routes (MUST stay before /api/automations/:id) ---

  // GET /api/automations/templates
  router.get('/api/automations/templates', ({ res, ctx, locale }) => {
    try {
      const templates = ctx.automationService.listTemplates(locale);
      sendJsonResponse(res, 200, { templates });
    } catch (err: unknown) {
      sendJsonError(res, err, mapAutomationErrorStatus(err), undefined, locale);
    }
  });

  // POST /api/automations/from-template
  router.post('/api/automations/from-template', async ({ req, res, ctx, locale }) => {
    try {
      const rawBody = await readJsonBody(req, ctx.readBodyOpts);
      if (!isPlainRecord(rawBody)) {
        sendJsonResponse(res, 400, { error: st(locale, 'http.bodyMustBeJsonObject') });
        return;
      }
      if (typeof rawBody.templateId !== 'string' || !rawBody.templateId.trim()) {
        sendJsonResponse(res, 400, { error: st(locale, 'automation.templateIdRequired') });
        return;
      }
      const boardParsed = parseAgentBoardConfigSafe(rawBody.agentBoard);
      if (!boardParsed.ok) {
        sendJsonResponse(res, 400, {
          error: st(locale, 'automation.agentBoardSecretRejected', { field: boardParsed.field }),
        });
        return;
      }
      const workspaceRoot = resolveContextWorkspaceRoot(
        ctx,
        typeof rawBody.workspaceRoot === 'string' && rawBody.workspaceRoot.trim()
          ? rawBody.workspaceRoot.trim()
          : undefined,
      );
      const automation = ctx.automationService.createFromTemplate(
        {
          templateId: rawBody.templateId.trim(),
          workspaceRoot,
          ...(typeof rawBody.name === 'string' && rawBody.name.trim()
            ? { name: rawBody.name.trim() }
            : {}),
          ...(typeof rawBody.prompt === 'string' ? { prompt: rawBody.prompt } : {}),
          ...(typeof rawBody.cronExpression === 'string' && rawBody.cronExpression.trim()
            ? { cronExpression: rawBody.cronExpression.trim() }
            : {}),
          ...(typeof rawBody.timezone === 'string' && rawBody.timezone.trim()
            ? { timezone: rawBody.timezone.trim() }
            : {}),
          ...(isAutomationScope(rawBody.scope) ? { scope: rawBody.scope } : {}),
          ...(typeof rawBody.model === 'string' && rawBody.model.trim()
            ? { model: rawBody.model.trim() }
            : {}),
          ...(typeof rawBody.provider === 'string' && rawBody.provider.trim()
            ? { provider: rawBody.provider.trim() }
            : {}),
          ...(isAutomationConversationMode(rawBody.conversationMode)
            ? { conversationMode: rawBody.conversationMode }
            : {}),
          ...(parseBudget(rawBody.budget) ? { budget: parseBudget(rawBody.budget) } : {}),
          ...(typeof rawBody.maxIterations === 'number'
            ? { maxIterations: rawBody.maxIterations }
            : {}),
          ...(typeof rawBody.maxRuntimeMs === 'number'
            ? { maxRuntimeMs: rawBody.maxRuntimeMs }
            : {}),
          ...(parseNotificationOverride(rawBody.notifications)
            ? { notifications: parseNotificationOverride(rawBody.notifications) }
            : {}),
          ...(boardParsed.config ? { agentBoard: boardParsed.config } : {}),
        },
        locale,
      );
      sendJsonResponse(res, 201, { automation });
    } catch (err: unknown) {
      sendJsonError(res, err, mapAutomationErrorStatus(err), undefined, locale);
    }
  });

  // GET /api/automations/runs
  router.get('/api/automations/runs', ({ res, url, ctx, locale }) => {
    try {
      const automationId = url.searchParams.get('automationId')?.trim() || undefined;
      const rawStatus = url.searchParams.get('status')?.trim() || undefined;
      let status: AutomationRunFilterStatus | undefined;
      if (rawStatus && rawStatus !== 'all') {
        if (!VALID_RUN_STATUS_FILTERS.has(rawStatus)) {
          sendJsonResponse(res, 400, { error: st(locale, 'automation.invalidStatusFilter') });
          return;
        }
        status = rawStatus as AutomationRunFilterStatus;
      }
      const rawFrom = url.searchParams.get('from');
      const rawTo = url.searchParams.get('to');
      const from = rawFrom !== null && rawFrom.trim() !== '' ? Number(rawFrom) : undefined;
      const to = rawTo !== null && rawTo.trim() !== '' ? Number(rawTo) : undefined;
      const search = url.searchParams.get('search')?.trim() || undefined;
      const rawLimit = url.searchParams.get('limit');
      const limit = rawLimit !== null && rawLimit.trim() !== '' ? Number(rawLimit) : undefined;

      const runs = ctx.automationService.listRunsFiltered({
        ...(automationId ? { automationId } : {}),
        ...(status ? { status } : {}),
        ...(from !== undefined && Number.isFinite(from) ? { from } : {}),
        ...(to !== undefined && Number.isFinite(to) ? { to } : {}),
        ...(search ? { search } : {}),
        ...(limit !== undefined && Number.isFinite(limit) ? { limit } : {}),
      });
      sendJsonResponse(res, 200, { runs });
    } catch (err: unknown) {
      sendJsonError(res, err, mapAutomationErrorStatus(err), undefined, locale);
    }
  });

  // GET /api/automations/cost-summary
  router.get('/api/automations/cost-summary', ({ res, url, ctx, locale }) => {
    try {
      const rawScope = url.searchParams.get('scope')?.trim();
      let scope: AutomationScope | undefined;
      if (rawScope) {
        if (!isAutomationScope(rawScope)) {
          sendJsonResponse(res, 400, { error: st(locale, 'automation.invalidScope') });
          return;
        }
        scope = rawScope;
      }
      const rawWorkspaceRoot = url.searchParams.get('workspaceRoot')?.trim() || undefined;
      const workspaceRoot = rawWorkspaceRoot
        ? resolveContextWorkspaceRoot(ctx, rawWorkspaceRoot)
        : undefined;
      const costSummary = ctx.automationService.getCostOverview({
        ...(scope ? { scope } : {}),
        ...(workspaceRoot ? { workspaceRoot } : {}),
      });
      sendJsonResponse(res, 200, costSummary);
    } catch (err: unknown) {
      sendJsonError(res, err, mapAutomationErrorStatus(err), undefined, locale);
    }
  });

  // GET /api/automations/notifications/settings
  router.get('/api/automations/notifications/settings', ({ res, ctx, locale }) => {
    try {
      sendJsonResponse(res, 200, { settings: ctx.automationService.getNotificationSettings() });
    } catch (err: unknown) {
      sendJsonError(res, err, mapAutomationErrorStatus(err), undefined, locale);
    }
  });

  // PATCH /api/automations/notifications/settings
  router.patch('/api/automations/notifications/settings', async ({ req, res, ctx, locale }) => {
    try {
      const rawBody = await readJsonBody(req, ctx.readBodyOpts);
      if (!isPlainRecord(rawBody)) {
        sendJsonResponse(res, 400, { error: st(locale, 'http.bodyMustBeJsonObject') });
        return;
      }
      const settings = ctx.automationService.updateNotificationSettings({
        ...(typeof rawBody.desktopEnabled === 'boolean'
          ? { desktopEnabled: rawBody.desktopEnabled }
          : {}),
        ...(parseNotificationEvents(rawBody.desktopEvents) !== undefined
          ? { desktopEvents: parseNotificationEvents(rawBody.desktopEvents) }
          : {}),
        ...(typeof rawBody.webhookEnabled === 'boolean'
          ? { webhookEnabled: rawBody.webhookEnabled }
          : {}),
      });
      sendJsonResponse(res, 200, { settings });
    } catch (err: unknown) {
      sendJsonError(res, err, mapAutomationErrorStatus(err), undefined, locale);
    }
  });

  // POST /api/automations/notifications/webhooks
  router.post('/api/automations/notifications/webhooks', async ({ req, res, ctx, locale }) => {
    try {
      const rawBody = await readJsonBody(req, ctx.readBodyOpts);
      if (!isPlainRecord(rawBody)) {
        sendJsonResponse(res, 400, { error: st(locale, 'http.bodyMustBeJsonObject') });
        return;
      }
      if (typeof rawBody.name !== 'string' || !rawBody.name.trim()) {
        sendJsonResponse(res, 400, { error: st(locale, 'automation.webhookNameRequired') });
        return;
      }
      if (typeof rawBody.url !== 'string' || !rawBody.url.trim()) {
        sendJsonResponse(res, 400, { error: st(locale, 'automation.webhookUrlRequired') });
        return;
      }
      const webhook = ctx.automationService.createWebhook({
        name: rawBody.name.trim(),
        url: rawBody.url.trim(),
        ...(typeof rawBody.enabled === 'boolean' ? { enabled: rawBody.enabled } : {}),
        ...(parseNotificationEvents(rawBody.events) !== undefined
          ? { events: parseNotificationEvents(rawBody.events) }
          : {}),
        ...(typeof rawBody.secret === 'string' && rawBody.secret.trim()
          ? { secret: rawBody.secret.trim() }
          : {}),
        ...(typeof rawBody.maxRetries === 'number' ? { maxRetries: rawBody.maxRetries } : {}),
        ...(typeof rawBody.timeoutMs === 'number' ? { timeoutMs: rawBody.timeoutMs } : {}),
      });
      sendJsonResponse(res, 201, { webhook });
    } catch (err: unknown) {
      sendJsonError(res, err, mapAutomationErrorStatus(err), undefined, locale);
    }
  });

  // PATCH /api/automations/notifications/webhooks/:webhookId
  router.patch(
    '/api/automations/notifications/webhooks/:webhookId',
    async ({ req, res, params, ctx, locale }) => {
      try {
        const webhookId = params.webhookId || '';
        const rawBody = await readJsonBody(req, ctx.readBodyOpts);
        if (!isPlainRecord(rawBody)) {
          sendJsonResponse(res, 400, { error: st(locale, 'http.bodyMustBeJsonObject') });
          return;
        }
        const webhook = ctx.automationService.updateWebhook(webhookId, {
          ...(typeof rawBody.name === 'string' ? { name: rawBody.name } : {}),
          ...(typeof rawBody.url === 'string' ? { url: rawBody.url } : {}),
          ...(typeof rawBody.enabled === 'boolean' ? { enabled: rawBody.enabled } : {}),
          ...(parseNotificationEvents(rawBody.events) !== undefined
            ? { events: parseNotificationEvents(rawBody.events) }
            : {}),
          ...(typeof rawBody.secret === 'string' ? { secret: rawBody.secret } : {}),
          ...(typeof rawBody.clearSecret === 'boolean'
            ? { clearSecret: rawBody.clearSecret }
            : {}),
          ...(typeof rawBody.maxRetries === 'number' ? { maxRetries: rawBody.maxRetries } : {}),
          ...(typeof rawBody.timeoutMs === 'number' ? { timeoutMs: rawBody.timeoutMs } : {}),
        });
        if (!webhook) {
          sendJsonResponse(res, 404, {
            error: st(locale, 'automation.webhookNotFound', { webhookId }),
          });
          return;
        }
        sendJsonResponse(res, 200, { webhook });
      } catch (err: unknown) {
        sendJsonError(res, err, mapAutomationErrorStatus(err), undefined, locale);
      }
    },
  );

  // DELETE /api/automations/notifications/webhooks/:webhookId
  router.delete(
    '/api/automations/notifications/webhooks/:webhookId',
    ({ res, params, ctx, locale }) => {
      try {
        const webhookId = params.webhookId || '';
        const deleted = ctx.automationService.deleteWebhook(webhookId);
        if (!deleted) {
          sendJsonResponse(res, 404, {
            error: st(locale, 'automation.webhookNotFound', { webhookId }),
          });
          return;
        }
        sendJsonResponse(res, 200, { deleted: true, id: webhookId });
      } catch (err: unknown) {
        sendJsonError(res, err, mapAutomationErrorStatus(err), undefined, locale);
      }
    },
  );

  // POST /api/automations/notifications/webhooks/:webhookId/test
  router.post(
    '/api/automations/notifications/webhooks/:webhookId/test',
    async ({ res, params, ctx, locale }) => {
      try {
        const webhookId = params.webhookId || '';
        const delivery = await ctx.automationService.testWebhook(webhookId);
        sendJsonResponse(res, 200, { delivery });
      } catch (err: unknown) {
        sendJsonError(res, err, mapAutomationErrorStatus(err), undefined, locale);
      }
    },
  );

  // GET /api/automations/notifications/deliveries
  router.get('/api/automations/notifications/deliveries', ({ res, url, ctx, locale }) => {
    try {
      const automationId = url.searchParams.get('automationId')?.trim() || undefined;
      const rawChannel = url.searchParams.get('channel')?.trim();
      const channel =
        rawChannel === 'desktop' || rawChannel === 'webhook' ? rawChannel : undefined;
      const rawStatus = url.searchParams.get('status')?.trim();
      const status =
        rawStatus === 'sent' || rawStatus === 'failed' || rawStatus === 'skipped'
          ? rawStatus
          : undefined;
      const rawLimit = url.searchParams.get('limit');
      const limit = rawLimit !== null && rawLimit.trim() !== '' ? Number(rawLimit) : undefined;

      const deliveries = ctx.automationService.listNotificationDeliveries({
        ...(automationId ? { automationId } : {}),
        ...(channel ? { channel } : {}),
        ...(status ? { status } : {}),
        ...(limit !== undefined && Number.isFinite(limit) ? { limit } : {}),
      });
      sendJsonResponse(res, 200, { deliveries });
    } catch (err: unknown) {
      sendJsonError(res, err, mapAutomationErrorStatus(err), undefined, locale);
    }
  });

  // GET /api/automations/agent-board/config
  router.get('/api/automations/agent-board/config', ({ res, ctx, locale }) => {
    try {
      sendJsonResponse(res, 200, { status: ctx.automationService.getAgentBoardStatus() });
    } catch (err: unknown) {
      sendJsonError(res, err, mapAutomationErrorStatus(err), undefined, locale);
    }
  });

  // PUT /api/automations/agent-board/config
  router.put('/api/automations/agent-board/config', async ({ req, res, ctx, locale }) => {
    try {
      const rawBody = await readJsonBody(req, ctx.readBodyOpts);
      if (!isPlainRecord(rawBody)) {
        sendJsonResponse(res, 400, { error: st(locale, 'http.bodyMustBeJsonObject') });
        return;
      }
      const status = ctx.automationService.updateAgentBoardConfig({
        ...(rawBody.defaultEndpointUrl === null || typeof rawBody.defaultEndpointUrl === 'string'
          ? { defaultEndpointUrl: rawBody.defaultEndpointUrl }
          : {}),
        ...(typeof rawBody.token === 'string' ? { token: rawBody.token } : {}),
        ...(typeof rawBody.clearToken === 'boolean' ? { clearToken: rawBody.clearToken } : {}),
      });
      sendJsonResponse(res, 200, { status });
    } catch (err: unknown) {
      sendJsonError(res, err, mapAutomationErrorStatus(err), undefined, locale);
    }
  });

  // GET /api/automations/agent-board/discover
  router.get('/api/automations/agent-board/discover', async ({ res, url, ctx, locale }) => {
    try {
      const rawTransport = url.searchParams.get('transport')?.trim();
      const transport: AutomationAgentBoardTransport | undefined =
        rawTransport && isAutomationAgentBoardTransport(rawTransport)
          ? rawTransport
          : undefined;
      const mcpServerName = url.searchParams.get('mcpServerName')?.trim() || undefined;
      const endpointUrl = url.searchParams.get('endpointUrl')?.trim() || undefined;
      const catalog = await ctx.automationService.discoverAgentBoard({
        ...(transport ? { transport } : {}),
        ...(mcpServerName ? { mcpServerName } : {}),
        ...(endpointUrl ? { endpointUrl } : {}),
      });
      sendJsonResponse(res, 200, catalog);
    } catch (err: unknown) {
      sendJsonError(res, err, mapAutomationErrorStatus(err), undefined, locale);
    }
  });

  // --- Phase 3 static routes (MUST stay before /api/automations/:id) ---

  // POST /api/automations/events/trigger
  router.post('/api/automations/events/trigger', async ({ req, res, ctx, locale }) => {
    try {
      const rawBody = await readJsonBody(req, ctx.readBodyOpts);
      if (!isPlainRecord(rawBody)) {
        sendJsonResponse(res, 400, { error: st(locale, 'http.bodyMustBeJsonObject') });
        return;
      }
      if (!isAutomationEventTriggerKind(rawBody.kind)) {
        sendJsonResponse(res, 400, { error: st(locale, 'automation.invalidEventKind') });
        return;
      }
      const automationId =
        typeof rawBody.automationId === 'string' && rawBody.automationId.trim()
          ? rawBody.automationId.trim()
          : undefined;
      const rawWorkspaceRoot =
        typeof rawBody.workspaceRoot === 'string' && rawBody.workspaceRoot.trim()
          ? rawBody.workspaceRoot.trim()
          : undefined;
      const workspaceRoot = rawWorkspaceRoot
        ? resolveContextWorkspaceRoot(ctx, rawWorkspaceRoot)
        : undefined;
      const changedFiles = parseStringArray(rawBody.changedFiles);

      const event: AutomationInboundEvent = {
        kind: rawBody.kind,
        source:
          typeof rawBody.source === 'string' && rawBody.source.trim()
            ? rawBody.source.trim()
            : 'api_trigger',
        ...(typeof rawBody.eventId === 'string' && rawBody.eventId.trim()
          ? { eventId: rawBody.eventId.trim() }
          : {}),
        ...(typeof rawBody.branch === 'string' && rawBody.branch.trim()
          ? { branch: rawBody.branch.trim() }
          : {}),
        ...(typeof rawBody.ref === 'string' && rawBody.ref.trim()
          ? { ref: rawBody.ref.trim() }
          : {}),
        ...(typeof rawBody.commitSha === 'string' && rawBody.commitSha.trim()
          ? { commitSha: rawBody.commitSha.trim() }
          : {}),
        ...(typeof rawBody.beforeSha === 'string' && rawBody.beforeSha.trim()
          ? { beforeSha: rawBody.beforeSha.trim() }
          : {}),
        ...(changedFiles && changedFiles.length > 0 ? { changedFiles } : {}),
        ...(typeof rawBody.diffSummary === 'string'
          ? { diffSummary: rawBody.diffSummary }
          : {}),
        ...(typeof rawBody.ciWorkflow === 'string' && rawBody.ciWorkflow.trim()
          ? { ciWorkflow: rawBody.ciWorkflow.trim() }
          : {}),
        ...(typeof rawBody.ciJob === 'string' && rawBody.ciJob.trim()
          ? { ciJob: rawBody.ciJob.trim() }
          : {}),
        ...(typeof rawBody.ciStatus === 'string' && rawBody.ciStatus.trim()
          ? { ciStatus: rawBody.ciStatus.trim() }
          : {}),
        ...(typeof rawBody.ciRunUrl === 'string' && rawBody.ciRunUrl.trim()
          ? { ciRunUrl: rawBody.ciRunUrl.trim() }
          : {}),
        ...(typeof rawBody.ciErrorSummary === 'string'
          ? { ciErrorSummary: rawBody.ciErrorSummary }
          : {}),
        ...(typeof rawBody.payloadSummary === 'string'
          ? { payloadSummary: rawBody.payloadSummary }
          : {}),
        receivedAt: typeof rawBody.receivedAt === 'number' ? rawBody.receivedAt : Date.now(),
      };

      const results = await ctx.automationService.dispatchEventTrigger(event, {
        ...(automationId ? { automationId } : {}),
        ...(workspaceRoot ? { workspaceRoot } : {}),
        ...(req.socket?.remoteAddress ? { remoteIp: req.socket.remoteAddress } : {}),
      });
      sendJsonResponse(res, 200, { results });
    } catch (err: unknown) {
      sendJsonError(res, err, mapAutomationErrorStatus(err), undefined, locale);
    }
  });

  // GET /api/automations/events
  router.get('/api/automations/events', ({ res, url, ctx, locale }) => {
    try {
      const automationId = url.searchParams.get('automationId')?.trim() || undefined;
      const rawKind = url.searchParams.get('kind')?.trim();
      let kind: AutomationEventTriggerKind | undefined;
      if (rawKind) {
        if (!isAutomationEventTriggerKind(rawKind)) {
          sendJsonResponse(res, 400, { error: st(locale, 'automation.invalidEventKind') });
          return;
        }
        kind = rawKind;
      }
      const rawOutcome = url.searchParams.get('outcome')?.trim();
      let outcome: AutomationTriggerEventOutcome | undefined;
      if (rawOutcome) {
        if (!VALID_TRIGGER_OUTCOMES.has(rawOutcome as AutomationTriggerEventOutcome)) {
          sendJsonResponse(res, 400, { error: st(locale, 'automation.invalidEventOutcome') });
          return;
        }
        outcome = rawOutcome as AutomationTriggerEventOutcome;
      }
      const rawLimit = url.searchParams.get('limit');
      const limit = rawLimit !== null && rawLimit.trim() !== '' ? Number(rawLimit) : undefined;

      const events = ctx.automationService.listTriggerEvents({
        ...(automationId ? { automationId } : {}),
        ...(kind ? { kind } : {}),
        ...(outcome ? { outcome } : {}),
        ...(limit !== undefined && Number.isFinite(limit) ? { limit } : {}),
      });
      sendJsonResponse(res, 200, { events });
    } catch (err: unknown) {
      sendJsonError(res, err, mapAutomationErrorStatus(err), undefined, locale);
    }
  });

  // GET /api/automations/condition-summary
  router.get('/api/automations/condition-summary', ({ res, url, ctx, locale }) => {
    try {
      const rawScope = url.searchParams.get('scope')?.trim();
      let scope: AutomationScope | undefined;
      if (rawScope) {
        if (!isAutomationScope(rawScope)) {
          sendJsonResponse(res, 400, { error: st(locale, 'automation.invalidScope') });
          return;
        }
        scope = rawScope;
      }
      const rawWorkspaceRoot = url.searchParams.get('workspaceRoot')?.trim() || undefined;
      const workspaceRoot = rawWorkspaceRoot
        ? resolveContextWorkspaceRoot(ctx, rawWorkspaceRoot)
        : undefined;

      const summary = ctx.automationService.getConditionOverview({
        ...(scope ? { scope } : {}),
        ...(workspaceRoot ? { workspaceRoot } : {}),
      });
      sendJsonResponse(res, 200, summary);
    } catch (err: unknown) {
      sendJsonError(res, err, mapAutomationErrorStatus(err), undefined, locale);
    }
  });

  // GET /api/automations/daemon-status
  router.get('/api/automations/daemon-status', ({ res, ctx, locale }) => {
    try {
      const stateFilePath = path.resolve(
        ctx.automationDaemonStatePath || getDefaultDaemonStateFilePath(),
      );
      const defaultLogPath = getDefaultDaemonLogFilePath();
      const armedAutomations = ctx.automationService
        .listAutomations({ runLimit: 0 })
        .filter((a) => a.enabled).length;

      let status: AutomationDaemonStatus = {
        running: false,
        logPath: defaultLogPath,
        stateFilePath,
        armedAutomations,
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
        selfHostedNote: DEFAULT_DAEMON_SELF_HOSTED_NOTE,
      };

      if (fs.existsSync(stateFilePath)) {
        try {
          const parsedRaw = JSON.parse(fs.readFileSync(stateFilePath, 'utf8')) as unknown;
          if (isPlainRecord(parsedRaw)) {
            const rawPid = typeof parsedRaw.pid === 'number' ? parsedRaw.pid : undefined;
            let isAlive = false;
            if (Boolean(parsedRaw.running) && rawPid !== undefined && Number.isInteger(rawPid) && rawPid > 0) {
              try {
                process.kill(rawPid, 0);
                isAlive = true;
              } catch {
                isAlive = false;
              }
            }
            const parsedStats = isPlainRecord(parsedRaw.stats) ? parsedRaw.stats : {};
            status = {
              running: isAlive,
              ...(isAlive && rawPid !== undefined ? { pid: rawPid } : {}),
              ...(typeof parsedRaw.startedAt === 'number'
                ? { startedAt: parsedRaw.startedAt }
                : {}),
              ...(isAlive && typeof parsedRaw.startedAt === 'number'
                ? { uptimeMs: Math.max(0, Date.now() - parsedRaw.startedAt) }
                : {}),
              ...(typeof parsedRaw.workspaceRoot === 'string'
                ? { workspaceRoot: parsedRaw.workspaceRoot }
                : {}),
              ...(typeof parsedRaw.dbPath === 'string' ? { dbPath: parsedRaw.dbPath } : {}),
              logPath:
                typeof parsedRaw.logPath === 'string' && parsedRaw.logPath.trim()
                  ? parsedRaw.logPath
                  : defaultLogPath,
              stateFilePath,
              ...(typeof parsedRaw.httpPort === 'number' ? { httpPort: parsedRaw.httpPort } : {}),
              ...(typeof parsedRaw.httpBindHost === 'string'
                ? { httpBindHost: parsedRaw.httpBindHost }
                : {}),
              armedAutomations:
                typeof parsedRaw.armedAutomations === 'number'
                  ? parsedRaw.armedAutomations
                  : armedAutomations,
              watchedWorkspaces: parseStringArray(parsedRaw.watchedWorkspaces) ?? [],
              ...(typeof parsedRaw.lastHeartbeatAt === 'number'
                ? { lastHeartbeatAt: parsedRaw.lastHeartbeatAt }
                : {}),
              stats: {
                triggersReceived:
                  typeof parsedStats.triggersReceived === 'number'
                    ? parsedStats.triggersReceived
                    : 0,
                runsExecuted:
                  typeof parsedStats.runsExecuted === 'number' ? parsedStats.runsExecuted : 0,
                runsSkippedByGate:
                  typeof parsedStats.runsSkippedByGate === 'number'
                    ? parsedStats.runsSkippedByGate
                    : 0,
                triggersDeduplicated:
                  typeof parsedStats.triggersDeduplicated === 'number'
                    ? parsedStats.triggersDeduplicated
                    : 0,
                triggersCooldownSkipped:
                  typeof parsedStats.triggersCooldownSkipped === 'number'
                    ? parsedStats.triggersCooldownSkipped
                    : 0,
                signatureFailures:
                  typeof parsedStats.signatureFailures === 'number'
                    ? parsedStats.signatureFailures
                    : 0,
                estimatedSavedCostUsd:
                  typeof parsedStats.estimatedSavedCostUsd === 'number'
                    ? parsedStats.estimatedSavedCostUsd
                    : 0,
              },
              selfHostedNote:
                typeof parsedRaw.selfHostedNote === 'string' && parsedRaw.selfHostedNote.trim()
                  ? parsedRaw.selfHostedNote
                  : DEFAULT_DAEMON_SELF_HOSTED_NOTE,
            };
          }
        } catch {
          // Malformed daemon state file falls back to stopped default status
        }
      }

      sendJsonResponse(res, 200, { status });
    } catch (err: unknown) {
      sendJsonError(res, err, mapAutomationErrorStatus(err), undefined, locale);
    }
  });

  // POST /api/automations
  router.post('/api/automations', async ({ req, res, ctx, locale }) => {
    try {
      const rawBody = await readJsonBody(req, ctx.readBodyOpts);
      if (!isPlainRecord(rawBody)) {
        sendJsonResponse(res, 400, { error: st(locale, 'http.bodyMustBeJsonObject') });
        return;
      }
      if (typeof rawBody.name !== 'string' || !rawBody.name.trim()) {
        sendJsonResponse(res, 400, { error: st(locale, 'automation.nameRequired') });
        return;
      }
      if (typeof rawBody.prompt !== 'string' || !rawBody.prompt.trim()) {
        sendJsonResponse(res, 400, { error: st(locale, 'automation.promptRequired') });
        return;
      }
      if (typeof rawBody.cronExpression !== 'string' || !rawBody.cronExpression.trim()) {
        sendJsonResponse(res, 400, { error: st(locale, 'automation.cronRequired') });
        return;
      }

      const boardParsed = parseAgentBoardConfigSafe(rawBody.agentBoard);
      if (!boardParsed.ok) {
        sendJsonResponse(res, 400, {
          error: st(locale, 'automation.agentBoardSecretRejected', { field: boardParsed.field }),
        });
        return;
      }

      const triggersParsed = parseTriggersConfig(rawBody.triggers);
      if (!triggersParsed.ok) {
        sendJsonResponse(res, 400, {
          error: st(locale, 'automation.triggerSecretDisallowed', { field: triggersParsed.field }),
        });
        return;
      }
      const conditionConfig = parseConditionConfig(rawBody.condition);

      const workspaceRoot = resolveContextWorkspaceRoot(
        ctx,
        typeof rawBody.workspaceRoot === 'string' && rawBody.workspaceRoot.trim()
          ? rawBody.workspaceRoot.trim()
          : undefined,
      );

      const input: CreateAutomationInput = {
        name: rawBody.name.trim(),
        prompt: rawBody.prompt,
        cronExpression: rawBody.cronExpression.trim(),
        workspaceRoot,
        ...(typeof rawBody.timezone === 'string' && rawBody.timezone.trim()
          ? { timezone: rawBody.timezone.trim() }
          : {}),
        ...(isAutomationScope(rawBody.scope) ? { scope: rawBody.scope } : {}),
        ...(typeof rawBody.provider === 'string' && rawBody.provider.trim()
          ? { provider: rawBody.provider.trim() }
          : {}),
        ...(typeof rawBody.model === 'string' && rawBody.model.trim()
          ? { model: rawBody.model.trim() }
          : {}),
        ...(isAutomationConversationMode(rawBody.conversationMode)
          ? { conversationMode: rawBody.conversationMode }
          : {}),
        ...(typeof rawBody.reuseSessionId === 'string' && rawBody.reuseSessionId.trim()
          ? { reuseSessionId: rawBody.reuseSessionId.trim() }
          : {}),
        ...(isAutomationExecutionKind(rawBody.executionKind)
          ? { executionKind: rawBody.executionKind }
          : {}),
        ...(typeof rawBody.worktreeIsolation === 'boolean'
          ? { worktreeIsolation: rawBody.worktreeIsolation }
          : {}),
        ...(parseFileScope(rawBody.fileScope) ? { fileScope: parseFileScope(rawBody.fileScope) } : {}),
        ...(typeof rawBody.maxRuntimeMs === 'number' ? { maxRuntimeMs: rawBody.maxRuntimeMs } : {}),
        ...(parseBudget(rawBody.budget) ? { budget: parseBudget(rawBody.budget) } : {}),
        ...(typeof rawBody.maxIterations === 'number'
          ? { maxIterations: rawBody.maxIterations }
          : {}),
        ...(rawBody.expiresAt === null || typeof rawBody.expiresAt === 'number'
          ? { expiresAt: rawBody.expiresAt }
          : {}),
        ...(typeof rawBody.jitterMs === 'number' ? { jitterMs: rawBody.jitterMs } : {}),
        ...(isAutomationMissedTriggerPolicy(rawBody.missedTriggerPolicy)
          ? { missedTriggerPolicy: rawBody.missedTriggerPolicy }
          : {}),
        ...(isAutomationOverlapPolicy(rawBody.overlapPolicy)
          ? { overlapPolicy: rawBody.overlapPolicy }
          : {}),
        ...(typeof rawBody.maxParallelRuns === 'number'
          ? { maxParallelRuns: rawBody.maxParallelRuns }
          : {}),
        ...(typeof rawBody.verificationEnabled === 'boolean'
          ? { verificationEnabled: rawBody.verificationEnabled }
          : {}),
        ...(parseStages(rawBody.verificationStages)
          ? { verificationStages: parseStages(rawBody.verificationStages) }
          : {}),
        ...(parseStageCommands(rawBody.verificationCommands)
          ? { verificationCommands: parseStageCommands(rawBody.verificationCommands) }
          : {}),
        ...(typeof rawBody.templateId === 'string' && rawBody.templateId.trim()
          ? { templateId: rawBody.templateId.trim() }
          : {}),
        ...(parseRecommendedGrants(rawBody.recommendedGrants)
          ? { recommendedGrants: parseRecommendedGrants(rawBody.recommendedGrants) }
          : {}),
        ...(parseNotificationOverride(rawBody.notifications)
          ? { notifications: parseNotificationOverride(rawBody.notifications) }
          : {}),
        ...(boardParsed.config ? { agentBoard: boardParsed.config } : {}),
        ...(triggersParsed.config ? { triggers: triggersParsed.config } : {}),
        ...(conditionConfig ? { condition: conditionConfig } : {}),
      };

      const automation = ctx.automationService.createAutomation(input);
      sendJsonResponse(res, 201, { automation });
    } catch (err: unknown) {
      sendJsonError(res, err, mapAutomationErrorStatus(err), undefined, locale);
    }
  });

  // GET /api/automations/:id
  router.get('/api/automations/:id', ({ res, params, ctx, locale }) => {
    try {
      const id = params.id || '';
      const automation = ctx.automationService.getAutomation(id);
      if (!automation) {
        sendJsonResponse(res, 404, { error: st(locale, 'automation.notFound', { id }) });
        return;
      }
      sendJsonResponse(res, 200, { automation });
    } catch (err: unknown) {
      sendJsonError(res, err, mapAutomationErrorStatus(err), undefined, locale);
    }
  });

  // PATCH /api/automations/:id
  router.patch('/api/automations/:id', async ({ req, res, params, ctx, locale }) => {
    try {
      const id = params.id || '';
      const rawBody = await readJsonBody(req, ctx.readBodyOpts);
      if (!isPlainRecord(rawBody)) {
        sendJsonResponse(res, 400, { error: st(locale, 'http.bodyMustBeJsonObject') });
        return;
      }

      const boardParsed = parseAgentBoardConfigSafe(rawBody.agentBoard);
      if (!boardParsed.ok) {
        sendJsonResponse(res, 400, {
          error: st(locale, 'automation.agentBoardSecretRejected', { field: boardParsed.field }),
        });
        return;
      }

      const triggersParsed = parseTriggersConfig(rawBody.triggers);
      if (!triggersParsed.ok) {
        sendJsonResponse(res, 400, {
          error: st(locale, 'automation.triggerSecretDisallowed', { field: triggersParsed.field }),
        });
        return;
      }
      const conditionConfig = parseConditionConfig(rawBody.condition);

      const patch: UpdateAutomationInput = {
        ...(typeof rawBody.name === 'string' ? { name: rawBody.name } : {}),
        ...(typeof rawBody.prompt === 'string' ? { prompt: rawBody.prompt } : {}),
        ...(typeof rawBody.cronExpression === 'string'
          ? { cronExpression: rawBody.cronExpression }
          : {}),
        ...(typeof rawBody.timezone === 'string' ? { timezone: rawBody.timezone } : {}),
        ...(isAutomationScope(rawBody.scope) ? { scope: rawBody.scope } : {}),
        ...(typeof rawBody.workspaceRoot === 'string' && rawBody.workspaceRoot.trim()
          ? { workspaceRoot: resolveContextWorkspaceRoot(ctx, rawBody.workspaceRoot.trim()) }
          : {}),
        ...(rawBody.provider === null || typeof rawBody.provider === 'string'
          ? { provider: rawBody.provider }
          : {}),
        ...(typeof rawBody.model === 'string' ? { model: rawBody.model } : {}),
        ...(isAutomationConversationMode(rawBody.conversationMode)
          ? { conversationMode: rawBody.conversationMode }
          : {}),
        ...(rawBody.reuseSessionId === null || typeof rawBody.reuseSessionId === 'string'
          ? { reuseSessionId: rawBody.reuseSessionId }
          : {}),
        ...(isAutomationExecutionKind(rawBody.executionKind)
          ? { executionKind: rawBody.executionKind }
          : {}),
        ...(typeof rawBody.worktreeIsolation === 'boolean'
          ? { worktreeIsolation: rawBody.worktreeIsolation }
          : {}),
        ...(rawBody.fileScope === null
          ? { fileScope: null }
          : parseFileScope(rawBody.fileScope)
            ? { fileScope: parseFileScope(rawBody.fileScope) }
            : {}),
        ...(typeof rawBody.maxRuntimeMs === 'number' ? { maxRuntimeMs: rawBody.maxRuntimeMs } : {}),
        ...(parseBudget(rawBody.budget) ? { budget: parseBudget(rawBody.budget) } : {}),
        ...(typeof rawBody.maxIterations === 'number'
          ? { maxIterations: rawBody.maxIterations }
          : {}),
        ...(rawBody.expiresAt === null || typeof rawBody.expiresAt === 'number'
          ? { expiresAt: rawBody.expiresAt }
          : {}),
        ...(typeof rawBody.jitterMs === 'number' ? { jitterMs: rawBody.jitterMs } : {}),
        ...(isAutomationMissedTriggerPolicy(rawBody.missedTriggerPolicy)
          ? { missedTriggerPolicy: rawBody.missedTriggerPolicy }
          : {}),
        ...(isAutomationOverlapPolicy(rawBody.overlapPolicy)
          ? { overlapPolicy: rawBody.overlapPolicy }
          : {}),
        ...(typeof rawBody.maxParallelRuns === 'number'
          ? { maxParallelRuns: rawBody.maxParallelRuns }
          : {}),
        ...(typeof rawBody.verificationEnabled === 'boolean'
          ? { verificationEnabled: rawBody.verificationEnabled }
          : {}),
        ...(rawBody.verificationStages === null
          ? { verificationStages: null }
          : parseStages(rawBody.verificationStages)
            ? { verificationStages: parseStages(rawBody.verificationStages) }
            : {}),
        ...(rawBody.verificationCommands === null
          ? { verificationCommands: null }
          : parseStageCommands(rawBody.verificationCommands)
            ? { verificationCommands: parseStageCommands(rawBody.verificationCommands) }
            : {}),
        ...(rawBody.templateId === null
          ? { templateId: null }
          : typeof rawBody.templateId === 'string'
            ? { templateId: rawBody.templateId }
            : {}),
        ...(rawBody.recommendedGrants === null
          ? { recommendedGrants: null }
          : parseRecommendedGrants(rawBody.recommendedGrants)
            ? { recommendedGrants: parseRecommendedGrants(rawBody.recommendedGrants) }
            : {}),
        ...(rawBody.notifications === null
          ? { notifications: null }
          : parseNotificationOverride(rawBody.notifications)
            ? { notifications: parseNotificationOverride(rawBody.notifications) }
            : {}),
        ...(rawBody.agentBoard === null
          ? { agentBoard: null }
          : boardParsed.config
            ? { agentBoard: boardParsed.config }
            : {}),
        ...(rawBody.triggers === null
          ? { triggers: null }
          : triggersParsed.config
            ? { triggers: triggersParsed.config }
            : {}),
        ...(rawBody.condition === null
          ? { condition: null }
          : conditionConfig
            ? { condition: conditionConfig }
            : {}),
      };

      const automation = ctx.automationService.updateAutomation(id, patch);
      if (!automation) {
        sendJsonResponse(res, 404, { error: st(locale, 'automation.notFound', { id }) });
        return;
      }
      sendJsonResponse(res, 200, { automation });
    } catch (err: unknown) {
      sendJsonError(res, err, mapAutomationErrorStatus(err), undefined, locale);
    }
  });

  // DELETE /api/automations/:id
  router.delete('/api/automations/:id', ({ res, params, ctx, locale }) => {
    try {
      const id = params.id || '';
      const deleted = ctx.automationService.deleteAutomation(id);
      if (!deleted) {
        sendJsonResponse(res, 404, { error: st(locale, 'automation.notFound', { id }) });
        return;
      }
      sendJsonResponse(res, 200, { deleted: true, id });
    } catch (err: unknown) {
      sendJsonError(res, err, mapAutomationErrorStatus(err), undefined, locale);
    }
  });

  // POST /api/automations/:id/toggle
  router.post('/api/automations/:id/toggle', async ({ req, res, params, ctx, locale }) => {
    try {
      const id = params.id || '';
      const rawBody = await readJsonBody(req, ctx.readBodyOpts);
      if (!isPlainRecord(rawBody) || typeof rawBody.enabled !== 'boolean') {
        sendJsonResponse(res, 400, { error: st(locale, 'automation.invalidEnabled') });
        return;
      }
      const automation = ctx.automationService.setEnabled(id, rawBody.enabled);
      sendJsonResponse(res, 200, { automation });
    } catch (err: unknown) {
      sendJsonError(res, err, mapAutomationErrorStatus(err), undefined, locale);
    }
  });

  // POST /api/automations/:id/run-now
  router.post('/api/automations/:id/run-now', async ({ req, res, params, ctx, locale }) => {
    try {
      const id = params.id || '';
      let mode: 'trial' | 'strict' | undefined;
      try {
        const rawBody = await readJsonBody(req, ctx.readBodyOpts);
        if (isPlainRecord(rawBody) && rawBody.mode !== undefined) {
          if (rawBody.mode !== 'trial' && rawBody.mode !== 'strict') {
            sendJsonResponse(res, 400, { error: st(locale, 'automation.invalidMode') });
            return;
          }
          mode = rawBody.mode;
        }
      } catch {
        // Optional empty body
      }
      const result = await ctx.automationService.runNow(id, { mode });
      sendJsonResponse(res, 200, result);
    } catch (err: unknown) {
      sendJsonError(res, err, mapAutomationErrorStatus(err), undefined, locale);
    }
  });

  // POST /api/automations/:id/grants/approve
  router.post('/api/automations/:id/grants/approve', async ({ req, res, params, ctx, locale }) => {
    try {
      const id = params.id || '';
      const rawBody = await readJsonBody(req, ctx.readBodyOpts);
      if (!isPlainRecord(rawBody)) {
        sendJsonResponse(res, 400, { error: st(locale, 'http.bodyMustBeJsonObject') });
        return;
      }
      const grants = parseGrantInputs(rawBody.grants);
      if (!grants) {
        sendJsonResponse(res, 400, { error: st(locale, 'automation.invalidGrantsArray') });
        return;
      }
      const automation = ctx.automationService.approveGrants(id, grants);
      sendJsonResponse(res, 200, { automation });
    } catch (err: unknown) {
      sendJsonError(res, err, mapAutomationErrorStatus(err), undefined, locale);
    }
  });

  // DELETE /api/automations/:id/grants/:grantId
  router.delete('/api/automations/:id/grants/:grantId', ({ res, params, ctx, locale }) => {
    try {
      const id = params.id || '';
      const grantId = params.grantId || '';
      const automation = ctx.automationService.revokeGrant(id, grantId);
      sendJsonResponse(res, 200, { automation });
    } catch (err: unknown) {
      sendJsonError(res, err, mapAutomationErrorStatus(err), undefined, locale);
    }
  });

  // POST /api/automations/:id/runs/:runId/accept
  router.post('/api/automations/:id/runs/:runId/accept', async ({ req, res, params, ctx, locale }) => {
    try {
      const id = params.id || '';
      const runId = params.runId || '';
      let commitMessage: string | undefined;
      let force: boolean | undefined;
      try {
        const rawBody = await readJsonBody(req, ctx.readBodyOpts);
        if (isPlainRecord(rawBody)) {
          if (typeof rawBody.commitMessage === 'string' && rawBody.commitMessage.trim()) {
            commitMessage = rawBody.commitMessage.trim();
          }
          if (typeof rawBody.force === 'boolean') {
            force = rawBody.force;
          }
        }
      } catch {
        // Optional empty body
      }
      const result = await ctx.automationService.acceptRunDiff(id, runId, {
        ...(commitMessage ? { commitMessage } : {}),
        ...(force !== undefined ? { force } : {}),
      });
      sendJsonResponse(res, result.success ? 200 : 409, result);
    } catch (err: unknown) {
      sendJsonError(res, err, mapAutomationErrorStatus(err), undefined, locale);
    }
  });

  // POST /api/automations/:id/runs/:runId/discard
  router.post('/api/automations/:id/runs/:runId/discard', async ({ res, params, ctx, locale }) => {
    try {
      const id = params.id || '';
      const runId = params.runId || '';
      const result = await ctx.automationService.discardRunDiff(id, runId);
      sendJsonResponse(res, result.success ? 200 : 400, result);
    } catch (err: unknown) {
      sendJsonError(res, err, mapAutomationErrorStatus(err), undefined, locale);
    }
  });

  // --- Phase 3 parameterized routes ---

  // POST /api/automations/inbound/:id (public endpoint verified by mandatory HMAC-SHA256 signature)
  router.post('/api/automations/inbound/:id', async ({ req, res, params, ctx, locale }) => {
    try {
      const id = params.id || '';
      const { rawBody } = await readRawBody(req, ctx.readBodyOpts);
      const result = await ctx.automationService.handleInboundWebhook({
        automationId: id,
        rawBody,
        headers: req.headers,
        remoteIp: req.socket?.remoteAddress,
      });
      sendJsonResponse(res, result.statusCode, {
        accepted: result.accepted,
        outcome: result.outcome,
        auditRecord: result.auditRecord,
        ...(result.run ? { run: result.run } : {}),
        ...(result.error ? { error: result.error } : {}),
      });
    } catch (err: unknown) {
      sendJsonError(res, err, mapAutomationErrorStatus(err), undefined, locale);
    }
  });

  // POST /api/automations/:id/webhook-secret
  router.post('/api/automations/:id/webhook-secret', async ({ req, res, params, ctx, locale }) => {
    try {
      const id = params.id || '';
      const rawBody = await readJsonBody(req, ctx.readBodyOpts);
      if (!isPlainRecord(rawBody)) {
        sendJsonResponse(res, 400, { error: st(locale, 'http.bodyMustBeJsonObject') });
        return;
      }
      if (typeof rawBody.secret !== 'string' || !rawBody.secret.trim()) {
        sendJsonResponse(res, 400, { error: st(locale, 'automation.webhookSecretRequired') });
        return;
      }
      const automation = ctx.automationService.setInboundWebhookSecret(id, rawBody.secret);
      sendJsonResponse(res, 200, { automation });
    } catch (err: unknown) {
      sendJsonError(res, err, mapAutomationErrorStatus(err), undefined, locale);
    }
  });

  // DELETE /api/automations/:id/webhook-secret
  router.delete('/api/automations/:id/webhook-secret', ({ res, params, ctx, locale }) => {
    try {
      const id = params.id || '';
      const automation = ctx.automationService.clearInboundWebhookSecret(id);
      sendJsonResponse(res, 200, { automation });
    } catch (err: unknown) {
      sendJsonError(res, err, mapAutomationErrorStatus(err), undefined, locale);
    }
  });
}
