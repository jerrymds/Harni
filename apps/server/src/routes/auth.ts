import type * as http from 'node:http';
import type { Router } from './router.js';
import type { RequestContext } from '../types/server.js';
import { readJsonBody, readRequestBody, sendJsonError, sendJsonResponse } from '../utils/http.js';
import {
  generateOAuthState,
  putOAuthState,
  putPkce,
  takeOAuthState,
  takeOAuthStateRecord,
  takePkce,
} from '../utils/security.js';
import {
  GoogleAuthPage,
  escapeHtml,
  resolveOAuthOpenerOrigin,
} from '../services/googleAuthPage.js';
import { AnthropicAuthPage } from '../services/anthropicAuthPage.js';
import { OpenAIAuthPage } from '../services/openaiAuthPage.js';
import { st } from '../i18n/index.js';

const LOCAL_HOST_PATTERN = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

function resolveSafeGoogleRedirectUri(req: http.IncomingMessage): string {
  if (process.env.GOOGLE_OAUTH_REDIRECT_URI?.trim()) {
    return process.env.GOOGLE_OAUTH_REDIRECT_URI.trim();
  }
  const hostHeader = typeof req.headers.host === 'string' ? req.headers.host.trim() : '';
  if (hostHeader && LOCAL_HOST_PATTERN.test(hostHeader)) {
    return `http://${hostHeader}/auth/google/callback`;
  }
  const extra = [process.env.HARNI_ALLOWED_ORIGINS, process.env.GOOGLE_OAUTH_ALLOWED_ORIGINS]
    .filter(Boolean)
    .join(',');
  if (hostHeader && extra) {
    for (const origin of extra.split(',').map((s) => s.trim()).filter(Boolean)) {
      try {
        const parsed = new URL(origin);
        if (parsed.host.toLowerCase() === hostHeader.toLowerCase()) {
          return `${parsed.protocol}//${parsed.host}/auth/google/callback`;
        }
      } catch {
        // Ignore malformed configured origin
      }
    }
  }
  return 'http://localhost:3001/auth/google/callback';
}

export function registerAuthRoutes(router: Router): void {
  // --- Google OAuth Config Endpoint ---
  router.post('/api/auth/google/config', async ({ req, res, ctx, locale }) => {
    try {
      const body = await readJsonBody<{ clientId?: unknown; clientSecret?: unknown }>(req, ctx.readBodyOpts);
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        sendJsonResponse(res, 400, { error: st(locale, 'http.bodyMustBeJsonObject') });
        return;
      }
      if (
        (body.clientId !== undefined && typeof body.clientId !== 'string') ||
        (body.clientSecret !== undefined && typeof body.clientSecret !== 'string')
      ) {
        sendJsonResponse(res, 400, { error: st(locale, 'auth.google.invalidConfigField') });
        return;
      }
      if (typeof body.clientId === 'string' && body.clientId.trim()) {
        ctx.dbService.setSetting('google_client_id', body.clientId.trim());
      }
      if (typeof body.clientSecret === 'string' && body.clientSecret.trim()) {
        ctx.dbService.setApiKey('google_client_secret', body.clientSecret.trim());
      }
      sendJsonResponse(res, 200, { success: true });
    } catch (err: unknown) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });

  // --- Official Google OAuth2 Login & Account Chooser Redirection ---
  const handleGoogleLogin = ({ req, res, url, ctx }: RequestContext) => {
    const customClientId = ctx.dbService.getSetting('google_client_id') || undefined;
    const customClientSecret = ctx.dbService.getApiKey('google_client_secret') || undefined;
    const redirectUri = resolveSafeGoogleRedirectUri(req);
    const state = generateOAuthState();
    const openerOrigin = resolveOAuthOpenerOrigin(
      req.headers.origin,
      req.headers.referer,
      req.headers.host,
    );
    putOAuthState(state, openerOrigin);
    const googleAuthUrl = GoogleAuthPage.buildGoogleOAuthUrl({
      clientId: customClientId,
      clientSecret: customClientSecret,
      redirectUri,
      state,
    });

    // If requested as raw URL or redirect helper
    if (url.searchParams.get('format') === 'json') {
      sendJsonResponse(res, 200, { url: googleAuthUrl, state });
      return;
    }

    // Direct HTTP 302 Redirect to Google's official accounts.google.com login page
    res.writeHead(302, { Location: googleAuthUrl });
    res.end();
  };

  router.get('/auth/google/login', handleGoogleLogin);
  router.get('/api/auth/google/login', handleGoogleLogin);

  const handleGoogleCallback = async ({ req, res, url, ctx, locale }: RequestContext) => {
    try {
      let email = '';
      let name = 'Google Antigravity User';
      let picture = 'https://lh3.googleusercontent.com/a/default-user';
      let accessToken: string | undefined;
      let refreshToken: string | undefined;

      let code: string | null = null;
      let state: string | null = null;
      if (req.method === 'GET') {
        code = url.searchParams.get('code');
        state = url.searchParams.get('state');
      } else if (req.method === 'POST') {
        const body = await readRequestBody(req, ctx.readBodyOpts);
        code = body.code || null;
        state = body.state || null;
        if (body.email) email = body.email.trim();
        if (body.name) name = body.name.trim();
      }

      const stateRecord = takeOAuthStateRecord(state);
      if (!stateRecord.valid) {
        sendJsonResponse(
          res,
          400,
          `<h3>${escapeHtml(st(locale, 'auth.google.errorPrefix', { message: st(locale, 'auth.google.stateInvalid') }))}</h3>`,
          'text/html; charset=utf-8',
        );
        return;
      }

      const clientId =
        ctx.dbService.getSetting('google_client_id') ||
        process.env.GOOGLE_CLIENT_ID ||
        '407408718192.apps.googleusercontent.com';
      const clientSecret =
        ctx.dbService.getApiKey('google_client_secret') ||
        process.env.GOOGLE_CLIENT_SECRET;
      const redirectUri = resolveSafeGoogleRedirectUri(req);

      // If authorization code was returned from accounts.google.com, require clientSecret for token exchange
      if (code) {
        if (!clientSecret) {
          sendJsonResponse(
            res,
            400,
            `<h3>${escapeHtml(st(locale, 'auth.google.errorPrefix', { message: st(locale, 'auth.google.missingClientSecret') }))}</h3>`,
            'text/html; charset=utf-8',
          );
          return;
        }
        try {
          const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            signal: AbortSignal.timeout(20_000),
            body: new URLSearchParams({
              code,
              client_id: clientId,
              client_secret: clientSecret,
              redirect_uri: redirectUri,
              grant_type: 'authorization_code',
            }),
          });
          if (!tokenRes.ok) {
            sendJsonResponse(
              res,
              400,
              `<h3>${escapeHtml(st(locale, 'auth.google.errorPrefix', { message: st(locale, 'auth.google.tokenExchangeFailed') }))}</h3>`,
              'text/html; charset=utf-8',
            );
            return;
          }

          const tokenData = (await tokenRes.json()) as {
            access_token?: string;
            refresh_token?: string;
          };
          accessToken = tokenData.access_token;
          refreshToken = tokenData.refresh_token;

          if (!accessToken) {
            sendJsonResponse(
              res,
              400,
              `<h3>${escapeHtml(st(locale, 'auth.google.errorPrefix', { message: st(locale, 'auth.google.missingAccessToken') }))}</h3>`,
              'text/html; charset=utf-8',
            );
            return;
          }

          // Fetch Google user profile
          const userRes = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
            headers: { Authorization: `Bearer ${accessToken}` },
            signal: AbortSignal.timeout(20_000),
          });
          if (userRes.ok) {
            const userData = (await userRes.json()) as {
              email?: string;
              name?: string;
              picture?: string;
            };
            if (userData.email) email = userData.email;
            if (userData.name) name = userData.name;
            if (userData.picture) picture = userData.picture;
          }
        } catch (tokenErr) {
          console.warn('[Server] Google OAuth token exchange warning:', tokenErr);
          sendJsonResponse(
            res,
            502,
            `<h3>${escapeHtml(st(locale, 'auth.google.errorPrefix', { message: st(locale, 'auth.google.networkError') }))}</h3>`,
            'text/html; charset=utf-8',
          );
          return;
        }
      } else if (!email) {
        sendJsonResponse(
          res,
          400,
          `<h3>${escapeHtml(st(locale, 'auth.google.errorPrefix', { message: st(locale, 'auth.google.missingCodeOrAccount') }))}</h3>`,
          'text/html; charset=utf-8',
        );
        return;
      }

      if (!email) {
        sendJsonResponse(
          res,
          400,
          `<h3>${escapeHtml(st(locale, 'auth.google.errorPrefix', { message: st(locale, 'auth.google.missingEmail') }))}</h3>`,
          'text/html; charset=utf-8',
        );
        return;
      }

      const authPayload = {

        email,
        name,
        picture,
        accessToken,
        refreshToken,
        authenticatedAt: Date.now(),
      };

      // Encrypt with AES-256-GCM and store in SQLite
      ctx.dbService.setApiKey('antigravity', JSON.stringify(authPayload));
      ctx.wsHandler.broadcastEvent('oauth:updated', {
        provider: 'google',
        success: true,
        email,
        name,
        picture,
        authenticatedAt: authPayload.authenticatedAt,
      });

      const targetOrigin =
        stateRecord.openerOrigin ||
        resolveOAuthOpenerOrigin(req.headers.origin, req.headers.referer, req.headers.host);
      const callbackHtml = GoogleAuthPage.renderCallbackPage(authPayload, {
        locale,
        targetOrigin,
      });
      sendJsonResponse(res, 200, callbackHtml, 'text/html; charset=utf-8');
    } catch (err: unknown) {
      const maybeStatus =
        typeof err === 'object' && err !== null && 'statusCode' in err
          ? (err as { statusCode?: unknown }).statusCode
          : undefined;
      const statusCode = typeof maybeStatus === 'number' ? maybeStatus : 500;
      if (statusCode >= 500) {
        console.error('[Google OAuth Callback Error]', err);
      }
      const errorMsg =
        statusCode >= 500 ? st(locale, 'http.internalServerError') : 'Bad Request';
      if (!res.headersSent && !res.writableEnded) {
        sendJsonResponse(
          res,
          statusCode,
          `<h3>${escapeHtml(st(locale, 'auth.google.errorPrefix', { message: errorMsg }))}</h3>`,
          'text/html; charset=utf-8',
        );
      }
    }
  };

  router.get('/auth/google/callback', handleGoogleCallback);
  router.post('/auth/google/callback', handleGoogleCallback);
  router.get('/api/auth/google/callback', handleGoogleCallback);
  router.post('/api/auth/google/callback', handleGoogleCallback);

  router.get('/api/auth/google/status', ({ res, ctx, locale }) => {
    try {
      const encryptedKey = ctx.dbService.getApiKey('antigravity');
      const customClientId = ctx.dbService.getSetting('google_client_id') || undefined;
      const customClientSecret = ctx.dbService.getApiKey('google_client_secret') || undefined;
      if (encryptedKey && encryptedKey.trim()) {
        let authInfo: Record<string, unknown> = {
          authenticated: true,
          email: 'user@gmail.com',
          name: 'Google User',
          authenticatedAt: Date.now(),
        };
        try {
          const parsed = JSON.parse(encryptedKey) as Record<string, unknown>;
          const {
            accessToken: _accessToken,
            refreshToken: _refreshToken,
            clientSecret: _clientSecret,
            ...safeParsed
          } = parsed;
          authInfo = { ...authInfo, ...safeParsed, authenticated: true };
        } catch {}
        if (customClientId) authInfo.clientId = customClientId;
        authInfo.hasClientSecret = Boolean(customClientSecret);
        sendJsonResponse(res, 200, authInfo);
      } else {
        sendJsonResponse(res, 200, {
          authenticated: false,
          clientId: customClientId,
          hasClientSecret: Boolean(customClientSecret),
        });
      }
    } catch (err: unknown) {
      sendJsonError(res, err, 500, { authenticated: false }, locale);
    }
  });

  router.post('/api/auth/google', async ({ req, res, ctx, locale }) => {
    try {
      const body = await readJsonBody<{
        email?: unknown;
        name?: unknown;
        picture?: unknown;
        code?: unknown;
        state?: unknown;
      }>(req, ctx.readBodyOpts);

      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        sendJsonResponse(res, 400, { error: st(locale, 'http.bodyMustBeJsonObject') });
        return;
      }

      if (
        (body.email !== undefined && typeof body.email !== 'string') ||
        (body.name !== undefined && typeof body.name !== 'string') ||
        (body.picture !== undefined && typeof body.picture !== 'string') ||
        (body.state !== undefined && typeof body.state !== 'string')
      ) {
        sendJsonResponse(res, 400, { error: st(locale, 'checkpoint.invalidRequestField') });
        return;
      }

      if (!takeOAuthState(body.state)) {
        sendJsonResponse(res, 400, { error: st(locale, 'auth.google.stateInvalid') });
        return;
      }

      const authPayload = {

        email: body.email || 'user@example.com',
        name: body.name || 'Google Antigravity User',
        picture: body.picture || 'https://lh3.googleusercontent.com/a/default-user',
        authenticatedAt: Date.now(),
      };

      // Encrypt with AES-256-GCM and store in SQLite
      ctx.dbService.setApiKey('antigravity', JSON.stringify(authPayload));

      const credentials = ctx.dbService.getAllCredentialsStatus();
      sendJsonResponse(res, 200, {
        success: true,
        authenticated: true,
        ...authPayload,
        credentials,
      });
    } catch (err: unknown) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });

  router.delete('/api/auth/google', ({ res, ctx, locale }) => {
    try {
      ctx.dbService.deleteApiKey('antigravity');
      ctx.dbService.deleteApiKey('google_client_secret');
      const credentials = ctx.dbService.getAllCredentialsStatus();
      sendJsonResponse(res, 200, { success: true, authenticated: false, credentials });
    } catch (err: unknown) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });

  // --- Claude (Pro/Max subscription) OAuth — Claude Code compatible, paste-code flow ---
  const handleAnthropicLogin = ({ res, url }: RequestContext) => {
    const { verifier, challenge } = AnthropicAuthPage.generatePkce();
    const state = AnthropicAuthPage.generateState();
    putPkce(state, verifier);
    const authUrl = AnthropicAuthPage.buildAuthorizeUrl({ state, codeChallenge: challenge });

    if (url.searchParams.get('format') === 'json') {
      sendJsonResponse(res, 200, { url: authUrl, state });
      return;
    }
    res.writeHead(302, { Location: authUrl });
    res.end();
  };

  router.get('/auth/anthropic/login', handleAnthropicLogin);
  router.get('/api/auth/anthropic/login', handleAnthropicLogin);

  router.post('/api/auth/anthropic/exchange', async ({ req, res, ctx, locale }) => {
    try {
      const body = await readJsonBody<{ code?: unknown; state?: unknown }>(req, ctx.readBodyOpts);
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        sendJsonResponse(res, 400, { error: st(locale, 'http.bodyMustBeJsonObject') });
        return;
      }
      if (typeof body.code !== 'string' || !body.code.trim()) {
        sendJsonResponse(res, 400, { error: st(locale, 'auth.anthropic.missingCode') });
        return;
      }
      if (body.state !== undefined && typeof body.state !== 'string') {
        sendJsonResponse(res, 400, { error: st(locale, 'auth.anthropic.invalidState') });
        return;
      }
      const rawCode = body.code.trim();
      const state = body.state || (rawCode.includes('#') ? rawCode.split('#')[1] : '') || '';
      const verifier = takePkce(state);
      if (!verifier) {
        sendJsonResponse(res, 400, { error: st(locale, 'auth.anthropic.invalidState') });
        return;
      }

      const tokens = await AnthropicAuthPage.exchangeCodeForTokens({
        code: rawCode,
        state,
        codeVerifier: verifier,
        locale,
      });
      const profile = AnthropicAuthPage.extractProfile(tokens.raw);

      const authPayload = {
        email: profile.email,
        organization: profile.organization,
        plan: profile.plan,
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        expiresAt: tokens.expiresAt,
        authenticatedAt: Date.now(),
      };
      ctx.dbService.setApiKey('anthropic-oauth', JSON.stringify(authPayload));
      console.log(
        `[Server] Claude OAuth login stored for ${profile.email || 'unknown'} (${profile.plan || 'subscription'})`,
      );

      const credentials = ctx.dbService.getAllCredentialsStatus();
      sendJsonResponse(res, 200, {
        success: true,
        authenticated: true,
        email: profile.email,
        organization: profile.organization,
        plan: profile.plan,
        authenticatedAt: authPayload.authenticatedAt,
        credentials,
      });
    } catch (err: unknown) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });

  router.get('/api/auth/anthropic/status', ({ res, ctx, locale }) => {
    try {
      const payload = ctx.dbService.getOAuthPayload('anthropic');
      if (payload && payload.accessToken) {
        sendJsonResponse(res, 200, {
          authenticated: true,
          email: payload.email,
          organization: payload.organization,
          plan: payload.plan,
          authenticatedAt: payload.authenticatedAt || Date.now(),
        });
      } else {
        sendJsonResponse(res, 200, { authenticated: false });
      }
    } catch (err: unknown) {
      sendJsonError(res, err, 500, { authenticated: false }, locale);
    }
  });

  router.delete('/api/auth/anthropic', ({ res, ctx, locale }) => {
    try {
      ctx.dbService.deleteApiKey('anthropic-oauth');
      const credentials = ctx.dbService.getAllCredentialsStatus();
      sendJsonResponse(res, 200, { success: true, authenticated: false, credentials });
    } catch (err: unknown) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });

  // --- OpenAI ChatGPT Plus/Pro OAuth — Codex compatible loopback flow ---
  router.get('/api/auth/openai/login', async ({ res, ctx, locale }) => {
    try {
      const authUrl = await OpenAIAuthPage.beginLogin(ctx.dbService, locale, {
        onComplete: (result) => {
          ctx.wsHandler.broadcastEvent('oauth:updated', {
            provider: 'openai',
            success: result.success,
            ...(result.email ? { email: result.email } : {}),
            ...(result.plan ? { plan: result.plan } : {}),
            ...(result.authenticatedAt !== undefined
              ? { authenticatedAt: result.authenticatedAt }
              : {}),
            ...(result.error ? { error: result.error } : {}),
          });
        },
      });
      sendJsonResponse(res, 200, { url: authUrl });
    } catch (err) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });

  router.get('/api/auth/openai/status', ({ res, ctx }) => {
    const payload = ctx.dbService.getOAuthPayload('openai');
    sendJsonResponse(res, 200, payload?.accessToken ? {
      authenticated: true, email: payload.email, plan: payload.plan,
      authenticatedAt: payload.authenticatedAt,
    } : { authenticated: false });
  });

  router.delete('/api/auth/openai', ({ res, ctx }) => {
    ctx.dbService.deleteApiKey('openai-oauth');
    sendJsonResponse(res, 200, { success: true, authenticated: false, credentials: ctx.dbService.getAllCredentialsStatus() });
  });
}
