import type { Router } from './router.js';
import { readJsonBody, sendJsonError, sendJsonResponse } from '../utils/http.js';
import { st } from '../i18n/index.js';
import { syncDecisionConfigFromDb } from './decision.js';

export function registerCredentialsRoutes(router: Router): void {
  // --- Credentials REST Endpoints (Encrypted Vault) ---
  router.get('/api/credentials', ({ res, ctx, locale }) => {
    try {
      const credentials = ctx.dbService.getAllCredentialsStatus();
      sendJsonResponse(res, 200, { credentials });
    } catch (err: unknown) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });

  router.post('/api/credentials', async ({ req, res, ctx, locale }) => {
    try {
      const body = await readJsonBody<{ provider?: unknown; apiKey?: unknown }>(
        req,
        ctx.readBodyOpts,
      );
      if (
        !body ||
        typeof body !== 'object' ||
        Array.isArray(body) ||
        typeof body.provider !== 'string' ||
        !body.provider.trim()
      ) {
        sendJsonResponse(res, 400, { error: st(locale, 'credentials.providerRequired') });
        return;
      }
      if (body.apiKey !== undefined && typeof body.apiKey !== 'string') {
        sendJsonResponse(res, 400, { error: st(locale, 'credentials.apiKeyString') });
        return;
      }

      const providerName = body.provider.trim();
      ctx.dbService.setApiKey(providerName, body.apiKey ?? '');
      const normalizedProvider = providerName.toLowerCase();
      if (normalizedProvider === 'gemini' || normalizedProvider === 'openrouter') {
        syncDecisionConfigFromDb(ctx.dbService, ctx.engine);
      }
      const credentials = ctx.dbService.getAllCredentialsStatus();
      sendJsonResponse(res, 200, { success: true, credentials });
    } catch (err: unknown) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });

  router.delete('/api/credentials/:provider', ({ res, params, ctx, locale }) => {
    try {
      const provider = (params.provider || '').trim();
      if (provider) {
        ctx.dbService.deleteApiKey(provider);
        const normalizedProvider = provider.toLowerCase();
        if (normalizedProvider === 'gemini' || normalizedProvider === 'openrouter') {
          syncDecisionConfigFromDb(ctx.dbService, ctx.engine);
        }
      }
      const credentials = ctx.dbService.getAllCredentialsStatus();
      sendJsonResponse(res, 200, { success: true, credentials });
    } catch (err: unknown) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });
}
