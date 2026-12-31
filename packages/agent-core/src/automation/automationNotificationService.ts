import * as crypto from 'node:crypto';
import {
  DEFAULT_WEBHOOK_MAX_RETRIES,
  DEFAULT_WEBHOOK_TIMEOUT_MS,
  MAX_WEBHOOK_RETRIES,
  MAX_WEBHOOK_TIMEOUT_MS,
  MIN_WEBHOOK_TIMEOUT_MS,
  isLocalUrl,
  isUnsafeMetadataHost,
  type AutomationDefinition,
  type AutomationNotificationDeliveryRecord,
  type AutomationNotificationEventType,
  type AutomationNotificationPayload,
  type AutomationNotificationSeverity,
  type AutomationRunRecord,
  type AutomationWebhookTarget,
  type CreateAutomationWebhookInput,
  type UpdateAutomationWebhookInput,
} from '@harni/types';
import { LocalOnlyModeError } from '../utils/localOnlyGuard.js';
import { redactSecrets } from '../utils/secretGuard.js';
import type { SqliteAutomationStore } from './sqliteAutomationStore.js';

export interface AutomationSecretVault {
  getSecret(key: string): string | null;
  setSecret(key: string, value: string): void;
  deleteSecret(key: string): void;
  maskSecret(value: string): string;
}

export function defaultMaskSecret(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 6) return '••••••';
  return `${trimmed.slice(0, 2)}••••${trimmed.slice(-2)}`;
}

export class InMemoryAutomationSecretVault implements AutomationSecretVault {
  private readonly secrets = new Map<string, string>();

  public getSecret(key: string): string | null {
    return this.secrets.get(key) ?? null;
  }

  public setSecret(key: string, value: string): void {
    const trimmed = value.trim();
    if (!trimmed) {
      this.secrets.delete(key);
      return;
    }
    this.secrets.set(key, trimmed);
  }

  public deleteSecret(key: string): void {
    this.secrets.delete(key);
  }

  public maskSecret(value: string): string {
    return defaultMaskSecret(value);
  }
}

export function webhookSecretVaultKey(webhookId: string): string {
  return `automation-webhook:${webhookId}`;
}

export function validateWebhookUrl(rawUrl: string, localOnlyMode?: boolean): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error(`Invalid webhook URL: '${rawUrl}'`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Webhook URL must use http:// or https:// protocol');
  }
  if (isUnsafeMetadataHost(parsed.hostname)) {
    throw new Error(`Unsafe webhook target host '${parsed.hostname}' is blocked`);
  }
  if (localOnlyMode && !isLocalUrl(parsed.toString())) {
    throw new LocalOnlyModeError({
      provider: 'automation-webhook',
      baseURL: parsed.toString(),
      purpose: 'automation webhook notification',
    });
  }
  return parsed;
}

function sanitizeNotificationText(
  raw: string | undefined,
  promptToScrub: string | undefined,
  maxChars = 280,
): string | undefined {
  if (!raw) return undefined;
  let cleaned = redactSecrets(raw.trim()).text;
  const trimmedPrompt = promptToScrub?.trim();
  if (trimmedPrompt && trimmedPrompt.length >= 24 && cleaned.includes(trimmedPrompt)) {
    cleaned = cleaned.split(trimmedPrompt).join('[PROMPT_REDACTED]');
  }
  // Also scrub any long individual lines from the prompt that might have leaked
  if (trimmedPrompt && trimmedPrompt.length >= 24) {
    const lines = trimmedPrompt.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length >= 28);
    for (const line of lines) {
      if (cleaned.includes(line)) {
        cleaned = cleaned.split(line).join('[PROMPT_REDACTED]');
      }
    }
  }
  cleaned = cleaned.replace(/\s+/g, ' ').trim();
  if (!cleaned) return undefined;
  return cleaned.length <= maxChars ? cleaned : `${cleaned.slice(0, maxChars - 1)}…`;
}

export interface BuildNotificationPayloadParams {
  event: AutomationNotificationEventType;
  automation: AutomationDefinition;
  run?: AutomationRunRecord;
  pausedReason?: string;
  timestamp?: number;
}

function resolveEventSeverity(event: AutomationNotificationEventType): AutomationNotificationSeverity {
  if (event === 'needs_human' || event === 'budget_paused') return 'critical';
  if (event === 'run_failed' || event === 'verification_failed') return 'warning';
  return 'info';
}

/**
 * Builds a strictly sanitized notification summary payload.
 * Never includes full prompt, promptSnapshot, raw outputSummary, or secrets.
 */
export function buildSanitizedNotificationPayload(
  params: BuildNotificationPayloadParams,
): AutomationNotificationPayload {
  const { event, automation, run } = params;
  const timestamp = params.timestamp ?? Date.now();
  const safeName = sanitizeNotificationText(automation.name, automation.prompt, 80) ?? 'Automation';
  const safeFailure = sanitizeNotificationText(run?.failureReason, automation.prompt, 240);
  const safeNeedsHumanReason = sanitizeNotificationText(run?.needsHumanReason, automation.prompt, 240);
  const safePausedReason = sanitizeNotificationText(
    params.pausedReason ?? run?.autoPauseReason ?? automation.pausedReason,
    automation.prompt,
    240,
  );
  const failedStage = run?.verificationReport?.failedStage;

  let title: string;
  let body: string;

  switch (event) {
    case 'needs_human':
      title = `[Needs Human] ${safeName}`;
      body = safeNeedsHumanReason || safeFailure || 'Automation run requires human review or intervention.';
      break;
    case 'budget_paused':
      title = `[Budget Paused] ${safeName}`;
      body = safePausedReason || 'Automation was automatically paused after reaching its budget limit.';
      break;
    case 'verification_failed':
      title = `[Verification Failed] ${safeName}`;
      body =
        safeFailure ||
        `VerificationRunner failed at stage '${failedStage ?? 'unknown'}'.`;
      break;
    case 'run_failed':
      title = `[Run Failed] ${safeName}`;
      body = safeFailure || `Automation run finished with status '${run?.status ?? 'failed'}'.`;
      break;
    case 'run_skipped': {
      title = `[Run Skipped] ${safeName}`;
      const safeSkipReason = sanitizeNotificationText(
        run?.conditionEvaluation?.reason,
        automation.prompt,
        180,
      );
      const savedCost = run?.conditionEvaluation?.estimatedSavedCostUsd;
      const savedText =
        typeof savedCost === 'number' && savedCost > 0
          ? ` (est. saved ~$${savedCost.toFixed(4)})`
          : '';
      body = `${safeSkipReason || 'Skipped by conditional gate.'}${savedText}`;
      break;
    }
    case 'run_completed':
    default:
      title = `[Run Completed] ${safeName}`;
      body = run?.agentBoardResult?.taskKey
        ? `Run completed (Agent Board task: ${run.agentBoardResult.taskKey}).`
        : 'Automation run completed successfully.';
      break;
  }

  const productionTokensMeasured =
    run?.layerUsage?.production.status === 'measured'
      ? run.layerUsage.production.totalTokens
      : undefined;
  const decisionTokensMeasured =
    run?.layerUsage?.decision.status === 'measured'
      ? run.layerUsage.decision.totalTokens
      : undefined;

  return {
    id: `notif_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
    event,
    severity: resolveEventSeverity(event),
    title,
    body,
    timestamp,
    automationId: automation.id,
    automationName: safeName,
    ...(run ? { runId: run.id, runStatus: run.status } : {}),
    ...(run?.needsHuman ? { needsHuman: true } : {}),
    ...(safeNeedsHumanReason ? { needsHumanReason: safeNeedsHumanReason } : {}),
    ...(safeFailure ? { failureReason: safeFailure } : {}),
    ...(safePausedReason ? { pausedReason: safePausedReason } : {}),
    ...(run?.verificationReport ? { verificationPassed: run.verificationReport.passed } : {}),
    ...(failedStage ? { failedStage } : {}),
    ...(run?.diffSummary
      ? {
          diffFileCount: run.diffSummary.files.length,
          totalAdditions: run.diffSummary.totalAdditions,
          totalDeletions: run.diffSummary.totalDeletions,
        }
      : {}),
    ...(run ? { violationsCount: run.permissionViolations.length } : {}),
    ...(productionTokensMeasured !== undefined ? { productionTokensMeasured } : {}),
    ...(decisionTokensMeasured !== undefined ? { decisionTokensMeasured } : {}),
    ...(run?.agentBoardResult?.taskKey ? { agentBoardTaskKey: run.agentBoardResult.taskKey } : {}),
  };
}

function isRetryableHttpStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface AutomationNotificationServiceOptions {
  store: SqliteAutomationStore;
  secretVault?: AutomationSecretVault;
  localOnlyModeGetter?: () => boolean;
  fetchFn?: typeof fetch;
  retryBaseDelayMs?: number;
  onDesktopNotification?: (
    payload: AutomationNotificationPayload,
    delivery: AutomationNotificationDeliveryRecord,
    desktopEnabled: boolean,
  ) => void;
}

export class AutomationNotificationService {
  private readonly store: SqliteAutomationStore;
  private readonly secretVault: AutomationSecretVault;
  private readonly localOnlyModeGetter: () => boolean;
  private readonly fetchFn: typeof fetch;
  private readonly retryBaseDelayMs: number;
  private readonly onDesktopNotification?: AutomationNotificationServiceOptions['onDesktopNotification'];

  constructor(options: AutomationNotificationServiceOptions) {
    this.store = options.store;
    this.secretVault = options.secretVault ?? new InMemoryAutomationSecretVault();
    this.localOnlyModeGetter = options.localOnlyModeGetter ?? (() => false);
    this.fetchFn = options.fetchFn ?? globalThis.fetch;
    this.retryBaseDelayMs = Math.max(0, options.retryBaseDelayMs ?? 500);
    this.onDesktopNotification = options.onDesktopNotification;
  }

  public getSecretVault(): AutomationSecretVault {
    return this.secretVault;
  }

  private hydrateWebhookTarget(raw: AutomationWebhookTarget): AutomationWebhookTarget {
    const secret = this.secretVault.getSecret(webhookSecretVaultKey(raw.id));
    if (secret) {
      return {
        ...raw,
        hasSecret: true,
        maskedSecret: this.secretVault.maskSecret(secret),
      };
    }
    return {
      ...raw,
      hasSecret: false,
      maskedSecret: undefined,
    };
  }

  public getSettings() {
    const raw = this.store.getNotificationSettings();
    return {
      ...raw,
      webhooks: raw.webhooks.map((w) => this.hydrateWebhookTarget(w)),
    };
  }

  public updateSettings(patch: {
    desktopEnabled?: boolean;
    desktopEvents?: AutomationNotificationEventType[];
    webhookEnabled?: boolean;
  }) {
    const updated = this.store.updateNotificationSettings(patch);
    return {
      ...updated,
      webhooks: updated.webhooks.map((w) => this.hydrateWebhookTarget(w)),
    };
  }

  public createWebhook(input: CreateAutomationWebhookInput): AutomationWebhookTarget {
    const name = input.name.trim();
    if (!name) throw new Error('Webhook name is required');
    const url = validateWebhookUrl(input.url, this.localOnlyModeGetter()).toString();
    const maxRetries = Math.max(
      0,
      Math.min(MAX_WEBHOOK_RETRIES, Math.round(input.maxRetries ?? DEFAULT_WEBHOOK_MAX_RETRIES)),
    );
    const timeoutMs = Math.max(
      MIN_WEBHOOK_TIMEOUT_MS,
      Math.min(MAX_WEBHOOK_TIMEOUT_MS, Math.round(input.timeoutMs ?? DEFAULT_WEBHOOK_TIMEOUT_MS)),
    );
    const created = this.store.createWebhook({
      name,
      url,
      enabled: input.enabled ?? true,
      events: input.events,
      maxRetries,
      timeoutMs,
    });
    if (input.secret && input.secret.trim()) {
      this.secretVault.setSecret(webhookSecretVaultKey(created.id), input.secret.trim());
    }
    return this.hydrateWebhookTarget(created);
  }

  public updateWebhook(
    webhookId: string,
    patch: UpdateAutomationWebhookInput,
  ): AutomationWebhookTarget | null {
    const nextUrl =
      patch.url !== undefined
        ? validateWebhookUrl(patch.url, this.localOnlyModeGetter()).toString()
        : undefined;
    const nextMaxRetries =
      patch.maxRetries !== undefined
        ? Math.max(0, Math.min(MAX_WEBHOOK_RETRIES, Math.round(patch.maxRetries)))
        : undefined;
    const nextTimeoutMs =
      patch.timeoutMs !== undefined
        ? Math.max(
            MIN_WEBHOOK_TIMEOUT_MS,
            Math.min(MAX_WEBHOOK_TIMEOUT_MS, Math.round(patch.timeoutMs)),
          )
        : undefined;

    const updated = this.store.updateWebhook(webhookId, {
      ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
      ...(nextUrl !== undefined ? { url: nextUrl } : {}),
      ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
      ...(patch.events !== undefined ? { events: patch.events } : {}),
      ...(nextMaxRetries !== undefined ? { maxRetries: nextMaxRetries } : {}),
      ...(nextTimeoutMs !== undefined ? { timeoutMs: nextTimeoutMs } : {}),
    });
    if (!updated) return null;

    if (patch.clearSecret) {
      this.secretVault.deleteSecret(webhookSecretVaultKey(webhookId));
    } else if (patch.secret !== undefined && patch.secret.trim()) {
      this.secretVault.setSecret(webhookSecretVaultKey(webhookId), patch.secret.trim());
    }

    return this.hydrateWebhookTarget(updated);
  }

  public deleteWebhook(webhookId: string): boolean {
    const deleted = this.store.deleteWebhook(webhookId);
    if (deleted) {
      this.secretVault.deleteSecret(webhookSecretVaultKey(webhookId));
    }
    return deleted;
  }

  public listDeliveries(options?: {
    automationId?: string;
    channel?: 'desktop' | 'webhook';
    status?: 'sent' | 'failed' | 'skipped';
    limit?: number;
  }): AutomationNotificationDeliveryRecord[] {
    return this.store.listNotificationDeliveries(options);
  }

  /**
   * Dispatches desktop + webhook notifications for an automation event.
   * Never throws and never alters the automation run status.
   */
  public async dispatchEvent(
    params: BuildNotificationPayloadParams,
  ): Promise<AutomationNotificationDeliveryRecord[]> {
    const deliveries: AutomationNotificationDeliveryRecord[] = [];
    try {
      const settings = this.getSettings();
      const override = params.automation.notifications;
      const payload = buildSanitizedNotificationPayload(params);

      const allowedByOverride =
        !override?.events || override.events.length === 0 || override.events.includes(params.event);

      // 1. Desktop channel
      const desktopEnabled =
        (override?.desktopEnabled ?? settings.desktopEnabled) &&
        settings.desktopEvents.includes(params.event) &&
        allowedByOverride;

      if (desktopEnabled) {
        const delivery: AutomationNotificationDeliveryRecord = {
          id: `deliv_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
          channel: 'desktop',
          event: params.event,
          automationId: params.automation.id,
          automationName: payload.automationName,
          ...(params.run ? { runId: params.run.id } : {}),
          status: 'sent',
          attempts: 1,
          maxAttempts: 1,
          createdAt: Date.now(),
          deliveredAt: Date.now(),
        };
        this.store.insertNotificationDelivery(delivery);
        deliveries.push(delivery);
        this.onDesktopNotification?.(payload, delivery, true);
      } else if (params.event === 'needs_human') {
        // Record skipped status only when global desktop is explicitly disabled
        this.onDesktopNotification?.(payload, {
          id: `deliv_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
          channel: 'desktop',
          event: params.event,
          automationId: params.automation.id,
          automationName: payload.automationName,
          ...(params.run ? { runId: params.run.id } : {}),
          status: 'skipped',
          attempts: 0,
          maxAttempts: 1,
          createdAt: Date.now(),
        }, false);
      }

      // 2. Webhook channel
      const webhookEnabled =
        (override?.webhookEnabled ?? settings.webhookEnabled) && allowedByOverride;
      if (webhookEnabled) {
        const targets = settings.webhooks.filter(
          (w) => w.enabled && w.events.includes(params.event),
        );
        for (const target of targets) {
          const delivery = await this.deliverWebhookWithRetry(target, payload);
          deliveries.push(delivery);
        }
      }
    } catch (err) {
      // Non-fatal: notification failures must never impact automation execution
      console.warn('[AutomationNotificationService] dispatchEvent failed non-fatally:', err);
    }
    return deliveries;
  }

  public async testWebhook(webhookId: string): Promise<AutomationNotificationDeliveryRecord> {
    const raw = this.store.getWebhookById(webhookId);
    if (!raw) {
      throw new Error(`Webhook '${webhookId}' not found`);
    }
    const target = this.hydrateWebhookTarget(raw);
    const payload: AutomationNotificationPayload = {
      id: `notif_test_${crypto.randomUUID().replace(/-/g, '').slice(0, 8)}`,
      event: 'run_completed',
      severity: 'info',
      title: '[Test Ping] Harni Automation Webhook',
      body: 'This is a synthetic webhook verification payload containing no prompt or secret data.',
      timestamp: Date.now(),
      automationId: 'test',
      automationName: 'Webhook Test',
      runStatus: 'succeeded',
    };
    return this.deliverWebhookWithRetry(target, payload);
  }

  private async deliverWebhookWithRetry(
    target: AutomationWebhookTarget,
    payload: AutomationNotificationPayload,
  ): Promise<AutomationNotificationDeliveryRecord> {
    const createdAt = Date.now();
    const maxRetries = Math.max(0, Math.min(MAX_WEBHOOK_RETRIES, target.maxRetries));
    const maxAttempts = 1 + maxRetries;
    const bodyText = JSON.stringify(payload);
    const deliveryId = `deliv_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;

    let validatedUrl: URL;
    try {
      validatedUrl = validateWebhookUrl(target.url, this.localOnlyModeGetter());
    } catch (err) {
      const record: AutomationNotificationDeliveryRecord = {
        id: deliveryId,
        channel: 'webhook',
        event: payload.event,
        automationId: payload.automationId,
        automationName: payload.automationName,
        ...(payload.runId ? { runId: payload.runId } : {}),
        webhookId: target.id,
        webhookName: target.name,
        targetUrl: target.url,
        status: 'failed',
        attempts: 1,
        maxAttempts,
        errorMessage: redactSecrets(err instanceof Error ? err.message : String(err)).text,
        createdAt,
      };
      this.store.insertNotificationDelivery(record);
      return record;
    }

    const secret = this.secretVault.getSecret(webhookSecretVaultKey(target.id));
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Harni-Event': payload.event,
      'X-Harni-Delivery': deliveryId,
      'User-Agent': 'Harni-Automation-Webhook/1.0',
    };
    if (secret) {
      const sig = crypto.createHmac('sha256', secret).update(bodyText).digest('hex');
      headers['X-Harni-Signature-256'] = `sha256=${sig}`;
    }

    let lastHttpStatus: number | undefined;
    let lastError: string | undefined;
    let attempts = 0;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      attempts = attempt;
      try {
        const res = await this.fetchFn(validatedUrl.toString(), {
          method: 'POST',
          headers,
          body: bodyText,
          signal: AbortSignal.timeout(
            Math.max(MIN_WEBHOOK_TIMEOUT_MS, Math.min(MAX_WEBHOOK_TIMEOUT_MS, target.timeoutMs)),
          ),
        });
        lastHttpStatus = res.status;

        if (res.ok) {
          const record: AutomationNotificationDeliveryRecord = {
            id: deliveryId,
            channel: 'webhook',
            event: payload.event,
            automationId: payload.automationId,
            automationName: payload.automationName,
            ...(payload.runId ? { runId: payload.runId } : {}),
            webhookId: target.id,
            webhookName: target.name,
            targetUrl: target.url,
            status: 'sent',
            attempts,
            maxAttempts,
            httpStatus: res.status,
            createdAt,
            deliveredAt: Date.now(),
          };
          this.store.insertNotificationDelivery(record);
          return record;
        }

        lastError = `HTTP ${res.status}`;
        if (!isRetryableHttpStatus(res.status) || attempt >= maxAttempts) {
          break;
        }
      } catch (err) {
        lastError = redactSecrets(err instanceof Error ? err.message : String(err)).text.slice(0, 240);
        if (attempt >= maxAttempts) {
          break;
        }
      }

      if (this.retryBaseDelayMs > 0) {
        const delayMs = this.retryBaseDelayMs * 2 ** (attempt - 1);
        await sleep(delayMs);
      }
    }

    const failedRecord: AutomationNotificationDeliveryRecord = {
      id: deliveryId,
      channel: 'webhook',
      event: payload.event,
      automationId: payload.automationId,
      automationName: payload.automationName,
      ...(payload.runId ? { runId: payload.runId } : {}),
      webhookId: target.id,
      webhookName: target.name,
      targetUrl: target.url,
      status: 'failed',
      attempts,
      maxAttempts,
      ...(lastHttpStatus !== undefined ? { httpStatus: lastHttpStatus } : {}),
      errorMessage: lastError || 'Webhook delivery failed',
      createdAt,
    };
    this.store.insertNotificationDelivery(failedRecord);
    return failedRecord;
  }
}
