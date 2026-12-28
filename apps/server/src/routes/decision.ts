import { createDefaultDecisionModelConfig, type AgentCoreEngine } from '@harni/agent-core';
import {
  MAX_DECISION_RECENT_EVENTS_LIMIT,
  MAX_USAGE_SESSIONS_LIMIT,
  doesDecisionProviderRequireApiKey,
  getDecisionProviderPreset,
  isDecisionAuthMode,
  isDecisionProviderType,
  isUnsafeMetadataHost,
  resolveDefaultDecisionAuthMode,
  stripTrailingChars,
  type AppLocale,
  type DecisionAuthMode,
  type DecisionFeatureFlags,
  type DecisionModelConfig,
  type DecisionModelPublicConfig,
  type DecisionProviderType,
} from '@harni/types';
import type { DBService } from '../services/dbService.js';
import type { Router } from './router.js';
import { readJsonBody, sendJsonError, sendJsonResponse } from '../utils/http.js';
import { st } from '../i18n/index.js';

export const DECISION_CREDENTIAL_KEY = 'decision-model';
export const DECISION_SETTINGS_KEY = 'decision_model_config';

export function getDecisionCredentialKey(provider: DecisionProviderType): string {
  return provider === 'gemini'
    ? DECISION_CREDENTIAL_KEY
    : `${DECISION_CREDENTIAL_KEY}:${provider}`;
}

const MIN_TIMEOUT_MS = 500;
const MAX_TIMEOUT_MS = 15000;
const MIN_CONFIDENCE = 0.5;
const MAX_CONFIDENCE = 0.99;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isMaskedApiKey(value: string): boolean {
  return value.includes('••') || value.includes('***');
}

function isValidTimeoutMs(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= MIN_TIMEOUT_MS &&
    value <= MAX_TIMEOUT_MS
  );
}

function isValidMinConfidence(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= MIN_CONFIDENCE &&
    value <= MAX_CONFIDENCE
  );
}

function validateOptionalHttpBaseUrl(
  rawUrl: string,
  locale: AppLocale,
): { ok: true; value: string } | { ok: false; error: string } {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: true, value: '' };
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(trimmed);
  } catch {
    return { ok: false, error: st(locale, 'decision.baseUrlInvalid') };
  }

  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    return { ok: false, error: st(locale, 'decision.baseUrlProtocol') };
  }

  if (isUnsafeMetadataHost(parsedUrl.hostname)) {
    return { ok: false, error: st(locale, 'decision.baseUrlUnsafe') };
  }

  return { ok: true, value: trimmed };
}

export function readStoredDecisionConfig(dbService: DBService): DecisionModelConfig {
  const defaults = createDefaultDecisionModelConfig();
  const raw = dbService.getSetting(DECISION_SETTINGS_KEY);
  if (!raw) {
    return defaults;
  }

  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!isPlainRecord(parsed)) {
      return defaults;
    }

    const provider: DecisionProviderType = isDecisionProviderType(parsed.provider)
      ? parsed.provider
      : defaults.provider;
    const preset = getDecisionProviderPreset(provider);

    const rawFeatures = isPlainRecord(parsed.features) ? parsed.features : undefined;
    const features: DecisionFeatureFlags = {
      subagentIntent:
        typeof rawFeatures?.subagentIntent === 'boolean'
          ? rawFeatures.subagentIntent
          : defaults.features.subagentIntent,
      memoryRerank:
        typeof rawFeatures?.memoryRerank === 'boolean'
          ? rawFeatures.memoryRerank
          : defaults.features.memoryRerank,
    };

    const baseURL =
      typeof parsed.baseURL === 'string' && parsed.baseURL.trim()
        ? parsed.baseURL.trim()
        : preset.defaultBaseURL;
    const model =
      typeof parsed.model === 'string'
        ? parsed.model.trim()
        : preset.defaultModel;
    const authMode: DecisionAuthMode = isDecisionAuthMode(parsed.authMode)
      ? parsed.authMode
      : resolveDefaultDecisionAuthMode(provider, baseURL);

    const rawShared =
      typeof parsed.useSharedProviderKey === 'boolean'
        ? parsed.useSharedProviderKey
        : typeof parsed.useSharedGeminiKey === 'boolean'
          ? parsed.useSharedGeminiKey
          : preset.sharedKeyProvider !== null;
    const useSharedProviderKey = preset.sharedKeyProvider ? rawShared : false;
    const useSharedGeminiKey = provider === 'gemini' ? useSharedProviderKey : false;

    return {
      enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : defaults.enabled,
      provider,
      baseURL,
      model,
      authMode,
      useSharedProviderKey,
      useSharedGeminiKey,
      timeoutMs: isValidTimeoutMs(parsed.timeoutMs) ? parsed.timeoutMs : defaults.timeoutMs,
      minConfidence: isValidMinConfidence(parsed.minConfidence)
        ? parsed.minConfidence
        : defaults.minConfidence,
      features,
    };
  } catch {
    return defaults;
  }
}

export function validateStoredDecisionSettingsPayload(
  rawBody: unknown,
  current: DecisionModelConfig,
  locale: AppLocale,
): { ok: true; config: DecisionModelConfig } | { ok: false; error: string } {
  if (!isPlainRecord(rawBody)) {
    return { ok: false, error: st(locale, 'http.bodyMustBeJsonObject') };
  }

  let nextEnabled = current.enabled;
  if (rawBody.enabled !== undefined) {
    if (typeof rawBody.enabled !== 'boolean') {
      return { ok: false, error: st(locale, 'decision.enabledBoolean') };
    }
    nextEnabled = rawBody.enabled;
  }

  let nextProvider: DecisionProviderType = current.provider;
  if (rawBody.provider !== undefined) {
    if (!isDecisionProviderType(rawBody.provider)) {
      return { ok: false, error: st(locale, 'decision.invalidProvider') };
    }
    nextProvider = rawBody.provider;
  }

  const nextPreset = getDecisionProviderPreset(nextProvider);
  const providerChanged = nextProvider !== current.provider;

  let nextBaseURL = providerChanged ? nextPreset.defaultBaseURL : current.baseURL;
  if (rawBody.baseURL !== undefined) {
    if (typeof rawBody.baseURL !== 'string') {
      return { ok: false, error: st(locale, 'decision.baseUrlString') };
    }
    const urlCheck = validateOptionalHttpBaseUrl(rawBody.baseURL, locale);
    if (!urlCheck.ok) {
      return urlCheck;
    }
    nextBaseURL = urlCheck.value || nextPreset.defaultBaseURL;
  }
  if (nextEnabled && !nextBaseURL) {
    return { ok: false, error: st(locale, 'decision.baseUrlRequired') };
  }

  let nextModel = providerChanged ? nextPreset.defaultModel : current.model;
  if (rawBody.model !== undefined) {
    if (typeof rawBody.model !== 'string') {
      return { ok: false, error: st(locale, 'decision.modelString') };
    }
    nextModel = rawBody.model.trim();
  }
  if (nextEnabled && !nextModel) {
    return { ok: false, error: st(locale, 'decision.modelRequired') };
  }

  let nextAuthMode: DecisionAuthMode = providerChanged
    ? resolveDefaultDecisionAuthMode(nextProvider, nextBaseURL)
    : current.authMode ?? resolveDefaultDecisionAuthMode(nextProvider, nextBaseURL);
  if (rawBody.authMode !== undefined) {
    if (!isDecisionAuthMode(rawBody.authMode)) {
      return { ok: false, error: st(locale, 'decision.invalidAuthMode') };
    }
    nextAuthMode = rawBody.authMode;
  }

  if (
    rawBody.useSharedGeminiKey !== undefined &&
    typeof rawBody.useSharedGeminiKey !== 'boolean'
  ) {
    return { ok: false, error: st(locale, 'decision.useSharedGeminiKeyBoolean') };
  }
  if (
    rawBody.useSharedProviderKey !== undefined &&
    typeof rawBody.useSharedProviderKey !== 'boolean'
  ) {
    return { ok: false, error: st(locale, 'decision.useSharedProviderKeyBoolean') };
  }

  let nextUseSharedProviderKey = providerChanged
    ? nextPreset.sharedKeyProvider !== null
    : Boolean(current.useSharedProviderKey ?? current.useSharedGeminiKey);
  if (typeof rawBody.useSharedProviderKey === 'boolean') {
    nextUseSharedProviderKey = rawBody.useSharedProviderKey;
  } else if (typeof rawBody.useSharedGeminiKey === 'boolean') {
    nextUseSharedProviderKey = rawBody.useSharedGeminiKey;
  }
  if (!nextPreset.sharedKeyProvider) {
    nextUseSharedProviderKey = false;
  }
  const nextUseSharedGeminiKey =
    nextProvider === 'gemini' ? nextUseSharedProviderKey : false;

  let nextTimeoutMs = current.timeoutMs;
  if (rawBody.timeoutMs !== undefined) {
    if (!isValidTimeoutMs(rawBody.timeoutMs)) {
      return { ok: false, error: st(locale, 'decision.timeoutRange') };
    }
    nextTimeoutMs = rawBody.timeoutMs;
  }

  let nextMinConfidence = current.minConfidence;
  if (rawBody.minConfidence !== undefined) {
    if (!isValidMinConfidence(rawBody.minConfidence)) {
      return { ok: false, error: st(locale, 'decision.minConfidenceRange') };
    }
    nextMinConfidence = rawBody.minConfidence;
  }

  let nextFeatures: DecisionFeatureFlags = { ...current.features };
  if (rawBody.features !== undefined) {
    if (!isPlainRecord(rawBody.features)) {
      return { ok: false, error: st(locale, 'decision.featuresObject') };
    }
    if (
      rawBody.features.subagentIntent !== undefined &&
      typeof rawBody.features.subagentIntent !== 'boolean'
    ) {
      return { ok: false, error: st(locale, 'decision.featuresObject') };
    }
    if (
      rawBody.features.memoryRerank !== undefined &&
      typeof rawBody.features.memoryRerank !== 'boolean'
    ) {
      return { ok: false, error: st(locale, 'decision.featuresObject') };
    }
    nextFeatures = {
      subagentIntent:
        typeof rawBody.features.subagentIntent === 'boolean'
          ? rawBody.features.subagentIntent
          : current.features.subagentIntent,
      memoryRerank:
        typeof rawBody.features.memoryRerank === 'boolean'
          ? rawBody.features.memoryRerank
          : current.features.memoryRerank,
    };
  }

  return {
    ok: true,
    config: {
      enabled: nextEnabled,
      provider: nextProvider,
      baseURL: nextBaseURL,
      model: nextModel,
      authMode: nextAuthMode,
      useSharedProviderKey: nextUseSharedProviderKey,
      useSharedGeminiKey: nextUseSharedGeminiKey,
      timeoutMs: nextTimeoutMs,
      minConfidence: nextMinConfidence,
      features: nextFeatures,
    },
  };
}

function resolveDecisionKeys(
  dbService: DBService,
  provider: DecisionProviderType,
): {
  ownKey: string | undefined;
  sharedProviderKey: string | undefined;
  sharedGeminiKey: string | undefined;
} {
  const preset = getDecisionProviderPreset(provider);
  const credentialKey = getDecisionCredentialKey(provider);
  const ownKey =
    dbService.getApiKey(credentialKey, { oauthFallback: false })?.trim() || undefined;
  const sharedProviderKey = preset.sharedKeyProvider
    ? dbService.getApiKey(preset.sharedKeyProvider, { oauthFallback: false })?.trim() || undefined
    : undefined;
  const sharedGeminiKey =
    provider === 'gemini'
      ? sharedProviderKey
      : dbService.getApiKey('gemini', { oauthFallback: false })?.trim() || undefined;

  return { ownKey, sharedProviderKey, sharedGeminiKey };
}

export function syncDecisionConfigFromDb(
  dbService: DBService,
  engine: AgentCoreEngine,
): DecisionModelPublicConfig {
  const config = readStoredDecisionConfig(dbService);
  const { ownKey, sharedProviderKey, sharedGeminiKey } = resolveDecisionKeys(
    dbService,
    config.provider,
  );
  const useShared = Boolean(config.useSharedProviderKey ?? config.useSharedGeminiKey);
  const effectiveApiKey = useShared ? sharedProviderKey || ownKey : ownKey;

  engine.setDecisionModelConfig(
    {
      ...config,
      ...(effectiveApiKey ? { apiKey: effectiveApiKey } : {}),
    },
    {
      hasOwnApiKey: Boolean(ownKey),
      hasSharedProviderKey: Boolean(sharedProviderKey),
      hasSharedGeminiKey: Boolean(sharedGeminiKey),
    },
  );

  return engine.getDecisionModelPublicConfig();
}

/**
 * Registers REST API endpoints for Harni's Decision Model configuration and connection testing.
 */
export function registerDecisionRoutes(router: Router): void {
  // GET /api/decision/settings
  router.get('/api/decision/settings', ({ res, ctx, locale }) => {
    try {
      const publicConfig = syncDecisionConfigFromDb(ctx.dbService, ctx.engine);
      sendJsonResponse(res, 200, publicConfig);
    } catch (err: unknown) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });

  // POST /api/decision/settings
  router.post('/api/decision/settings', async ({ req, res, ctx, locale }) => {
    try {
      let rawBody: unknown;
      try {
        rawBody = await readJsonBody(req, ctx.readBodyOpts);
      } catch (err: unknown) {
        if (err instanceof SyntaxError) {
          sendJsonResponse(res, 400, { error: st(locale, 'http.invalidJsonBody') });
          return;
        }
        throw err;
      }

      if (!isPlainRecord(rawBody)) {
        sendJsonResponse(res, 400, { error: st(locale, 'http.bodyMustBeJsonObject') });
        return;
      }

      const current = readStoredDecisionConfig(ctx.dbService);
      const validated = validateStoredDecisionSettingsPayload(rawBody, current, locale);
      if (!validated.ok) {
        sendJsonResponse(res, 400, { error: validated.error });
        return;
      }
      const persisted = validated.config;

      if (rawBody.apiKey !== undefined && typeof rawBody.apiKey !== 'string') {
        sendJsonResponse(res, 400, { error: st(locale, 'decision.apiKeyString') });
        return;
      }

      if (typeof rawBody.apiKey === 'string') {
        const credentialKey = getDecisionCredentialKey(persisted.provider);
        if (rawBody.apiKey === '') {
          ctx.dbService.deleteApiKey(credentialKey);
        } else if (!isMaskedApiKey(rawBody.apiKey)) {
          const trimmedKey = rawBody.apiKey.trim();
          if (trimmedKey) {
            ctx.dbService.setApiKey(credentialKey, trimmedKey);
          }
        }
      }

      ctx.dbService.saveSettings({
        [DECISION_SETTINGS_KEY]: JSON.stringify(persisted),
      });

      const publicConfig = syncDecisionConfigFromDb(ctx.dbService, ctx.engine);
      sendJsonResponse(res, 200, publicConfig);
    } catch (err: unknown) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });

  // POST /api/decision/test
  router.post('/api/decision/test', async ({ req, res, ctx, locale }) => {
    try {
      let rawBody: unknown;
      try {
        rawBody = await readJsonBody(req, ctx.readBodyOpts);
      } catch (err: unknown) {
        if (err instanceof SyntaxError) {
          sendJsonResponse(res, 400, { error: st(locale, 'http.invalidJsonBody') });
          return;
        }
        throw err;
      }

      if (!isPlainRecord(rawBody)) {
        sendJsonResponse(res, 400, { error: st(locale, 'http.bodyMustBeJsonObject') });
        return;
      }

      const current = readStoredDecisionConfig(ctx.dbService);

      let targetProvider: DecisionProviderType = current.provider;
      if (rawBody.provider !== undefined) {
        if (!isDecisionProviderType(rawBody.provider)) {
          sendJsonResponse(res, 400, { error: st(locale, 'decision.invalidProvider') });
          return;
        }
        targetProvider = rawBody.provider;
      }
      const targetPreset = getDecisionProviderPreset(targetProvider);
      const isSameProvider = targetProvider === current.provider;

      let overrideBaseURL: string | undefined;
      if (rawBody.baseURL !== undefined) {
        if (typeof rawBody.baseURL !== 'string') {
          sendJsonResponse(res, 400, { error: st(locale, 'decision.baseUrlString') });
          return;
        }
        const urlCheck = validateOptionalHttpBaseUrl(rawBody.baseURL, locale);
        if (!urlCheck.ok) {
          sendJsonResponse(res, 400, { error: urlCheck.error });
          return;
        }
        if (urlCheck.value) {
          overrideBaseURL = urlCheck.value;
        }
      }

      let overrideModel: string | undefined;
      if (rawBody.model !== undefined) {
        if (typeof rawBody.model !== 'string') {
          sendJsonResponse(res, 400, { error: st(locale, 'decision.modelString') });
          return;
        }
        const trimmedModel = rawBody.model.trim();
        if (trimmedModel) {
          overrideModel = trimmedModel;
        }
      }

      let overrideAuthMode: DecisionAuthMode | undefined;
      if (rawBody.authMode !== undefined) {
        if (!isDecisionAuthMode(rawBody.authMode)) {
          sendJsonResponse(res, 400, { error: st(locale, 'decision.invalidAuthMode') });
          return;
        }
        overrideAuthMode = rawBody.authMode;
      }

      if (rawBody.apiKey !== undefined && typeof rawBody.apiKey !== 'string') {
        sendJsonResponse(res, 400, { error: st(locale, 'decision.apiKeyString') });
        return;
      }

      if (rawBody.useSharedGeminiKey !== undefined && typeof rawBody.useSharedGeminiKey !== 'boolean') {
        sendJsonResponse(res, 400, {
          error: st(locale, 'decision.useSharedGeminiKeyBoolean'),
        });
        return;
      }
      if (rawBody.useSharedProviderKey !== undefined && typeof rawBody.useSharedProviderKey !== 'boolean') {
        sendJsonResponse(res, 400, {
          error: st(locale, 'decision.useSharedProviderKeyBoolean'),
        });
        return;
      }

      let effectiveUseSharedProviderKey = isSameProvider
        ? Boolean(current.useSharedProviderKey ?? current.useSharedGeminiKey)
        : targetPreset.sharedKeyProvider !== null;
      if (typeof rawBody.useSharedProviderKey === 'boolean') {
        effectiveUseSharedProviderKey = rawBody.useSharedProviderKey;
      } else if (typeof rawBody.useSharedGeminiKey === 'boolean') {
        effectiveUseSharedProviderKey = rawBody.useSharedGeminiKey;
      }
      if (!targetPreset.sharedKeyProvider) {
        effectiveUseSharedProviderKey = false;
      }

      let overrideTimeoutMs: number | undefined;
      if (rawBody.timeoutMs !== undefined) {
        if (!isValidTimeoutMs(rawBody.timeoutMs)) {
          sendJsonResponse(res, 400, { error: st(locale, 'decision.timeoutRange') });
          return;
        }
        overrideTimeoutMs = rawBody.timeoutMs;
      }

      const effectiveBaseURL =
        overrideBaseURL ?? (isSameProvider ? current.baseURL : targetPreset.defaultBaseURL);
      if (!effectiveBaseURL) {
        sendJsonResponse(res, 400, { error: st(locale, 'decision.baseUrlRequired') });
        return;
      }

      const effectiveModel =
        overrideModel ?? (isSameProvider ? current.model : targetPreset.defaultModel);
      if (!effectiveModel) {
        sendJsonResponse(res, 400, { error: st(locale, 'decision.modelRequired') });
        return;
      }

      const effectiveAuthMode: DecisionAuthMode =
        overrideAuthMode ??
        (isSameProvider && !overrideBaseURL
          ? current.authMode ?? resolveDefaultDecisionAuthMode(targetProvider, effectiveBaseURL)
          : resolveDefaultDecisionAuthMode(targetProvider, effectiveBaseURL));

      const requiresApiKey = doesDecisionProviderRequireApiKey(
        targetProvider,
        effectiveBaseURL,
        effectiveAuthMode,
      );

      const { ownKey, sharedProviderKey } = resolveDecisionKeys(ctx.dbService, targetProvider);
      const bodyApiKey =
        typeof rawBody.apiKey === 'string' &&
        rawBody.apiKey.trim() &&
        !isMaskedApiKey(rawBody.apiKey)
          ? rawBody.apiKey.trim()
          : undefined;

      const storedBaseURL = isSameProvider ? current.baseURL : targetPreset.defaultBaseURL;
      const normalizedOverrideBaseURL = overrideBaseURL
        ? stripTrailingChars(overrideBaseURL, '/').toLowerCase()
        : undefined;
      const isOverridingBaseURL =
        Boolean(normalizedOverrideBaseURL) &&
        (!storedBaseURL ||
          normalizedOverrideBaseURL !== stripTrailingChars(storedBaseURL, '/').toLowerCase()) &&
        (!targetPreset.defaultBaseURL ||
          normalizedOverrideBaseURL !==
            stripTrailingChars(targetPreset.defaultBaseURL, '/').toLowerCase());

      if (isOverridingBaseURL && !bodyApiKey && requiresApiKey) {
        sendJsonResponse(res, 400, {
          error: st(locale, 'decision.apiKeyRequiredForBaseUrlOverride'),
        });
        return;
      }

      const effectiveApiKey = isOverridingBaseURL
        ? bodyApiKey
        : bodyApiKey ??
          (effectiveUseSharedProviderKey ? sharedProviderKey || ownKey : ownKey);

      if (requiresApiKey && !effectiveApiKey) {
        sendJsonResponse(res, 400, { error: st(locale, 'decision.missingApiKey') });
        return;
      }

      const result = await ctx.engine.testDecisionConnection({
        provider: targetProvider,
        authMode: effectiveAuthMode,
        ...(effectiveApiKey ? { apiKey: effectiveApiKey } : {}),
        baseURL: effectiveBaseURL,
        model: effectiveModel,
        ...(overrideTimeoutMs !== undefined ? { timeoutMs: overrideTimeoutMs } : {}),
      });

      sendJsonResponse(res, 200, result);
    } catch (err: unknown) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });

  // GET /api/decision/stats
  router.get('/api/decision/stats', ({ res, url, ctx, locale }) => {
    try {
      const limitParam = url.searchParams.get('limit');
      let recentLimit: number | undefined;
      if (limitParam !== null && limitParam.trim() !== '') {
        const trimmed = limitParam.trim();
        if (!/^\d+$/.test(trimmed)) {
          sendJsonResponse(res, 400, { error: st(locale, 'decision.statsLimitRange') });
          return;
        }
        const parsed = Number(trimmed);
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_DECISION_RECENT_EVENTS_LIMIT) {
          sendJsonResponse(res, 400, { error: st(locale, 'decision.statsLimitRange') });
          return;
        }
        recentLimit = parsed;
      }

      const snapshot = ctx.engine.getDecisionStats(
        recentLimit !== undefined ? { recentLimit } : undefined,
      );
      sendJsonResponse(res, 200, snapshot);
    } catch (err: unknown) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });

  // POST /api/decision/stats/reset
  router.post('/api/decision/stats/reset', ({ res, ctx, locale }) => {
    try {
      ctx.engine.resetDecisionStats();
      sendJsonResponse(res, 200, ctx.engine.getDecisionStats());
    } catch (err: unknown) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });

  // GET /api/decision/usage
  router.get('/api/decision/usage', ({ res, url, ctx, locale }) => {
    try {
      const limitParam = url.searchParams.get('limit');
      let limit: number | undefined;
      if (limitParam !== null && limitParam.trim() !== '') {
        const trimmed = limitParam.trim();
        if (!/^\d+$/.test(trimmed)) {
          sendJsonResponse(res, 400, { error: st(locale, 'decision.usageLimitRange') });
          return;
        }
        const parsed = Number(trimmed);
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_USAGE_SESSIONS_LIMIT) {
          sendJsonResponse(res, 400, { error: st(locale, 'decision.usageLimitRange') });
          return;
        }
        limit = parsed;
      }

      const summary = ctx.engine.getUsageLayerSummary(
        limit !== undefined ? { limit } : undefined,
      );
      if (summary.bySession.length > 0) {
        const sessionTitles = new Map<string, string>();
        for (const s of ctx.dbService.getSessions({ includeMessages: false })) {
          if (s.title && s.title.trim()) {
            sessionTitles.set(s.id, s.title.trim());
          }
        }
        summary.bySession = summary.bySession.map((item) => {
          const title = sessionTitles.get(item.sessionId) ?? item.title;
          return title ? { ...item, title } : item;
        });
      }

      sendJsonResponse(res, 200, summary);
    } catch (err: unknown) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });

  // POST /api/decision/usage/reset
  router.post('/api/decision/usage/reset', ({ res, ctx, locale }) => {
    try {
      const summary = ctx.engine.resetUsageStats();
      sendJsonResponse(res, 200, summary);
    } catch (err: unknown) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });
}
