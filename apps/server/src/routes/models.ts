import type * as http from 'node:http';
import {
  isLocalProviderConfig,
  stripTrailingChars,
  type AppLocale,
  type LLMProviderType,
} from '@harni/types';
import { LocalOnlyModeError } from '@harni/agent-core';
import type { Router } from './router.js';
import type { ServerContext } from '../types/server.js';
import { readJsonBody, sendJsonError, sendJsonResponse } from '../utils/http.js';
import { OpenAIAuthPage } from '../services/openaiAuthPage.js';
import { st } from '../i18n/index.js';

const LOCAL_KEYLESS_PROVIDERS = new Set(['ollama', 'lmstudio', 'vllm']);

function readHeaderApiKey(req: http.IncomingMessage): string | undefined {
  const raw = req.headers['x-provider-api-key'];
  if (typeof raw === 'string' && raw.trim()) {
    return raw.trim();
  }
  return undefined;
}

async function handleModelsRequest(params: {
  res: http.ServerResponse;
  provider: LLMProviderType;
  explicitApiKey?: string;
  explicitBaseURL?: string;
  ctx: ServerContext;
  locale: AppLocale;
}): Promise<void> {
  const { res, provider, explicitApiKey, explicitBaseURL, ctx, locale } = params;
  try {
    const trimmedExplicitKey = explicitApiKey?.trim() || '';
    const dbKey = ctx.dbService.getApiKey(provider) || undefined;
    const usingDbKey =
      (provider !== 'custom' && Boolean(dbKey)) ||
      (!trimmedExplicitKey && Boolean(dbKey));
    const apiKey =
      provider !== 'custom' && dbKey
        ? dbKey
        : (trimmedExplicitKey || dbKey);

    const trimmedExplicitBaseURL = explicitBaseURL?.trim() || '';
    const dbBaseURL =
      ctx.dbService.getSetting(`base_url_${provider}`) ||
      (provider === 'custom' ? ctx.dbService.getSetting('custom_base_url') : null);
    const trimmedDbBaseURL = dbBaseURL?.trim() || '';
    const isBaseUrlOverride =
      Boolean(trimmedExplicitBaseURL) &&
      stripTrailingChars(trimmedExplicitBaseURL, '/').toLowerCase() !==
        stripTrailingChars(trimmedDbBaseURL, '/').toLowerCase();
    const allowKeylessOverride =
      provider === 'custom' || LOCAL_KEYLESS_PROVIDERS.has(provider);

    let baseURL: string | undefined;
    let effectiveApiKey = apiKey;
    if (usingDbKey && isBaseUrlOverride) {
      if (allowKeylessOverride) {
        baseURL = trimmedExplicitBaseURL;
        effectiveApiKey = undefined;
      } else {
        baseURL = trimmedDbBaseURL || undefined;
      }
    } else {
      baseURL = trimmedExplicitBaseURL || trimmedDbBaseURL || undefined;
    }

    if (ctx.engine.isLocalOnlyMode() && !isLocalProviderConfig(provider, baseURL)) {
      sendJsonResponse(res, 403, {
        error: st(locale, 'models.localOnlyBlocked', { provider }),
        code: 'LOCAL_ONLY_MODE_BLOCKED',
        models: [],
      });
      return;
    }

    // Claude subscription login: /v1/models doesn't accept OAuth tokens cleanly,
    // so serve the curated subscription model list.
    if (provider === 'anthropic') {
      const oauth = ctx.dbService.getOAuthPayload('anthropic');
      if (!trimmedExplicitKey && oauth && (oauth.accessToken || oauth.access_token)) {
        const { getClaudeOAuthModels } = await import('../services/anthropicAuthPage.js');
        sendJsonResponse(res, 200, { models: getClaudeOAuthModels(locale) });
        return;
      }
    }

    if (provider === 'openai') {
      const oauth = ctx.dbService.getOAuthPayload('openai');
      if (!trimmedExplicitKey && oauth?.accessToken) {
        const session = await OpenAIAuthPage.ensureSession(ctx.dbService, locale);
        if (!session) throw new Error(st(locale, 'models.openaiSessionInvalid'));
        const models = await OpenAIAuthPage.fetchSubscriptionModels(session, locale);
        sendJsonResponse(res, 200, { models });
        return;
      }
    }

    const { ModelService } = await import('../services/modelService.js');
    const allowEnvFallback = !isBaseUrlOverride;
    const models = await ModelService.fetchModels({
      provider,
      apiKey: effectiveApiKey,
      baseURL,
      allowEnvFallback,
      localOnlyMode: ctx.engine.isLocalOnlyMode(),
    });

    sendJsonResponse(res, 200, { models });
  } catch (err: unknown) {
    if (err instanceof LocalOnlyModeError) {
      sendJsonResponse(res, 403, {
        error: st(locale, 'models.localOnlyBlocked', { provider }),
        code: 'LOCAL_ONLY_MODE_BLOCKED',
        models: [],
      });
      return;
    }
    sendJsonError(res, err, 500, { models: [] }, locale);
  }
}

export function registerModelRoutes(router: Router): void {
  router.get('/api/models', async ({ req, res, url, ctx, locale }) => {
    if (url.searchParams.has('apiKey')) {
      sendJsonResponse(res, 400, {
        error: st(locale, 'models.apiKeyInQueryDisallowed'),
        models: [],
      });
      return;
    }
    const provider = (url.searchParams.get('provider') || 'antigravity') as LLMProviderType;
    const explicitBaseURL = url.searchParams.get('baseURL') ?? undefined;
    await handleModelsRequest({
      res,
      provider,
      explicitApiKey: readHeaderApiKey(req),
      explicitBaseURL,
      ctx,
      locale,
    });
  });

  router.post('/api/models', async ({ req, res, ctx, locale }) => {
    try {
      const body = await readJsonBody<{
        provider?: unknown;
        apiKey?: unknown;
        baseURL?: unknown;
      }>(req, ctx.readBodyOpts);
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        sendJsonResponse(res, 400, {
          error: st(locale, 'http.bodyMustBeJsonObject'),
          models: [],
        });
        return;
      }
      const provider = (
        typeof body.provider === 'string' && body.provider.trim()
          ? body.provider.trim()
          : 'antigravity'
      ) as LLMProviderType;
      const explicitApiKey =
        typeof body.apiKey === 'string' ? body.apiKey : readHeaderApiKey(req);
      const explicitBaseURL = typeof body.baseURL === 'string' ? body.baseURL : undefined;
      await handleModelsRequest({
        res,
        provider,
        explicitApiKey,
        explicitBaseURL,
        ctx,
        locale,
      });
    } catch (err: unknown) {
      sendJsonError(res, err, 500, { models: [] }, locale);
    }
  });

  const handleQuotaRequest = async ({
    res,
    url,
    ctx,
    locale,
  }: {
    res: http.ServerResponse;
    url: URL;
    ctx: ServerContext;
    locale: AppLocale;
  }) => {
    const provider = (url.searchParams.get('provider') || 'antigravity') as LLMProviderType;
    try {
      if (ctx.engine.isLocalOnlyMode() && !isLocalProviderConfig(provider)) {
        sendJsonResponse(res, 403, {
          error: st(locale, 'models.localOnlyBlocked', { provider }),
          code: 'LOCAL_ONLY_MODE_BLOCKED',
          provider,
          updatedAt: Date.now(),
          pools: [],
        });
        return;
      }

      const forceRefresh =
        url.searchParams.get('refresh') === 'true' || url.searchParams.get('force') === 'true';

      if (provider === 'antigravity') {
        const { AntigravityQuotaService } = await import('../services/antigravityQuotaService.js');
        const quotaService = AntigravityQuotaService.getInstance();
        const quota = await quotaService.getQuota(forceRefresh);
        sendJsonResponse(res, 200, quota);
        return;
      }

      // Default empty pool response for other providers
      sendJsonResponse(res, 200, {
        provider,
        updatedAt: Date.now(),
        pools: [],
      });
    } catch (err: unknown) {
      sendJsonError(
        res,
        err,
        500,
        {
          pools: [],
          provider,
          updatedAt: Date.now(),
        },
        locale,
      );
    }
  };

  router.get('/api/models/quota', handleQuotaRequest);
  router.get('/api/antigravity/quota', handleQuotaRequest);
}
