import * as crypto from 'node:crypto';
import * as http from 'node:http';
import type { AppLocale } from '@harni/types';
import { st } from '../i18n/index.js';
import { isTrustedLoopbackHostHeader, timingSafeCompare } from '../utils/security.js';
import type { DBService } from './dbService.js';
import { escapeHtml } from './googleAuthPage.js';

export const OPENAI_OAUTH_CLIENT_ID =
  process.env.OPENAI_OAUTH_CLIENT_ID || 'app_EMoamEEZ73f0CkXaXp7hrann';
export const OPENAI_OAUTH_ISSUER =
  process.env.OPENAI_OAUTH_ISSUER || 'https://auth.openai.com';
export const OPENAI_OAUTH_REDIRECT_URI =
  process.env.OPENAI_OAUTH_REDIRECT_URI || 'http://localhost:1455/auth/callback';
export const OPENAI_OAUTH_MODELS = [
  { id: 'gpt-5.6-sol', name: 'GPT-5.6-Sol', description: 'ChatGPT 訂閱 - Codex 模型' },
];

type TokenResponse = {
  access_token?: string;
  refresh_token?: string;
  id_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
};

interface OpenAIAuthClaims {
  chatgpt_plan_type?: string;
  chatgpt_account_id?: string;
}

interface OpenAIJwtClaims {
  email?: string;
  'https://api.openai.com/auth'?: OpenAIAuthClaims;
}

interface StoredOpenAIOAuthPayload {
  accessToken?: string;
  refreshToken?: string;
  idToken?: string;
  expiresAt?: number;
  email?: string;
  plan?: string;
  accountId?: string;
  authenticatedAt?: number;
  [key: string]: unknown;
}

interface OpenAICodexModelEntry {
  slug?: string;
  visibility?: string;
  priority?: number;
  display_name?: string;
  description?: string;
}

export interface OpenAILoginCompletionEvent {
  success: boolean;
  email?: string;
  plan?: string;
  authenticatedAt?: number;
  error?: string;
}

function decodeJwt(token?: string): OpenAIJwtClaims {
  if (!token) return {};
  try {
    const part = token.split('.')[1];
    if (!part) return {};
    const parsed: unknown = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }
    return parsed as OpenAIJwtClaims;
  } catch {
    return {};
  }
}

function html(message: string, ok: boolean, locale: AppLocale = 'en'): string {
  const title = escapeHtml(st(locale, 'oauth.openai.pageTitle'));
  const heading = escapeHtml(
    st(locale, ok ? 'oauth.openai.successHeading' : 'oauth.openai.failureHeading'),
  );
  const closeHint = escapeHtml(st(locale, 'oauth.openai.closeWindowHint'));
  return `<!doctype html><html lang="${escapeHtml(locale)}"><meta charset="utf-8"><title>${title}</title><body style="font-family:system-ui;padding:48px;text-align:center;background:#f8fafc;color:#0f172a"><h2>${heading}</h2><p>${escapeHtml(message)}</p><p>${closeHint}</p><script>setTimeout(()=>window.close(),1200)</script></body></html>`;
}

export class OpenAIAuthPage {
  private static callbackServer: http.Server | null = null;
  private static callbackServerTimer: NodeJS.Timeout | null = null;
  private static readonly CALLBACK_SERVER_TTL_MS = 300_000;
  private static modelCache = new Map<string, { expiresAt: number; models: Array<{ id: string; name: string; description?: string }> }>();
  private static refreshInFlight: Promise<{ accessToken: string; accountId?: string } | null> | null = null;

  public static closeCallbackServer(): void {
    if (this.callbackServerTimer) {
      clearTimeout(this.callbackServerTimer);
      this.callbackServerTimer = null;
    }
    if (this.callbackServer) {
      const server = this.callbackServer;
      this.callbackServer = null;
      try {
        server.closeAllConnections?.();
        server.close();
      } catch {
        // Ignore close errors
      }
    }
  }

  public static generatePkce(): { verifier: string; challenge: string } {
    const verifier = crypto.randomBytes(32).toString('base64url');
    return {
      verifier,
      challenge: crypto.createHash('sha256').update(verifier).digest('base64url'),
    };
  }

  public static generateState(): string {
    return crypto.randomBytes(32).toString('base64url');
  }

  public static buildAuthorizeUrl(state: string, challenge: string): string {
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: OPENAI_OAUTH_CLIENT_ID,
      redirect_uri: OPENAI_OAUTH_REDIRECT_URI,
      scope: 'openid profile email offline_access api.connectors.read api.connectors.invoke',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      id_token_add_organizations: 'true',
      codex_cli_simplified_flow: 'true',
      state,
      originator: 'codex_cli_rs',
    });
    return `${OPENAI_OAUTH_ISSUER}/oauth/authorize?${params.toString()}`;
  }

  public static async beginLogin(
    db: DBService,
    locale: AppLocale = 'en',
    options?: { onComplete?: (result: OpenAILoginCompletionEvent) => void },
  ): Promise<string> {
    if (this.callbackServerTimer) {
      clearTimeout(this.callbackServerTimer);
      this.callbackServerTimer = null;
    }
    if (this.callbackServer) {
      const prevServer = this.callbackServer;
      this.callbackServer = null;
      prevServer.closeAllConnections?.();
      await new Promise<void>((resolve) => prevServer.close(() => resolve()));
    }
    const { verifier, challenge } = this.generatePkce();
    const state = this.generateState();
    const callbackUrl = new URL(OPENAI_OAUTH_REDIRECT_URI);
    const port = Number(callbackUrl.port || 1455);

    const server = http.createServer((req, res) => {
      void (async () => {
        let shouldClose = false;
        try {
          if (!isTrustedLoopbackHostHeader(req.headers.host)) {
            res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('Forbidden');
            return;
          }
          const url = new URL(req.url || '/', OPENAI_OAUTH_REDIRECT_URI);
          if (url.pathname !== callbackUrl.pathname) {
            res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('Not found');
            return;
          }
          const returnedState = url.searchParams.get('state') ?? '';
          if (!timingSafeCompare(returnedState, state)) {
            res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(html(st(locale, 'oauth.openai.stateMismatch'), false, locale));
            return;
          }

          shouldClose = true;
          const code = url.searchParams.get('code');
          if (!code) {
            throw new Error(
              url.searchParams.get('error_description') || st(locale, 'oauth.openai.missingAuthCode'),
            );
          }
          const tokens = await this.exchangeCode(code, verifier, locale);
          const stored = this.storeTokens(db, tokens);
          options?.onComplete?.({
            success: true,
            email: stored.email,
            plan: stored.plan,
            authenticatedAt: stored.authenticatedAt,
          });
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(html(st(locale, 'oauth.openai.connectedMessage'), true, locale));
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : String(err);
          if (shouldClose) {
            options?.onComplete?.({ success: false, error: errMsg });
          }
          if (!res.headersSent && !res.writableEnded) {
            res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(html(errMsg, false, locale));
          }
        } finally {
          if (shouldClose) {
            if (this.callbackServerTimer) {
              clearTimeout(this.callbackServerTimer);
              this.callbackServerTimer = null;
            }
            if (this.callbackServer === server) {
              this.callbackServer = null;
            }
            const closeTimer = setTimeout(() => {
              server.closeAllConnections?.();
              server.close();
            }, 250);
            closeTimer.unref?.();
          }
        }
      })();
    });

    await new Promise<void>((resolve, reject) => {
      const onStartupError = (err: Error) => {
        server.off('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        server.off('error', onStartupError);
        server.on('error', (err) => {
          console.warn('[OpenAI OAuth] Callback server error:', err.message);
        });
        server.on('clientError', (_err, socket) => {
          if (!socket.destroyed) {
            socket.destroy();
          }
        });
        resolve();
      };
      server.once('error', onStartupError);
      server.once('listening', onListening);
      server.listen(port, '127.0.0.1');
    });
    this.callbackServer = server;
    this.callbackServerTimer = setTimeout(() => {
      if (this.callbackServer === server) {
        this.closeCallbackServer();
      }
    }, this.CALLBACK_SERVER_TTL_MS);
    this.callbackServerTimer.unref?.();
    return this.buildAuthorizeUrl(state, challenge);
  }

  private static async exchangeCode(
    code: string,
    verifier: string,
    locale: AppLocale = 'en',
  ): Promise<TokenResponse> {
    const body = new URLSearchParams({
      grant_type: 'authorization_code', code,
      redirect_uri: OPENAI_OAUTH_REDIRECT_URI,
      client_id: OPENAI_OAUTH_CLIENT_ID,
      code_verifier: verifier,
    });
    const res = await fetch(`${OPENAI_OAUTH_ISSUER}/oauth/token`, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body, signal: AbortSignal.timeout(20_000),
    });
    const raw = await res.json().catch(() => ({})) as TokenResponse;
    if (!res.ok || !raw.access_token) {
      throw new Error(
        raw.error_description ||
          raw.error ||
          st(locale, 'oauth.openai.tokenExchangeFailed', { status: res.status }),
      );
    }
    return raw;
  }

  private static storeTokens(
    db: DBService,
    tokens: TokenResponse,
    existing: StoredOpenAIOAuthPayload = {},
  ): StoredOpenAIOAuthPayload {
    const claims = decodeJwt(tokens.id_token || existing.idToken);
    const authClaims = claims['https://api.openai.com/auth'] || {};
    const record: StoredOpenAIOAuthPayload = {
      ...existing,
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token || existing.refreshToken,
      idToken: tokens.id_token || existing.idToken,
      expiresAt: Date.now() + (tokens.expires_in || 3600) * 1000,
      email: claims.email || existing.email,
      plan: authClaims.chatgpt_plan_type || existing.plan,
      accountId: authClaims.chatgpt_account_id || existing.accountId,
      authenticatedAt: Date.now(),
    };
    db.setApiKey('openai-oauth', JSON.stringify(record));
    return record;
  }

  public static async ensureSession(
    db: DBService,
    locale: AppLocale = 'en',
  ): Promise<{ accessToken: string; accountId?: string } | null> {
    const payload = db.getOAuthPayload('openai');
    if (!payload?.accessToken) return null;
    if (payload.expiresAt && Date.now() >= payload.expiresAt - 5 * 60 * 1000 && payload.refreshToken) {
      if (this.refreshInFlight) {
        return await this.refreshInFlight;
      }
      this.refreshInFlight = (async () => {
        try {
          const res = await fetch(`${OPENAI_OAUTH_ISSUER}/oauth/token`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ client_id: OPENAI_OAUTH_CLIENT_ID, grant_type: 'refresh_token', refresh_token: payload.refreshToken }),
            signal: AbortSignal.timeout(20_000),
          });
          const tokens = await res.json().catch(() => ({})) as TokenResponse;
          if (!res.ok || !tokens.access_token) {
            throw new Error(tokens.error_description || st(locale, 'oauth.openai.sessionExpired'));
          }
          this.storeTokens(db, tokens, payload);
          const updated = db.getOAuthPayload('openai');
          return {
            accessToken: updated?.accessToken || tokens.access_token,
            accountId: updated?.accountId,
          };
        } finally {
          this.refreshInFlight = null;
        }
      })();
      return await this.refreshInFlight;
    }
    return { accessToken: payload.accessToken, accountId: payload.accountId };
  }

  /** Fetch the model catalog that is actually enabled for this ChatGPT account. */
  public static async fetchSubscriptionModels(
    session: { accessToken: string; accountId?: string },
    locale: AppLocale = 'en',
  ): Promise<Array<{ id: string; name: string; description?: string; contextWindow?: number; maxTokens?: number }>> {
    const cacheKey = session.accountId || 'default';
    const cached = this.modelCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) return cached.models;

    const headers: Record<string, string> = {
      Authorization: `Bearer ${session.accessToken}`,
      Accept: 'application/json',
      'User-Agent': 'codex-cli',
      originator: 'codex_cli_rs',
      'x-client-request-id': crypto.randomUUID(),
    };
    if (session.accountId) headers['ChatGPT-Account-ID'] = session.accountId;
    const res = await fetch('https://chatgpt.com/backend-api/codex/models?client_version=0.149.0', {
      headers,
      signal: AbortSignal.timeout(20_000),
    });
    const raw = (await res.json().catch(() => ({}))) as {
      models?: OpenAICodexModelEntry[];
      detail?: string;
    };
    if (!res.ok) {
      throw new Error(
        raw.detail || st(locale, 'oauth.openai.modelsFetchFailed', { status: res.status }),
      );
    }
    const models = (raw.models || [])
      .filter(
        (model): model is OpenAICodexModelEntry & { slug: string } =>
          model.visibility !== 'hide' && typeof model.slug === 'string',
      )
      .sort((a, b) => (a.priority ?? 999) - (b.priority ?? 999))
      .map((model) => {
        const slug = model.slug.toLowerCase();
        let contextWindow = 128000;
        if (slug.startsWith('o1') || slug.startsWith('o3') || slug.includes('o3-mini')) {
          contextWindow = 200000;
        }
        return {
          id: model.slug,
          name: model.display_name || model.slug,
          description: model.description,
          contextWindow,
          maxTokens: 8192,
        };
      });
    if (!models.length) {
      throw new Error(st(locale, 'oauth.openai.noAvailableModels'));
    }
    this.modelCache.set(cacheKey, { expiresAt: Date.now() + 5 * 60 * 1000, models });
    return models;
  }
}
