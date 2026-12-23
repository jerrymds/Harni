import { createDefaultDecisionModelConfig, type AgentCoreEngine } from '@harni/agent-core';
import {
  DEFAULT_DECISION_BASE_URL,
  isUnsafeMetadataHost,
  stripTrailingChars,
  type AppLocale,
  type DecisionFeatureFlags,
  type DecisionModelConfig,
  type DecisionModelPublicConfig,
} from '@harni/types';
import type { DBService } from '../services/dbService.js';
import type { Router } from './router.js';
import { readJsonBody, sendJsonError, sendJsonResponse } from '../utils/http.js';
import { st } from '../i18n/index.js';

export const DECISION_CREDENTIAL_KEY = 'decision-model';
export const DECISION_SETTINGS_KEY = 'decision_model_config';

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

function readStoredDecisionConfig(dbService: DBService): DecisionModelConfig {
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

    return {
      enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : defaults.enabled,
      provider: 'gemini',
      baseURL:
        typeof parsed.baseURL === 'string' && parsed.baseURL.trim()
          ? parsed.baseURL.trim()
          : defaults.baseURL,
      model:
        typeof parsed.model === 'string'
          ? parsed.model.trim()
          : defaults.model,
      useSharedGeminiKey:
        typeof parsed.useSharedGeminiKey === 'boolean'
          ? parsed.useSharedGeminiKey
          : defaults.useSharedGeminiKey,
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

function resolveDecisionKeys(dbService: DBService): {
  ownKey: string | undefined;
  sharedGeminiKey: string | undefined;
} {
  const ownKey =
    dbService.getApiKey(DECISION_CREDENTIAL_KEY, { oauthFallback: false })?.trim() || undefined;
  const sharedGeminiKey =
    dbService.getApiKey('gemini', { oauthFallback: false })?.trim() || undefined;
  return { ownKey, sharedGeminiKey };
}

export function syncDecisionConfigFromDb(
  dbService: DBService,
  engine: AgentCoreEngine,
): DecisionModelPublicConfig {
  const config = readStoredDecisionConfig(dbService);
  const { ownKey, sharedGeminiKey } = resolveDecisionKeys(dbService);
  const effectiveApiKey = config.useSharedGeminiKey ? sharedGeminiKey || ownKey : ownKey;

  engine.setDecisionModelConfig(
    {
      ...config,
      ...(effectiveApiKey ? { apiKey: effectiveApiKey } : {}),
    },
    {
      hasOwnApiKey: Boolean(ownKey),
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

      let nextEnabled = current.enabled;
      if (rawBody.enabled !== undefined) {
        if (typeof rawBody.enabled !== 'boolean') {
          sendJsonResponse(res, 400, { error: st(locale, 'decision.enabledBoolean') });
          return;
        }
        nextEnabled = rawBody.enabled;
      }

      if (rawBody.provider !== undefined) {
        if (rawBody.provider !== 'gemini') {
          sendJsonResponse(res, 400, { error: st(locale, 'decision.invalidProvider') });
          return;
        }
      }

      let nextBaseURL = current.baseURL;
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
        nextBaseURL = urlCheck.value || DEFAULT_DECISION_BASE_URL;
      }

      let nextModel = current.model;
      if (rawBody.model !== undefined) {
        if (typeof rawBody.model !== 'string') {
          sendJsonResponse(res, 400, { error: st(locale, 'decision.modelString') });
          return;
        }
        nextModel = rawBody.model.trim();
      }
      if (nextEnabled && !nextModel) {
        sendJsonResponse(res, 400, { error: st(locale, 'decision.modelRequired') });
        return;
      }

      let nextUseSharedGeminiKey = current.useSharedGeminiKey;
      if (rawBody.useSharedGeminiKey !== undefined) {
        if (typeof rawBody.useSharedGeminiKey !== 'boolean') {
          sendJsonResponse(res, 400, {
            error: st(locale, 'decision.useSharedGeminiKeyBoolean'),
          });
          return;
        }
        nextUseSharedGeminiKey = rawBody.useSharedGeminiKey;
      }

      let nextTimeoutMs = current.timeoutMs;
      if (rawBody.timeoutMs !== undefined) {
        if (!isValidTimeoutMs(rawBody.timeoutMs)) {
          sendJsonResponse(res, 400, { error: st(locale, 'decision.timeoutRange') });
          return;
        }
        nextTimeoutMs = rawBody.timeoutMs;
      }

      let nextMinConfidence = current.minConfidence;
      if (rawBody.minConfidence !== undefined) {
        if (!isValidMinConfidence(rawBody.minConfidence)) {
          sendJsonResponse(res, 400, { error: st(locale, 'decision.minConfidenceRange') });
          return;
        }
        nextMinConfidence = rawBody.minConfidence;
      }

      let nextFeatures: DecisionFeatureFlags = { ...current.features };
      if (rawBody.features !== undefined) {
        if (!isPlainRecord(rawBody.features)) {
          sendJsonResponse(res, 400, { error: st(locale, 'decision.featuresObject') });
          return;
        }
        if (
          rawBody.features.subagentIntent !== undefined &&
          typeof rawBody.features.subagentIntent !== 'boolean'
        ) {
          sendJsonResponse(res, 400, { error: st(locale, 'decision.featuresObject') });
          return;
        }
        if (
          rawBody.features.memoryRerank !== undefined &&
          typeof rawBody.features.memoryRerank !== 'boolean'
        ) {
          sendJsonResponse(res, 400, { error: st(locale, 'decision.featuresObject') });
          return;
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

      if (rawBody.apiKey !== undefined && typeof rawBody.apiKey !== 'string') {
        sendJsonResponse(res, 400, { error: st(locale, 'decision.apiKeyString') });
        return;
      }

      if (typeof rawBody.apiKey === 'string') {
        if (rawBody.apiKey === '') {
          ctx.dbService.deleteApiKey(DECISION_CREDENTIAL_KEY);
        } else if (!isMaskedApiKey(rawBody.apiKey)) {
          const trimmedKey = rawBody.apiKey.trim();
          if (trimmedKey) {
            ctx.dbService.setApiKey(DECISION_CREDENTIAL_KEY, trimmedKey);
          }
        }
      }

      const persisted: DecisionModelConfig = {
        enabled: nextEnabled,
        provider: 'gemini',
        baseURL: nextBaseURL,
        model: nextModel,
        useSharedGeminiKey: nextUseSharedGeminiKey,
        timeoutMs: nextTimeoutMs,
        minConfidence: nextMinConfidence,
        features: nextFeatures,
      };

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

      if (rawBody.apiKey !== undefined && typeof rawBody.apiKey !== 'string') {
        sendJsonResponse(res, 400, { error: st(locale, 'decision.apiKeyString') });
        return;
      }

      const current = readStoredDecisionConfig(ctx.dbService);
      let effectiveUseSharedGeminiKey = current.useSharedGeminiKey;
      if (rawBody.useSharedGeminiKey !== undefined) {
        if (typeof rawBody.useSharedGeminiKey !== 'boolean') {
          sendJsonResponse(res, 400, {
            error: st(locale, 'decision.useSharedGeminiKeyBoolean'),
          });
          return;
        }
        effectiveUseSharedGeminiKey = rawBody.useSharedGeminiKey;
      }

      let overrideTimeoutMs: number | undefined;
      if (rawBody.timeoutMs !== undefined) {
        if (!isValidTimeoutMs(rawBody.timeoutMs)) {
          sendJsonResponse(res, 400, { error: st(locale, 'decision.timeoutRange') });
          return;
        }
        overrideTimeoutMs = rawBody.timeoutMs;
      }

      const { ownKey, sharedGeminiKey } = resolveDecisionKeys(ctx.dbService);
      const bodyApiKey =
        typeof rawBody.apiKey === 'string' &&
        rawBody.apiKey.trim() &&
        !isMaskedApiKey(rawBody.apiKey)
          ? rawBody.apiKey.trim()
          : undefined;
      const storedBaseURL = current.baseURL || DEFAULT_DECISION_BASE_URL;
      const normalizedOverrideBaseURL = overrideBaseURL
        ? stripTrailingChars(overrideBaseURL, '/').toLowerCase()
        : undefined;
      const isOverridingBaseURL =
        Boolean(normalizedOverrideBaseURL) &&
        normalizedOverrideBaseURL !== stripTrailingChars(storedBaseURL, '/').toLowerCase() &&
        normalizedOverrideBaseURL !==
          stripTrailingChars(DEFAULT_DECISION_BASE_URL, '/').toLowerCase();
      if (isOverridingBaseURL && !bodyApiKey) {
        sendJsonResponse(res, 400, {
          error: st(locale, 'decision.apiKeyRequiredForBaseUrlOverride'),
        });
        return;
      }
      const effectiveApiKey =
        bodyApiKey ?? (effectiveUseSharedGeminiKey ? sharedGeminiKey || ownKey : ownKey);

      if (!effectiveApiKey) {
        sendJsonResponse(res, 400, { error: st(locale, 'decision.missingApiKey') });
        return;
      }

      const result = await ctx.engine.testDecisionConnection({
        apiKey: effectiveApiKey,
        ...(overrideBaseURL ? { baseURL: overrideBaseURL } : {}),
        ...(overrideModel ? { model: overrideModel } : {}),
        ...(overrideTimeoutMs !== undefined ? { timeoutMs: overrideTimeoutMs } : {}),
      });

      sendJsonResponse(res, 200, result);
    } catch (err: unknown) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });
}
