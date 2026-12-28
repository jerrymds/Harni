import type { AgentCoreEngine } from '@harni/agent-core';
import {
  isForbiddenHookEnvKey,
  isHookEventName,
  MAX_HOOK_MATCHER_LENGTH,
  MAX_HOOK_TIMEOUT_MS,
  MAX_STOP_CONTINUATIONS,
  MAX_USER_HOOK_RULES,
  MIN_HOOK_TIMEOUT_MS,
  normalizeUserHookRule,
  normalizeUserHooksConfig,
  type AppLocale,
  type NormalizedUserHookRule,
  type NormalizedUserHooksConfig,
  type UserHookRule,
  type UserHooksConfig,
} from '@harni/types';
import type { DBService } from '../services/dbService.js';
import type { Router } from './router.js';
import { readJsonBody, sendJsonError, sendJsonResponse } from '../utils/http.js';
import { resolveContextWorkspaceRoot } from '../utils/workspaceSecurity.js';
import { st } from '../i18n/index.js';

export const HOOKS_SETTINGS_KEY = 'user_hooks_config';

const VALID_ENV_KEY_REGEX = /^[A-Za-z_][A-Za-z0-9_]*$/;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function validateSingleHookRule(
  raw: unknown,
  defaultTimeoutMs: number,
  locale: AppLocale,
  fallbackIndex = 0,
): { ok: true; rule: NormalizedUserHookRule } | { ok: false; error: string } {
  if (!isPlainRecord(raw)) {
    return { ok: false, error: st(locale, 'hooks.ruleMustBeObject') };
  }

  if (!isHookEventName(raw.event)) {
    return { ok: false, error: st(locale, 'hooks.invalidEvent') };
  }

  if (typeof raw.command !== 'string') {
    return { ok: false, error: st(locale, 'hooks.commandRequired') };
  }
  const command = raw.command.trim();
  if (!command || command.includes('\0')) {
    return { ok: false, error: st(locale, 'hooks.commandRequired') };
  }

  if (raw.id !== undefined && typeof raw.id !== 'string') {
    return { ok: false, error: st(locale, 'hooks.idString') };
  }
  if (raw.name !== undefined && typeof raw.name !== 'string') {
    return { ok: false, error: st(locale, 'hooks.nameString') };
  }

  if (raw.matcher !== undefined) {
    if (typeof raw.matcher !== 'string' || raw.matcher.length > MAX_HOOK_MATCHER_LENGTH) {
      return {
        ok: false,
        error: st(locale, 'hooks.matcherInvalid', { max: MAX_HOOK_MATCHER_LENGTH }),
      };
    }
  }

  if (raw.enabled !== undefined && typeof raw.enabled !== 'boolean') {
    return { ok: false, error: st(locale, 'hooks.enabledBoolean') };
  }

  if (raw.failClosed !== undefined && typeof raw.failClosed !== 'boolean') {
    return { ok: false, error: st(locale, 'hooks.failClosedBoolean') };
  }

  if (raw.applyToSubagents !== undefined && typeof raw.applyToSubagents !== 'boolean') {
    return { ok: false, error: st(locale, 'hooks.applyToSubagentsBoolean') };
  }

  if (raw.timeoutMs !== undefined) {
    if (
      typeof raw.timeoutMs !== 'number' ||
      !Number.isFinite(raw.timeoutMs) ||
      !Number.isInteger(raw.timeoutMs) ||
      raw.timeoutMs < MIN_HOOK_TIMEOUT_MS ||
      raw.timeoutMs > MAX_HOOK_TIMEOUT_MS
    ) {
      return {
        ok: false,
        error: st(locale, 'hooks.timeoutRange', {
          min: MIN_HOOK_TIMEOUT_MS,
          max: MAX_HOOK_TIMEOUT_MS,
        }),
      };
    }
  }

  if (raw.env !== undefined) {
    if (!isPlainRecord(raw.env)) {
      return { ok: false, error: st(locale, 'hooks.envInvalid') };
    }
    for (const [k, v] of Object.entries(raw.env)) {
      if (
        isForbiddenHookEnvKey(k) ||
        !VALID_ENV_KEY_REGEX.test(k) ||
        typeof v !== 'string' ||
        v.includes('\0')
      ) {
        return { ok: false, error: st(locale, 'hooks.envInvalid') };
      }
    }
  }

  const normalized = normalizeUserHookRule(raw as Partial<UserHookRule>, {
    defaultTimeoutMs,
    source: 'global',
    fallbackIndex,
  });
  if (!normalized) {
    return { ok: false, error: st(locale, 'hooks.ruleMustBeObject') };
  }

  return { ok: true, rule: normalized };
}

export function validateAndNormalizeHooksPayload(
  body: unknown,
  current: NormalizedUserHooksConfig,
  locale: AppLocale,
): { ok: true; config: NormalizedUserHooksConfig } | { ok: false; error: string } {
  if (!isPlainRecord(body)) {
    return { ok: false, error: st(locale, 'http.bodyMustBeJsonObject') };
  }

  const next: Partial<UserHooksConfig> = {
    enabled: current.enabled,
    allowWorkspaceHooks: current.allowWorkspaceHooks,
    defaultTimeoutMs: current.defaultTimeoutMs,
    maxStopContinuations: current.maxStopContinuations,
    runInOsSandbox: current.runInOsSandbox,
    hooks: current.hooks,
  };

  if (body.enabled !== undefined) {
    if (typeof body.enabled !== 'boolean') {
      return { ok: false, error: st(locale, 'hooks.enabledBoolean') };
    }
    next.enabled = body.enabled;
  }

  if (body.allowWorkspaceHooks !== undefined) {
    if (typeof body.allowWorkspaceHooks !== 'boolean') {
      return { ok: false, error: st(locale, 'hooks.allowWorkspaceHooksBoolean') };
    }
    next.allowWorkspaceHooks = body.allowWorkspaceHooks;
  }

  if (body.runInOsSandbox !== undefined) {
    if (typeof body.runInOsSandbox !== 'boolean') {
      return { ok: false, error: st(locale, 'hooks.runInOsSandboxBoolean') };
    }
    next.runInOsSandbox = body.runInOsSandbox;
  }

  if (body.defaultTimeoutMs !== undefined) {
    if (
      typeof body.defaultTimeoutMs !== 'number' ||
      !Number.isFinite(body.defaultTimeoutMs) ||
      !Number.isInteger(body.defaultTimeoutMs) ||
      body.defaultTimeoutMs < MIN_HOOK_TIMEOUT_MS ||
      body.defaultTimeoutMs > MAX_HOOK_TIMEOUT_MS
    ) {
      return {
        ok: false,
        error: st(locale, 'hooks.timeoutRange', {
          min: MIN_HOOK_TIMEOUT_MS,
          max: MAX_HOOK_TIMEOUT_MS,
        }),
      };
    }
    next.defaultTimeoutMs = body.defaultTimeoutMs;
  }

  if (body.maxStopContinuations !== undefined) {
    if (
      typeof body.maxStopContinuations !== 'number' ||
      !Number.isFinite(body.maxStopContinuations) ||
      !Number.isInteger(body.maxStopContinuations) ||
      body.maxStopContinuations < 0 ||
      body.maxStopContinuations > MAX_STOP_CONTINUATIONS
    ) {
      return {
        ok: false,
        error: st(locale, 'hooks.maxStopContinuationsRange', {
          max: MAX_STOP_CONTINUATIONS,
        }),
      };
    }
    next.maxStopContinuations = body.maxStopContinuations;
  }

  if (body.hooks !== undefined) {
    if (!Array.isArray(body.hooks)) {
      return { ok: false, error: st(locale, 'hooks.hooksMustBeArray') };
    }
    if (body.hooks.length > MAX_USER_HOOK_RULES) {
      return {
        ok: false,
        error: st(locale, 'hooks.tooManyRules', { max: MAX_USER_HOOK_RULES }),
      };
    }

    const validatedRules: NormalizedUserHookRule[] = [];
    const seenIds = new Set<string>();
    const effectiveDefaultTimeout = next.defaultTimeoutMs ?? current.defaultTimeoutMs;

    for (let i = 0; i < body.hooks.length; i += 1) {
      const checked = validateSingleHookRule(
        body.hooks[i],
        effectiveDefaultTimeout,
        locale,
        i,
      );
      if (!checked.ok) {
        return checked;
      }
      let uniqueId = checked.rule.id;
      let suffix = 2;
      while (seenIds.has(uniqueId)) {
        uniqueId = `${checked.rule.id}_${suffix}`;
        suffix += 1;
      }
      seenIds.add(uniqueId);
      validatedRules.push(
        uniqueId === checked.rule.id ? checked.rule : { ...checked.rule, id: uniqueId },
      );
    }

    next.hooks = validatedRules;
  }

  return {
    ok: true,
    config: normalizeUserHooksConfig(next, { source: 'global' }),
  };
}

export function parseStoredHooksConfig(raw?: string | null): NormalizedUserHooksConfig | null {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainRecord(parsed)) return null;
    return normalizeUserHooksConfig(parsed as Partial<UserHooksConfig>, { source: 'global' });
  } catch {
    return null;
  }
}

export function syncHooksConfigFromDb(dbService: DBService, engine: AgentCoreEngine): void {
  const parsed = parseStoredHooksConfig(dbService.getSetting(HOOKS_SETTINGS_KEY));
  if (parsed) {
    engine.setUserHooksConfig(parsed);
  }
}

export function registerHooksRoutes(router: Router): void {
  // GET /api/hooks/status
  router.get('/api/hooks/status', ({ url, res, ctx, locale }) => {
    try {
      const requestedRoot = url.searchParams.get('workspaceRoot') || undefined;
      const targetRoot = resolveContextWorkspaceRoot(ctx, requestedRoot);
      sendJsonResponse(res, 200, ctx.engine.getUserHooksStatus(targetRoot));
    } catch (err: unknown) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });

  // POST /api/hooks/config
  router.post('/api/hooks/config', async ({ req, res, ctx, locale }) => {
    try {
      const body = await readJsonBody(req, ctx.readBodyOpts);
      const validation = validateAndNormalizeHooksPayload(
        body,
        ctx.engine.getUserHooksConfig(),
        locale,
      );
      if (!validation.ok) {
        sendJsonResponse(res, 400, { error: validation.error });
        return;
      }

      const requestedRoot =
        isPlainRecord(body) &&
        typeof body.workspaceRoot === 'string' &&
        body.workspaceRoot.trim()
          ? body.workspaceRoot.trim()
          : undefined;
      const targetRoot = resolveContextWorkspaceRoot(ctx, requestedRoot);

      ctx.dbService.saveSettings({
        [HOOKS_SETTINGS_KEY]: JSON.stringify(validation.config),
      });
      ctx.engine.setUserHooksConfig(validation.config);

      sendJsonResponse(res, 200, {
        success: true,
        ...ctx.engine.getUserHooksStatus(targetRoot),
      });
    } catch (err: unknown) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });

  // POST /api/hooks/test
  router.post('/api/hooks/test', async ({ req, res, ctx, locale }) => {
    try {
      const body = await readJsonBody(req, ctx.readBodyOpts);
      if (!isPlainRecord(body)) {
        sendJsonResponse(res, 400, { error: st(locale, 'http.bodyMustBeJsonObject') });
        return;
      }

      const checkedRule = validateSingleHookRule(
        body.rule,
        ctx.engine.getUserHooksConfig().defaultTimeoutMs,
        locale,
      );
      if (!checkedRule.ok) {
        sendJsonResponse(res, 400, { error: checkedRule.error });
        return;
      }

      const requestedRoot =
        isPlainRecord(body) &&
        typeof body.workspaceRoot === 'string' &&
        body.workspaceRoot.trim()
          ? body.workspaceRoot.trim()
          : undefined;
      const targetRoot = resolveContextWorkspaceRoot(ctx, requestedRoot);

      const sampleToolName =
        typeof body.sampleToolName === 'string' ? body.sampleToolName.trim() : undefined;
      const sampleToolInput = isPlainRecord(body.sampleToolInput)
        ? body.sampleToolInput
        : undefined;
      const samplePrompt =
        typeof body.samplePrompt === 'string' ? body.samplePrompt : undefined;
      const sampleFinalResponse =
        typeof body.sampleFinalResponse === 'string'
          ? body.sampleFinalResponse
          : undefined;

      const result = await ctx.engine.testUserHookRule(
        {
          rule: checkedRule.rule,
          ...(sampleToolName ? { sampleToolName } : {}),
          ...(sampleToolInput ? { sampleToolInput } : {}),
          ...(samplePrompt !== undefined ? { samplePrompt } : {}),
          ...(sampleFinalResponse !== undefined ? { sampleFinalResponse } : {}),
        },
        targetRoot,
      );

      sendJsonResponse(res, 200, result);
    } catch (err: unknown) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });

  // POST /api/hooks/history/clear
  router.post('/api/hooks/history/clear', ({ res, ctx, locale }) => {
    try {
      ctx.engine.clearUserHookHistory();
      sendJsonResponse(res, 200, { success: true });
    } catch (err: unknown) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });
}
