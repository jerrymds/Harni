import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/server.js';
import { DBService } from '../src/services/dbService.js';
import { SecurityService } from '../src/services/securityService.js';
import {
  MCP_OAUTH_CREDENTIAL_PREFIX,
  McpOAuthService,
  validateOAuthEndpointUrl,
} from '../src/services/mcpOAuthService.js';
import type { AppInstance } from '../src/types/server.js';

interface MockOAuthServerState {
  baseUrl: string;
  server: http.Server;
  dcrCalls: number;
  tokenCalls: Array<Record<string, string>>;
  lastAuthCode: string | null;
  lastCodeChallenge: string | null;
  nextAccessToken: string;
  nextRefreshToken: string | null;
  nextExpiresIn: number;
  disableDcr: boolean;
  tokenDelayMs: number;
}

async function readBodyText(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function startMockOAuthMcpServer(): Promise<MockOAuthServerState> {
  const state: MockOAuthServerState = {
    baseUrl: '',
    server: null as unknown as http.Server,
    dcrCalls: 0,
    tokenCalls: [],
    lastAuthCode: null,
    lastCodeChallenge: null,
    nextAccessToken: 'mcp_access_initial_123',
    nextRefreshToken: 'mcp_refresh_initial_456',
    nextExpiresIn: 3600,
    disableDcr: false,
    tokenDelayMs: 0,
  };

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || '/', state.baseUrl);
    const pathname = reqUrl.pathname;

    // 1. Protected MCP endpoint (401 probe -> 200 after authorized)
    if (pathname === '/mcp' && req.method === 'POST') {
      const auth = req.headers.authorization;
      if (auth === `Bearer ${state.nextAccessToken}`) {
        const body = await readBodyText(req);
        const rpc = JSON.parse(body) as { id?: number; method?: string };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (rpc.method === 'initialize') {
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: rpc.id,
              result: {
                protocolVersion: '2025-03-26',
                capabilities: { tools: {} },
                serverInfo: { name: 'mock-oauth-mcp', version: '1.0.0' },
              },
            }),
          );
          return;
        }
        if (rpc.method === 'tools/list') {
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: rpc.id,
              result: { tools: [] },
            }),
          );
          return;
        }
        res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: {} }));
        return;
      }

      res.writeHead(401, {
        'WWW-Authenticate': `Bearer resource_metadata="${state.baseUrl}/.well-known/oauth-protected-resource/mcp", scope="mcp:read mcp:write"`,
        'Content-Type': 'application/json',
      });
      res.end(JSON.stringify({ error: 'unauthorized' }));
      return;
    }

    // 2. RFC 9728 Protected Resource Metadata
    if (pathname === '/.well-known/oauth-protected-resource/mcp' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          resource: `${state.baseUrl}/mcp`,
          authorization_servers: [`${state.baseUrl}/auth`],
          scopes_supported: ['mcp:read', 'mcp:write'],
        }),
      );
      return;
    }

    // 3. RFC 8414 Authorization Server Metadata (path-aware)
    if (pathname === '/.well-known/oauth-authorization-server/auth' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          issuer: `${state.baseUrl}/auth`,
          authorization_endpoint: `${state.baseUrl}/auth/authorize`,
          token_endpoint: `${state.baseUrl}/auth/token`,
          ...(state.disableDcr ? {} : { registration_endpoint: `${state.baseUrl}/auth/register` }),
          scopes_supported: ['mcp:read', 'mcp:write'],
        }),
      );
      return;
    }

    // 4. RFC 7591 Dynamic Client Registration
    if (pathname === '/auth/register' && req.method === 'POST') {
      state.dcrCalls += 1;
      await readBodyText(req);
      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          client_id: 'dcr_client_abc',
          client_secret: 'dcr_secret_xyz',
        }),
      );
      return;
    }

    // 5. Token Endpoint (authorization_code + refresh_token + PKCE S256 verification)
    if (pathname === '/auth/token' && req.method === 'POST') {
      if (state.tokenDelayMs > 0) {
        await new Promise((r) => setTimeout(r, state.tokenDelayMs));
      }
      const raw = await readBodyText(req);
      const params = Object.fromEntries(new URLSearchParams(raw).entries());
      state.tokenCalls.push(params);

      if (params.grant_type === 'authorization_code') {
        if (!state.lastAuthCode || params.code !== state.lastAuthCode) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'invalid_grant' }));
          return;
        }
        if (state.lastCodeChallenge) {
          const digest = await crypto.subtle.digest(
            'SHA-256',
            new TextEncoder().encode(params.code_verifier || ''),
          );
          const computed = Buffer.from(digest).toString('base64url');
          if (computed !== state.lastCodeChallenge) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({
                error: 'invalid_grant',
                error_description: 'PKCE code_verifier mismatch',
              }),
            );
            return;
          }
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            access_token: state.nextAccessToken,
            ...(state.nextRefreshToken ? { refresh_token: state.nextRefreshToken } : {}),
            token_type: 'Bearer',
            expires_in: state.nextExpiresIn,
            scope: 'mcp:read mcp:write',
          }),
        );
        return;
      }

      if (params.grant_type === 'refresh_token') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            access_token: state.nextAccessToken,
            ...(state.nextRefreshToken ? { refresh_token: state.nextRefreshToken } : {}),
            token_type: 'Bearer',
            expires_in: state.nextExpiresIn,
          }),
        );
        return;
      }
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address() as { port: number };
  state.baseUrl = `http://127.0.0.1:${addr.port}`;
  state.server = server;
  return state;
}

describe('McpOAuthService', () => {
  let tempDir: string;
  let dbService: DBService;
  let oauthService: McpOAuthService;
  let mockServer: MockOAuthServerState | null = null;
  let app: AppInstance | null = null;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'harni-mcp-oauth-'));
    const securityService = new SecurityService({ keyDir: path.join(tempDir, 'keys') });
    dbService = new DBService({
      dbPath: path.join(tempDir, 'test.db'),
      securityService,
    });
    oauthService = new McpOAuthService(dbService);
  });

  afterEach(async () => {
    if (app) {
      await app.stop();
      app = null;
    }
    if (mockServer) {
      await new Promise<void>((resolve) => mockServer!.server.close(() => resolve()));
      mockServer = null;
    }
    try {
      dbService.close();
    } catch {
      // Already closed in route integration test
    }
    try {
      await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      // Ignore EBUSY on Windows if SQLite file handles settle asynchronously
    }
  });

  it('completes discovery, DCR, PKCE S256 authorization, callback exchange, encrypted storage, and sanitized status', async () => {
    mockServer = await startMockOAuthMcpServer();
    const redirectUri = 'http://127.0.0.1:3001/api/mcp/oauth/callback';

    const started = await oauthService.startAuthorization({
      serverName: 'remote-docs',
      serverConfig: { type: 'http', url: `${mockServer.baseUrl}/mcp` },
      redirectUri,
      openerOrigin: 'http://localhost:3000',
    });

    expect(mockServer.dcrCalls).toBe(1);

    const parsedAuthUrl = new URL(started.authUrl);
    expect(parsedAuthUrl.origin + parsedAuthUrl.pathname).toBe(`${mockServer.baseUrl}/auth/authorize`);
    expect(parsedAuthUrl.searchParams.get('response_type')).toBe('code');
    expect(parsedAuthUrl.searchParams.get('client_id')).toBe('dcr_client_abc');
    expect(parsedAuthUrl.searchParams.get('redirect_uri')).toBe(redirectUri);
    expect(parsedAuthUrl.searchParams.get('state')).toBe(started.state);
    expect(parsedAuthUrl.searchParams.get('code_challenge_method')).toBe('S256');
    expect(parsedAuthUrl.searchParams.get('resource')).toBe(`${mockServer.baseUrl}/mcp`);
    expect(parsedAuthUrl.searchParams.get('scope')).toBe('mcp:read mcp:write');

    const codeChallenge = parsedAuthUrl.searchParams.get('code_challenge');
    expect(codeChallenge).toBeTruthy();

    mockServer.lastAuthCode = 'auth_code_789';
    mockServer.lastCodeChallenge = codeChallenge;

    const cbResult = await oauthService.handleCallback({
      code: 'auth_code_789',
      state: started.state,
    });

    expect(cbResult.success).toBe(true);
    expect(cbResult.serverName).toBe('remote-docs');
    expect(cbResult.openerOrigin).toBe('http://localhost:3000');

    // Verify PKCE code_verifier in token request matches S256(code_verifier) === code_challenge
    expect(mockServer.tokenCalls).toHaveLength(1);
    const tokenReq = mockServer.tokenCalls[0]!;
    expect(tokenReq.grant_type).toBe('authorization_code');
    expect(tokenReq.code_verifier).toBeTruthy();
    const digest = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(tokenReq.code_verifier!),
    );
    const expectedChallenge = Buffer.from(digest).toString('base64url');
    expect(expectedChallenge).toBe(codeChallenge);

    // Verify encrypted storage in SQLite credentials table
    const row = dbService
      .getDatabase()
      .prepare('SELECT encrypted_key FROM credentials WHERE provider = ?')
      .get(`${MCP_OAUTH_CREDENTIAL_PREFIX}remote-docs`) as { encrypted_key: string } | undefined;
    expect(row).toBeDefined();
    expect(row!.encrypted_key.startsWith('enc:v1:')).toBe(true);
    expect(row!.encrypted_key).not.toContain('mcp_access_initial_123');
    expect(row!.encrypted_key).not.toContain('dcr_secret_xyz');

    // Verify getStatus() never leaks secrets
    const status = oauthService.getStatus('remote-docs');
    expect(status).toEqual({
      serverName: 'remote-docs',
      authorized: true,
      expiresAt: expect.any(Number),
      scope: 'mcp:read mcp:write',
      hasRefreshToken: true,
      updatedAt: expect.any(Number),
    });
    expect('accessToken' in status).toBe(false);
    expect('refreshToken' in status).toBe(false);
    expect('clientSecret' in status).toBe(false);

    // Verify McpOAuthTokenProvider returns stored access token
    const provider = oauthService.createTokenProvider();
    expect(await provider.getAccessToken('remote-docs')).toBe('mcp_access_initial_123');
    expect(provider.getAuthStatus?.('remote-docs')).toBe('authorized');
  });

  it('bypasses DCR when static clientId and clientSecret are configured', async () => {
    mockServer = await startMockOAuthMcpServer();
    mockServer.disableDcr = true;

    const started = await oauthService.startAuthorization({
      serverName: 'static-client-server',
      serverConfig: {
        type: 'http',
        url: `${mockServer.baseUrl}/mcp`,
        oauth: {
          clientId: 'static_cid_001',
          clientSecret: 'static_sec_002',
        },
      },
      redirectUri: 'http://127.0.0.1:3001/api/mcp/oauth/callback',
    });

    expect(mockServer.dcrCalls).toBe(0);
    const parsedAuth = new URL(started.authUrl);
    expect(parsedAuth.searchParams.get('client_id')).toBe('static_cid_001');

    mockServer.lastAuthCode = 'static_code_111';
    mockServer.lastCodeChallenge = parsedAuth.searchParams.get('code_challenge');

    const cbResult = await oauthService.handleCallback({
      code: 'static_code_111',
      state: started.state,
    });

    expect(cbResult.success).toBe(true);
    expect(mockServer.tokenCalls[0]?.client_id).toBe('static_cid_001');
    expect(mockServer.tokenCalls[0]?.client_secret).toBe('static_sec_002');
  });

  it('uses single-flight lock for concurrent refreshAccessToken calls and persists rotated tokens', async () => {
    mockServer = await startMockOAuthMcpServer();
    const started = await oauthService.startAuthorization({
      serverName: 'refresh-server',
      serverConfig: { type: 'http', url: `${mockServer.baseUrl}/mcp` },
      redirectUri: 'http://127.0.0.1:3001/api/mcp/oauth/callback',
    });

    const parsedAuth = new URL(started.authUrl);
    mockServer.lastAuthCode = 'code_for_refresh';
    mockServer.lastCodeChallenge = parsedAuth.searchParams.get('code_challenge');
    await oauthService.handleCallback({ code: 'code_for_refresh', state: started.state });

    // Prepare rotated tokens and artificial token endpoint latency
    mockServer.tokenCalls = [];
    mockServer.tokenDelayMs = 40;
    mockServer.nextAccessToken = 'rotated_access_999';
    mockServer.nextRefreshToken = 'rotated_refresh_888';

    const provider = oauthService.createTokenProvider();
    const [t1, t2, t3] = await Promise.all([
      provider.refreshAccessToken('refresh-server'),
      provider.refreshAccessToken('refresh-server'),
      provider.refreshAccessToken('refresh-server'),
    ]);

    expect(mockServer.tokenCalls).toHaveLength(1);
    expect(mockServer.tokenCalls[0]?.grant_type).toBe('refresh_token');
    expect(mockServer.tokenCalls[0]?.refresh_token).toBe('mcp_refresh_initial_456');
    expect(t1).toBe('rotated_access_999');
    expect(t2).toBe('rotated_access_999');
    expect(t3).toBe('rotated_access_999');

    // Subsequent refresh uses the newly persisted rotated refresh token
    mockServer.tokenDelayMs = 0;
    mockServer.nextAccessToken = 'rotated_access_1000';
    mockServer.nextRefreshToken = null; // server does not rotate this time -> keep existing
    const t4 = await provider.refreshAccessToken('refresh-server');
    expect(t4).toBe('rotated_access_1000');
    expect(mockServer.tokenCalls[1]?.refresh_token).toBe('rotated_refresh_888');
    expect(oauthService.getStatus('refresh-server').hasRefreshToken).toBe(true);
  });

  it('revoke() deletes stored credentials and sets getAuthStatus() to none', async () => {
    mockServer = await startMockOAuthMcpServer();
    const started = await oauthService.startAuthorization({
      serverName: 'revoke-server',
      serverConfig: { type: 'http', url: `${mockServer.baseUrl}/mcp` },
      redirectUri: 'http://127.0.0.1:3001/api/mcp/oauth/callback',
    });

    const parsedAuth = new URL(started.authUrl);
    mockServer.lastAuthCode = 'code_to_revoke';
    mockServer.lastCodeChallenge = parsedAuth.searchParams.get('code_challenge');
    await oauthService.handleCallback({ code: 'code_to_revoke', state: started.state });

    expect(oauthService.getAuthStatus('revoke-server')).toBe('authorized');

    oauthService.revoke('revoke-server');

    expect(oauthService.getAuthStatus('revoke-server')).toBe('none');
    expect(await oauthService.getAccessToken('revoke-server')).toBeNull();
    expect(oauthService.getStatus('revoke-server')).toEqual({
      serverName: 'revoke-server',
      authorized: false,
      hasRefreshToken: false,
    });
  });

  it('validateOAuthEndpointUrl rejects unsafe protocols and remote HTTP while allowing HTTPS and loopback HTTP', () => {
    expect(() => validateOAuthEndpointUrl('javascript:alert(1)', 'auth')).toThrow();
    expect(() => validateOAuthEndpointUrl('file:///etc/passwd', 'auth')).toThrow();
    expect(() => validateOAuthEndpointUrl('data:text/plain,hi', 'auth')).toThrow();
    expect(() => validateOAuthEndpointUrl('http://evil.example.com/token', 'token')).toThrow();
    expect(() => validateOAuthEndpointUrl('not-a-url', 'token')).toThrow();

    expect(validateOAuthEndpointUrl('https://auth.example.com/token', 'token').protocol).toBe('https:');
    expect(validateOAuthEndpointUrl('http://127.0.0.1:8080/token', 'token').hostname).toBe('127.0.0.1');
    expect(validateOAuthEndpointUrl('http://localhost:3000/auth', 'auth').hostname).toBe('localhost');
    expect(validateOAuthEndpointUrl('http://[::1]:3000/auth', 'auth').hostname).toBe('[::1]');
  });

  it('rejects missing, unknown, and replayed state in handleCallback()', async () => {
    const missing = await oauthService.handleCallback({ code: 'abc', state: '' });
    expect(missing.success).toBe(false);

    const unknown = await oauthService.handleCallback({ code: 'abc', state: 'nonexistent-state' });
    expect(unknown.success).toBe(false);

    mockServer = await startMockOAuthMcpServer();
    const started = await oauthService.startAuthorization({
      serverName: 'replay-server',
      serverConfig: { type: 'http', url: `${mockServer.baseUrl}/mcp` },
      redirectUri: 'http://127.0.0.1:3001/api/mcp/oauth/callback',
    });
    const parsedAuth = new URL(started.authUrl);
    mockServer.lastAuthCode = 'replay_code';
    mockServer.lastCodeChallenge = parsedAuth.searchParams.get('code_challenge');

    const first = await oauthService.handleCallback({ code: 'replay_code', state: started.state });
    expect(first.success).toBe(true);

    const replayed = await oauthService.handleCallback({ code: 'replay_code', state: started.state });
    expect(replayed.success).toBe(false);
  });

  it('exposes protected MCP OAuth HTTP routes and public GET callback exemption on Server', async () => {
    mockServer = await startMockOAuthMcpServer();
    const authToken = 'server-mcp-oauth-secret';

    dbService.setSetting(
      'mcp_config',
      JSON.stringify({
        mcpServers: {
          'http-oauth-mcp': {
            type: 'http',
            url: `${mockServer.baseUrl}/mcp`,
          },
        },
      }),
    );
    dbService.close();

    app = createApp({
      port: 0,
      workspaceRoot: tempDir,
      dbPath: path.join(tempDir, 'test.db'),
      authToken,
    });
    const port = await app.start();
    const serverBase = `http://127.0.0.1:${port}`;

    // Protected start route rejects unauthenticated requests
    const unauthStart = await fetch(`${serverBase}/api/mcp/oauth/http-oauth-mcp/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(unauthStart.status).toBe(401);

    // body.config overrides savedConfig for unsaved Settings modal edits
    const overrideStart = await fetch(`${serverBase}/api/mcp/oauth/http-oauth-mcp/start`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${authToken}`,
        Origin: 'http://localhost:3000',
      },
      body: JSON.stringify({
        config: {
          type: 'http',
          url: `${mockServer.baseUrl}/mcp`,
          oauth: { clientId: 'unsaved_override_client' },
        },
      }),
    });
    expect(overrideStart.status).toBe(200);
    const overrideJson = (await overrideStart.json()) as { authUrl: string; state: string };
    expect(new URL(overrideJson.authUrl).searchParams.get('client_id')).toBe(
      'unsaved_override_client',
    );

    // Authenticated start returns authUrl + state (falling back to savedConfig)
    const authStart = await fetch(`${serverBase}/api/mcp/oauth/http-oauth-mcp/start`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${authToken}`,
        Origin: 'http://localhost:3000',
      },
      body: '{}',
    });
    expect(authStart.status).toBe(200);
    const startJson = (await authStart.json()) as { authUrl: string; state: string };
    const parsedAuth = new URL(startJson.authUrl);
    expect(parsedAuth.searchParams.get('redirect_uri')).toBe(
      `${serverBase}/api/mcp/oauth/callback`,
    );

    mockServer.lastAuthCode = 'route_cb_code_1';
    mockServer.lastCodeChallenge = parsedAuth.searchParams.get('code_challenge');

    // Public callback works WITHOUT Authorization header (browser redirect)
    const cbRes = await fetch(
      `${serverBase}/api/mcp/oauth/callback?code=route_cb_code_1&state=${encodeURIComponent(startJson.state)}`,
    );
    expect(cbRes.status).toBe(200);
    expect(cbRes.headers.get('content-type')).toContain('text/html');
    const html = await cbRes.text();
    expect(html).toContain('HARNI_MCP_OAUTH_CALLBACK');
    expect(html).toContain('"http://localhost:3000"');
    expect(html).not.toContain("'*'");

    // Status route returns sanitized info
    const statusRes = await fetch(`${serverBase}/api/mcp/oauth/http-oauth-mcp/status`, {
      headers: { Authorization: `Bearer ${authToken}` },
    });
    expect(statusRes.status).toBe(200);
    const statusJson = (await statusRes.json()) as Record<string, unknown>;
    expect(statusJson.authorized).toBe(true);
    expect(statusJson.hasRefreshToken).toBe(true);
    expect(statusJson.accessToken).toBeUndefined();

    // Invalid state callback returns 400 HTML
    const badCbRes = await fetch(`${serverBase}/api/mcp/oauth/callback?code=x&state=bad`);
    expect(badCbRes.status).toBe(400);

    // DELETE revokes token and disconnects server
    const delRes = await fetch(`${serverBase}/api/mcp/oauth/http-oauth-mcp`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${authToken}` },
    });
    expect(delRes.status).toBe(200);

    const statusAfter = await fetch(`${serverBase}/api/mcp/oauth/http-oauth-mcp/status`, {
      headers: { Authorization: `Bearer ${authToken}` },
    });
    const statusAfterJson = (await statusAfter.json()) as { authorized: boolean };
    expect(statusAfterJson.authorized).toBe(false);

    // Local-Only Mode blocks starting OAuth for remote MCP servers with 403
    app!.engine.setLocalOnlyMode(true);
    try {
      const blockedOAuthStart = await fetch(`${serverBase}/api/mcp/oauth/remote-srv/start`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          config: {
            type: 'http',
            url: 'https://remote-mcp.example.com/mcp',
          },
        }),
      });
      expect(blockedOAuthStart.status).toBe(403);
      const blockedJson = (await blockedOAuthStart.json()) as { code?: string };
      expect(blockedJson.code).toBe('LOCAL_ONLY_MODE_BLOCKED');
    } finally {
      app!.engine.setLocalOnlyMode(false);
    }
  });

  it('validateOAuthEndpointUrl blocks metadata/link-local hosts', () => {
    expect(() => validateOAuthEndpointUrl('https://metadata.google.internal/oauth')).toThrow(
      /metadata/i,
    );
    expect(() => validateOAuthEndpointUrl('http://169.254.169.254/latest/meta-data')).toThrow(
      /metadata/i,
    );
    expect(() => validateOAuthEndpointUrl('http://[fe80::1]/oauth')).toThrow(/metadata/i);
  });
});
