import type * as http from 'node:http';
import { stripTrailingChars, type LLMProviderType } from '@harni/types';
import type { Router } from './router.js';
import { sendJsonResponse } from '../utils/http.js';
import { OpenAIAuthPage } from '../services/openaiAuthPage.js';
import { st } from '../i18n/index.js';

const LOCAL_KEYLESS_PROVIDERS = new Set(['ollama', 'lmstudio', 'vllm']);

export function registerModelRoutes(router: Router): void {
  router.get('/api/models', async ({ res, url, ctx, locale }) => {
    try {
      const provider = (url.searchParams.get('provider') || 'antigravity') as LLMProviderType;
      const explicitApiKey = url.searchParams.get('apiKey');
      const trimmedExplicitKey = explicitApiKey?.trim() || '';
      const dbKey = ctx.dbService.getApiKey(provider) || undefined;
      const usingDbKey =
        (provider !== 'custom' && Boolean(dbKey)) ||
        (!trimmedExplicitKey && Boolean(dbKey));
      const apiKey =
        provider !== 'custom' && dbKey
          ? dbKey
          : (trimmedExplicitKey || dbKey);

      const explicitBaseURL = url.searchParams.get('baseURL');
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

      // Claude subscription login: /v1/models doesn't accept OAuth tokens cleanly,
      // so serve the curated subscription model list.
      if (provider === 'anthropic') {
        const explicit = url.searchParams.get('apiKey');
        const oauth = ctx.dbService.getOAuthPayload('anthropic');
        if ((!explicit || !explicit.trim()) && oauth && (oauth.accessToken || oauth.access_token)) {
          const { getClaudeOAuthModels } = await import('../services/anthropicAuthPage.js');
          sendJsonResponse(res, 200, { models: getClaudeOAuthModels(locale) });
          return;
        }
      }

      if (provider === 'openai') {
        const explicit = url.searchParams.get('apiKey');
        const oauth = ctx.dbService.getOAuthPayload('openai');
        if ((!explicit || !explicit.trim()) && oauth?.accessToken) {
          const session = await OpenAIAuthPage.ensureSession(ctx.dbService, locale);
          if (!session) throw new Error(st(locale, 'models.openaiSessionInvalid'));
          const models = await OpenAIAuthPage.fetchSubscriptionModels(session, locale);
          sendJsonResponse(res, 200, { models });
          return;
        }
      }

      const { ModelService } = await import('../services/modelService.js');
      const models = await ModelService.fetchModels({ provider, apiKey: effectiveApiKey, baseURL });

      sendJsonResponse(res, 200, { models });
    } catch (err: unknown) {
      const statusCode =
        typeof err === 'object' &&
        err !== null &&
        'statusCode' in err &&
        typeof (err as { statusCode?: unknown }).statusCode === 'number'
          ? (err as { statusCode: number }).statusCode
          : 500;
      const errorMsg = err instanceof Error ? err.message : String(err);
      sendJsonResponse(res, statusCode, { error: errorMsg, models: [] });
    }
  });

  const handleQuotaRequest = async ({ res, url }: { res: http.ServerResponse; url: URL }) => {
    try {
      const provider = (url.searchParams.get('provider') || 'antigravity') as LLMProviderType;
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
      const errorMsg = err instanceof Error ? err.message : String(err);
      sendJsonResponse(res, 500, {
        error: errorMsg,
        pools: [],
        provider: 'antigravity',
        updatedAt: Date.now(),
      });
    }
  };

  router.get('/api/models/quota', handleQuotaRequest);
  router.get('/api/antigravity/quota', handleQuotaRequest);
}
