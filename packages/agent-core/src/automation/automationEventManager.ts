import * as crypto from 'node:crypto';
import {
  DEFAULT_AUTOMATION_TRIGGER_COOLDOWN_MS,
  DEFAULT_AUTOMATION_TRIGGER_DEDUPE_WINDOW_MS,
  isAutomationEventTriggerKind,
  matchPathGlob,
  type AutomationDefinition,
  type AutomationEventTriggerKind,
  type AutomationInboundEvent,
  type AutomationRunRecord,
  type AutomationTriggerAuditRecord,
  type AutomationTriggerEventOutcome,
} from '@harni/types';
import { redactSecrets } from '../utils/secretGuard.js';
import type { AutomationSecretVault } from './automationNotificationService.js';
import type { SqliteAutomationStore } from './sqliteAutomationStore.js';

export function inboundWebhookSecretVaultKey(automationId: string): string {
  return `automation-inbound-webhook:${automationId}`;
}

export interface VerifyWebhookSignatureParams {
  secret: string;
  rawBody: string | Buffer;
  signatureHeader?: string | string[];
}

/**
 * Constant-time HMAC-SHA256 verification for `sha256=<hex>` webhook signatures.
 */
export function verifyInboundWebhookSignature(
  params: VerifyWebhookSignatureParams,
): boolean {
  const secret = params.secret?.trim();
  if (!secret) return false;
  const rawHeader = Array.isArray(params.signatureHeader)
    ? params.signatureHeader[0]
    : params.signatureHeader;
  if (typeof rawHeader !== 'string') return false;
  const trimmed = rawHeader.trim();
  const match = /^sha256=([0-9a-f]{64})$/i.exec(trimmed);
  if (!match) return false;

  const actualHex = match[1]!.toLowerCase();
  const expectedHex = crypto
    .createHmac('sha256', secret)
    .update(params.rawBody)
    .digest('hex')
    .toLowerCase();

  const actualBuf = Buffer.from(actualHex, 'hex');
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

function getHeaderCaseInsensitive(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | undefined {
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() !== target) continue;
    if (Array.isArray(v)) return v[0];
    return v;
  }
  return undefined;
}

function normalizePosixPath(filePath: string): string {
  return filePath.replace(/\\/g, '/').replace(/^\.\//, '').trim();
}

function matchesAnyPattern(value: string, patterns: string[]): boolean {
  const norm = normalizePosixPath(value);
  for (const rawPattern of patterns) {
    const pattern = normalizePosixPath(rawPattern);
    if (!pattern) continue;
    if (matchPathGlob(pattern, norm)) return true;
  }
  return false;
}

function parseInboundWebhookPayload(
  rawBody: string | Buffer,
  headers: Record<string, string | string[] | undefined>,
): AutomationInboundEvent {
  const text = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : rawBody;
  let parsed: Record<string, unknown> = {};
  if (text.trim()) {
    const raw = JSON.parse(text) as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error('Inbound webhook JSON payload must be an object');
    }
    parsed = raw as Record<string, unknown>;
  }

  const ghEvent = getHeaderCaseInsensitive(headers, 'x-github-event')?.trim().toLowerCase();
  const deliveryHeader =
    getHeaderCaseInsensitive(headers, 'x-harni-delivery')?.trim() ||
    getHeaderCaseInsensitive(headers, 'x-github-delivery')?.trim();

  if (ghEvent === 'push') {
    const ref = typeof parsed.ref === 'string' ? parsed.ref : undefined;
    const branch = ref ? ref.replace(/^refs\/heads\//, '') : undefined;
    const headCommit =
      parsed.head_commit && typeof parsed.head_commit === 'object'
        ? (parsed.head_commit as Record<string, unknown>)
        : undefined;
    const commitSha =
      typeof parsed.after === 'string'
        ? parsed.after
        : typeof headCommit?.id === 'string'
          ? headCommit.id
          : undefined;
    const beforeSha = typeof parsed.before === 'string' ? parsed.before : undefined;

    const changedSet = new Set<string>();
    if (Array.isArray(parsed.commits)) {
      for (const c of parsed.commits) {
        if (!c || typeof c !== 'object') continue;
        const rec = c as Record<string, unknown>;
        for (const field of ['added', 'modified', 'removed'] as const) {
          const arr = rec[field];
          if (!Array.isArray(arr)) continue;
          for (const f of arr) {
            if (typeof f === 'string' && f.trim()) {
              changedSet.add(normalizePosixPath(f));
            }
          }
        }
      }
    }

    return {
      kind: 'git_push',
      ...(deliveryHeader ? { eventId: deliveryHeader } : {}),
      source: 'github_webhook',
      ...(branch ? { branch } : {}),
      ...(ref ? { ref } : {}),
      ...(commitSha ? { commitSha } : {}),
      ...(beforeSha ? { beforeSha } : {}),
      ...(changedSet.size > 0 ? { changedFiles: Array.from(changedSet) } : {}),
      ...(typeof headCommit?.message === 'string'
        ? { payloadSummary: redactSecrets(headCommit.message).text.slice(0, 300) }
        : {}),
      receivedAt: Date.now(),
    };
  }

  if (ghEvent === 'workflow_run' || ghEvent === 'check_suite' || ghEvent === 'check_run') {
    const container =
      (parsed[ghEvent] && typeof parsed[ghEvent] === 'object'
        ? (parsed[ghEvent] as Record<string, unknown>)
        : parsed) ?? parsed;
    const conclusion =
      typeof container.conclusion === 'string' ? container.conclusion.toLowerCase() : undefined;
    const status =
      typeof container.status === 'string' ? container.status.toLowerCase() : undefined;
    const effectiveStatus = conclusion || status;
    const isFailure =
      effectiveStatus === 'failure' ||
      effectiveStatus === 'timed_out' ||
      effectiveStatus === 'failed';

    const ciWorkflow =
      typeof container.name === 'string' ? container.name : ghEvent;
    const ciRunUrl =
      typeof container.html_url === 'string' ? container.html_url : undefined;
    const branch =
      typeof container.head_branch === 'string' ? container.head_branch : undefined;
    const commitSha =
      typeof container.head_sha === 'string' ? container.head_sha : undefined;

    return {
      kind: isFailure ? 'ci_failure' : 'webhook',
      ...(deliveryHeader ? { eventId: deliveryHeader } : {}),
      source: 'github_webhook',
      ...(branch ? { branch } : {}),
      ...(commitSha ? { commitSha } : {}),
      ciWorkflow,
      ...(effectiveStatus ? { ciStatus: effectiveStatus } : {}),
      ...(ciRunUrl ? { ciRunUrl } : {}),
      payloadSummary: redactSecrets(
        `${ghEvent} ${ciWorkflow} (${effectiveStatus ?? 'unknown'})`,
      ).text,
      receivedAt: Date.now(),
    };
  }

  const explicitKind = isAutomationEventTriggerKind(parsed.kind)
    ? parsed.kind
    : undefined;
  const ciStatus = typeof parsed.ciStatus === 'string' ? parsed.ciStatus : undefined;
  const inferredKind: AutomationEventTriggerKind =
    explicitKind ??
    (ciStatus && ['failure', 'failed', 'timed_out', 'error'].includes(ciStatus.toLowerCase())
      ? 'ci_failure'
      : 'webhook');

  const changedFiles = Array.isArray(parsed.changedFiles)
    ? parsed.changedFiles
        .filter((f): f is string => typeof f === 'string' && f.trim().length > 0)
        .map(normalizePosixPath)
    : undefined;

  return {
    kind: inferredKind,
    ...(typeof parsed.eventId === 'string' && parsed.eventId.trim()
      ? { eventId: parsed.eventId.trim() }
      : deliveryHeader
        ? { eventId: deliveryHeader }
        : {}),
    source:
      typeof parsed.source === 'string' && parsed.source.trim()
        ? parsed.source.trim()
        : 'inbound_webhook',
    ...(typeof parsed.branch === 'string' ? { branch: parsed.branch } : {}),
    ...(typeof parsed.ref === 'string' ? { ref: parsed.ref } : {}),
    ...(typeof parsed.commitSha === 'string' ? { commitSha: parsed.commitSha } : {}),
    ...(typeof parsed.beforeSha === 'string' ? { beforeSha: parsed.beforeSha } : {}),
    ...(changedFiles && changedFiles.length > 0 ? { changedFiles } : {}),
    ...(typeof parsed.diffSummary === 'string'
      ? { diffSummary: redactSecrets(parsed.diffSummary).text.slice(0, 2000) }
      : {}),
    ...(typeof parsed.ciWorkflow === 'string' ? { ciWorkflow: parsed.ciWorkflow } : {}),
    ...(typeof parsed.ciJob === 'string' ? { ciJob: parsed.ciJob } : {}),
    ...(ciStatus ? { ciStatus } : {}),
    ...(typeof parsed.ciRunUrl === 'string' ? { ciRunUrl: parsed.ciRunUrl } : {}),
    ...(typeof parsed.ciErrorSummary === 'string'
      ? { ciErrorSummary: redactSecrets(parsed.ciErrorSummary).text.slice(0, 500) }
      : {}),
    ...(typeof parsed.payloadSummary === 'string'
      ? { payloadSummary: redactSecrets(parsed.payloadSummary).text.slice(0, 500) }
      : {}),
    receivedAt: Date.now(),
  };
}

export interface DispatchEventResultItem {
  automationId?: string;
  auditRecord: AutomationTriggerAuditRecord;
  run?: AutomationRunRecord;
}

export interface InboundWebhookResponse {
  accepted: boolean;
  statusCode: number;
  outcome: AutomationTriggerEventOutcome;
  error?: string;
  auditRecord: AutomationTriggerAuditRecord;
  run?: AutomationRunRecord;
}

export interface AutomationEventTriggerManagerOptions {
  store: SqliteAutomationStore;
  secretVault: AutomationSecretVault;
  executeRun: (
    automation: AutomationDefinition,
    event: AutomationInboundEvent,
  ) => Promise<AutomationRunRecord>;
  onAuditEvent?: (record: AutomationTriggerAuditRecord) => void;
  nowFn?: () => number;
}

export class AutomationEventTriggerManager {
  private readonly store: SqliteAutomationStore;
  private readonly secretVault: AutomationSecretVault;
  private readonly executeRun: AutomationEventTriggerManagerOptions['executeRun'];
  private readonly onAuditEvent?: AutomationEventTriggerManagerOptions['onAuditEvent'];
  private readonly nowFn: () => number;

  // In-memory dedupe (dedupeKey -> seenAtMs) & cooldown (automationId -> triggeredAtMs)
  private readonly dedupeCache = new Map<string, number>();
  private readonly cooldownCache = new Map<string, number>();

  constructor(options: AutomationEventTriggerManagerOptions) {
    this.store = options.store;
    this.secretVault = options.secretVault;
    this.executeRun = options.executeRun;
    this.onAuditEvent = options.onAuditEvent;
    this.nowFn = options.nowFn ?? (() => Date.now());
  }

  public verifyWebhookSignature(params: VerifyWebhookSignatureParams): boolean {
    return verifyInboundWebhookSignature(params);
  }

  public buildDedupeKey(
    automationId: string,
    event: AutomationInboundEvent,
  ): string {
    if (event.eventId && event.eventId.trim()) {
      return `${automationId}:id:${event.eventId.trim()}`;
    }
    if (event.commitSha && event.commitSha.trim()) {
      return `${automationId}:sha:${event.kind}:${event.commitSha.trim()}`;
    }
    const fingerprint = JSON.stringify({
      kind: event.kind,
      branch: event.branch ?? '',
      ref: event.ref ?? '',
      changedFiles: [...(event.changedFiles ?? [])].sort(),
      ciWorkflow: event.ciWorkflow ?? '',
      ciJob: event.ciJob ?? '',
      ciStatus: event.ciStatus ?? '',
      payloadSummary: event.payloadSummary ?? '',
    });
    const hash = crypto.createHash('sha256').update(fingerprint).digest('hex').slice(0, 24);
    return `${automationId}:hash:${hash}`;
  }

  private recordAudit(record: AutomationTriggerAuditRecord): AutomationTriggerAuditRecord {
    this.store.insertTriggerEvent(record);
    this.onAuditEvent?.(record);
    return record;
  }

  private pruneDedupeCache(now: number, windowMs: number): void {
    const cutoff = now - Math.max(windowMs, DEFAULT_AUTOMATION_TRIGGER_DEDUPE_WINDOW_MS);
    for (const [key, seenAt] of this.dedupeCache.entries()) {
      if (seenAt < cutoff) {
        this.dedupeCache.delete(key);
      }
    }
  }

  private checkFilterMatch(
    automation: AutomationDefinition,
    event: AutomationInboundEvent,
    allowWebhookFallback = false,
  ): string | null {
    const triggers = automation.triggers;
    if (!triggers || !triggers.enabled) {
      return 'Event triggers are not enabled on this automation.';
    }
    const kindAllowed =
      triggers.kinds.includes(event.kind) ||
      (allowWebhookFallback && Boolean(triggers.webhookEnabled) && event.kind === 'webhook');
    if (!kindAllowed) {
      return `Trigger kind '${event.kind}' is not enabled on this automation.`;
    }
    if (triggers.branchPatterns && triggers.branchPatterns.length > 0) {
      if (!event.branch || !matchesAnyPattern(event.branch, triggers.branchPatterns)) {
        return `Branch '${event.branch ?? '(none)'}' did not match branchPatterns.`;
      }
    }
    if (triggers.filePatterns && triggers.filePatterns.length > 0) {
      const files = event.changedFiles ?? [];
      const anyMatched = files.some((f) => matchesAnyPattern(f, triggers.filePatterns!));
      if (!anyMatched) {
        return 'No changed files matched filePatterns.';
      }
    }
    if (triggers.ciStatuses && triggers.ciStatuses.length > 0) {
      const allowed = new Set(triggers.ciStatuses.map((s) => s.toLowerCase()));
      const actual = event.ciStatus?.toLowerCase();
      if (!actual || !allowed.has(actual)) {
        return `CI status '${event.ciStatus ?? '(none)'}' did not match ciStatuses.`;
      }
    }
    return null;
  }

  public async handleInboundWebhook(params: {
    automationId: string;
    rawBody: string | Buffer;
    headers: Record<string, string | string[] | undefined>;
    remoteIp?: string;
  }): Promise<InboundWebhookResponse> {
    const now = this.nowFn();
    const automation = this.store.getById(params.automationId);
    if (!automation) {
      const auditRecord = this.recordAudit({
        id: `trig_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
        automationId: params.automationId,
        kind: 'webhook',
        source: 'inbound_webhook',
        outcome: 'filter_mismatch',
        reason: 'Target automation not found.',
        ...(params.remoteIp ? { remoteIp: params.remoteIp } : {}),
        createdAt: now,
      });
      return {
        accepted: false,
        statusCode: 404,
        outcome: 'filter_mismatch',
        error: 'Automation not found',
        auditRecord,
      };
    }

    const secret = this.secretVault.getSecret(
      inboundWebhookSecretVaultKey(automation.id),
    );
    const sigHeader =
      getHeaderCaseInsensitive(params.headers, 'x-harni-signature-256') ??
      getHeaderCaseInsensitive(params.headers, 'x-hub-signature-256');

    if (!secret) {
      const auditRecord = this.recordAudit({
        id: `trig_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
        automationId: automation.id,
        automationName: automation.name,
        kind: 'webhook',
        source: 'inbound_webhook',
        outcome: 'signature_failed',
        reason: 'Inbound webhook secret is not configured for this automation.',
        signatureValid: false,
        ...(params.remoteIp ? { remoteIp: params.remoteIp } : {}),
        createdAt: now,
      });
      return {
        accepted: false,
        statusCode: 401,
        outcome: 'signature_failed',
        error: 'Inbound webhook secret is not configured',
        auditRecord,
      };
    }

    if (!sigHeader || !this.verifyWebhookSignature({ secret, rawBody: params.rawBody, signatureHeader: sigHeader })) {
      const auditRecord = this.recordAudit({
        id: `trig_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
        automationId: automation.id,
        automationName: automation.name,
        kind: 'webhook',
        source: 'inbound_webhook',
        outcome: 'signature_failed',
        reason: sigHeader
          ? 'HMAC-SHA256 webhook signature verification failed.'
          : 'Missing X-Harni-Signature-256 / X-Hub-Signature-256 header.',
        signatureValid: false,
        ...(params.remoteIp ? { remoteIp: params.remoteIp } : {}),
        createdAt: now,
      });
      return {
        accepted: false,
        statusCode: 403,
        outcome: 'signature_failed',
        error: 'Invalid or missing webhook signature',
        auditRecord,
      };
    }

    let event: AutomationInboundEvent;
    try {
      event = parseInboundWebhookPayload(params.rawBody, params.headers);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Invalid JSON payload';
      const auditRecord = this.recordAudit({
        id: `trig_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
        automationId: automation.id,
        automationName: automation.name,
        kind: 'webhook',
        source: 'inbound_webhook',
        outcome: 'filter_mismatch',
        reason: `Malformed webhook payload: ${message}`,
        signatureValid: true,
        ...(params.remoteIp ? { remoteIp: params.remoteIp } : {}),
        createdAt: now,
      });
      return {
        accepted: false,
        statusCode: 400,
        outcome: 'filter_mismatch',
        error: message,
        auditRecord,
      };
    }

    const items = await this.dispatchEvent(event, {
      automationId: automation.id,
      remoteIp: params.remoteIp,
      signatureValid: true,
      allowWebhookFallback: true,
    });
    const item = items[0]!;
    const accepted =
      item.auditRecord.outcome === 'triggered' || item.auditRecord.outcome === 'gate_skipped';
    const statusCode =
      item.auditRecord.outcome === 'paused_ignored' || item.auditRecord.outcome === 'filter_mismatch'
        ? 202
        : 200;
    return {
      accepted,
      statusCode,
      outcome: item.auditRecord.outcome,
      auditRecord: item.auditRecord,
      ...(item.run ? { run: item.run } : {}),
    };
  }

  public async dispatchEvent(
    event: AutomationInboundEvent,
    options?: {
      automationId?: string;
      workspaceRoot?: string;
      remoteIp?: string;
      signatureValid?: boolean;
      allowWebhookFallback?: boolean;
    },
  ): Promise<DispatchEventResultItem[]> {
    const now = event.receivedAt ?? this.nowFn();
    const results: DispatchEventResultItem[] = [];

    let candidates: AutomationDefinition[];
    if (options?.automationId) {
      const found = this.store.getById(options.automationId);
      if (!found) {
        const auditRecord = this.recordAudit({
          id: `trig_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
          automationId: options.automationId,
          kind: event.kind,
          source: event.source,
          outcome: 'filter_mismatch',
          reason: `Automation '${options.automationId}' not found.`,
          ...(options.signatureValid !== undefined ? { signatureValid: options.signatureValid } : {}),
          ...(options.remoteIp ? { remoteIp: options.remoteIp } : {}),
          createdAt: now,
        });
        return [{ automationId: options.automationId, auditRecord }];
      }
      candidates = [found];
    } else {
      const all = this.store.list({
        ...(options?.workspaceRoot ? { workspaceRoot: options.workspaceRoot } : {}),
        runLimit: 0,
      });
      candidates = all.filter(
        (def) =>
          Boolean(def.triggers?.enabled) &&
          def.triggers!.kinds.includes(event.kind),
      );
    }

    for (const automation of candidates) {
      const mismatchReason = this.checkFilterMatch(
        automation,
        event,
        options?.allowWebhookFallback,
      );
      if (mismatchReason) {
        const auditRecord = this.recordAudit({
          id: `trig_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
          automationId: automation.id,
          automationName: automation.name,
          kind: event.kind,
          source: event.source,
          outcome: 'filter_mismatch',
          reason: mismatchReason,
          ...(options?.signatureValid !== undefined ? { signatureValid: options.signatureValid } : {}),
          ...(options?.remoteIp ? { remoteIp: options.remoteIp } : {}),
          createdAt: now,
        });
        results.push({ automationId: automation.id, auditRecord });
        continue;
      }

      // Security redline: paused automations NEVER execute on events
      if (!automation.enabled) {
        const auditRecord = this.recordAudit({
          id: `trig_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
          automationId: automation.id,
          automationName: automation.name,
          kind: event.kind,
          source: event.source,
          outcome: 'paused_ignored',
          reason: `Automation is paused (${automation.pausedReason ?? 'disabled'}).`,
          ...(options?.signatureValid !== undefined ? { signatureValid: options.signatureValid } : {}),
          ...(options?.remoteIp ? { remoteIp: options.remoteIp } : {}),
          createdAt: now,
        });
        results.push({ automationId: automation.id, auditRecord });
        continue;
      }

      const dedupeWindowMs =
        automation.triggers?.dedupeWindowMs ?? DEFAULT_AUTOMATION_TRIGGER_DEDUPE_WINDOW_MS;
      const cooldownMs =
        automation.triggers?.cooldownMs ?? DEFAULT_AUTOMATION_TRIGGER_COOLDOWN_MS;
      const dedupeKey = this.buildDedupeKey(automation.id, event);

      this.pruneDedupeCache(now, dedupeWindowMs);

      const seenAt = this.dedupeCache.get(dedupeKey);
      if (dedupeWindowMs > 0 && seenAt !== undefined && now - seenAt < dedupeWindowMs) {
        const auditRecord = this.recordAudit({
          id: `trig_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
          automationId: automation.id,
          automationName: automation.name,
          kind: event.kind,
          source: event.source,
          outcome: 'deduplicated',
          dedupeKey,
          reason: `Duplicate event suppressed within dedupeWindowMs (${dedupeWindowMs}ms).`,
          ...(options?.signatureValid !== undefined ? { signatureValid: options.signatureValid } : {}),
          ...(options?.remoteIp ? { remoteIp: options.remoteIp } : {}),
          createdAt: now,
        });
        results.push({ automationId: automation.id, auditRecord });
        continue;
      }

      const lastTriggeredAt = this.cooldownCache.get(automation.id);
      if (cooldownMs > 0 && lastTriggeredAt !== undefined && now - lastTriggeredAt < cooldownMs) {
        const auditRecord = this.recordAudit({
          id: `trig_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
          automationId: automation.id,
          automationName: automation.name,
          kind: event.kind,
          source: event.source,
          outcome: 'cooldown_skipped',
          dedupeKey,
          reason: `Event suppressed within cooldownMs (${cooldownMs}ms).`,
          ...(options?.signatureValid !== undefined ? { signatureValid: options.signatureValid } : {}),
          ...(options?.remoteIp ? { remoteIp: options.remoteIp } : {}),
          createdAt: now,
        });
        results.push({ automationId: automation.id, auditRecord });
        continue;
      }

      this.dedupeCache.set(dedupeKey, now);
      this.cooldownCache.set(automation.id, now);

      const initialAudit: AutomationTriggerAuditRecord = {
        id: `trig_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
        automationId: automation.id,
        automationName: automation.name,
        kind: event.kind,
        source: event.source,
        outcome: 'triggered',
        dedupeKey,
        reason: `Triggered by ${event.kind} event from ${event.source}.`,
        ...(options?.signatureValid !== undefined ? { signatureValid: options.signatureValid } : {}),
        ...(options?.remoteIp ? { remoteIp: options.remoteIp } : {}),
        createdAt: now,
      };
      this.store.insertTriggerEvent(initialAudit);

      const run = await this.executeRun(automation, event);
      let finalAudit = initialAudit;

      if (run.status === 'skipped') {
        finalAudit =
          this.store.updateTriggerEventOutcome(initialAudit.id, {
            outcome: 'gate_skipped',
            runId: run.id,
            conditionDecision: 'skip',
            ...(run.conditionEvaluation?.estimatedSavedCostUsd !== undefined
              ? { estimatedSavedCostUsd: run.conditionEvaluation.estimatedSavedCostUsd }
              : {}),
            reason:
              run.conditionEvaluation?.reason ??
              'Skipped by pre-run conditional gate.',
          }) ?? initialAudit;
      } else {
        finalAudit =
          this.store.updateTriggerEventOutcome(initialAudit.id, {
            outcome: 'triggered',
            runId: run.id,
            ...(run.conditionEvaluation
              ? { conditionDecision: run.conditionEvaluation.decision }
              : {}),
          }) ?? initialAudit;
      }

      this.onAuditEvent?.(finalAudit);
      results.push({ automationId: automation.id, auditRecord: finalAudit, run });
    }

    return results;
  }
}
