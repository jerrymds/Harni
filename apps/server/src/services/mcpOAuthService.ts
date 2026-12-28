import * as crypto from 'node:crypto';
import {
  isLocalHostname,
  isLocalUrl,
  isUnsafeMetadataHost,
  stripTrailingChars,
  type AppLocale,
} from '@harni/types';
import {
  fetchWithSafeRedirects,
  LocalOnlyModeError,
  parseWwwAuthenticateHeader,
  resolveMcpServerUrl,
  validateRemoteMcpUrl,
  type McpAuthChallenge,
  type McpOAuthConfig,
  type McpOAuthTokenProvider,
  type McpServerConfig,
} from '@harni/agent-core';
import type { DBService } from './dbService.js';
import {
  DEFAULT_OAUTH_OPENER_ORIGIN,
  escapeHtml,
  isAllowedOAuthOpenerOrigin,
  serializeJsonForScript,
} from './googleAuthPage.js';
import { st } from '../i18n/index.js';

export const MCP_OAUTH_CREDENTIAL_PREFIX = 'mcp-oauth:';

const PENDING_FLOW_TTL_MS = 15 * 60 * 1000;
const MAX_PENDING_FLOWS = 200;
const TOKEN_EXPIRY_BUFFER_MS = 60_000;
const DISCOVERY_TIMEOUT_MS = 8_000;
const TOKEN_REQUEST_TIMEOUT_MS = 15_000;

export interface StoredMcpOAuthRecord {
  serverName: string;
  serverUrl: string;
  accessToken: string;
  refreshToken?: string;
  tokenType?: string;
  expiresAt?: number;
  scope?: string;
  clientId: string;
  clientSecret?: string;
  tokenEndpoint: string;
  authorizationEndpoint?: string;
  issuer?: string;
  resource?: string;
  updatedAt: number;
}

export interface McpOAuthMetadata {
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint?: string;
  issuer?: string;
  resource: string;
  scopesSupported?: string[];
  discoveredScope?: string;
}

export interface McpOAuthStartOptions {
  serverName: string;
  serverConfig: McpServerConfig;
  redirectUri: string;
  openerOrigin?: string;
  challenge?: McpAuthChallenge;
}

export interface McpOAuthStartResult {
  authUrl: string;
  state: string;
}

export interface McpOAuthCallbackParams {
  code?: string | null;
  state?: string | null;
  error?: string | null;
  errorDescription?: string | null;
}

export interface McpOAuthCallbackResult {
  success: boolean;
  serverName: string;
  openerOrigin: string;
  record?: StoredMcpOAuthRecord;
  error?: string;
  invalidState?: boolean;
}

export interface McpOAuthPublicStatus {
  serverName: string;
  authorized: boolean;
  expiresAt?: number;
  scope?: string;
  hasRefreshToken: boolean;
  updatedAt?: number;
}

export interface McpOAuthCallbackPageOptions {
  serverName: string;
  success: boolean;
  error?: string;
  targetOrigin?: string;
  locale?: AppLocale;
}

interface PendingMcpOAuthFlow {
  serverName: string;
  serverUrl: string;
  redirectUri: string;
  openerOrigin: string;
  codeVerifier: string;
  clientId: string;
  clientSecret?: string;
  tokenEndpoint: string;
  authorizationEndpoint: string;
  issuer?: string;
  resource: string;
  scope?: string;
  createdAt: number;
}

interface ProtectedResourceMetadataJson {
  authorization_servers?: unknown;
  scopes_supported?: unknown;
  resource?: unknown;
}

interface AuthorizationServerMetadataJson {
  issuer?: unknown;
  authorization_endpoint?: unknown;
  token_endpoint?: unknown;
  registration_endpoint?: unknown;
  scopes_supported?: unknown;
}

interface DynamicClientRegistrationResponse {
  client_id?: unknown;
  client_secret?: unknown;
}

interface OAuthTokenResponseJson {
  access_token?: unknown;
  refresh_token?: unknown;
  token_type?: unknown;
  expires_in?: unknown;
  scope?: unknown;
  error?: unknown;
  error_description?: unknown;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toCredentialKey(serverName: string): string {
  return `${MCP_OAUTH_CREDENTIAL_PREFIX}${serverName}`;
}

/**
 * Validates that an OAuth endpoint URL uses `https:`, or `http:` strictly on loopback hosts.
 * Rejects dangerous schemes (`javascript:`, `file:`, `data:`) and remote plaintext HTTP.
 */
export function validateOAuthEndpointUrl(rawUrl: string, label = 'OAuth endpoint'): URL {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error(`Invalid ${label} URL: URL must not be empty`);
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid ${label} URL '${rawUrl}': ${msg}`);
  }
  if (isUnsafeMetadataHost(parsed.hostname)) {
    throw new Error(
      `Unsafe ${label} URL '${rawUrl}': blocked metadata/link-local host '${parsed.hostname}'`,
    );
  }
  if (parsed.protocol === 'https:') {
    return parsed;
  }
  if (parsed.protocol === 'http:' && isLocalHostname(parsed.hostname)) {
    return parsed;
  }
  throw new Error(
    `Unsafe ${label} URL '${rawUrl}': only https: (or http: for localhost/127.0.0.1/[::1]) is allowed`,
  );
}

/**
 * Renders an XSS-safe HTML callback page that notifies `window.opener` via strict origin
 * `postMessage` and closes automatically on success.
 */
export function renderCallbackPage(options: McpOAuthCallbackPageOptions): string {
  const locale = options.locale ?? 'en';
  const targetOrigin =
    options.targetOrigin && isAllowedOAuthOpenerOrigin(options.targetOrigin)
      ? options.targetOrigin
      : DEFAULT_OAUTH_OPENER_ORIGIN;

  const payload: {
    type: 'HARNI_MCP_OAUTH_CALLBACK';
    serverName: string;
    success: boolean;
    error?: string;
  } = {
    type: 'HARNI_MCP_OAUTH_CALLBACK',
    serverName: options.serverName,
    success: options.success,
    ...(options.error ? { error: options.error } : {}),
  };

  const payloadJson = serializeJsonForScript(payload);
  const safeTargetOrigin = serializeJsonForScript(targetOrigin);
  const shouldAutoClose = serializeJsonForScript(options.success);

  const heading = options.success
    ? st(locale, 'mcp.oauth.successHeading')
    : st(locale, 'mcp.oauth.failureHeading');
  const bodyText = options.success
    ? st(locale, 'mcp.oauth.successBody', { serverName: options.serverName })
    : options.error || st(locale, 'mcp.oauth.invalidState');
  const hint = st(locale, 'mcp.oauth.closeWindowHint');

  const bg = options.success ? '#f0fdf4' : '#fef2f2';
  const color = options.success ? '#166534' : '#991b1b';
  const headingColor = options.success ? '#15803d' : '#b91c1c';
  const icon = options.success ? '&#x2705;' : '&#x274C;';

  return `<!DOCTYPE html>
<html lang="${escapeHtml(locale)}">
<head>
  <meta charset="UTF-8">
  <title>${escapeHtml(st(locale, 'mcp.oauth.callbackTitle'))}</title>
  <style>
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      display: flex;
      align-items: center;
      justify-content: center;
      min-height: 100vh;
      background: ${bg};
      color: ${color};
      margin: 0;
      text-align: center;
    }
    .box {
      background: white;
      padding: 36px 32px;
      border-radius: 24px;
      box-shadow: 0 10px 25px rgba(0, 0, 0, 0.05);
      max-width: 440px;
      width: 90%;
    }
    .icon { font-size: 44px; margin-bottom: 12px; }
    h2 { font-size: 20px; margin-bottom: 10px; color: ${headingColor}; }
    p { font-size: 14px; color: #374151; line-height: 1.5; margin: 0 0 12px; }
    .hint { font-size: 12px; color: #6b7280; margin-top: 16px; }
  </style>
</head>
<body>
  <div class="box">
    <div class="icon">${icon}</div>
    <h2>${escapeHtml(heading)}</h2>
    <p>${escapeHtml(bodyText)}</p>
    <p class="hint">${escapeHtml(hint)}</p>
  </div>
  <script>
    const payload = ${payloadJson};
    const targetOrigin = ${safeTargetOrigin};
    try {
      if (window.opener) {
        window.opener.postMessage(payload, targetOrigin);
      }
    } catch (e) {}
    if (${shouldAutoClose}) {
      setTimeout(() => {
        window.close();
      }, 800);
    }
  </script>
</body>
</html>`;
}

/**
 * Manages MCP OAuth 2.1 authorization flows (RFC 9728, RFC 8414, RFC 7591, PKCE S256),
 * encrypted token persistence in SQLite, and single-flight access token refresh.
 */
export class McpOAuthService {
  private readonly dbService: DBService;
  private readonly pendingFlows = new Map<string, PendingMcpOAuthFlow>();
  private readonly refreshInFlight = new Map<string, Promise<string | null>>();
  private localOnlyModeGetter?: () => boolean;

  constructor(dbService: DBService) {
    this.dbService = dbService;
  }

  public setLocalOnlyModeGetter(getter: (() => boolean) | undefined): void {
    this.localOnlyModeGetter = getter;
  }

  private assertLocalOnlyUrl(rawUrl: string, serverName?: string): void {
    if (this.localOnlyModeGetter?.() && !isLocalUrl(rawUrl)) {
      const err = new LocalOnlyModeError({
        provider: serverName ? `mcp:${serverName}` : 'mcp-oauth',
        baseURL: rawUrl,
        purpose: 'MCP OAuth',
      });
      throw Object.assign(err, { statusCode: 403, code: 'LOCAL_ONLY_MODE_BLOCKED' });
    }
  }

  private prunePendingFlows(now = Date.now()): void {
    for (const [key, flow] of this.pendingFlows) {
      if (now - flow.createdAt > PENDING_FLOW_TTL_MS) {
        this.pendingFlows.delete(key);
      }
    }
    while (this.pendingFlows.size >= MAX_PENDING_FLOWS) {
      const oldestKey = this.pendingFlows.keys().next().value;
      if (oldestKey === undefined) break;
      this.pendingFlows.delete(oldestKey);
    }
  }

  private getStoredRecord(serverName: string): StoredMcpOAuthRecord | null {
    const raw = this.dbService.getApiKey(toCredentialKey(serverName), { oauthFallback: false });
    if (!raw) return null;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (
        !isPlainObject(parsed) ||
        typeof parsed.accessToken !== 'string' ||
        typeof parsed.clientId !== 'string' ||
        typeof parsed.tokenEndpoint !== 'string'
      ) {
        return null;
      }
      const record: StoredMcpOAuthRecord = {
        serverName: typeof parsed.serverName === 'string' ? parsed.serverName : serverName,
        serverUrl: typeof parsed.serverUrl === 'string' ? parsed.serverUrl : '',
        accessToken: parsed.accessToken,
        clientId: parsed.clientId,
        tokenEndpoint: parsed.tokenEndpoint,
        updatedAt:
          typeof parsed.updatedAt === 'number' && Number.isFinite(parsed.updatedAt)
            ? parsed.updatedAt
            : 0,
      };
      if (typeof parsed.refreshToken === 'string') record.refreshToken = parsed.refreshToken;
      if (typeof parsed.tokenType === 'string') record.tokenType = parsed.tokenType;
      if (typeof parsed.expiresAt === 'number' && Number.isFinite(parsed.expiresAt)) {
        record.expiresAt = parsed.expiresAt;
      }
      if (typeof parsed.scope === 'string') record.scope = parsed.scope;
      if (typeof parsed.clientSecret === 'string') record.clientSecret = parsed.clientSecret;
      if (typeof parsed.authorizationEndpoint === 'string') {
        record.authorizationEndpoint = parsed.authorizationEndpoint;
      }
      if (typeof parsed.issuer === 'string') record.issuer = parsed.issuer;
      if (typeof parsed.resource === 'string') record.resource = parsed.resource;
      return record;
    } catch {
      return null;
    }
  }

  private saveStoredRecord(record: StoredMcpOAuthRecord): void {
    this.dbService.setApiKey(toCredentialKey(record.serverName), JSON.stringify(record));
  }

  private async fetchJsonSafe(url: string): Promise<Record<string, unknown> | null> {
    try {
      this.assertLocalOnlyUrl(url);
      const res = await fetchWithSafeRedirects(
        url,
        {
          method: 'GET',
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
        },
        {
          validateUrl: (u) => {
            validateOAuthEndpointUrl(u, 'OAuth redirect');
            this.assertLocalOnlyUrl(u);
          },
        },
      );
      if (!res.ok) return null;
      const data: unknown = await res.json();
      return isPlainObject(data) ? data : null;
    } catch {
      return null;
    }
  }

  private async probeServerChallenge(serverUrl: string): Promise<McpAuthChallenge | undefined> {
    try {
      this.assertLocalOnlyUrl(serverUrl);
      const res = await fetchWithSafeRedirects(
        serverUrl,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'initialize',
            params: {
              protocolVersion: '2025-03-26',
              capabilities: {},
              clientInfo: { name: 'harni', version: '0.1.0' },
            },
          }),
          signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
        },
        {
          validateUrl: (u) => {
            validateOAuthEndpointUrl(u, 'OAuth redirect');
            this.assertLocalOnlyUrl(u);
          },
        },
      );
      if (res.status !== 401) return undefined;
      return parseWwwAuthenticateHeader(res.headers.get('www-authenticate'));
    } catch {
      return undefined;
    }
  }

  /**
   * Discovers Protected Resource Metadata (RFC 9728) and Authorization Server Metadata (RFC 8414)
   * for a remote MCP server, validating all discovered endpoint URLs.
   */
  public async discoverMetadata(
    serverUrl: string,
    oauthConfig?: McpOAuthConfig,
    initialChallenge?: McpAuthChallenge,
  ): Promise<McpOAuthMetadata> {
    const parsedServerUrl = validateOAuthEndpointUrl(serverUrl, 'serverUrl');
    this.assertLocalOnlyUrl(parsedServerUrl.toString());

    if (oauthConfig?.authorizationUrl && oauthConfig?.tokenUrl) {
      const authUrl = validateOAuthEndpointUrl(oauthConfig.authorizationUrl, 'authorizationUrl');
      const tokenUrl = validateOAuthEndpointUrl(oauthConfig.tokenUrl, 'tokenUrl');
      return {
        authorizationEndpoint: authUrl.toString(),
        tokenEndpoint: tokenUrl.toString(),
        resource: serverUrl,
        scopesSupported: oauthConfig.scopes,
        discoveredScope: initialChallenge?.scope,
      };
    }

    let discoveredChallenge: McpAuthChallenge | undefined = initialChallenge;
    const prmCandidates: string[] = [];
    const addPrmCandidate = (candidate: string): void => {
      if (!prmCandidates.includes(candidate)) {
        prmCandidates.push(candidate);
      }
    };

    if (initialChallenge?.resourceMetadataUrl) {
      addPrmCandidate(
        validateOAuthEndpointUrl(initialChallenge.resourceMetadataUrl, 'resource_metadata').toString(),
      );
    } else {
      const probed = await this.probeServerChallenge(parsedServerUrl.toString());
      if (probed) {
        discoveredChallenge = { ...probed, ...initialChallenge };
        if (probed.resourceMetadataUrl) {
          addPrmCandidate(
            validateOAuthEndpointUrl(probed.resourceMetadataUrl, 'resource_metadata').toString(),
          );
        }
      }
    }

    const cleanServerPath = stripTrailingChars(parsedServerUrl.pathname, '/');
    if (cleanServerPath) {
      addPrmCandidate(`${parsedServerUrl.origin}/.well-known/oauth-protected-resource${cleanServerPath}`);
    }
    addPrmCandidate(`${parsedServerUrl.origin}/.well-known/oauth-protected-resource`);

    let prm: ProtectedResourceMetadataJson | null = null;
    for (const candidate of prmCandidates) {
      const json = await this.fetchJsonSafe(candidate);
      if (json) {
        prm = json as ProtectedResourceMetadataJson;
        break;
      }
    }

    const rawIssuer =
      Array.isArray(prm?.authorization_servers) &&
      typeof prm.authorization_servers[0] === 'string' &&
      prm.authorization_servers[0].trim()
        ? prm.authorization_servers[0].trim()
        : parsedServerUrl.origin;

    const issuerUrl = validateOAuthEndpointUrl(rawIssuer, 'issuer');
    const cleanIssuerPath = stripTrailingChars(issuerUrl.pathname, '/');
    const asCandidates = cleanIssuerPath
      ? [
          `${issuerUrl.origin}/.well-known/oauth-authorization-server${cleanIssuerPath}`,
          `${issuerUrl.origin}/.well-known/openid-configuration${cleanIssuerPath}`,
          `${issuerUrl.origin}${cleanIssuerPath}/.well-known/openid-configuration`,
        ]
      : [
          `${issuerUrl.origin}/.well-known/oauth-authorization-server`,
          `${issuerUrl.origin}/.well-known/openid-configuration`,
        ];

    let asMeta: AuthorizationServerMetadataJson | null = null;
    for (const candidate of asCandidates) {
      const json = await this.fetchJsonSafe(candidate);
      if (json) {
        asMeta = json as AuthorizationServerMetadataJson;
        break;
      }
    }

    const rawAuthEndpoint =
      oauthConfig?.authorizationUrl?.trim() ||
      (typeof asMeta?.authorization_endpoint === 'string' ? asMeta.authorization_endpoint.trim() : '');
    const rawTokenEndpoint =
      oauthConfig?.tokenUrl?.trim() ||
      (typeof asMeta?.token_endpoint === 'string' ? asMeta.token_endpoint.trim() : '');

    if (!rawAuthEndpoint || !rawTokenEndpoint) {
      throw new Error(
        `Failed to discover OAuth authorization/token endpoints for MCP server '${serverUrl}'`,
      );
    }

    const authorizationEndpoint = validateOAuthEndpointUrl(
      rawAuthEndpoint,
      'authorization_endpoint',
    ).toString();
    const tokenEndpoint = validateOAuthEndpointUrl(rawTokenEndpoint, 'token_endpoint').toString();

    const registrationEndpoint =
      typeof asMeta?.registration_endpoint === 'string' && asMeta.registration_endpoint.trim()
        ? validateOAuthEndpointUrl(
            asMeta.registration_endpoint.trim(),
            'registration_endpoint',
          ).toString()
        : undefined;

    const prmScopes = Array.isArray(prm?.scopes_supported)
      ? prm.scopes_supported.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
      : undefined;
    const asScopes = Array.isArray(asMeta?.scopes_supported)
      ? asMeta.scopes_supported.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
      : undefined;

    return {
      authorizationEndpoint,
      tokenEndpoint,
      registrationEndpoint,
      issuer:
        typeof asMeta?.issuer === 'string' && asMeta.issuer.trim()
          ? asMeta.issuer.trim()
          : issuerUrl.toString(),
      resource:
        typeof prm?.resource === 'string' && prm.resource.trim() ? prm.resource.trim() : serverUrl,
      scopesSupported: prmScopes && prmScopes.length > 0 ? prmScopes : asScopes,
      discoveredScope: discoveredChallenge?.scope,
    };
  }

  private async resolveClientCredentials(
    oauthConfig: McpOAuthConfig | undefined,
    registrationEndpoint: string | undefined,
    redirectUri: string,
  ): Promise<{ clientId: string; clientSecret?: string }> {
    const staticClientId = oauthConfig?.clientId?.trim();
    if (staticClientId) {
      return {
        clientId: staticClientId,
        clientSecret: oauthConfig?.clientSecret?.trim() || undefined,
      };
    }

    if (!registrationEndpoint) {
      throw new Error(
        'OAuth server does not advertise a registration_endpoint for Dynamic Client Registration; please configure a static clientId in OAuth settings.',
      );
    }

    const validatedRegUrl = validateOAuthEndpointUrl(registrationEndpoint, 'registration_endpoint');
    this.assertLocalOnlyUrl(validatedRegUrl.toString());
    const regRes = await fetchWithSafeRedirects(
      validatedRegUrl.toString(),
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          client_name: 'Harni MCP Client',
          redirect_uris: [redirectUri],
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
          token_endpoint_auth_method: 'none',
        }),
        signal: AbortSignal.timeout(TOKEN_REQUEST_TIMEOUT_MS),
      },
      {
        validateUrl: (u) => {
          validateOAuthEndpointUrl(u, 'OAuth redirect');
          this.assertLocalOnlyUrl(u);
        },
      },
    );

    if (!regRes.ok) {
      const detail = await regRes.text().catch(() => '');
      throw new Error(
        `Dynamic Client Registration failed (${regRes.status})${detail ? `: ${detail.slice(0, 200)}` : ''}`,
      );
    }

    const regJson = (await regRes.json()) as DynamicClientRegistrationResponse;
    if (typeof regJson.client_id !== 'string' || !regJson.client_id.trim()) {
      throw new Error('Dynamic Client Registration response did not include a valid client_id');
    }

    return {
      clientId: regJson.client_id.trim(),
      clientSecret:
        typeof regJson.client_secret === 'string' && regJson.client_secret.trim()
          ? regJson.client_secret.trim()
          : undefined,
    };
  }

  /**
   * Initiates an OAuth 2.1 + PKCE (S256) authorization flow for an HTTP MCP server.
   */
  public async startAuthorization(options: McpOAuthStartOptions): Promise<McpOAuthStartResult> {
    const serverName = options.serverName.trim();
    if (!serverName) {
      throw new Error('MCP server name is required');
    }

    const rawServerUrl = resolveMcpServerUrl(options.serverConfig) ?? '';
    validateRemoteMcpUrl(rawServerUrl);
    this.assertLocalOnlyUrl(rawServerUrl, serverName);

    const metadata = await this.discoverMetadata(
      rawServerUrl,
      options.serverConfig.oauth,
      options.challenge,
    );
    const client = await this.resolveClientCredentials(
      options.serverConfig.oauth,
      metadata.registrationEndpoint,
      options.redirectUri,
    );

    const state = crypto.randomBytes(24).toString('hex');
    const codeVerifier = crypto.randomBytes(32).toString('base64url');
    const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');

    const configuredScope = options.serverConfig.oauth?.scopes
      ?.map((s) => s.trim())
      .filter(Boolean)
      .join(' ');
    const resolvedScope =
      (configuredScope && configuredScope.length > 0 ? configuredScope : undefined) ??
      (options.challenge?.scope?.trim() || undefined) ??
      (metadata.discoveredScope?.trim() || undefined) ??
      (metadata.scopesSupported && metadata.scopesSupported.length > 0
        ? metadata.scopesSupported.join(' ')
        : undefined);

    const openerOrigin =
      options.openerOrigin && isAllowedOAuthOpenerOrigin(options.openerOrigin)
        ? options.openerOrigin
        : DEFAULT_OAUTH_OPENER_ORIGIN;

    const now = Date.now();
    this.prunePendingFlows(now);
    this.pendingFlows.set(state, {
      serverName,
      serverUrl: rawServerUrl,
      redirectUri: options.redirectUri,
      openerOrigin,
      codeVerifier,
      clientId: client.clientId,
      clientSecret: client.clientSecret,
      tokenEndpoint: metadata.tokenEndpoint,
      authorizationEndpoint: metadata.authorizationEndpoint,
      issuer: metadata.issuer,
      resource: metadata.resource,
      scope: resolvedScope,
      createdAt: now,
    });

    const authUrl = new URL(metadata.authorizationEndpoint);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('client_id', client.clientId);
    authUrl.searchParams.set('redirect_uri', options.redirectUri);
    authUrl.searchParams.set('state', state);
    authUrl.searchParams.set('code_challenge', codeChallenge);
    authUrl.searchParams.set('code_challenge_method', 'S256');
    if (resolvedScope) {
      authUrl.searchParams.set('scope', resolvedScope);
    }
    if (metadata.resource) {
      authUrl.searchParams.set('resource', metadata.resource);
    }

    return {
      authUrl: authUrl.toString(),
      state,
    };
  }

  /**
   * Completes the OAuth 2.1 callback by validating single-use `state`, exchanging the
   * authorization code + PKCE `code_verifier`, and storing encrypted tokens in SQLite.
   */
  public async handleCallback(params: McpOAuthCallbackParams): Promise<McpOAuthCallbackResult> {
    const state = params.state?.trim();
    if (!state) {
      return {
        success: false,
        serverName: '',
        openerOrigin: DEFAULT_OAUTH_OPENER_ORIGIN,
        error: 'Missing OAuth state',
        invalidState: true,
      };
    }

    const flow = this.pendingFlows.get(state);
    this.pendingFlows.delete(state);

    if (!flow || Date.now() - flow.createdAt > PENDING_FLOW_TTL_MS) {
      return {
        success: false,
        serverName: flow?.serverName ?? '',
        openerOrigin: flow?.openerOrigin ?? DEFAULT_OAUTH_OPENER_ORIGIN,
        error: 'Invalid or expired OAuth state',
        invalidState: true,
      };
    }

    if (params.error) {
      return {
        success: false,
        serverName: flow.serverName,
        openerOrigin: flow.openerOrigin,
        error: params.errorDescription || params.error,
      };
    }

    const code = params.code?.trim();
    if (!code) {
      return {
        success: false,
        serverName: flow.serverName,
        openerOrigin: flow.openerOrigin,
        error: 'Missing authorization code',
      };
    }

    try {
      const tokenUrl = validateOAuthEndpointUrl(flow.tokenEndpoint, 'tokenEndpoint');
      this.assertLocalOnlyUrl(tokenUrl.toString(), flow.serverName);
      const form = new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: flow.redirectUri,
        client_id: flow.clientId,
        code_verifier: flow.codeVerifier,
      });
      if (flow.clientSecret) {
        form.set('client_secret', flow.clientSecret);
      }
      if (flow.resource) {
        form.set('resource', flow.resource);
      }

      const tokenRes = await fetchWithSafeRedirects(
        tokenUrl.toString(),
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            Accept: 'application/json',
          },
          body: form,
          signal: AbortSignal.timeout(TOKEN_REQUEST_TIMEOUT_MS),
        },
        {
          validateUrl: (u) => {
            validateOAuthEndpointUrl(u, 'OAuth redirect');
            this.assertLocalOnlyUrl(u, flow.serverName);
          },
        },
      );

      const rawText = await tokenRes.text().catch(() => '');
      let tokenJson: OAuthTokenResponseJson | null = null;
      try {
        const parsed: unknown = rawText ? JSON.parse(rawText) : null;
        if (isPlainObject(parsed)) {
          tokenJson = parsed as OAuthTokenResponseJson;
        }
      } catch {
        tokenJson = null;
      }

      if (!tokenRes.ok) {
        const detail =
          (typeof tokenJson?.error_description === 'string' && tokenJson.error_description) ||
          (typeof tokenJson?.error === 'string' && tokenJson.error) ||
          `Token exchange failed (${tokenRes.status})`;
        return {
          success: false,
          serverName: flow.serverName,
          openerOrigin: flow.openerOrigin,
          error: detail,
        };
      }

      const accessToken =
        typeof tokenJson?.access_token === 'string' ? tokenJson.access_token.trim() : '';
      if (!accessToken) {
        return {
          success: false,
          serverName: flow.serverName,
          openerOrigin: flow.openerOrigin,
          error: 'OAuth token response did not include a valid access_token',
        };
      }

      const expiresAt =
        typeof tokenJson?.expires_in === 'number' && Number.isFinite(tokenJson.expires_in)
          ? Date.now() + tokenJson.expires_in * 1000
          : undefined;

      const record: StoredMcpOAuthRecord = {
        serverName: flow.serverName,
        serverUrl: flow.serverUrl,
        accessToken,
        refreshToken:
          typeof tokenJson?.refresh_token === 'string' && tokenJson.refresh_token.trim()
            ? tokenJson.refresh_token.trim()
            : undefined,
        tokenType:
          typeof tokenJson?.token_type === 'string' && tokenJson.token_type.trim()
            ? tokenJson.token_type.trim()
            : undefined,
        expiresAt,
        scope:
          typeof tokenJson?.scope === 'string' && tokenJson.scope.trim()
            ? tokenJson.scope.trim()
            : flow.scope,
        clientId: flow.clientId,
        clientSecret: flow.clientSecret,
        tokenEndpoint: flow.tokenEndpoint,
        authorizationEndpoint: flow.authorizationEndpoint,
        issuer: flow.issuer,
        resource: flow.resource,
        updatedAt: Date.now(),
      };

      this.saveStoredRecord(record);

      return {
        success: true,
        serverName: flow.serverName,
        openerOrigin: flow.openerOrigin,
        record,
      };
    } catch (err: unknown) {
      return {
        success: false,
        serverName: flow.serverName,
        openerOrigin: flow.openerOrigin,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  private async performRefresh(serverName: string): Promise<string | null> {
    const record = this.getStoredRecord(serverName);
    if (!record || !record.refreshToken) {
      return null;
    }

    try {
      const tokenUrl = validateOAuthEndpointUrl(record.tokenEndpoint, 'tokenEndpoint');
      this.assertLocalOnlyUrl(tokenUrl.toString(), serverName);
      const form = new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: record.refreshToken,
        client_id: record.clientId,
      });
      if (record.clientSecret) {
        form.set('client_secret', record.clientSecret);
      }
      if (record.resource) {
        form.set('resource', record.resource);
      }

      const res = await fetchWithSafeRedirects(
        tokenUrl.toString(),
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            Accept: 'application/json',
          },
          body: form,
          signal: AbortSignal.timeout(TOKEN_REQUEST_TIMEOUT_MS),
        },
        {
          validateUrl: (u) => {
            validateOAuthEndpointUrl(u, 'OAuth redirect');
            this.assertLocalOnlyUrl(u, serverName);
          },
        },
      );

      if (!res.ok) {
        return null;
      }

      const json: unknown = await res.json();
      if (!isPlainObject(json)) {
        return null;
      }
      const tokenJson = json as OAuthTokenResponseJson;
      const accessToken =
        typeof tokenJson.access_token === 'string' ? tokenJson.access_token.trim() : '';
      if (!accessToken) {
        return null;
      }

      const expiresAt =
        typeof tokenJson.expires_in === 'number' && Number.isFinite(tokenJson.expires_in)
          ? Date.now() + tokenJson.expires_in * 1000
          : undefined;

      const updated: StoredMcpOAuthRecord = {
        ...record,
        accessToken,
        refreshToken:
          typeof tokenJson.refresh_token === 'string' && tokenJson.refresh_token.trim()
            ? tokenJson.refresh_token.trim()
            : record.refreshToken,
        tokenType:
          typeof tokenJson.token_type === 'string' && tokenJson.token_type.trim()
            ? tokenJson.token_type.trim()
            : record.tokenType,
        expiresAt,
        scope:
          typeof tokenJson.scope === 'string' && tokenJson.scope.trim()
            ? tokenJson.scope.trim()
            : record.scope,
        updatedAt: Date.now(),
      };

      this.saveStoredRecord(updated);
      return updated.accessToken;
    } catch {
      return null;
    }
  }

  /**
   * Refreshes an MCP server's access token using a per-server single-flight lock
   * so concurrent callers share one refresh request.
   */
  public refreshAccessToken(serverName: string): Promise<string | null> {
    const existing = this.refreshInFlight.get(serverName);
    if (existing) {
      return existing;
    }

    const promise = this.performRefresh(serverName).finally(() => {
      if (this.refreshInFlight.get(serverName) === promise) {
        this.refreshInFlight.delete(serverName);
      }
    });
    this.refreshInFlight.set(serverName, promise);
    return promise;
  }

  /**
   * Returns a valid access token for `serverName`, refreshing proactively if within
   * 60 seconds of expiry.
   */
  public async getAccessToken(serverName: string): Promise<string | null> {
    const record = this.getStoredRecord(serverName);
    if (!record) {
      return null;
    }
    if (
      record.expiresAt !== undefined &&
      Date.now() >= record.expiresAt - TOKEN_EXPIRY_BUFFER_MS
    ) {
      if (record.refreshToken) {
        return this.refreshAccessToken(serverName);
      }
      return null;
    }
    return record.accessToken;
  }

  public getAuthStatus(serverName: string): 'none' | 'authorized' | 'expired' {
    const record = this.getStoredRecord(serverName);
    if (!record) {
      return 'none';
    }
    if (record.expiresAt !== undefined && Date.now() >= record.expiresAt && !record.refreshToken) {
      return 'expired';
    }
    return 'authorized';
  }

  /**
   * Creates an `McpOAuthTokenProvider` adapter bound to this service for `AgentCoreEngine`.
   */
  public createTokenProvider(): McpOAuthTokenProvider {
    return {
      getAccessToken: (serverName: string) => this.getAccessToken(serverName),
      refreshAccessToken: (serverName: string) => this.refreshAccessToken(serverName),
      getAuthStatus: (serverName: string) => this.getAuthStatus(serverName),
    };
  }

  /**
   * Returns sanitized authorization status metadata for a server (never exposes secrets).
   */
  public getStatus(serverName: string): McpOAuthPublicStatus {
    const record = this.getStoredRecord(serverName);
    const authStatus = this.getAuthStatus(serverName);
    return {
      serverName,
      authorized: authStatus === 'authorized',
      ...(record?.expiresAt !== undefined ? { expiresAt: record.expiresAt } : {}),
      ...(record?.scope !== undefined ? { scope: record.scope } : {}),
      hasRefreshToken: Boolean(record?.refreshToken),
      ...(record?.updatedAt !== undefined ? { updatedAt: record.updatedAt } : {}),
    };
  }

  /**
   * Deletes stored OAuth credentials and any pending authorization flows for `serverName`.
   */
  public revoke(serverName: string): void {
    this.dbService.deleteApiKey(toCredentialKey(serverName));
    for (const [state, flow] of this.pendingFlows) {
      if (flow.serverName === serverName) {
        this.pendingFlows.delete(state);
      }
    }
  }
}
